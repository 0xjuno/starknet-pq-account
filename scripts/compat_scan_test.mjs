// Offline tests for scripts/compat_scan.mjs. No network.
//   node --test scripts/compat_scan_test.mjs
//
// Two kinds of input:
// - compat_fixtures/classes/*.json: classes Scarb 2.18.0 compiled from compat_fixtures/src/lib.cairo,
//   one per pattern, plus Forward (the SNIP-6 way) as the negative control.
// - Synthetic Sierra: small programs written here and serialized the way
//   cairo-lang-starknet-classes does (felt252_serde.rs, felt252_vec_compression.rs), so each rule is
//   also checked on a fragment that holds only the pattern, and on near misses.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CONSTS, SELECTORS, abiFindings, analyzeClass, decodeSierra, libfuncName, selector,
} from './compat_scan.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = (name) => JSON.parse(readFileSync(join(here, 'compat_fixtures', 'classes', name + '.json'), 'utf8'))
const rules = (cls) => analyzeClass(cls).findings.map((f) => f.rule).sort()

// ---------------------------------------------------------------------------------------------
// Synthetic Sierra writer (test only).

const str = (s) => BigInt('0x' + Buffer.from(s, 'ascii').toString('hex'))
const FALLTHROUGH = (1n << 64n) - 1n

function serialize(prog) {
  const out = []
  const arg = (a) => {
    if (a.type !== undefined) out.push(1n, BigInt(a.type))
    else if (a.value !== undefined) out.push(2n, BigInt(a.value))
    else if (a.func !== undefined) out.push(3n, BigInt(a.func))
    else throw new Error('arg')
  }
  out.push(BigInt(prog.types.length))
  for (const t of prog.types) { out.push(str(t.g), BigInt((t.args || []).length)); (t.args || []).forEach(arg) }
  out.push(BigInt(prog.libfuncs.length))
  for (const l of prog.libfuncs) { out.push(str(l.g), BigInt((l.args || []).length)); (l.args || []).forEach(arg) }
  out.push(BigInt(prog.statements.length))
  for (const s of prog.statements) {
    if (s.ret) { out.push(1n, BigInt(s.ret.length), ...s.ret.map(BigInt)); continue }
    out.push(0n, BigInt(s.lib), BigInt(s.args.length), ...s.args.map(BigInt))
    const br = s.br || [{ to: null, res: s.res || [] }]
    out.push(BigInt(br.length))
    for (const b of br) out.push(b.to === null ? FALLTHROUGH : BigInt(b.to), BigInt(b.res.length), ...b.res.map(BigInt))
  }
  out.push(BigInt(prog.funcs.length))
  for (const f of prog.funcs) {
    out.push(BigInt(f.params.length), ...f.params.map(BigInt), BigInt(f.rets.length), ...f.rets.map(BigInt))
    out.push(...f.params.map((_, k) => BigInt(k)), BigInt(f.entry))
  }
  return out
}

function compress(values) {
  const code = new Map()
  for (const v of values) if (!code.has(v)) code.set(v, code.size)
  let padded = 256
  while (padded < code.size) padded *= 2
  const PRIME = (1n << 251n) + 17n * (1n << 192n) + 1n
  let per = 0
  for (let m = BigInt(padded); m < PRIME; m *= BigInt(padded)) per++
  const out = [BigInt(code.size), BigInt(padded - code.size), ...code.keys(), BigInt(values.length)]
  for (let i = 0; i < values.length; i += per) {
    let packed = 0n
    for (const v of values.slice(i, i + per).reverse()) packed = packed * BigInt(padded) + BigInt(code.get(v))
    out.push(packed)
  }
  return out
}

/** A class around a synthetic program. Every function is an external entry point named f<i>. */
function synthClass(prog, { compressed = true, abi = [], names: given = null } = {}) {
  const body = serialize(prog)
  const felts = [1n, 7n, 0n, 2n, 11n, 0n, ...(compressed ? compress(body) : body)].map((v) => '0x' + v.toString(16))
  const names = given || prog.funcs.map((_, i) => 'f' + i)
  return {
    sierra_program: felts,
    entry_points_by_type: {
      EXTERNAL: names.map((n, i) => ({ selector: '0x' + selector(n).toString(16), function_idx: i })),
      L1_HANDLER: [], CONSTRUCTOR: [],
    },
    abi: JSON.stringify([...names.map((name) => ({ type: 'function', name, inputs: [], outputs: [], state_mutability: 'external' })), ...abi]),
  }
}

// Types used by the synthetic programs.
const TYPES = [{ g: 'felt252' }, { g: 'u32' }, { g: 'Array', args: [{ type: 0 }] }, { g: 'EcState' }]
const ret = { ret: [] }

