// Regenerates test/vectors/pqhd-starknet-falcon.json from the public BIP-39 test phrase
// ("abandon" x 23 + "art", the phrase the pqhd registry vectors use). No real seed is involved.
// Run from signer/: node pqhd_falcon_vectors.mjs
import { writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import {
  deriveFalconSeed,
  deriveFalconKeys,
  publicKeySha256,
  PROFILE,
  PQHD_SPEC_VERSION,
  SLIP44_STARKNET,
  SCHEME_FALCON_512,
  FALCON_512_SEED_BYTES,
} from "./pqhd_falcon.mjs";
import { deriveAccountKeys, PROFILE as V01_PROFILE } from "./pq_keys.mjs";

const M24 = `${"abandon ".repeat(23)}art`;
const scopes = [
  { passphrase: "", account: 0, index: 0 },
  { passphrase: "", account: 0, index: 1 },
  { passphrase: "", account: 0, index: 2 },
  { passphrase: "", account: 1, index: 0 },
  { passphrase: "TREZOR", account: 0, index: 0 },
];

const cases = scopes.map((s) => {
  const d = deriveFalconSeed({ mnemonic: M24, ...s });
  const k = deriveFalconKeys({ mnemonic: M24, ...s });
  return {
    mnemonic: M24,
    passphrase: s.passphrase,
    coin_type: SLIP44_STARKNET,
    account: s.account,
    index: s.index,
    path: d.path,
    seed: bytesToHex(d.seed),
    bip85_entropy: bytesToHex(d.entropy),
    output: bytesToHex(d.output),
    inputs: { seed: bytesToHex(d.output) },
    public_key_sha256: publicKeySha256(k.publicKey),
    public_key_felts: k.felts.length,
    public_key_felts_hex: k.felts.map((f) => "0x" + f.toString(16)),
  };
});

const v01 = deriveAccountKeys(M24, 0, "pq");
const out = {
  profile: PROFILE,
  status: "draft, not submitted; testnet only",
  pqhd_version: PQHD_SPEC_VERSION,
  registry_as_of: "2026-11-22",
  coin_type: SLIP44_STARKNET,
  scheme: SCHEME_FALCON_512,
  scheme_status:
    "pqhd registry 0.1.0 lists index 400 (FN-DSA-512) as reserved with output_bytes and inputs undefined; " +
    "this draft reads 48 bytes and must be re-checked when the entry becomes active",
  output_bytes: FALCON_512_SEED_BYTES,
  keygen: "@noble/post-quantum 0.6.1 falcon512.keygen(seed48)",
  public_key_encoding: "Falcon-512 public key, 897 bytes (0x09 || 14-bit coefficients); felts = pack(NTT(h)) as in falcon_adapter.mjs",
  mnemonic_note: "public BIP-39 test phrase only",
  v0_1: {
    profile: V01_PROFILE,
    ecdsa_profile: "pq",
    account0_index0_public_key_sha256: bytesToHex(sha256(v01.falconPublicKey)),
    note: "profile v0.1 (HKDF-SHA512, salt starknet-pq-backup-v0.1) gives a different Falcon key from the same words",
  },
  cases,
};

const file = new URL("./test/vectors/pqhd-starknet-falcon.json", import.meta.url);
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
for (const c of cases) console.log(c.path, JSON.stringify(c.passphrase), c.public_key_sha256, c.public_key_felts);
console.log("v0.1 account 0:", out.v0_1.account0_index0_public_key_sha256);
console.log("wrote", file.pathname);
