// The testnet release manifest: every deployed class tied to its artifacts, sources and toolchain.
// TESTNET ONLY.
//
//   cd contracts && scarb build && cd ..
//   node scripts/release_manifest.mjs --check      # offline: artifacts and patches match the manifest
//   node scripts/release_manifest.mjs --chain      # read-only, Sepolia: classes declared, guard deployed
//   node scripts/release_manifest.mjs --write [--commit]   # rebuild it from contracts/target/dev
//
// --release NAME picks the release (testnet-v1, the default, testnet-v1.1, testnet-v2 or testnet-v2.1); build each with the
// toolchain its RELEASES entry records. --manifest PATH checks another copy. --write keeps the
// recorded declare transactions, guard instance and source commit; --commit records the current
// git HEAD instead.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// starknet.js is installed in signer/, not next to this script. import() takes a URL, not a path
// (a bare Windows path is read as a scheme).
const { RpcProvider, hash } = await import(pathToFileURL(createRequire(resolve(REPO, "signer/package.json")).resolve("starknet")).href);

const TARGET = resolve(REPO, "contracts/target/dev");
const RPC = process.env.PQ_RPC || "https://api.zan.top/public/starknet-sepolia/rpc/v0_10";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const RELEASE = opt("--release") || "testnet-v1";
const MANIFEST = resolve(opt("--manifest") || resolve(REPO, `release/${RELEASE}.json`));

// testnet-v1: what the release contains. Compact and record exceed Sepolia's per-block L2 gas cap
// when declared (bench/pf04), so they are listed for their artifacts only.
const V1_CLASSES = {
  HybridShakeVerifierPfSmall: { role: "verifier", declarable: true },
  HybridShakeAccount: { role: "verifier", declarable: true },
  HybridPoseidonAccount: { role: "verifier", declarable: true },
  HybridMigratableAccount: { role: "account", declarable: true },
  VerifierSwitchGuard: { role: "guard", declarable: true },
  HybridShakeVerifierPfCompact: { role: "verifier", declarable: false },
  HybridShakeVerifierPfRecord: { role: "verifier", declarable: false },
};
// Declare transactions on record (bench/pf04/sepolia.json). The others were declared before
// receipts were kept; --chain confirms they are declared.
const V1_DECLARE_TX = {
  HybridShakeVerifierPfSmall: "0x18feecd71b354a738babe560822d471232d6ec6ff5b5097877bc458b3c0cd62",
  VerifierSwitchGuard: "0x687a8500c3732f619db3a0f8db15ae271a8391282cb52f91b0f3cab69169e23",
};
const V1_TOOLCHAIN = {
  scarb: "2.18.0", cairo: "2.18.0", sierra: "1.8.0", snforge: "0.59.0",
  universal_sierra_compiler: "2.10.3", starknet_js: "10.8.0", noble_post_quantum: "0.6.1",
};