/** `array_len<felt252>(sig)` then `u32_eq(len, k)` with k from `u32_const<k>`. */
function lenProgram(k, { viaCopy = false, compareWith = 'const' } = {}) {
  const libfuncs = [
    { g: 'array_len', args: [{ type: 0 }] }, // 0
    { g: 'u32_const', args: [{ value: k }] }, // 1
    { g: 'u32_eq' }, // 2
    { g: 'store_temp', args: [{ type: 1 }] }, // 3
    { g: 'dup', args: [{ type: 1 }] }, // 4
  ]
  const statements = [
    { lib: 0, args: [0], res: [1] },
    ...(viaCopy ? [{ lib: 3, args: [1], res: [5] }, { lib: 4, args: [5], res: [6, 7] }] : []),
    { lib: 1, args: [], res: [2] },
    compareWith === 'const'
      ? { lib: 2, args: [viaCopy ? 7 : 1, 2], br: [{ to: null, res: [] }, { to: 0, res: [] }] }
      : { lib: 2, args: [viaCopy ? 7 : 1, 9], br: [{ to: null, res: [] }, { to: 0, res: [] }] },
    ret,
  ]
  return { types: TYPES, libfuncs, statements, funcs: [{ params: [2], rets: [], entry: 0 }] }
}

/** Constants and a call: `felt252_const<sel>`, `call_contract_syscall`, optionally EC math. */
function callProgram(values, { ec = false, syscall = true, loop = false, extra = null } = {}) {
  const libfuncs = [
    ...values.map((v) => ({ g: 'felt252_const', args: [{ value: v }] })),
    { g: syscall ? 'call_contract_syscall' : 'library_call_syscall' },
    { g: 'ec_state_add_mul' },
    { g: 'function_call', args: [{ func: 1 }] },
    ...(extra ? [{ g: extra }] : []),
  ]
  const base = values.length
  const f1 = [
    ...values.map((_, i) => ({ lib: i, args: [], res: [10 + i] })),
    { lib: base, args: [10], res: [20] },
    ...(ec ? [{ lib: base + 1, args: [20], res: [21] }] : []),
    ...(loop ? [{ lib: base + 2, args: [], res: [] }] : []),
    ...(extra ? [{ lib: base + 3, args: [], res: [] }] : []),
    ret,
  ]
  const f0 = [{ lib: base + 2, args: [], res: [] }, ret]
  return {
    types: TYPES,
    libfuncs,
    statements: [...f0, ...f1],
    funcs: [{ params: [], rets: [], entry: 0 }, { params: [], rets: [], entry: f0.length }],
  }
}

// ---------------------------------------------------------------------------------------------

test('selectors match published values', () => {
  // starknet.js hash.getSelectorFromName and the Starknet docs.
  assert.equal(selector('transfer').toString(16), '83afd3f4caedc6eebf44246fe54e38c95e3179a5ec9ea81740eca5b482d12e')
  assert.equal(SELECTORS.is_valid_signature.toString(16), '28420862938116cb3bbdbedee07451ccc54d4e9412dbef71142ad1980a30941')
  assert.equal(SELECTORS.get_public_key.toString(16), '1a35984e05126dbecb7c3bb9929e7dd9106d460c59b1633739a5c733a5fb13b')
  assert.equal(CONSTS.VALID, 0x56414c4944n)
})

test('decoder agrees with the compiler debug names on every fixture', () => {
  for (const name of ['OwnKeyCheck', 'LenTwo', 'Forward', 'CamelNonZero', 'Relayer']) {
    const cls = fixture(name)
    const { sierraVersion, compilerVersion, program } = decodeSierra(cls.sierra_program)
    assert.equal(sierraVersion, '1.8.0')
    assert.equal(compilerVersion, '2.18.0')
    assert.equal(program.libfuncs.length, cls.libfunc_names.length)
    for (const [id, debugName] of cls.libfunc_names)
      assert.equal(program.libfuncs[id].generic, debugName.split('<')[0], `${name} libfunc ${id}`)
  }
})

test('decoder reads compressed and uncompressed programs alike', () => {
  const prog = lenProgram(2)
  const a = decodeSierra(synthClass(prog).sierra_program).program
  const b = decodeSierra(synthClass(prog, { compressed: false }).sierra_program).program
  assert.deepEqual(a, b)
  assert.equal(libfuncName(a, 1), 'u32_const<2>')
})

test('fixture OwnKeyCheck: fixed r, s and own ECDSA on the account key', () => {
  assert.deepEqual(rules(fixture('OwnKeyCheck')), ['fixed_rs_args', 'own_ecdsa_account_key'])
})

test('fixture LenTwo: length fixed at 2 and own ECDSA on a stored key', () => {
  assert.deepEqual(rules(fixture('LenTwo')), ['len_eq_2', 'own_ecdsa_other_key'])
})

test('fixture Forward (SNIP-6 way): no finding', () => {
  assert.deepEqual(rules(fixture('Forward')), [])
})

