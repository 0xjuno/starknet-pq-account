#!/usr/bin/env node
// Read-only compatibility scan: which deployed Starknet contracts would treat a hybrid
// (62-felt) account signature, or a migrated account, differently from a plain ECDSA one.
//
// It only reads: starknet_getClassHashAt, starknet_getClass and, for Cairo 0 proxies,
// starknet_call on the proxy's implementation getter. No keys, no signing, no transactions.
// The patterns come from community.starknet.io/t/116470; the rules and their limits are in
// contracts/docs/integration-compat.md.
//
//   node scripts/compat_scan.mjs [--rpc URL] [--rate N] [--out file.json] <address|class hash>...
//   node scripts/compat_scan.mjs --targets list.json        # [{ "name", "address" }, ...]
//   node scripts/compat_scan.mjs --class-file x.contract_class.json   # offline, local build
//
// Node 18+, no dependencies. Experimental; a finding is a lead to read the source, not a verdict.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const DEFAULT_RPC = 'https://api.zan.top/public/starknet-mainnet/rpc/v0_10'

// ---------------------------------------------------------------------------------------------
// starknet_keccak (Keccak-256, top 6 bits cleared), for selectors.

const MASK64 = (1n << 64n) - 1n
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
]
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14]
const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64)

function keccakF(s) {
  for (let round = 0; round < 24; round++) {
    const c = []
    for (let x = 0; x < 5; x++) c[x] = s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1)
      for (let y = 0; y < 25; y += 5) s[x + y] ^= d
    }
    const b = new Array(25)
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(s[x + 5 * y], ROT[x + 5 * y])
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++)
        s[x + 5 * y] = b[x + 5 * y] ^ (~b[((x + 1) % 5) + 5 * y] & MASK64 & b[((x + 2) % 5) + 5 * y])
    s[0] ^= RC[round]
  }
}

export function keccak256(bytes) {
  const rate = 136
  const padded = new Uint8Array(Math.ceil((bytes.length + 1) / rate) * rate)
  padded.set(bytes)
  padded[bytes.length] ^= 0x01
  padded[padded.length - 1] ^= 0x80
  const s = new Array(25).fill(0n)
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n
      for (let j = 7; j >= 0; j--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + j])
      s[i] ^= lane
    }
    keccakF(s)
  }
  let out = 0n
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 8; j++) out = (out << 8n) | ((s[i] >> BigInt(8 * j)) & 0xffn)
  return out
}

export const starknetKeccak = (text) =>
  keccak256(new TextEncoder().encode(text)) & ((1n << 250n) - 1n)
export const selector = starknetKeccak
const hex = (v) => '0x' + v.toString(16)
const shortString = (s) => BigInt('0x' + Buffer.from(s, 'ascii').toString('hex'))

// ---------------------------------------------------------------------------------------------
// Sierra: felts -> program. Mirrors cairo-lang-starknet-classes felt252_serde.rs and
// felt252_vec_compression.rs (starkware-libs/cairo, main).

const FALLTHROUGH = (1n << 64n) - 1n
const LONG_IDS = [
  'storage_address_from_base_and_offset', 'contract_address_try_from_felt252',
  'storage_base_address_from_felt252', 'storage_address_try_from_felt252',
  'secp256k1_get_point_from_x', 'secp256r1_get_point_from_x',
  'circuit_failure_guarantee_verify', 'u96_limbs_less_than_guarantee_verify',
  'u96_limbs_lt_guarantee_verify', 'u96_single_limb_less_than_guarantee_verify',
]
let longIdNames
function genericIdName(v) {
  longIdNames ??= new Map(LONG_IDS.map((n) => [starknetKeccak(n), n]))
  if (longIdNames.has(v)) return longIdNames.get(v)
  let h = v.toString(16)
  if (h.length % 2) h = '0' + h
  const s = Buffer.from(h, 'hex').toString('latin1')
  return /^[\x20-\x7e]+$/.test(s) ? s : hex(v)
}