const RELEASES = {
  "testnet-v1": {
    classes: V1_CLASSES,
    declareTx: V1_DECLARE_TX,
    toolchain: V1_TOOLCHAIN,
    // Patch-file key prefix -> vendored lane directory holding SHA256SUMS.
    patches: { "": "vendor/provably-fast/falcon-512" },
    note: "Experimental, unaudited, testnet only. Class hashes are Sepolia declarations; compact and record cannot be declared there.",
    source: { cairo_pq_verifiers: "bece5c07eeea5784e570c01108ec000d2d04ae40" },
    verifiers: {
      "shake-pf-small-v1": "HybridShakeVerifierPfSmall",
      "shake-baseline": "HybridShakeAccount",
      poseidon: "HybridPoseidonAccount",
    },
    // The unpatched OpenZeppelin verifier stays the default until a review covers the small
    // patch; PQ_VERIFIER=shake-pf-small-v1 selects the optimized one.
    default_verifier: "shake-baseline",
    guard: "0x5093253fe6ee74bce57ae826a72bc94ddf02b6fbe20db5512e744a9a304945e",
    legacy: true,
  },
  // PF-13: the scheme-switch account and ML-DSA-44, declared 2026-11-26 (bench/pf13/sepolia.json);
  // PF-14: the Falcon-1024 verifier, declared the same day.
  // Sepolia declared only Sierra 1.10.0 that day, so this release is built with scarb 2.22.0.
  "testnet-v2": {
    classes: {
      HybridMigratableAccountV2: { role: "account", declarable: true },
      HybridMlDsa44Verifier: { role: "verifier", declarable: true },
      MlDsa44KeySetup: { role: "setup", declarable: true },
      HybridShakeVerifierFalcon1024: { role: "verifier", declarable: true },
    },
    declareTx: {
      HybridMigratableAccountV2: "0x531e2875a033559659bcd9e82030c2a903aea90c7aa87529af97d2c5b2e43e3",
      HybridMlDsa44Verifier: "0x55b2e1cf3bb6962e1778f77c6fce731d77953a12f6bfa59ecdf44a24718514b",
      MlDsa44KeySetup: "0x65cbd374c750205134da3561e820eb62e71996c7fb0633b42d2b49dbe12b990",
      // PF-14 A9 (.keys/pf04-sepolia-state.json; bench/pf14/README.md).
      HybridShakeVerifierFalcon1024: "0x62cffff0c2ef735b3537812a4de33dc7f183322202ca726b3ce735bef4ccc62",
    },
    toolchain: {
      scarb: "2.22.0", cairo: "2.22.0", sierra: "1.10.0", snforge: "0.64.1",
      universal_sierra_compiler: "2.11.0-rc.1", starknet_js: "10.8.0", noble_post_quantum: "0.6.1",
    },
    patches: { "ml-dsa-44/": "vendor/provably-fast/ml-dsa-44", "falcon-1024/": "vendor/provably-fast/falcon-1024" },
    note: "Experimental, unaudited, testnet only. Class hashes are Sepolia declarations. Falcon-512 verifiers stay in testnet-v1; a V2 account can use them.",
    // The lanes' baseline bundles (PROVENANCE.md in each vendor directory); the parent of both is
    // the cairo-pq-verifiers commit testnet-v1 pins.
    source: {
      provably_fast_ml_dsa_44_bundle: "78c83599f57ecb28847ba3ebc4528598318129b8",
      provably_fast_falcon_1024_bundle: "bf7fd8785a189164d638e7f7c11d261c9e864d56",
    },
    // Each verifier names its scheme and the setup class set_pq_key / migrate library-calls once.
    verifiers: {
      "ml-dsa-44": { class: "HybridMlDsa44Verifier", scheme: "ml-dsa-44", setup: "MlDsa44KeySetup" },
      "falcon-1024": { class: "HybridShakeVerifierFalcon1024", scheme: "falcon-1024" },
    },
    default_verifier: "ml-dsa-44",
    // Superseded builds: kept on record as declared (accounts may run them), never rebuilt. --write
    // copies their earlier entry, --check requires the entry and this class hash.
    deprecated: {
      HybridMigratableAccountV2: {
        class_hash: "0x7c7c9de03f30291427331176d5e64922c6f457c0ebf86ce09555f485091b154",
        reason: "superseded by testnet-v2.1 (upgrade guard); accounts on this build should upgrade",
      },
    },
  },
  // testnet-v2.1: V2 and the dormant account with the upgrade guard (upgrade installs only classes
  // that carry upgrade_guard_version), declared 2026-12-11 (release/testnet-v2.1-evidence.json). The
  // verifiers and the setup are the testnet-v2 declarations, unchanged.
  "testnet-v2.1": {
    classes: {
      HybridMigratableAccountV2: { role: "account", declarable: true },
      HybridDormantAccount: { role: "account", declarable: true },
      HybridMlDsa44Verifier: { role: "verifier", declarable: true },
      MlDsa44KeySetup: { role: "setup", declarable: true },
      HybridShakeVerifierFalcon1024: { role: "verifier", declarable: true },
    },
    // V2 and the dormant account here; the verifiers and the setup are filled below from testnet-v2.
    declareTx: {
      HybridMigratableAccountV2: "0x436df73c23e37bd02045245b5e7c01163e898536d983dbf19a733b3a5b15cdd",
      HybridDormantAccount: "0x2aa73b37b3a7912ca6b98d854e19f48222f5177e288c5fe6e00086ccb1ffffc",
    },
    toolchain: {
      scarb: "2.22.0", cairo: "2.22.0", sierra: "1.10.0", snforge: "0.64.1",
      universal_sierra_compiler: "2.11.0-rc.1", starknet_js: "10.8.0", noble_post_quantum: "0.6.1",
    },
    patches: { "ml-dsa-44/": "vendor/provably-fast/ml-dsa-44", "falcon-1024/": "vendor/provably-fast/falcon-1024" },
    note: "Experimental, unaudited, testnet only. Supersedes the testnet-v2 build of HybridMigratableAccountV2. Class hashes are Sepolia declarations.",
    source: {
      provably_fast_ml_dsa_44_bundle: "78c83599f57ecb28847ba3ebc4528598318129b8",
      provably_fast_falcon_1024_bundle: "bf7fd8785a189164d638e7f7c11d261c9e864d56",
    },
    verifiers: {
      "ml-dsa-44": { class: "HybridMlDsa44Verifier", scheme: "ml-dsa-44", setup: "MlDsa44KeySetup" },
      "falcon-1024": { class: "HybridShakeVerifierFalcon1024", scheme: "falcon-1024" },
    },
    default_verifier: "ml-dsa-44",
  },
  // testnet-v1.1: the testnet-v1 classes built from the same source with scarb 2.22.0 (Sierra 1.10.0),
  // the build contracts/docs/audit-prep.md names as the review candidate. testnet-v1 stays as
  // declared (scarb 2.18.0). Compact and record still exceed a block's L2 gas when declared.
  // Declared 2026-12-12 by signer/declare_release.mjs (release/testnet-v1.1-evidence.json).
  "testnet-v1.1": {
    classes: V1_CLASSES,
    declareTx: {
      HybridShakeVerifierPfSmall: "0x4f5b222601332f7b6cbd5e087d9839ce403f16bfa3815d7a65ec472c7e747b8",
      HybridShakeAccount: "0x1c5dbfd6eb054d959e4a94161d3dc8e8c09e0843e8da0f3e29f5cd378edd502",
      HybridPoseidonAccount: "0x22505f48f8fd14fe290b9bce8ee424d95870d36c2a7c0df32a5551d699011f9",
      HybridMigratableAccount: "0x6bf0ff8b7c5a77acba905e6901c756f7964633623bbddccce502e7eaf349006",
      VerifierSwitchGuard: "0x700036aec790e285579ff628b0aedd6106af0041abb2073f869b2bacae3b3b3",
    },
    // Deployed by signer/pf06_sepolia.mjs guard (PQ_RELEASE=testnet-v1.1), 2026-12-12.
    guard: "0x62d63d5c80ebebf8945130b026ec7cc185cca18e5655231ba92fa53c9519bce",
    toolchain: {
      scarb: "2.22.0", cairo: "2.22.0", sierra: "1.10.0", snforge: "0.64.1",
      universal_sierra_compiler: "2.11.0-rc.1", starknet_js: "10.8.0", noble_post_quantum: "0.6.1",
    },
    patches: { "": "vendor/provably-fast/falcon-512" },
    note: "Experimental, unaudited, testnet only. The testnet-v1 classes built with scarb 2.22.0 (Sierra 1.10.0): the candidate build for an independent review. Class hashes are Sepolia declarations; compact and record cannot be declared there.",
    source: { cairo_pq_verifiers: "bece5c07eeea5784e570c01108ec000d2d04ae40" },
    verifiers: {
      "shake-pf-small-v1": "HybridShakeVerifierPfSmall",
      "shake-baseline": "HybridShakeAccount",
      poseidon: "HybridPoseidonAccount",
    },
    default_verifier: "shake-baseline",
  },
};
// The classes testnet-v2.1 shares with testnet-v2 keep their declare transactions.
for (const [name, tx] of Object.entries(RELEASES["testnet-v2"].declareTx)) {
  const same = RELEASES["testnet-v2.1"].classes[name] && name !== "HybridMigratableAccountV2";
  if (same) RELEASES["testnet-v2.1"].declareTx[name] = tx;
}
const REL = RELEASES[RELEASE];
if (!REL) { console.error(`unknown release ${RELEASE}; known: ${Object.keys(RELEASES).join(", ")}`); process.exit(2); }
const CLASSES = REL.classes;
// A verifier entry is a class name (testnet-v1) or { class, scheme, setup } (testnet-v2).
const verifierEntry = (v) => (typeof v === "string" ? { class: v } : v);

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const artifact = (name, kind) => resolve(TARGET, `pq_hybrid_${name}.${kind}.json`);
const same = (a, b) => a != null && b != null && BigInt(a) === BigInt(b);