test('fixture CamelNonZero: camelCase only, result not compared with VALID', () => {
  assert.deepEqual(rules(fixture('CamelNonZero')), ['camel_case_only', 'isv_result_not_valid'])
})

test('fixture Relayer: loop, SRC-9 interface id, execute_from_outside, class hash', () => {
  assert.deepEqual(rules(fixture('Relayer')), [
    'calls_execute_from_outside', 'interface_id_not_src6', 'isv_in_loop', 'reads_class_hash',
  ])
  const loop = analyzeClass(fixture('Relayer')).findings.find((f) => f.rule === 'isv_in_loop')
  assert.deepEqual(loop.entries, ['approve_all'])
})

test('synthetic len_eq_2: hit on 2, also through store_temp and dup', () => {
  assert.deepEqual(rules(synthClass(lenProgram(2))), ['len_eq_2'])
  assert.deepEqual(rules(synthClass(lenProgram(2, { viaCopy: true }))), ['len_eq_2'])
})

test('synthetic len_eq_2: no hit on 3, or on a compare with a non-constant', () => {
  assert.deepEqual(rules(synthClass(lenProgram(3))), [])
  assert.deepEqual(rules(synthClass(lenProgram(2, { compareWith: 'var' }))), [])
})

test('synthetic own ECDSA: needs EC math and a stark curve constant', () => {
  const withGetter = callProgram([SELECTORS.get_public_key, CONSTS.STARK_ORDER], { ec: true })
  assert.deepEqual(rules(synthClass(withGetter)), ['own_ecdsa_account_key'])
  const stored = callProgram([CONSTS.STARK_GEN_X], { ec: true })
  assert.deepEqual(rules(synthClass(stored)), ['own_ecdsa_other_key'])
  const noCurve = callProgram([SELECTORS.get_public_key], { ec: true })
  assert.deepEqual(rules(synthClass(noCurve)), [])
})

test('synthetic is_valid_signature: VALID present or not, camelCase, loop', () => {
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.is_valid_signature, CONSTS.VALID]))), [])
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.is_valid_signature]))), ['isv_result_not_valid'])
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.isValidSignature, CONSTS.VALID]))), ['camel_case_only'])
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.is_valid_signature, CONSTS.VALID], { loop: true }))), ['isv_in_loop'])
})

test('synthetic: a selector used through library_call is not a call to another contract', () => {
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.is_valid_signature], { syscall: false }))), [])
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.execute_from_outside_v2], { syscall: false }))), [])
})

test('synthetic SRC-9 and interface ids', () => {
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.execute_from_outside]))), ['calls_execute_from_outside'])
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.supports_interface, CONSTS.ISRC9_V1_ID]))), ['interface_id_not_src6'])
  assert.deepEqual(rules(synthClass(callProgram([SELECTORS.supports_interface, CONSTS.ISRC6_ID]))), [])
})

test('ABI rule: r and s pairs, pair structs and tuples; spans pass', () => {
  const abi = (inputs, extra = []) => [{ type: 'function', name: 'f', inputs, outputs: [] }, ...extra]
  const felt = (name) => ({ name, type: 'core::felt252' })
  assert.equal(abiFindings(abi([felt('hash'), felt('sig_r'), felt('sig_s')])).length, 1)
  assert.equal(abiFindings(abi([felt('signature_r'), felt('signature_s')])).length, 1)
  assert.equal(abiFindings(abi([{ name: 'sig', type: 'p::Sig' }], [{ type: 'struct', name: 'p::Sig', members: [felt('r'), felt('s')] }])).length, 1)
  assert.equal(abiFindings(abi([{ name: 'signature', type: '(core::felt252, core::felt252)' }])).length, 1)
  assert.equal(abiFindings(abi([{ name: 'signature', type: 'core::array::Span::<core::felt252>' }])).length, 0)
  assert.equal(abiFindings(abi([felt('r'), felt('amount')])).length, 0)
  // Cairo 0 ABI shape.
  assert.equal(abiFindings([{ type: 'function', name: 'g', inputs: [{ name: 'sig_r', type: 'felt' }, { name: 'sig_s', type: 'felt' }], outputs: [] }]).length, 1)
})

test('synthetic own_secp256_check: a secp256k1 syscall is reported', () => {
  assert.deepEqual(rules(synthClass(callProgram([], { syscall: false, extra: 'secp256k1_mul_syscall' }))), ['own_secp256_check'])
  assert.deepEqual(rules(synthClass(callProgram([], { syscall: false, extra: 'secp256r1_mul_syscall' }))), ['own_secp256_check'])
})

test('synthetic isv_in_validate: only when __validate__ reaches the call', () => {
  const prog = callProgram([SELECTORS.is_valid_signature, CONSTS.VALID])
  assert.deepEqual(rules(synthClass(prog, { names: ['__validate__', 'helper'] })), ['isv_in_validate'])
  assert.deepEqual(rules(synthClass(prog, { names: ['settle', 'helper'] })), [])
})