export function decompress(values) {
  let i = 0
  const codeSize = Number(values[i++])
  const padding = Number(values[i++])
  const code = values.slice(i, i + codeSize)
  i += codeSize
  let remaining = Number(values[i++])
  const padded = codeSize + padding
  if (code.length !== codeSize || padded < 256 || (padded & (padded - 1)) !== 0) return null
  const bits = BigInt(Math.log2(padded))
  const mask = BigInt(padded - 1)
  const PRIME = (1n << 251n) + 17n * (1n << 192n) + 1n
  let wordsPerFelt = 0
  for (let m = BigInt(padded); m < PRIME; m *= BigInt(padded)) wordsPerFelt++
  const out = []
  for (; i < values.length; i++) {
    let packed = values[i]
    const n = Math.min(wordsPerFelt, remaining)
    for (let k = 0; k < n; k++) {
      const idx = Number(packed & mask)
      if (idx >= codeSize) return null
      out.push(code[idx])
      packed >>= bits
    }
    remaining -= n
  }
  return remaining === 0 ? out : null
}

class Reader {
  constructor(values) { this.v = values; this.i = 0 }
  next() {
    if (this.i >= this.v.length) throw new Error('sierra: unexpected end')
    return this.v[this.i++]
  }
  num() {
    const x = this.next()
    if (x > FALLTHROUGH) throw new Error('sierra: number out of range')
    return Number(x)
  }
  vec(f) {
    const n = this.num()
    if (n > this.v.length - this.i + 1) throw new Error('sierra: bad length')
    const out = []
    for (let k = 0; k < n; k++) out.push(f())
    return out
  }
}

function readArg(r) {
  const tag = r.num()
  switch (tag) {
    case 0: return { kind: 'usertype', id: r.next() }
    case 1: return { kind: 'type', id: r.num() }
    case 2: return { kind: 'value', value: r.next() }
    case 3: return { kind: 'userfunc', id: r.num() }
    case 4: return { kind: 'libfunc', id: r.num() }
    case 5: return { kind: 'value', value: -r.next() }
    default: throw new Error('sierra: bad generic arg ' + tag)
  }
}

function readProgram(values) {
  const r = new Reader(values)
  const types = r.vec(() => {
    const generic = genericIdName(r.next())
    const lenAndInfo = r.next()
    const len = Number(lenAndInfo & ((1n << 128n) - 1n))
    const args = []
    for (let k = 0; k < len; k++) args.push(readArg(r))
    return { generic, args }
  })
  const libfuncs = r.vec(() => ({ generic: genericIdName(r.next()), args: r.vec(() => readArg(r)) }))
  const statements = r.vec(() => {
    const tag = r.num()
    if (tag === 1) return { ret: r.vec(() => r.num()) }
    if (tag !== 0) throw new Error('sierra: bad statement tag')
    const libfunc = r.num()
    const args = r.vec(() => r.num())
    const branches = r.vec(() => {
      const t = r.next()
      return { target: t === FALLTHROUGH ? null : Number(t), results: r.vec(() => r.num()) }
    })
    return { libfunc, args, branches }
  })
  const funcs = r.vec(() => {
    const params = r.vec(() => r.num())
    const rets = r.vec(() => r.num())
    const paramVars = params.map(() => r.num())
    return { params, rets, paramVars, entry: r.num() }
  })
  if (r.i !== values.length) throw new Error('sierra: trailing data')
  return { types, libfuncs, statements, funcs }
}

/** Decodes `sierra_program` (hex strings or bigints) into { sierraVersion, compilerVersion, program }. */
export function decodeSierra(felts) {
  const v = felts.map((x) => BigInt(x))
  const sierraVersion = v.slice(0, 3).join('.')
  const compilerVersion = v.slice(3, 6).join('.')
  const rest = v.slice(6)
  const unpacked = decompress(rest)
  let program
  if (unpacked) program = readProgram(unpacked)
  else program = readProgram(rest) // classes compiled before compression existed
  return { sierraVersion, compilerVersion, program }
}

