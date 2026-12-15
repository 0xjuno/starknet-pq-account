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
//      do, through any depth. A helper name is looked up in the test's own file first, then in the
//      one other test file that defines it; a name defined in several other files counts them all.
//   2. A call is `<dispatcher>.name(` where the dispatcher is written inline
//      (`IMigratableDispatcher { .. }.migrate(`), bound by `let x = IMigratableDispatcher {` or
//      returned by a helper declared `-> IMigratableDispatcher`; or `selector!("name")`, as in a
//      Call that goes through `__execute__`.
//   3. A dispatcher that only one scope class implements counts for it directly. A shared one
//      (IHybridAccount: `__execute__`, `__validate__`, `is_valid_signature`, ...) and a selector
//      count for a class only when the test also reaches that class: the migratable account when
//      the test names `HybridMigratableAccount::`, a hybrid account class only when the test
//      deploys it (`deploy_syscall(HybridShakeAccount::TEST_CLASS_HASH`).
// A zero is exact (no test calls it this way). A count above zero is an upper bound: a test that
// reaches two classes and calls a shared entry point counts for both.
// No dependencies (Node 24).
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'contracts', 'src')

const ACCOUNT_EP = ['__execute__', '__validate__', '__validate_declare__', 'is_valid_signature', 'supports_interface']
const SHARED = ['IHybridAccountDispatcher', 'IHybridAccountSafeDispatcher']
/** Review scope. `reach`: 'named' (the test names the class) or 'deployed' (the test deploys it) */
export const SCOPE = [
  { file: 'migratable.cairo', contract: 'HybridMigratableAccount', classes: ['HybridMigratableAccount'], reach: 'named',
    direct: ['IMigratableDispatcher', 'IMigratableSafeDispatcher'],
    entries: [...ACCOUNT_EP, 'migrate', 'perform_upgrade', 'execute_after_upgrade', 'rotate_falcon_public_key',
      'rotate_ecdsa_public_key', 'set_verifier_class_hash', 'upgrade', 'get_ecdsa_public_key',
      'get_falcon_public_key', 'get_verifier_class_hash', 'is_falcon_registered'] },
  { file: 'guard.cairo', contract: 'VerifierSwitchGuard', classes: ['VerifierSwitchGuard'], reach: 'named',
    direct: ['IVerifierSwitchGuardDispatcher', 'IVerifierSwitchGuardSafeDispatcher'],
    entries: ['assert_compatible'] },
  { file: 'hybrid.cairo', contract: 'HybridShakeAccount, HybridPoseidonAccount (deployed as accounts)',
    classes: ['HybridShakeAccount', 'HybridPoseidonAccount'], reach: 'deployed',
    direct: ['IHybridPublicKeysDispatcher', 'IHybridDeployableDispatcher'],
    entries: [...ACCOUNT_EP, '__validate_deploy__', 'get_ecdsa_public_key', 'get_falcon_public_key'] },
  { file: 'hybrid.cairo', contract: 'verifier classes (library-called)', classes: [], reach: 'named',
    direct: ['IHybridVerifierDispatcher'], entries: ['is_valid_signature'] },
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

/** Direct facts of one unit: calls [{type|null, name}], helper names, named and deployed classes */
export function facts(body, returns) {
  const calls = []
  const vars = new Map()
  for (const m of body.matchAll(/let\s+(?:mut\s+)?([a-z_][A-Za-z0-9_]*)(?:\s*:\s*(I[A-Za-z0-9]*Dispatcher))?\s*=\s*(?:(I[A-Za-z0-9]*Dispatcher)\s*\{|([a-z_][A-Za-z0-9_]*)\s*\()/g)) {
    const type = m[2] ?? m[3] ?? returns(m[4])
    if (type) vars.set(m[1], type)
  }
  for (const m of body.matchAll(/(I[A-Za-z0-9]*Dispatcher)\s*\{[^{}]*\}\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) calls.push({ type: m[1], name: m[2] })
  for (const m of body.matchAll(/\b([a-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    if (vars.has(m[1])) calls.push({ type: vars.get(m[1]), name: m[2] })
  }
  for (const m of body.matchAll(/\b([a-z_][A-Za-z0-9_]*)\s*\(\s*[^;]*?\)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    const t = returns(m[1])
    if (t) calls.push({ type: t, name: m[2] })
  }
  for (const m of body.matchAll(/selector!\(\s*"([A-Za-z0-9_]+)"\s*\)/g)) calls.push({ type: null, name: m[1] })
  const helpers = new Set([...body.matchAll(/\b([a-z_][A-Za-z0-9_]*)\s*\(/g)].map((m) => m[1]))
  const named = new Set([...body.matchAll(/\b([A-Z][A-Za-z0-9]*)::/g)].map((m) => m[1]))
  const deployed = new Set([...body.matchAll(/deploy_syscall\(\s*([A-Z][A-Za-z0-9]*)::TEST_CLASS_HASH/g)].map((m) => m[1]))
  return { calls, helpers, named, deployed }
}

export function build(src = SRC) {
  const files = readdirSync(src).filter((f) => /^tests.*\.cairo$/.test(f)).sort()
  const all = files.flatMap((f) => units(readFileSync(join(src, f), 'utf8')).map((u) => ({ ...u, file: f, key: `${f}::${u.name}` })))
  const defs = new Map() // name -> [unit]
  for (const u of all) defs.set(u.name, [...(defs.get(u.name) ?? []), u])
  /** The units a call to `name` from `file` resolves to (rule 1) */
  const lookup = (name, file) => {
    const d = defs.get(name) ?? []
    const same = d.filter((u) => u.file === file)
    return same.length ? same : d
  }
  const retType = new Map()
  for (const u of all) {
    const r = /->\s*(I[A-Za-z0-9]*Dispatcher)\b/.exec(u.body.split('{')[0])
    if (r) retType.set(u.key, r[1])
  }
  const byKey = new Map()
  for (const u of all) {
    const returns = (name) => (name ? lookup(name, u.file).map((x) => retType.get(x.key)).find(Boolean) : undefined)
    byKey.set(u.key, { unit: u, ...facts(u.body, returns) })
  }
  const memo = new Map()
  const closure = (key, seen = new Set()) => {
    if (memo.has(key)) return memo.get(key)
    const f = byKey.get(key)
    const acc = { calls: [...f.calls], named: new Set(f.named), deployed: new Set(f.deployed) }
    seen.add(key)
    for (const h of f.helpers) {
      for (const u of lookup(h, f.unit.file)) {
        if (seen.has(u.key)) continue
        const c = closure(u.key, seen)
        acc.calls.push(...c.calls)
        c.named.forEach((x) => acc.named.add(x))
        c.deployed.forEach((x) => acc.deployed.add(x))
      }
    }
    memo.set(key, acc)
    return acc
  }
  const tests = all.filter((u) => u.isTest).map((u) => ({ name: u.name, file: u.file, ...closure(u.key) }))
  const rows = []
  for (const s of SCOPE) {
    for (const ep of s.entries) {
      const hit = tests.filter((t) => {
        const reached = s.classes.some((c) => (s.reach === 'deployed' ? t.deployed : t.named).has(c))
        return t.calls.some((c) => c.name === ep && (
          (c.type && s.direct.includes(c.type)) ||
          ((c.type === null || SHARED.includes(c.type)) && reached)))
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
  console.log('| File | Class | Entry point | Tests that call it | Examples |')
  console.log('| --- | --- | --- | ---: | --- |')
  for (const x of r.rows) console.log(`| \`${x.file}\` | ${x.contract} | \`${x.entry}\` | ${x.tests} | ${x.examples.map((e) => `\`${e}\``).join(', ')} |`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
