// PF-07: checks the verifier choice every setup and migration script makes (verifiers.mjs), offline.
// Each script's --print-config runs with an empty keys directory, as in a clean checkout.
//
//   node signer/verifiers_check.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifierLabel } from "./page_verifier.mjs";
import { DEPRECATED_MIGRATABLE_CLASSES, KNOWN_MIGRATABLE_CLASSES, KNOWN_V2_CLASSES, KNOWN_VERIFIERS } from "./pq_account_kit.mjs";
import { ALLOWED_VERIFIERS, MIGRATABLE_CLASS, RELEASE, pinnedVerifier, selectedVerifier, verifierClass } from "./verifiers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SMALL = "0x333aa6a603a1edcf37867d774d65220528e684ed496f5d8a73ce24fcafb0fb1";
const BASELINE = "0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92";
const POSEIDON = "0x7f10b6f2f70e72ef87e97844b5f6f13d384c92afcfed2a1233a03524d359d6f";
const MIGRATABLE = "0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72";

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ": " + detail : ""}`); };
function throws(name, fn, pattern) {
  try { fn(); check(name, false, "did not throw"); } catch (e) { check(name, pattern.test(e.message), e.message); }
}

check("default verifier is the baseline", verifierClass() === BASELINE && RELEASE.default_verifier === "shake-baseline", verifierClass());
check("shake-baseline is HybridShakeAccount", verifierClass("shake-baseline") === BASELINE);
check("shake-pf-small-v1 is HybridShakeVerifierPfSmall", verifierClass("shake-pf-small-v1") === SMALL);
// testnet-v1.1: the testnet-v1 classes built with scarb 2.22.0 (release/testnet-v1.1.json).
const V11 = JSON.parse(readFileSync(join(HERE, "../release/testnet-v1.1.json"), "utf8"));
const V11_CLASS = (name) => V11.classes[name].class_hash;
{
  // One allow list: the kit's KNOWN_VERIFIERS are the verifiers testnet-v1 and testnet-v1.1 pin.
  const kit = Object.keys(KNOWN_VERIFIERS).map((h) => BigInt(h)).sort((a, b) => (a < b ? -1 : 1));
  const pinned = [...Object.keys(RELEASE.verifiers).map((id) => BigInt(verifierClass(id))),
    ...Object.values(V11.verifiers).map((name) => BigInt(V11_CLASS(name)))].sort((a, b) => (a < b ? -1 : 1));
  check("the kit's KNOWN_VERIFIERS equal the verifiers of testnet-v1 and testnet-v1.1", kit.length === pinned.length && kit.every((h, i) => h === pinned[i]),
    `kit ${kit.length}, manifests ${pinned.length}`);
  check("testnet-v1.1 pins the same verifier ids and default as testnet-v1",
    JSON.stringify(Object.keys(V11.verifiers)) === JSON.stringify(Object.keys(RELEASE.verifiers)) && V11.default_verifier === RELEASE.default_verifier);
}
throws("an unknown id is refused", () => verifierClass("nope"), /^unknown verifier "nope"; known: shake-pf-small-v1, shake-baseline, poseidon$/);
throws("an unpinned hash is refused", () => pinnedVerifier("0x1234"), /^verifier class 0x1234 is not pinned in release\/testnet-v1\.json$/);
throws("a malformed hash is refused", () => pinnedVerifier("small"), /is not pinned/);
check("a pinned hash maps to its id", pinnedVerifier("0x" + SMALL.slice(2).toUpperCase()) === "shake-pf-small-v1");
check("ALLOWED_VERIFIERS holds both SHAKE verifiers, not Poseidon",
  ALLOWED_VERIFIERS.length === 2 && ALLOWED_VERIFIERS.includes(SMALL) && ALLOWED_VERIFIERS.includes(BASELINE) && !ALLOWED_VERIFIERS.includes(POSEIDON));
check("MIGRATABLE_CLASS is pinned", MIGRATABLE_CLASS === MIGRATABLE);
{
  // The kit installs testnet-v1's HybridMigratableAccount, plus KNOWN_V2_CLASSES: testnet-v2.1's V2.
  // testnet-v2's V2 is deprecated (M1): listed in DEPRECATED_MIGRATABLE_CLASSES, in no allow list.
  const v2 = BigInt(JSON.parse(readFileSync(join(HERE, "../release/testnet-v2.json"), "utf8")).classes.HybridMigratableAccountV2.class_hash);
  const v21 = BigInt(JSON.parse(readFileSync(join(HERE, "../release/testnet-v2.1.json"), "utf8")).classes.HybridMigratableAccountV2.class_hash);
  const keys = (o) => Object.keys(o).map((h) => BigInt(h));
  check("the kit's KNOWN_V2_CLASSES is testnet-v2.1's HybridMigratableAccountV2",
    keys(KNOWN_V2_CLASSES).length === 1 && keys(KNOWN_V2_CLASSES)[0] === v21, Object.keys(KNOWN_V2_CLASSES).join(", "));
  check("the kit's KNOWN_MIGRATABLE_CLASSES are the HybridMigratableAccount of testnet-v1 and testnet-v1.1, and KNOWN_V2_CLASSES",
    keys(KNOWN_MIGRATABLE_CLASSES).length === 2 + keys(KNOWN_V2_CLASSES).length && keys(KNOWN_MIGRATABLE_CLASSES).includes(BigInt(MIGRATABLE_CLASS)) &&
    keys(KNOWN_MIGRATABLE_CLASSES).includes(BigInt(V11_CLASS("HybridMigratableAccount"))) &&
    keys(KNOWN_V2_CLASSES).every((h) => keys(KNOWN_MIGRATABLE_CLASSES).includes(h)), Object.keys(KNOWN_MIGRATABLE_CLASSES).join(", "));
  check("testnet-v2's HybridMigratableAccountV2 is deprecated in the kit and in no allow list",
    keys(DEPRECATED_MIGRATABLE_CLASSES).includes(v2) && !keys(KNOWN_MIGRATABLE_CLASSES).includes(v2) && !keys(KNOWN_V2_CLASSES).includes(v2),
    `0x${v2.toString(16)}`);
}
check("selectedVerifier: PQ_VERIFIER picks the id", selectedVerifier({ PQ_VERIFIER: "shake-baseline" }).classHash === BASELINE);
check("selectedVerifier: PQ_VERIFIER_CLASS must be pinned", selectedVerifier({ PQ_VERIFIER_CLASS: SMALL }).id === "shake-pf-small-v1");
throws("selectedVerifier: an unpinned PQ_VERIFIER_CLASS is refused", () => selectedVerifier({ PQ_VERIFIER_CLASS: "0x1234" }), /not pinned/);
throws("selectedVerifier: the scripts sign SHAKE-256, so Poseidon is refused", () => selectedVerifier({ PQ_VERIFIER: "poseidon" }), /not a SHAKE-256 verifier/);

// The page's verifier label (page_verifier.mjs, inlined into docs/index.html by build_page.mjs).
const LABELS = { [SMALL]: "Provably Fast small (shake-pf-small-v1)", [BASELINE]: "OpenZeppelin SHAKE-256 (shake-baseline)" };
check("label: small", verifierLabel("0x0" + SMALL.slice(2), LABELS) === "Provably Fast small (shake-pf-small-v1)", verifierLabel(SMALL, LABELS));
check("label: a class not in the map is named, not guessed", verifierLabel(POSEIDON, LABELS) === `unknown verifier class ${POSEIDON}`, verifierLabel(POSEIDON, LABELS));
check("label: no verifier means not migrated", verifierLabel(null, LABELS) === "not migrated");
const page = readFileSync(join(HERE, "../docs/index.html"), "utf8");
const pageConfig = JSON.parse(page.match(/^const CONFIG = (.*);$/m)[1]);
check("the built page maps each pinned verifier to its label",
  pageConfig.verifiers?.[SMALL] === "Provably Fast small (shake-pf-small-v1)" && pageConfig.verifiers?.[BASELINE] === "OpenZeppelin SHAKE-256 (shake-baseline)" && pageConfig.verifiers?.[POSEIDON] === "Poseidon (poseidon)",
  JSON.stringify(pageConfig.verifiers));

// Clean checkout: no state files, nothing sent.
for (const script of ["wallet_migrate_demo.mjs", "browser_setup.mjs", "public_demo_setup.mjs"]) {
  const keys = mkdtempSync(join(tmpdir(), "pq-empty-keys-"));
  const run = (env) => spawnSync(process.execPath, [join(HERE, script), "--print-config"], {
    encoding: "utf8", env: { ...process.env, PQ_VERIFIER: "", PQ_VERIFIER_CLASS: "", PQ_KEYS_DIR: keys, PQ_RPC: "http://127.0.0.1:9", ...env },
  });
  const r = run({});
  const out = r.stdout + r.stderr;
  check(`${script} --print-config, empty keys dir`, r.status === 0 && out.includes(`verifier: shake-baseline ${BASELINE}`) && out.includes(`migratable class: ${MIGRATABLE}`), out.trim().split("\n").join(" | "));
  const s = run({ PQ_VERIFIER: "shake-pf-small-v1" });
  check(`${script} --print-config, PQ_VERIFIER=shake-pf-small-v1`, s.status === 0 && (s.stdout + s.stderr).includes(`verifier: shake-pf-small-v1 ${SMALL}`), (s.stdout + s.stderr).trim().split("\n").join(" | "));
  const u = run({ PQ_VERIFIER: "nope" });
  check(`${script} refuses an unknown PQ_VERIFIER`, u.status !== 0 && /unknown verifier "nope"/.test(u.stderr), (u.stdout + u.stderr).trim().split("\n").pop());
}

// PQ_RELEASE=testnet-v1.1 switches the scripts to that release's classes; anything else is refused.
{
  const keys = mkdtempSync(join(tmpdir(), "pq-v11-keys-"));
  const run = (env) => spawnSync(process.execPath, [join(HERE, "wallet_migrate_demo.mjs"), "--print-config"], {
    encoding: "utf8", env: { ...process.env, PQ_VERIFIER: "", PQ_VERIFIER_CLASS: "", PQ_KEYS_DIR: keys, PQ_RPC: "http://127.0.0.1:9", ...env },
  });
  const r = run({ PQ_RELEASE: "testnet-v1.1" });
  const out = r.stdout + r.stderr;
  check("wallet_migrate_demo.mjs --print-config, PQ_RELEASE=testnet-v1.1",
    r.status === 0 && out.includes(`verifier: shake-baseline ${V11_CLASS("HybridShakeAccount")}`) && out.includes(`migratable class: ${V11_CLASS("HybridMigratableAccount")}`),
    out.trim().split("\n").join(" | "));
  const bad = run({ PQ_RELEASE: "testnet-v2.1" });
  check("PQ_RELEASE other than testnet-v1 or testnet-v1.1 is refused", bad.status !== 0 && /only testnet-v1 or testnet-v1\.1/.test(bad.stderr), (bad.stdout + bad.stderr).trim().split("\n").find((l) => /PQ_RELEASE/.test(l)));
}

// Resuming a run started with another migratable class or verifier is refused, not silently mixed.
{
  const keys = mkdtempSync(join(tmpdir(), "pq-old-run-"));
  writeFileSync(join(keys, "wallet-matrix-state-old.json"), JSON.stringify({ migratableClass: "0x660679aa09bef2ef29e1a2ebe21ee85d87bacde8746430b380425db5dd3c31b" }));
  writeFileSync(join(keys, "wallet-matrix-state-oldv.json"), JSON.stringify({ migratableClass: MIGRATABLE, "argent-0.5.0": { before: { verifierClass: SMALL } } }));
  const run = (tag, env = {}) => spawnSync(process.execPath, [join(HERE, "wallet_migrate_demo.mjs"), "--print-config"], {
    encoding: "utf8", env: { ...process.env, PQ_VERIFIER: "", PQ_VERIFIER_CLASS: "", PQ_KEYS_DIR: keys, PQ_RPC: "http://127.0.0.1:9", PQ_MATRIX_RUN: tag, ...env },
  });
  const a = run("old");
  check("resuming a run on another migratable class is refused", a.status !== 0 && /was started with migratable class 0x660679aa/.test(a.stderr), (a.stdout + a.stderr).trim().split("\n").find((l) => /Error|migratable/.test(l)));
  const b = run("oldv");
  check("resuming a run on another verifier is refused", b.status !== 0 && /was started with verifier 0x333a/.test(b.stderr), (b.stdout + b.stderr).trim().split("\n").find((l) => /Error|verifier/.test(l)));
  const c = run("oldv", { PQ_VERIFIER: "shake-pf-small-v1" });
  check("resuming it with its own verifier works", c.status === 0, (c.stdout + c.stderr).trim().split("\n")[0]);
}

process.exit(failed ? 1 : 0);