// ---------------------------------------------------------------------------------------------
// Rendering, for evidence.

function typeName(p, id, depth = 0) {
  const t = p.types[id]
  if (!t) return 't' + id
  if (depth > 4) return t.generic
  if (!t.args.length) return t.generic
  return t.generic + '<' + t.args.map((a) => argName(p, a, depth + 1)).join(', ') + '>'
}
function argName(p, a, depth) {
  if (a.kind === 'type') return typeName(p, a.id, depth)
  if (a.kind === 'value') return a.value > 1000n || a.value < -1000n ? hex(a.value) : a.value.toString()
  if (a.kind === 'usertype') return 'ut@' + hex(a.id).slice(0, 12)
  if (a.kind === 'userfunc') return 'f' + a.id
  return 'lib' + a.id
}
export function libfuncName(p, id) {
  const l = p.libfuncs[id]
  return l.args.length ? l.generic + '<' + l.args.map((a) => argName(p, a, 0)).join(', ') + '>' : l.generic
}
function statementText(p, idx) {
  const s = p.statements[idx]
  if (s.ret) return `${idx}: return(${s.ret.map((v) => '[' + v + ']').join(', ')})`
  const br = s.branches
  const res = br.length === 1 && br[0].target === null
    ? ' -> (' + br[0].results.map((v) => '[' + v + ']').join(', ') + ')'
    : ' { ' + br.map((b) => (b.target === null ? 'fallthrough' : b.target) + '(' + b.results.map((v) => '[' + v + ']').join(', ') + ')').join(' ') + ' }'
  return `${idx}: ${libfuncName(p, s.libfunc)}(${s.args.map((v) => '[' + v + ']').join(', ')})${res}`
}

// ---------------------------------------------------------------------------------------------
// Facts about a decoded program.

function valuesOfType(p, id, memo, depth = 0) {
  if (memo.has(id)) return memo.get(id)
  memo.set(id, [])
  const t = p.types[id]
  const out = []
  if (t && depth < 8)
    for (const a of t.args) {
      if (a.kind === 'value') out.push(a.value)
      else if (a.kind === 'type') out.push(...valuesOfType(p, a.id, memo, depth + 1))
    }
  memo.set(id, out)
  return out
}

function libfuncFacts(p) {
  const memo = new Map()
  return p.libfuncs.map((l) => {
    const values = []
    let typeArgs = []
    let callee = null
    for (const a of l.args) {
      if (a.kind === 'value') values.push(a.value)
      if (a.kind === 'type') { values.push(...valuesOfType(p, a.id, memo)); typeArgs.push(typeName(p, a.id)) }
      if (a.kind === 'userfunc') callee = a.id
    }
    return { generic: l.generic, values, typeArgs, callee }
  })
}

function functionRanges(p) {
  const order = p.funcs.map((f, i) => [f.entry, i]).sort((a, b) => a[0] - b[0])
  const ranges = new Array(p.funcs.length)
  for (let k = 0; k < order.length; k++) {
    const end = k + 1 < order.length ? order[k + 1][0] : p.statements.length
    ranges[order[k][1]] = [order[k][0], end]
  }
  return ranges
}

const COPY_LIBFUNCS = new Set(['store_temp', 'rename', 'dup', 'store_local', 'snapshot_take', 'unbox'])
const isConst = (generic) => /_const$/.test(generic) || generic === 'const_as_immediate'

