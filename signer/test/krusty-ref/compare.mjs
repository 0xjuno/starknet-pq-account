// compare.mjs: reproduce the Krusty KMS Falcon-512 account key derivation (scheme 2) and compare
// with Krusty's own output. The seed steps and the felt encoding are written here independently;
// key generation uses c-fn-dsa, the C version of the same author's Rust crate that Krusty uses.
//
// Krusty KMS (github.com/starknet-innovation/krusty-kms, crates/kms/src/pq_account.rs,
// pq_account/falcon/signer.rs, zeroizing_hmac.rs in v4.1.0; keygen.rs on main) derives, for account i:
//   S     = BIP-39 seed of (mnemonic, passphrase)
//   K     = SLIP-0021 node m/"Starknet post-quantum account"/"<Falcon label>"/u32be(i) of S, key half
//   seed  = HMAC-SHA512(K, "Falcon-512 keygen")[0..32]
//   rng   = SHAKE256("Falcon-512 keygen randomness" || seed)
//   (sk, vk) = fn-dsa-kgen 0.4.0 keygen(logn 9, rng), which draws its 32-byte seed from rng first
//   felts = pack(NTT(h)), 29 felts
//
// Here: the BIP-39 / SLIP-0021 / HMAC / SHAKE256 steps are written below with @scure/bip39 and
// @noble/hashes; the key generation is Thomas Pornin's C implementation c-fn-dsa
// (fndsa_keygen_seeded, built by build.sh); the felts come from this repository's
// falcon_adapter.mjs. Only the comparison target is Krusty KMS (its published wasm package).
//
//   node test/krusty-ref/compare.mjs --seeds > seeds.txt        (fn-dsa keygen seeds, one per line)
//   ./keygen_seeded < seeds.txt > c_out.txt                     (verifying keys from c-fn-dsa)
//   node test/krusty-ref/compare.mjs c_out.txt <dir of @starknetfoundation/krusty-kms-wasm 4.1.0>
//        [--write]   writes test/vectors/krusty-falcon-512.json with the matching cases only
// Public BIP-39 test phrases only.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { makeNtt, publicKeyFelts } from "../../falcon_adapter.mjs";
import { CASES, krustyFalconSeeds, slip21SelfTest, ROOT_LABEL, FALCON_LABEL } from "./krusty_derive.mjs";

slip21SelfTest();
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { seeds: { type: "boolean", default: false }, write: { type: "boolean", default: false } },
});
const derived = CASES.map((c) => ({ ...c, ...krustyFalconSeeds(c) }));
if (values.seeds) {
  for (const d of derived) console.log(bytesToHex(d.fndsaSeed));
  process.exit(0);
}

const [cOut, pkgDir] = positionals;
const lines = readFileSync(cOut, "utf8").split(/\r?\n/).filter(Boolean);
if (lines.length !== CASES.length) throw new Error(`expected ${CASES.length} lines, got ${lines.length}`);
const k = await import(pathToFileURL(`${pkgDir}/krusty_kms_wasm.js`).href);
await k.default({ module_or_path: readFileSync(`${pkgDir}/krusty_kms_wasm_bg.wasm`) });
const roots = JSON.parse(readFileSync(new URL("../../falcon_ntt_roots.json", import.meta.url), "utf8"));
const ntt = makeNtt(roots);

let ok = 0;
const matched = [];
derived.forEach((d, i) => {
  const vk = hexToBytes(lines[i]);
  const ours = publicKeyFelts(vk, ntt).map((f) => "0x" + f.toString(16));
  const theirs = k.pqPublicKey(d.mnemonic, 2, d.account, d.passphrase === "" ? null : d.passphrase).map((f) => "0x" + BigInt(f).toString(16));
  const same = ours.length === theirs.length && ours.every((f, j) => f === theirs[j]);
  if (same) {
    ok++;
    matched.push({
      mnemonic: d.mnemonic,
      passphrase: d.passphrase,
      account: d.account,
      keygen_seed: bytesToHex(d.keygenSeed),
      fn_dsa_seed: bytesToHex(d.fndsaSeed),
      falcon_public_key_sha256: bytesToHex(sha256(vk)),
      public_key_felts: ours,
    });
  }
  console.log(`${same ? "ok  " : "FAIL"} words ${d.mnemonic.split(" ").length} passphrase ${JSON.stringify(d.passphrase)} account ${d.account}  felts ${ours.length}/${theirs.length}`);
});
console.log(`${ok}/${CASES.length} match Krusty KMS wasm ${JSON.parse(readFileSync(`${pkgDir}/package.json`, "utf8")).version}`);
if (values.write && ok > 0) {
  const out = {
    profile: "Krusty KMS post-quantum account key, scheme 2 (Falcon-512)",
    status: "reproduction vectors, not a standard",
    source: "github.com/starknet-innovation/krusty-kms crates/kms/src/pq_account.rs (v4.1.0)",
    derivation: [
      "S = BIP39(mnemonic, passphrase)",
      `K = SLIP-0021 m/"${ROOT_LABEL}"/"${FALCON_LABEL}"/u32be(account) of S`,
      'keygen_seed = HMAC-SHA512(K, "Falcon-512 keygen")[0..32]',
      'fn_dsa_seed = SHAKE256("Falcon-512 keygen randomness" || keygen_seed)[0..32]',
      "(sk, vk) = FN-DSA-512 keygen from fn_dsa_seed (fn-dsa-kgen 0.4.0; reproduced with c-fn-dsa 1b858880 fndsa_keygen_seeded)",
      "public_key_felts = pack(NTT(h)), 29 felts; falcon_public_key_sha256 = SHA-256 of h as a round-3 Falcon public key (0x09 || 512 x 14 bits, 897 bytes)",
    ],
    reproduced_with: "c-fn-dsa 1b858880dcac091b5e5f84f0e4d8617c35ba1392 + @scure/bip39 1.6.0 + @noble/hashes 1.6.1 + falcon_adapter.mjs",
    compared_with: "@starknetfoundation/krusty-kms-wasm 4.1.0 pqPublicKey(mnemonic, 2, account, passphrase)",
    cases: matched,
  };
  writeFileSync(new URL("../vectors/krusty-falcon-512.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
  console.log("wrote test/vectors/krusty-falcon-512.json");
}
process.exit(ok === CASES.length ? 0 : 1);
