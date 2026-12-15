// pqhd derivation (draft v0.1.0): post-quantum key seeds from a BIP-39 mnemonic.
// Spec: https://github.com/pqdh/pqhd/blob/main/spec/README.md
//
// Started from the Tezos kit (pq-tezos, src/pqhd.js, pqhd draft v0.1.0, 2026-11-21). Changes for
// the Starknet signer, none of which changes any derived byte:
//   - the four subpath imports drop the ".js" suffix (the versions pinned in signer/package.json,
//     @scure/bip39 1.6.0 and @noble/hashes 1.6.1, export the suffix-less subpaths only);
//   - the hardened path is walked one level at a time, so that a zero BIP-32 child key, which
//     @scure/bip32 silently replaces by the next index, makes derivation fail (pqhd Step 2), and so that
//     each intermediate node's private key and chain code are zeroed as soon as its child exists
//     (pqhd "Implementation hygiene");
//   - no non-conforming 12-word mode: only 24-word mnemonics are accepted.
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
const HARDENED = 2 ** 31;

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
 * Validate a mnemonic for pqhd use: exactly 24 English words with a valid checksum (pqhd Step 1).
 * There is deliberately no override: keys from a shorter phrase would not be recoverable by a
 * conforming wallet.
 */
export function validatePqhdMnemonic(mnemonic) {
  const words = canonicalMnemonic(mnemonic);
  if (!validateMnemonic(words, wordlist)) throw new PqhdError('invalid BIP-39 mnemonic (English wordlist, checksum)');
  const n = words.split(' ').length;
  if (n !== 24) throw new PqhdError(`pqhd requires a 24-word mnemonic (got ${n})`);
  return words;
}

/** Zero an HDKey's private key bytes and chain code (best effort; the bigint copy cannot be wiped). */
function wipeNode(node) {
  node.wipePrivateData();
  if (node.chainCode) node.chainCode.fill(0);
}

/**
 * Walk a hardened path level by level. Fails instead of skipping when @scure/bip32 replaces an
 * invalid child by the next index, and zeroes every node except the leaf once its child exists.
 */
function deriveHardened(root, levels) {
  let node = root;
  try {
    for (const level of levels) {
      const want = level + HARDENED;
      const child = node.deriveChild(want);
      if (child.index !== want) {
        wipeNode(child);
        throw new PqhdError(`BIP-32 child ${level}' is invalid; pqhd forbids skipping to the next index`);
      }
      wipeNode(node);
      node = child;
    }
    return node;
  } catch (e) {
    wipeNode(node);
    throw e;
  }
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
}) {
  if (!Number.isInteger(outputBytes) || outputBytes <= 0) throw new PqhdError('outputBytes required');
  const words = validatePqhdMnemonic(mnemonic);
  const path = pqhdPath({ coinType, scheme, account, index });
  // @scure/bip39 applies NFKD to the passphrase and uses salt "mnemonic" || passphrase (BIP-39).
  const seed = mnemonicToSeedSync(words, passphrase);
  // An invalid master key makes HDKey.fromMasterSeed throw (pqhd Step 2: derivation fails).
  const root = HDKey.fromMasterSeed(seed);
  // Not root.derive(path): @scure/bip32 1.7.0 deriveChild throws when IL >= n, but when the child
  // key is zero it returns the child at index + 1 (the BIP-32 suggestion pqhd forbids), so
  // deriveHardened checks each child's index.
  const node = deriveHardened(root, [PQHD_PURPOSE, PQHD_APPLICATION, coinType, scheme, account, index]);
  const k = Uint8Array.from(node.privateKey ?? []);
  wipeNode(node);
  if (k.length !== 32) throw new PqhdError('BIP-32 derivation produced no private key');
  const entropy = hmac(sha512, BIP85_KEY, k);
  const output = shake256(entropy, { dkLen: outputBytes });
  return { path, seed, k, entropy, output };
}

/** ML-DSA-44 seed (xi, 32 bytes) for Tezos tz5 accounts: coin 1729, scheme 200. */
export function deriveTz5Seed({ mnemonic, passphrase = '', account = 0, index = 0 }) {
  return derivePqhd({
    mnemonic,
    passphrase,
    coinType: SLIP44_TEZOS,
    scheme: SCHEME_ML_DSA_44,
    account,
    index,
    outputBytes: ML_DSA_44_OUTPUT_BYTES,
  });
}