/** Statement indices where `array_len<felt252>` is compared with the constant 2 by `u32_eq`. */
function lenTwoChecks(p, facts, [start, end]) {
  const lenVars = new Set()
  const twoVars = new Set()
  const hits = []
  for (let i = start; i < end; i++) {
    const s = p.statements[i]
    if (s.ret) continue
    const f = facts[s.libfunc]
    const out = s.branches.length ? s.branches[0].results : []
    if (f.generic === 'array_len' && f.typeArgs.some((t) => t === 'felt252')) out.forEach((v) => lenVars.add(v))
    else if (f.generic === 'span_len' && f.typeArgs.some((t) => t === 'felt252')) out.forEach((v) => lenVars.add(v))
    else if (isConst(f.generic) && f.values.length === 1 && f.values[0] === 2n && /u32|U32|u32_const/.test(libfuncName(p, s.libfunc)))
      out.forEach((v) => twoVars.add(v))
    else if (COPY_LIBFUNCS.has(f.generic) && s.args.length === 1) {
      if (lenVars.has(s.args[0])) out.forEach((v) => lenVars.add(v))
      if (twoVars.has(s.args[0])) out.forEach((v) => twoVars.add(v))
    } else if (f.generic === 'u32_eq' && s.args.length === 2) {
      const [a, b] = s.args
      if ((lenVars.has(a) && twoVars.has(b)) || (lenVars.has(b) && twoVars.has(a))) hits.push(i)
    }
  }
  return hits
}

export const SELECTORS = Object.fromEntries(
  [
    'is_valid_signature', 'isValidSignature', 'get_public_key', 'getPublicKey', 'get_signer',
    'getSigner', 'get_owner', 'getOwner', 'get_owner_guid', 'get_signers', 'supports_interface',
    'supportsInterface', 'execute_from_outside', 'execute_from_outside_v2',
    'is_valid_outside_execution_nonce', 'get_ecdsa_public_key',
  ].map((n) => [n, selector(n)]),
)
const KEY_GETTERS = ['get_public_key', 'getPublicKey', 'get_signer', 'getSigner', 'get_owner', 'getOwner']

export const CONSTS = {
  VALID: shortString('VALID'),
  STARK_ORDER: 0x800000000000010ffffffffffffffffb781126dcae7b2321e66a241adc64d2fn,
  STARK_GEN_X: 0x1ef15c18599971b7beced415a40f0c7deacfd9b0d1819e03d723d8bc943cfcan,
  ISRC5_ID: 0x3f918d17e5ee77373b56385708f855659a07f75997f365cf87748628532a055n,
  ISRC6_ID: 0x2ceccef7f994940b3962a6c67e0ba4fcd37df7d131417c604f91e03caecc1cdn,
  // Interface ids a migrated account does not answer true to.
  ISRC9_V1_ID: 0x68cfd18b92d1907b8ba3cc324900277f5a3622099431ea85dd8089255e4181n,
  ISRC9_V2_ID: 0x1d1144bb2138366ff28d8e9ab57456b1d332ac42196230c3a602003c89872n,
  LEGACY_ACCOUNT_ID: 0xa66bd575n,
  LEGACY_ACCOUNT_ID_OLD: 0x3943f10fn,
}

// ---------------------------------------------------------------------------------------------
// ABI rule (works for Cairo 0 and Cairo 1 ABIs).

const R_NAME = /^(sig(nature)?_?)?r$/i
const S_NAME = /^(sig(nature)?_?)?s$/i
const FELT = /^(core::)?felt(252)?$/

function abiItems(abi) {
  const items = typeof abi === 'string' ? JSON.parse(abi || '[]') : abi || []
  const flat = []
  for (const it of items) {
    if (it.type === 'interface') for (const f of it.items || []) flat.push(f)
    else flat.push(it)
  }
  return flat
}