// Starknet 0.14.1 and later hash compiled classes with Blake2s; that is the hash a declare now signs.
function built(name) {
  const sierraPath = artifact(name, "contract_class");
  const casmPath = artifact(name, "compiled_contract_class");
  return {
    class_hash: hash.computeContractClassHash(JSON.parse(readFileSync(sierraPath, "utf8"))),
    compiled_class_hash: hash.computeCompiledClassHashBlake(JSON.parse(readFileSync(casmPath, "utf8"))),
    sierra_sha256: sha256(sierraPath),
    casm_sha256: sha256(casmPath),
  };
}

function patchSums() {
  const sums = {};
  for (const [prefix, rel] of Object.entries(REL.patches)) {
    const dir = resolve(REPO, rel);
    for (const line of readFileSync(resolve(dir, "SHA256SUMS"), "utf8").trim().split("\n")) {
      const [digest, file] = line.trim().split(/\s+/);
      if (sha256(resolve(dir, file)) !== digest) throw new Error(`${rel}/${file} does not match SHA256SUMS`);
      sums[prefix + file] = digest;
    }
  }
  return sums;
}

function write() {
  let old = {};
  try { old = JSON.parse(readFileSync(MANIFEST, "utf8")); } catch {}
  const commit = flag("--commit") || !old.source?.commit
    ? execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim()
    : old.source.commit;
  const classes = {};
  const deprecated = {};
  for (const [name, d] of Object.entries(REL.deprecated ?? {})) {
    if (!old.classes?.[name]) throw new Error(`${name} is deprecated but ${MANIFEST} has no earlier entry to keep`);
    deprecated[name] = d.reason;
  }
  for (const [name, meta] of Object.entries(CLASSES)) {
    if (deprecated[name]) { classes[name] = old.classes[name]; continue; }
    classes[name] = {
      role: meta.role,
      ...built(name),
      declarable: meta.declarable,
      declare_tx: old.classes?.[name]?.declare_tx ?? REL.declareTx[name] ?? null,
    };
  }
  const manifest = {
    release: RELEASE,
    network: "SN_SEPOLIA",
    experimental: true,
    note: REL.note,
    source: { commit, ...REL.source, provably_fast_patches: patchSums() },
    toolchain: REL.toolchain,
    classes,
    verifiers: REL.verifiers,
    default_verifier: REL.default_verifier,
    ...(REL.guard && { guard_instance: old.guard_instance ?? REL.guard }),
    ...(REL.legacy && { legacy_account_classes: old.legacy_account_classes ?? {} }),
    ...(Object.keys(deprecated).length && { deprecated }),
  };
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`wrote ${MANIFEST} (${Object.keys(classes).length} classes, source ${commit.slice(0, 7)})`);
}

