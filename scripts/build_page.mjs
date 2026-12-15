// Builds the hosted pages from their templates:
//   docs/index.html      (browser demo)      from signer/browser-wallet.template.html
//   docs/challenge.html  (migrate-your-own)  from signer/challenge.template.html
//
//   node scripts/build_page.mjs           # write both pages
//   node scripts/build_page.mjs --check   # exit 1 if a page is not what this builds
//
// The pages get: the public page config (signer/browser-wallet.config.json), a label for each
// verifier pinned in release/testnet-v1.json and for the declared Falcon-1024 and ML-DSA-44 verifiers
// (their Sepolia receipts), the Falcon NTT roots (up to n = 1024 for the demo, n = 512 for the
// challenge), and verifierLabel from signer/page_verifier.mjs. The challenge page also gets the
// pinned migratable class and the Provably Fast small verifier class. Everything in them is public.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(REPO, path), "utf8");
const LABELS = {
  "shake-pf-small-v1": "Provably Fast small (shake-pf-small-v1)",
  "shake-baseline": "OpenZeppelin SHAKE-256 (shake-baseline)",
  poseidon: "Poseidon (poseidon)",
};

const release = JSON.parse(read("release/testnet-v1.json"));
const verifiers = {};
for (const [id, name] of Object.entries(release.verifiers)) {
  if (!LABELS[id]) throw new Error(`no page label for verifier "${id}"; add one to scripts/build_page.mjs`);
  verifiers[release.classes[name].class_hash] = LABELS[id];
}
// Verifier classes declared on Sepolia outside the release manifest, by the class hash in their
// Sepolia receipts (scarb 2.22.0 builds; a build with another toolchain hashes differently).
const DECLARED = [
  ["bench/pf14/sepolia.json", "HybridShakeVerifierFalcon1024", "Provably Fast Falcon-1024 record (falcon1024-pf-record)"],
  ["bench/pf13/sepolia.json", "HybridMlDsa44Verifier", "Provably Fast ML-DSA-44 record, cached (mldsa44-pf-record)"],
];
for (const [file, name, label] of DECLARED) verifiers[JSON.parse(read(file)).classes[name]] = label;
const config = { ...JSON.parse(read("signer/browser-wallet.config.json")), verifiers };
const labelFn = read("signer/page_verifier.mjs").replace(/^\/\/.*\n/gm, "").replace(/^export /m, "").trim();
const roots = read("signer/falcon_ntt_roots.json").trim();
// The challenge migrates to the verifier the public demo account runs (cheapest that fits a Sepolia block).
const challenge = {
  migratableClass: release.classes.HybridMigratableAccount.class_hash,
  verifierClass: release.classes[release.verifiers["shake-pf-small-v1"]].class_hash,
};

const fill = (text, marker, value) => {
  if (text.split(marker).length !== 2) throw new Error(`template must contain ${marker} exactly once`);
  return text.replace(marker, () => value);
};
const pages = [
  {
    out: "docs/index.html",
    build: () => {
      let page = read("signer/browser-wallet.template.html");
      page = fill(page, "__CONFIG__", JSON.stringify(config));
      // falcon.py's NTT roots up to n = 1024 (a superset of falcon_ntt_roots.json), for both schemes.
      page = fill(page, "__ROOTS__", read("signer/falcon1024_ntt_roots.json").trim());
      return fill(page, "__PAGE_VERIFIER__", labelFn);
    },
  },
  {
    out: "docs/challenge.html",
    build: () => {
      let page = read("signer/challenge.template.html");
      page = fill(page, "__CONFIG__", JSON.stringify(config));
      page = fill(page, "__CHALLENGE__", JSON.stringify(challenge));
      return fill(page, "__ROOTS__", roots);
    },
  },
];

let stale = false;
for (const { out, build } of pages) {
  const path = resolve(REPO, out), page = build();
  if (process.argv.includes("--check")) {
    let current = null;
    try { current = readFileSync(path, "utf8"); } catch {}
    if (current !== page) { console.error(`${out} is out of date: run node scripts/build_page.mjs`); stale = true; }
    else console.log(`${out} matches its template, config, manifest and roots`);
  } else {
    writeFileSync(path, page);
    console.log(`wrote ${path}`);
  }
}
if (stale) process.exit(1);