export function abiFindings(abi) {
  const items = abiItems(abi)
  const structs = new Map()
  for (const it of items)
    if (it.type === 'struct') structs.set(it.name, it.members || [])
  const pairStruct = (name) => {
    const m = structs.get(name)
    return m && m.length === 2 && FELT.test(m[0].type) && FELT.test(m[1].type) &&
      R_NAME.test(m[0].name) && S_NAME.test(m[1].name)
  }
  const out = []
  for (const f of items) {
    if (!['function', 'constructor', 'l1_handler'].includes(f.type)) continue
    const ins = f.inputs || []
    for (let k = 0; k + 1 < ins.length; k++) {
      if (R_NAME.test(ins[k].name) && S_NAME.test(ins[k + 1].name) && FELT.test(ins[k].type) && FELT.test(ins[k + 1].type))
        out.push({ rule: 'fixed_rs_args', entry: f.name, evidence: `${f.name}(${ins.map((i) => i.name + ': ' + i.type).join(', ')})` })
    }
    for (const i of ins)
      if (pairStruct(i.type))
        out.push({ rule: 'fixed_rs_args', entry: f.name, evidence: `${f.name}: ${i.name}: ${i.type} = { ${structs.get(i.type).map((m) => m.name).join(', ')} }` })
    for (const i of ins)
      if (/sig/i.test(i.name) && /^\(\s*(core::)?felt(252)?\s*,\s*(core::)?felt(252)?\s*\)$/.test(i.type))
        out.push({ rule: 'fixed_rs_args', entry: f.name, evidence: `${f.name}: ${i.name}: ${i.type}` })
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Sierra rules.

function entryMap(cls) {
  const names = new Map()
  for (const f of abiItems(cls.abi))
    if (f.type === 'function' || f.type === 'l1_handler' || f.type === 'constructor') names.set(selector(f.name), f.name)
  const out = []
  for (const [kind, list] of Object.entries(cls.entry_points_by_type || {}))
    for (const ep of list || []) {
      const sel = BigInt(ep.selector)
      out.push({ kind, func: ep.function_idx, name: names.get(sel) || hex(sel) })
    }
  return out
}

export function analyzeSierra(cls) {
  const { sierraVersion, compilerVersion, program: p } = decodeSierra(cls.sierra_program)
  const facts = libfuncFacts(p)
  const ranges = functionRanges(p)
  const n = p.funcs.length

  // Per-function local facts.
  const local = ranges.map(([s, e]) => {
    const libs = new Set()
    const values = new Set()
    const calls = new Set()
    const at = new Map() // key -> first statement index
    for (let i = s; i < e; i++) {
      const st = p.statements[i]
      if (st.ret) continue
      const f = facts[st.libfunc]
      libs.add(f.generic)
      if (!at.has('lib:' + f.generic)) at.set('lib:' + f.generic, i)
      for (const v of f.values) { values.add(v); if (!at.has('v:' + v)) at.set('v:' + v, i) }
      if (f.callee !== null && (f.generic === 'function_call' || f.generic === 'coupon_call')) calls.add(f.callee)
    }
    return { libs, values, calls, at }
  })

  // Transitive closure over the call graph (memoised DFS; loops are recursive functions).
  const reach = new Array(n)
  const reachOf = (root) => {
    if (reach[root]) return reach[root]
    const seen = new Set([root])
    const stack = [root]
    while (stack.length) {
      const f = stack.pop()
      for (const g of local[f]?.calls || []) if (!seen.has(g)) { seen.add(g); stack.push(g) }
    }
    reach[root] = seen
    return seen
  }
  const inCycle = (f) => [...(local[f]?.calls || [])].some((g) => reachOf(g).has(f))
  const funcsWith = (pred) => [...Array(n).keys()].filter((f) => local[f] && pred(local[f]))
  const where = (f, keys) => {
    for (const key of [].concat(keys)) {
      const i = local[f].at.get(key)
      if (i !== undefined) return `f${f} ${statementText(p, i)}`
    }
    return `f${f}`
  }
  const hasVal = (v) => funcsWith((l) => l.values.has(v))
  const hasLib = (g) => funcsWith((l) => l.libs.has(g))
  const entries = entryMap(cls)
  const entriesReaching = (fs) => {
    const set = new Set(fs)
    return entries.filter((e) => [...reachOf(e.func)].some((f) => set.has(f))).map((e) => e.name)
  }

  const findings = []
  const add = (rule, detail, fs, key) => findings.push({
    rule, detail, entries: entriesReaching(fs), evidence: fs.slice(0, 3).map((f) => where(f, key)),
  })

  // A selector counts as "called on another contract" when the function holding the constant
  // reaches call_contract_syscall (a dispatcher). library_call_syscall (own class code) does not.
  const callers = new Set(hasLib('call_contract_syscall'))
  const sel = (name) => SELECTORS[name]
  const selFuncs = (name) => hasVal(sel(name)).filter((f) => [...reachOf(f)].some((g) => callers.has(g)))

  // 1. Signature length fixed at 2.
  const len2 = []
  ranges.forEach((r, f) => { for (const i of lenTwoChecks(p, facts, r)) len2.push([f, i]) })
  if (len2.length)
    findings.push({
      rule: 'len_eq_2', detail: 'array_len<felt252> compared with 2 (u32_eq)',
      entries: entriesReaching(len2.map(([f]) => f)),
      evidence: len2.slice(0, 3).map(([f, i]) => `f${f} ${statementText(p, i)}`),
    })

  // 2. Stark-curve ECDSA verified in the contract.
  const ec = hasLib('ec_state_add_mul')
  const curve = [...new Set([...hasVal(CONSTS.STARK_ORDER), ...hasVal(CONSTS.STARK_GEN_X)])]
  if (ec.length && curve.length) {
    const getters = KEY_GETTERS.flatMap((g) => selFuncs(g).map((f) => [g, f]))
    if (getters.length)
      add('own_ecdsa_account_key', `stark ECDSA in contract and a call to ${[...new Set(getters.map(([g]) => g))].join(', ')}`,
        [...new Set([...ec, ...getters.map(([, f]) => f)])], ['lib:ec_state_add_mul', ...getters.map(([g]) => 'v:' + sel(g))])
    else
      add('own_ecdsa_other_key', 'stark ECDSA in contract, no account key getter called (key from storage or calldata)', ec, 'lib:ec_state_add_mul')
  }
  const secp = funcsWith((l) => [...l.libs].some((g) => /^secp256(k1|r1)_/.test(g)))
  if (secp.length) add('own_secp256_check', 'secp256k1/r1 syscalls (Ethereum or P-256 keys)', secp, 'lib:secp256k1_mul_syscall')

  // 3. is_valid_signature use.
  const isv = selFuncs('is_valid_signature')
  const isvCamel = selFuncs('isValidSignature')
  const valid = hasVal(CONSTS.VALID)
  if ((isv.length || isvCamel.length) && !valid.length)
    add('isv_result_not_valid', "calls is_valid_signature but has no 'VALID' constant", [...isv, ...isvCamel], 'v:' + (isv.length ? sel('is_valid_signature') : sel('isValidSignature')))
  if (isvCamel.length && !isv.length)
    add('camel_case_only', 'calls isValidSignature (camelCase) only; a migrated account has only is_valid_signature', isvCamel, 'v:' + sel('isValidSignature'))
  // Many checks per transaction: is_valid_signature reached from a loop or from __validate__.
  const isvAll = new Set([...isv, ...isvCamel])
  if (isvAll.size) {
    const loopers = [...Array(n).keys()].filter((f) => local[f] && inCycle(f) && [...reachOf(f)].some((g) => isvAll.has(g)))
    if (loopers.length) add('isv_in_loop', 'is_valid_signature reachable from a recursive (loop) function', loopers, 'lib:function_call')
    const validate = entries.filter((e) => e.name.startsWith('__validate') && [...reachOf(e.func)].some((g) => isvAll.has(g)))
    if (validate.length) findings.push({ rule: 'isv_in_validate', detail: 'is_valid_signature reachable from __validate__', entries: validate.map((e) => e.name), evidence: [] })
  }

  // 4. Interface checks a migrated account fails.
  const si = selFuncs('supports_interface')
  const siCamel = selFuncs('supportsInterface')
  if (si.length || siCamel.length) {
    const ids = ['ISRC9_V1_ID', 'ISRC9_V2_ID', 'LEGACY_ACCOUNT_ID', 'LEGACY_ACCOUNT_ID_OLD'].filter((k) => hasVal(CONSTS[k]).length)
    if (ids.length) add('interface_id_not_src6', `asks supports_interface for ${ids.join(', ')}`, hasVal(CONSTS[ids[0]]), 'v:' + CONSTS[ids[0]])
    if (siCamel.length && !si.length) add('camel_case_only', 'calls supportsInterface (camelCase) only', siCamel, 'v:' + sel('supportsInterface'))
  }

  // 5. Outside execution (SRC-9) called on accounts.
  const src9 = [...selFuncs('execute_from_outside'), ...selFuncs('execute_from_outside_v2')]
  if (src9.length) add('calls_execute_from_outside', 'calls execute_from_outside(_v2) on another contract', [...new Set(src9)], 'v:' + (selFuncs('execute_from_outside_v2').length ? sel('execute_from_outside_v2') : sel('execute_from_outside')))

  // 6. Class hash read at run time.
  const gch = hasLib('get_class_hash_at_syscall')
  if (gch.length) add('reads_class_hash', 'get_class_hash_at_syscall (branching or allowlist on class hash)', gch, 'lib:get_class_hash_at_syscall')

  return {
    sierraVersion, compilerVersion,
    counts: { types: p.types.length, libfuncs: p.libfuncs.length, statements: p.statements.length, functions: n },
    findings,
  }
}

export function analyzeClass(cls) {
  const abiHits = abiFindings(cls.abi)
  const abiRule = abiHits.length
    ? [{ rule: 'fixed_rs_args', detail: 'entry point takes r and s as two felts', entries: [...new Set(abiHits.map((h) => h.entry))], evidence: abiHits.slice(0, 3).map((h) => h.evidence) }]
    : []
  if (!cls.sierra_program) return { cairo: 0, findings: abiRule, note: 'Cairo 0 class: ABI rule only' }
  const s = analyzeSierra(cls)
  return { cairo: 1, ...s, findings: [...abiRule, ...s.findings] }
}

// ---------------------------------------------------------------------------------------------
// RPC (read only).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function makeRpc(url, ratePerSec = 2) {
  let last = 0
  let id = 0
  const gap = 1000 / ratePerSec
  return async function rpc(method, params) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const wait = last + gap - Date.now()
      if (wait > 0) await sleep(wait)
      last = Date.now()
      let res
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        })
      } catch (e) {
        await sleep(1000 * 2 ** attempt)
        continue
      }
      if (res.status === 429 || res.status >= 500) { await sleep(1000 * 2 ** attempt); continue }
      const body = await res.json()
      if (body.error) {
        const err = new Error(`${method}: ${body.error.message || JSON.stringify(body.error)}`)
        err.rpc = body.error
        throw err
      }
      return body.result
    }
    throw new Error(`${method}: gave up after retries`)
  }
}

