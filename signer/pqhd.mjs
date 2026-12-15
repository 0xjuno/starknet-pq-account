// pqhd derivation (draft v0.1.0): post-quantum key seeds from a BIP-39 mnemonic.
// Spec: https://github.com/pqdh/pqhd/blob/main/spec/README.md
//
// Copied from the Tezos kit (pq-tezos, src/pqhd.js, pqhd draft v0.1.0, 2026-11-21) for the
// Starknet signer. Only change: the four subpath imports drop the ".js" suffix, because the
// versions pinned in signer/package.json (@scure/bip39 1.6.0, @noble/hashes 1.6.1) export the
// suffix-less subpaths only. Derivation logic is byte-for-byte the same.
//
//   seed     = BIP39(mnemonic, passphrase)                       (64 bytes)
//   k        = BIP32-secp256k1(seed).derive(m/83696968'/505153'/coin'/scheme'/account'/index').privateKey
//   entropy  = HMAC-SHA512(key = "bip-entropy-from-k", msg = k)  (BIP-85, 64 bytes)
//   output   = SHAKE256(entropy)[0 .. L]                         (BIP-85-DRNG-SHAKE256)
//
// For ML-DSA (registry scheme 200/201/202) L = 32 and output is xi, the input of
// ML-DSA.KeyGen_internal (FIPS 204).

import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HDKey } from '@scure/bip32';
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha2';
import { shake256 } from '@noble/hashes/sha3';

export const PQHD_PURPOSE = 83696968; // BIP-85
export const PQHD_APPLICATION = 505153; // ASCII "PQS"
export const SLIP44_TEZOS = 1729;
export const SCHEME_ML_DSA_44 = 200;
export const ML_DSA_44_OUTPUT_BYTES = 32;
export const PQHD_SPEC_VERSION = '0.1.0';

const BIP85_KEY = new TextEncoder().encode('bip-entropy-from-k');
const MAX_INDEX = 2 ** 31;

export class PqhdError extends Error {}

/** NFKD-normalise, trim and collapse whitespace, as the pqhd spec requires. */
export function canonicalMnemonic(mnemonic) {
  if (typeof mnemonic !== 'string') throw new PqhdError('mnemonic must be a string');
  return mnemonic.normalize('NFKD').trim().split(/\s+/u).join(' ');
}

function checkLevel(name, v) {
  if (!Number.isInteger(v) || v < 0 || v >= MAX_INDEX) {
    throw new PqhdError(`${name} must be an integer in [0, 2^31)`);
  }
}

/** Full hardened derivation path string for a (coin_type, scheme, account, index). */
export function pqhdPath({ coinType, scheme, account = 0, index = 0 }) {
  for (const [n, v] of Object.entries({ coinType, scheme, account, index })) checkLevel(n, v);
  return `m/${PQHD_PURPOSE}'/${PQHD_APPLICATION}'/${coinType}'/${scheme}'/${account}'/${index}'`;
}

/**
 * Validate a mnemonic for pqhd use.
 * The spec requires exactly 24 English words with a valid checksum. With `strict: false`
 * any valid BIP-39 length is accepted; that mode is NOT pqhd-conforming and exists only so
 * users of 12-word Tezos wallets can experiment.
 */
export function validatePqhdMnemonic(mnemonic, { strict = true } = {}) {
  const words = canonicalMnemonic(mnemonic);
  if (!validateMnemonic(words, wordlist)) throw new PqhdError('invalid BIP-39 mnemonic (English wordlist, checksum)');
  const n = words.split(' ').length;
  if (strict && n !== 24) throw new PqhdError(`pqhd requires a 24-word mnemonic (got ${n}); pass strict:false to override`);
  return words;
}

/**
 * Derive pqhd entropy and DRNG output for one (coin_type, scheme, account, index).
 * Returns { path, seed, k, entropy, output }. Every returned buffer is secret.
 */
export function derivePqhd({
  mnemonic,
  passphrase = '',
  coinType,
  scheme,
  account = 0,
  index = 0,
  outputBytes,
  strict = true,
}) {
  if (!Number.isInteger(outputBytes) || outputBytes <= 0) throw new PqhdError('outputBytes required');
  const words = validatePqhdMnemonic(mnemonic, { strict });
  const path = pqhdPath({ coinType, scheme, account, index });
  // @scure/bip39 applies NFKD to the passphrase and uses salt "mnemonic" || passphrase (BIP-39).
  const seed = mnemonicToSeedSync(words, passphrase);
  const root = HDKey.fromMasterSeed(seed);
  // @scure/bip32 throws on an invalid child key instead of skipping the index, as pqhd requires.
  const node = root.derive(path);
  const k = node.privateKey;
  if (!k || k.length !== 32) throw new PqhdError('BIP-32 derivation produced no private key');
  const entropy = hmac(sha512, BIP85_KEY, k);
  const output = shake256(entropy, { dkLen: outputBytes });
  // Best-effort wipe of intermediates we no longer need (JS cannot guarantee erasure).
  root.wipePrivateData();
  node.wipePrivateData();
  return { path, seed, k: Uint8Array.from(k), entropy, output };
}

/** ML-DSA-44 seed (xi, 32 bytes) for Tezos tz5 accounts: coin 1729, scheme 200. */
export function deriveTz5Seed({ mnemonic, passphrase = '', account = 0, index = 0, strict = true }) {
  return derivePqhd({
    mnemonic,
    passphrase,
    coinType: SLIP44_TEZOS,
    scheme: SCHEME_ML_DSA_44,
    account,
    index,
    outputBytes: ML_DSA_44_OUTPUT_BYTES,
    strict,
  });
}
