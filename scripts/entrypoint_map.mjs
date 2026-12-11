#!/usr/bin/env node
// Which Cairo tests call each public entry point of the review scope (SECURITY.md), read from the
// test sources. A static map, not measured coverage: `scarb cairo-test` has no coverage output, and
// cairo-coverage reads only Starknet Foundry traces (contracts/docs/audit-prep.md).
//
//   node scripts/entrypoint_map.mjs            Markdown table on stdout
//   node scripts/entrypoint_map.mjs --json     the same as JSON
//
// How a test is matched to an entry point, in contracts/src/tests*.cairo:
//   1. Every top-level `fn` is one unit. A test (`#[test]`) also counts what the helpers it calls
//      do, through any depth of helper calls in the test files.
//   2. A call is `<dispatcher>.name(` where the dispatcher is written inline
//      (`IMigratableDispatcher { .. }.migrate(`), bound by `let x = IMigratableDispatcher {` or
//      returned by a helper declared `-> IMigratableDispatcher`; or `selector!("name")` in a Call
//      that goes through `__execute__`.
//   3. An entry point of a trait that several classes implement (IHybridAccount: `__validate__`,
//      `__execute__`, `is_valid_signature`) is counted for a class only when the test also names
//      that class (`HybridMigratableAccount::`, `HybridShakeAccount::`, ...).
// A count of zero is reliable (no test calls it by name); a count above zero is an upper bound.
// No dependencies (Node 24).
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'contracts', 'src')

/** Review scope: class token(s) a test must name, dispatcher types that reach the class directly,
 * and the entry points (ABI names) */
const ACCOUNT_EP = ['__execute__', '__validate__', '__validate_declare__', 'is_valid_signature', 'supports_interface']
const HYBRID_CLASSES = ['HybridShakeAccount', 'HybridPoseidonAccount', 'HybridShakeVerifierPfSmall',
  'HybridShakeVerifierPfSmallKeyRead', 'HybridShakeVerifierPfCompact', 'HybridShakeVerifierPfRecord']
export const SCOPE = [
  { file: 'migratable.cairo', contract: 'HybridMigratableAccount', classes: ['HybridMigratableAccount'],
    direct: ['IMigratableDispatcher', 'IMigratableSafeDispatcher'], shared: ['IHybridAccountDispatcher', 'IHybridAccountSafeDispatcher'],
    entries: [...ACCOUNT_EP, 'migrate', 'perform_upgrade', 'execute_after_upgrade', 'rotate_falcon_public_key',
      'rotate_ecdsa_public_key', 'set_verifier_class_hash', 'upgrade', 'get_ecdsa_public_key',
      'get_falcon_public_key', 'get_verifier_class_hash', 'is_falcon_registered'] },
  { file: 'guard.cairo', contract: 'VerifierSwitchGuard', classes: ['VerifierSwitchGuard'],
    direct: ['IVerifierSwitchGuardDispatcher', 'IVerifierSwitchGuardSafeDispatcher'], shared: [],
    entries: ['assert_compatible'] },
  { file: 'hybrid.cairo', contract: 'hybrid accounts and verifiers', classes: HYBRID_CLASSES,
    direct: ['IHybridVerifierDispatcher', 'IHybridPublicKeysDispatcher', 'IHybridDeployableDispatcher'],
    shared: ['IHybridAccountDispatcher', 'IHybridAccountSafeDispatcher'],
    entries: [...ACCOUNT_EP, '__validate_deploy__', 'get_ecdsa_public_key', 'get_falcon_public_key'] },
]