function check() {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const bad = [];
  const line = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) bad.push(what); };
  // A deprecated class stays on record (it is declared and accounts may run it) but is no longer
  // built from this commit: the manifest must keep its entry with the recorded class hash.
  for (const name of Object.keys(CLASSES)) {
    const dep = REL.deprecated?.[name];
    if (dep) {
      const kept = !!m.deprecated?.[name] && same(m.classes?.[name]?.class_hash, dep.class_hash);
      line(kept, `${name} deprecated, record kept ${dep.class_hash}${kept ? "" : ` (manifest has ${m.classes?.[name]?.class_hash ?? "no entry"}, deprecated ${m.deprecated?.[name] ? "set" : "missing"})`}`);
      continue;
    }
    const want = m.classes?.[name];
    if (!want) { line(false, `${name}: missing from the manifest`); continue; }
    const got = built(name);
    for (const field of ["class_hash", "compiled_class_hash"]) {
      line(same(want[field], got[field]), `${name} ${field} ${want[field] ?? "(missing)"}${same(want[field], got[field]) ? "" : ` != built ${got[field]}`}`);
    }
    for (const field of ["sierra_sha256", "casm_sha256"]) {
      line(want[field] === got[field], `${name} ${field} ${want[field] ?? "(missing)"}${want[field] === got[field] ? "" : ` != built ${got[field]}`}`);
    }
  }
  const sums = patchSums();
  const pinned = m.source?.provably_fast_patches ?? {};
  for (const file of new Set([...Object.keys(sums), ...Object.keys(pinned)])) {
    line(sums[file] === pinned[file], `patch ${file} ${pinned[file] ?? "(missing)"}${sums[file] === pinned[file] ? "" : ` != SHA256SUMS ${sums[file] ?? "(absent)"}`}`);
  }
  for (const [id, v] of Object.entries(m.verifiers ?? {})) {
    const e = verifierEntry(v);
    line(!!m.classes?.[e.class], `verifier ${id} -> ${e.class}`);
    if (e.setup) line(m.classes?.[e.setup]?.role === "setup", `verifier ${id} setup -> ${e.setup}`);
  }
  line(!!m.verifiers?.[m.default_verifier], `default verifier ${m.default_verifier}`);
  if (bad.length) { console.error(`\n${bad.length} mismatch(es) against ${MANIFEST}`); process.exit(1); }
  console.log(`\nmanifest matches the built artifacts and the pinned patches`);
}