const PROXY_GETTERS = ['get_implementation_hash', 'get_implementation', 'implementation', 'getImplementationHash']

async function resolveTarget(rpc, target) {
  const value = target.address || target.class_hash
  let classHash = target.class_hash
  if (target.address) classHash = await rpc('starknet_getClassHashAt', ['latest', target.address])
  const cls = await rpc('starknet_getClass', ['latest', classHash])
  const out = { classHash, cls, via: [] }
  if (!cls.sierra_program && target.address) {
    // A Cairo 0 proxy either lists its getter or forwards everything through __default__, in
    // which case the implementation's own getter answers. Try the listed one, else each name.
    const fns = abiItems(cls.abi).map((f) => f.name)
    const listed = PROXY_GETTERS.filter((g) => fns.includes(g))
    const tries = listed.length ? listed : fns.includes('__default__') ? PROXY_GETTERS : []
    for (const getter of tries) {
      let impl
      try {
        ;[impl] = await rpc('starknet_call', [{ contract_address: target.address, entry_point_selector: hex(selector(getter)), calldata: [] }, 'latest'])
      } catch {
        continue
      }
      if (impl && BigInt(impl) !== 0n) {
        out.via.push(`Cairo 0 proxy ${hex(BigInt(classHash))}, ${getter}()`)
        out.classHash = impl
        out.cls = await rpc('starknet_getClass', ['latest', impl])
        break
      }
    }
    // OpenZeppelin's Cairo 0 proxy library keeps the class in `Proxy_implementation_hash`.
    if (!out.via.length && fns.includes('__default__')) {
      const impl = await rpc('starknet_getStorageAt', [target.address, hex(selector('Proxy_implementation_hash')), 'latest'])
      if (impl && BigInt(impl) !== 0n) {
        out.via.push(`Cairo 0 proxy ${hex(BigInt(classHash))}, storage Proxy_implementation_hash`)
        out.classHash = impl
        out.cls = await rpc('starknet_getClass', ['latest', impl])
      }
    }
  }
  if (!out.cls) throw new Error('no class for ' + value)
  return out
}