/** Splits a Cairo file into top-level units: { name, isTest, body } */
export function units(text) {
  const lines = text.split(/\r?\n/)
  const out = []
  let cur = null
  let attrs = []
  for (const line of lines) {
    const fn = /^(?:pub\s+)?fn\s+([A-Za-z0-9_]+)/.exec(line)
    if (fn) {
      cur = { name: fn[1], isTest: attrs.some((a) => /^#\[test\]/.test(a)), body: line + '\n' }
      out.push(cur)
      attrs = []
    } else if (/^#\[/.test(line)) {
      attrs.push(line)
      cur = null
    } else if (/^\S/.test(line) && !/^}/.test(line)) {
      cur = null
      attrs = []
    } else if (cur) cur.body += line + '\n'
  }
  return out
}

const DISPATCH = /\b(I[A-Za-z0-9]*Dispatcher)\b/g

/** Direct facts of one unit: calls [{type|null, name}], helper names it calls, class tokens */
export function facts(body, returns) {
  const calls = []
  const vars = new Map()
  for (const m of body.matchAll(/let\s+(?:mut\s+)?([a-z_][A-Za-z0-9_]*)(?:\s*:\s*(I[A-Za-z0-9]*Dispatcher))?\s*=\s*(?:(I[A-Za-z0-9]*Dispatcher)\s*\{|([a-z_][A-Za-z0-9_]*)\s*\()/g)) {
    const type = m[2] ?? m[3] ?? returns.get(m[4])
    if (type) vars.set(m[1], type)
  }
  for (const m of body.matchAll(/(I[A-Za-z0-9]*Dispatcher)\s*\{[^{}]*\}\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) calls.push({ type: m[1], name: m[2] })
  for (const m of body.matchAll(/\b([a-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    if (vars.has(m[1])) calls.push({ type: vars.get(m[1]), name: m[2] })
  }
  for (const m of body.matchAll(/\b([a-z_][A-Za-z0-9_]*)\s*\(\s*[^;]*?\)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    if (returns.has(m[1])) calls.push({ type: returns.get(m[1]), name: m[2] })
  }
  for (const m of body.matchAll(/selector!\(\s*"([A-Za-z0-9_]+)"\s*\)/g)) calls.push({ type: null, name: m[1] })
  const helpers = new Set([...body.matchAll(/\b([a-z_][A-Za-z0-9_]*)\s*\(/g)].map((m) => m[1]))
  const classes = new Set([...body.matchAll(/\b([A-Z][A-Za-z0-9]*)::/g)].map((m) => m[1]))
  return { calls, helpers, classes }
}

export function build(src = SRC) {
  const files = readdirSync(src).filter((f) => /^tests.*\.cairo$/.test(f)).sort()
  const all = files.flatMap((f) => units(readFileSync(join(src, f), 'utf8')).map((u) => ({ ...u, file: f })))
  const returns = new Map()
  for (const u of all) {
    const r = /->\s*(I[A-Za-z0-9]*Dispatcher)\b/.exec(u.body.split('{')[0])
    if (r) returns.set(u.name, r[1])
  }
  const byName = new Map()
  for (const u of all) {
    const f = facts(u.body, returns)
    const prev = byName.get(u.name)
    if (prev) {
      prev.calls.push(...f.calls)
      f.helpers.forEach((h) => prev.helpers.add(h))
      f.classes.forEach((c) => prev.classes.add(c))
    } else byName.set(u.name, f)
  }
  // Transitive closure over helpers defined in the test files
  const memo = new Map()
  const closure = (name, seen = new Set()) => {
    if (memo.has(name)) return memo.get(name)
    const f = byName.get(name)
    const acc = { calls: [...f.calls], classes: new Set(f.classes) }
    seen.add(name)
    for (const h of f.helpers) {
      if (h === name || seen.has(h) || !byName.has(h)) continue
      const c = closure(h, seen)
      acc.calls.push(...c.calls)
      c.classes.forEach((x) => acc.classes.add(x))
    }
    memo.set(name, acc)
    return acc
  }
  const tests = all.filter((u) => u.isTest).map((u) => ({ name: u.name, file: u.file, ...closure(u.name) }))
  const rows = []
  for (const s of SCOPE) {
    for (const ep of s.entries) {
      const hit = tests.filter((t) => {
        const names = s.classes.some((c) => t.classes.has(c))
        return t.calls.some((c) => c.name === ep && (
          (c.type && s.direct.includes(c.type)) ||
          (c.type && s.shared.includes(c.type) && names) ||
          (c.type === null && names)))
      })
      rows.push({ file: s.file, contract: s.contract, entry: ep, tests: hit.length,
        examples: hit.slice(0, 3).map((t) => `${t.file.replace('.cairo', '')}::${t.name}`) })
    }
  }
  return { tests: tests.length, rows }
}

function main() {
  const r = build()
  if (process.argv.includes('--json')) return console.log(JSON.stringify(r, null, 1))
  console.log(`Tests read: ${r.tests}\n`)
  console.log('| File | Entry point | Tests that call it | Examples |')
  console.log('| --- | --- | ---: | --- |')
  for (const x of r.rows) console.log(`| \`${x.file}\` | \`${x.entry}\` | ${x.tests} | ${x.examples.map((e) => `\`${e}\``).join(', ')} |`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