// Public RPC endpoints rate-limit bursts; a transient failure must not read as a missing class.
async function retry(fn, tries = 6) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const msg = String(e?.message || e);
      if (i + 1 >= tries || !/429|rate|limit|too many|fetch failed|ECONNRESET|timeout|503|502/i.test(msg)) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
}

async function chain() {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const provider = new RpcProvider({ nodeUrl: RPC });
  let bad = 0;
  for (const [name, c] of Object.entries(m.classes)) {
    if (!c.declarable) { console.log(`--   ${name}: not declarable (expected)`); continue; }
    try {
      await retry(() => provider.getClassByHash(c.class_hash));
      let tx = "";
      if (c.declare_tx) {
        const t = await retry(() => provider.getTransactionByHash(c.declare_tx));
        if (!same(t.class_hash, c.class_hash)) throw new Error(`declare_tx ${c.declare_tx} declared ${t.class_hash}`);
        if (!same(t.compiled_class_hash, c.compiled_class_hash)) throw new Error(`declare_tx ${c.declare_tx} signed compiled class ${t.compiled_class_hash}`);
        tx = `, declared by ${c.declare_tx.slice(0, 10)}…`;
      }
      console.log(`ok   ${name} ${c.class_hash} is declared${tx}`);
    } catch (e) {
      bad++;
      console.log(`FAIL ${name} ${c.class_hash}: ${e.message.split("\n")[0]}`);
    }
  }
  // Earlier HybridMigratableAccount builds that deployed accounts still run (not rebuildable from
  // this commit): each must be declared, and each listed account must still run it.
  if (REL.legacy && !m.legacy_account_classes) { bad++; console.log("FAIL legacy_account_classes: missing from the manifest"); }
  for (const [h, c] of Object.entries(m.legacy_account_classes ?? {})) {
    try {
      await retry(() => provider.getClassByHash(h));
      for (const a of c.accounts) {
        const runs = await retry(() => provider.getClassHashAt(a));
        if (!same(runs, h)) throw new Error(`${a} now runs ${runs}`);
      }
      console.log(`ok   legacy ${h} is declared; ${c.accounts.length} listed account(s) run it`);
    } catch (e) {
      bad++;
      console.log(`FAIL legacy ${h}: ${e.message.split("\n")[0]}`);
    }
  }
  if (REL.guard) {
    const guardClass = await retry(() => provider.getClassHashAt(m.guard_instance)).catch((e) => e.message);
    const ok = same(guardClass, m.classes.VerifierSwitchGuard.class_hash);
    if (!ok) bad++;
    console.log(`${ok ? "ok  " : "FAIL"} guard instance ${m.guard_instance} runs ${guardClass}`);
  }
  if (bad) process.exit(1);
}

if (flag("--write")) write();
else if (flag("--chain")) await chain();
else if (flag("--check")) check();
else { console.error("usage: release_manifest.mjs --check | --chain | --write [--commit] [--release NAME] [--manifest PATH]"); process.exit(2); }