export async function scan(targets, { rpcUrl = DEFAULT_RPC, rate = 2, log = () => {} } = {}) {
  const rpc = makeRpc(rpcUrl, rate)
  const results = []
  const byClass = new Map()
  for (const t of targets) {
    const label = t.name || t.address || t.class_hash
    try {
      const { classHash, cls, via } = await resolveTarget(rpc, t)
      const key = BigInt(classHash).toString(16)
      if (!byClass.has(key)) byClass.set(key, analyzeClass(cls))
      const a = byClass.get(key)
      results.push({ ...t, class_hash: '0x' + key, via, ...a })
      log(`${label}: ${a.findings.length ? a.findings.map((f) => f.rule).join(', ') : 'no finding'}`)
    } catch (e) {
      results.push({ ...t, error: String(e.message || e) })
      log(`${label}: ERROR ${e.message || e}`)
    }
  }
  return results
}

export function summarize(results) {
  const ok = results.filter((r) => !r.error)
  const rules = {}
  for (const r of ok) for (const rule of new Set(r.findings.map((f) => f.rule))) rules[rule] = (rules[rule] || 0) + 1
  return {
    targets: results.length,
    scanned: ok.length,
    errors: results.length - ok.length,
    cairo0: ok.filter((r) => r.cairo === 0).length,
    distinct_classes: new Set(ok.map((r) => r.class_hash)).size,
    with_any_finding: ok.filter((r) => r.findings.length).length,
    by_rule: rules,
  }
}

