// pqhd_falcon.mjs: a Starknet Falcon-512 account key from a BIP-39 mnemonic on the pqhd path.
// Reference implementation (non-normative) for contracts/docs/snip-pq-key-derivation.md.
// DRAFT, NOT SUBMITTED. TESTNET / DEMO ONLY.
//
//   output48 = pqhd(mnemonic, passphrase, coin 9004, scheme SCHEME_FALCON_512, account, index, L = 48)
//              (pqhd.mjs: BIP-39 seed, BIP-32 secp256k1 hardened path under BIP-85,
//               HMAC-SHA512("bip-entropy-from-k"), SHAKE256 to 48 bytes)
//   (pk, sk) = falcon512.keygen(output48)      @noble/post-quantum 0.6.1, the keygen profile v0.1 uses
//   felts    = publicKeyFelts(pk, NTT)         falcon_adapter.mjs, the 29-felt on-chain layout
//
// Relation to profile v0.1 (pq_keys.mjs): the Falcon seed comes from a different KDF (pqhd path
// instead of HKDF-SHA512 with salt "starknet-pq-backup-v0.1"), so the same words give a different
// Falcon key. The classical STARK-curve key is not touched: use pq_keys.mjs (profiles pq, argentx,
// braavos) for it exactly as before.
//
// CLI (prints the path, SHA-256 of the 897-byte public key and the felt count; the secret key only
// with --secret). The words are read from standard input, line 1, and an optional passphrase from
// line 2, so they do not land in shell history or the process list:
//   node pqhd_falcon.mjs [--account 0] [--index 0] [--secret] < phrase.txt
// --mnemonic and --passphrase still work for the public test phrase, with a warning on stderr.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { derivePqhd, pqhdPath, PqhdError, PQHD_SPEC_VERSION } from "./pqhd.mjs";
import { makeNtt, publicKeyFelts } from "./falcon_adapter.mjs";

export const PROFILE = "starknet-pqhd-falcon-512-draft";
export const SLIP44_STARKNET = 9004; // SLIP-44 coin type of Starknet
// pqhd registry index 400 = FN-DSA-512 (family block 4, FN-DSA). As of 2026-11-22 the registry marks
// it "reserved": "Reserved pending a final FIPS 206; output_bytes and inputs are not yet defined."
// This draft uses the reserved index with L = 48 (the seed length of falcon512.keygen) and must be
// re-checked against the registry entry once FIPS 206 is final. See contracts/docs/snip-pq-key-derivation.md.
export const SCHEME_FALCON_512 = 400;
export const FALCON_512_SEED_BYTES = 48; // falcon512.keygen(seed) takes exactly 48 bytes
export const FALCON_512_PUBLIC_KEY_BYTES = 897;
export const FALCON_512_PUBLIC_KEY_FELTS = 29;
export { PQHD_SPEC_VERSION };

const roots = JSON.parse(readFileSync(new URL("./falcon_ntt_roots.json", import.meta.url), "utf8"));
const ntt = makeNtt(roots);

/** Full hardened path of the Falcon-512 key for (account, index). */
export function falconPath({ account = 0, index = 0 } = {}) {
  return pqhdPath({ coinType: SLIP44_STARKNET, scheme: SCHEME_FALCON_512, account, index });
}

/** pqhd output (48 bytes) that seeds Falcon-512 key generation. Every returned buffer is secret. */
export function deriveFalconSeed({ mnemonic, passphrase = "", account = 0, index = 0 }) {
  return derivePqhd({
    mnemonic,
    passphrase,
    coinType: SLIP44_STARKNET,
    scheme: SCHEME_FALCON_512,
    account,
    index,
    outputBytes: FALCON_512_SEED_BYTES,
  });
}

/**
 * Falcon-512 key pair and its on-chain public key felts for (mnemonic, passphrase, account, index).
 * Returns { path, publicKey (897 bytes), secretKey (1281 bytes), felts (29 bigint) }.
 */
export function deriveFalconKeys(opts) {
  const d = deriveFalconSeed(opts);
  try {
    const { publicKey, secretKey } = falcon512.keygen(d.output);
    return { path: d.path, publicKey, secretKey, felts: publicKeyFelts(publicKey, ntt) };
  } finally {
    // Best-effort wipe of the derivation intermediates, also when keygen throws. JS cannot
    // guarantee erasure: @noble/post-quantum keygen keeps its SHAKE256 state, bigint and float
    // copies until garbage collection (see the SNIP, "Security Considerations").
    for (const b of [d.seed, d.k, d.entropy, d.output]) b.fill(0);
  }
}

/** Hex SHA-256 of the 897-byte public key, the identifier used in the test vectors. */
export function publicKeySha256(publicKey) {
  return bytesToHex(sha256(publicKey));
}

function readStdinLines() {
  if (process.stdin.isTTY) process.stderr.write("mnemonic (24 words), then an optional passphrase line, then end of input:\n");
  return readFileSync(0, "utf8").split(/\r?\n/);
}

function main() {
  const { values } = parseArgs({
    options: {
      mnemonic: { type: "string" },
      passphrase: { type: "string" },
      account: { type: "string", default: "0" },
      index: { type: "string", default: "0" },
      secret: { type: "boolean", default: false },
    },
  });
  let mnemonic = values.mnemonic;
  let passphrase = values.passphrase ?? "";
  if (mnemonic !== undefined || values.passphrase !== undefined) {
    console.error(
      "warning: --mnemonic and --passphrase put secrets in shell history and the process list; " +
        "use them only with the public test phrase and pipe real words on standard input",
    );
  }
  if (mnemonic === undefined) {
    const lines = readStdinLines();
    mnemonic = lines[0] ?? "";
    if (values.passphrase === undefined) passphrase = lines[1] ?? "";
  }
  if (!mnemonic.trim()) {
    console.error("usage: node pqhd_falcon.mjs [--account 0] [--index 0] [--secret] < phrase.txt  (line 1 words, line 2 optional passphrase)");
    process.exit(2);
  }
  let keys;
  try {
    keys = deriveFalconKeys({
      mnemonic,
      passphrase,
      account: Number(values.account),
      index: Number(values.index),
    });
  } catch (e) {
    if (e instanceof PqhdError) {
      console.error(`error: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
  console.log(`profile            ${PROFILE} (pqhd ${PQHD_SPEC_VERSION})`);
  console.log(`path               ${keys.path}`);
  console.log(`public key sha256  ${publicKeySha256(keys.publicKey)}`);
  console.log(`public key felts   ${keys.felts.length}`);
  if (values.secret) {
    console.error("warning: --secret prints the Falcon secret key in plain text; terminal scrollback and logs keep it");
    console.log(`public key         ${bytesToHex(keys.publicKey)}`);
    console.log(`secret key         ${bytesToHex(keys.secretKey)}`);
  }
  keys.secretKey.fill(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