// ---------------------------------------------------------------------------------------------
// CLI.

async function main(argv) {
  const opts = { rpc: DEFAULT_RPC, rate: 2, out: null, targets: [], classFiles: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--rpc') opts.rpc = argv[++i]
    else if (a === '--rate') opts.rate = Math.min(5, Number(argv[++i]))
    else if (a === '--out') opts.out = argv[++i]
    else if (a === '--targets') opts.targets.push(...JSON.parse(readFileSync(argv[++i], 'utf8')))
    else if (a === '--class-file') opts.classFiles.push(argv[++i])
    else if (a === '--class') opts.targets.push({ class_hash: argv[++i] })
    else if (/^0x[0-9a-fA-F]+$/.test(a)) opts.targets.push({ address: a })
    else { console.error('unknown argument ' + a); process.exit(2) }
  }
  let results = []
  for (const f of opts.classFiles) results.push({ file: f, ...analyzeClass(JSON.parse(readFileSync(f, 'utf8'))) })
  if (opts.targets.length) results.push(...(await scan(opts.targets, { rpcUrl: opts.rpc, rate: opts.rate, log: (m) => console.error(m) })))
  const report = { tool: 'compat_scan', rpc: opts.targets.length ? opts.rpc : null, at: new Date().toISOString(), summary: summarize(results), results }
  const text = JSON.stringify(report, (k, v) => (typeof v === 'bigint' ? hex(v) : v), 2)
  if (opts.out) writeFileSync(opts.out, text + '\n')
  else console.log(text)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1) })
}
