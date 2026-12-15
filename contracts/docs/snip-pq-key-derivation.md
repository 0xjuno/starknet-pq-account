---
snip: $SNIP_ID
title: Falcon-512 keys from a BIP-39 mnemonic
description: Deriving the Falcon-512 key of a post-quantum Starknet account from BIP-39 words, so that wallets restore the same key.
author: Juno (@0xjuno)
discussions-to:
status: Draft
type: Standards Track
category: SRC
created: 2026-11-22
---

<!-- Refer to: <https://github.com/starknet-io/SNIPs/blob/main/SNIPS/snip-1.md#snip-header-preamble> -->
<!-- discussions-to is left empty on purpose. SNIP-1 asks for a forum thread on community.starknet.io
     before a pull request; the URL of that thread goes here when it exists. The SNIP number is
     assigned by the SNIP editors. -->

> Draft, not submitted. Written 2026-11-22 and revised 2026-12-15 in the starknet-pq-account
> repository for discussion. Nothing here is a Starknet standard. This repository's reproduction
> code and profile B are experimental and not audited, and keys derived under profile B are for
> testnets only. Profile A is the derivation Krusty KMS ships.

## Simple Summary

Wallets that hold a user's BIP-39 words should derive a post-quantum account's Falcon-512 key from
those words in the same way, so that any wallet given the same words derives the same key. One
way is already in use; this draft writes it down with reproduced test vectors, sets out a second
way built on the cross-chain pqhd draft, and asks Starknet to pick one.

## Abstract

A derivation is already in use. Krusty KMS v4.1.0 (github.com/starknet-innovation/krusty-kms,
pull request #284 by derek-flossman, merged 2026-12-06), the key manager of the Bramble wallet
(Bramble v0.10.13, released 2026-12-14, pins @starknetfoundation/krusty-kms-wasm 4.1.0), derives
post-quantum account keys from the BIP-39 seed through SLIP-0021. For Falcon-512 (Krusty scheme id
2):

```text
S           = BIP39(mnemonic, passphrase)                                          64 bytes
K           = SLIP-0021 node m/"Starknet post-quantum account"/"Falcon-512"/u32be(i) of S, key   32 bytes
keygen_seed = HMAC-SHA512(K, "Falcon-512 keygen")[0..32]                           32 bytes
fn_dsa_seed = SHAKE256("Falcon-512 keygen randomness" || keygen_seed)[0..32]       32 bytes
(sk, vk)    = FN-DSA-512 key generation from fn_dsa_seed (fn-dsa-kgen 0.4.0)
```

This draft documents that derivation, the work of the Krusty KMS authors, as profile A. Krusty KMS
also derives SLH-DSA keys (scheme id 1, the Bramble default) under the same tree; this draft covers
Falcon-512 only. The profile A vectors were reproduced outside Krusty KMS: the seed steps (BIP-39,
SLIP-0021, HMAC, SHAKE256) and the felt encoding are written separately in JavaScript, and key
generation uses c-fn-dsa, Thomas Pornin's C version of the Rust crate fn-dsa-kgen that Krusty KMS
uses. Seeded FN-DSA key generation is defined only by that code (see Security Considerations), so
this step cross-checks two code bases by one author. 11 of 11 public test cases give the same 29
public key felts as the Krusty KMS 4.1.0 wasm package, including the two Falcon-512 cases of Krusty
KMS's own fixture (`crates/kms/tests/fixtures/pq_account_vectors.json`).

Profile B is the derivation this repository drafted on 2026-11-22: pqhd (post-quantum keys from
BIP-39 mnemonics, draft v0.1.0, github.com/pqdh/pqhd) with the Starknet SLIP-44 coin type and the
pqhd registry index 400 (FN-DSA-512):

```text
seed     = BIP39(mnemonic, passphrase)                                   64 bytes
k        = BIP32-secp256k1(seed) at m/83696968'/505153'/9004'/400'/account'/index'   32 bytes
entropy  = HMAC-SHA512(key = "bip-entropy-from-k", msg = k)              64 bytes (BIP-85)
output   = SHAKE256(entropy)[0..48]                                      48 bytes (BIP-85-DRNG-SHAKE256)
(pk, sk) = Falcon-512 key generation seeded with output                  897-byte pk, 1281-byte sk
```

The two profiles give different keys for the same words. Both store the public key on-chain in the
same 29-felt layout, and neither changes the account's classical STARK-curve key. The open question
for discussion is which one Starknet takes as the standard.

## Motivation

A hybrid account needs two private keys. Wallets today back up one key with one mnemonic. If wallets
derive the Falcon key from the words in different ways, a user who restores the words in another
wallet gets a different Falcon key and cannot sign for the account. StarkWare's quantum roadmap
lists "Wallet support, key management, audits and adoption" as the work that remains for
post-quantum accounts (quantum.starkware.co/roadmap, last updated 24 November 2026).

The classical side shows the cost: the 2022 forum thread "Account keys and addresses derivation
standard" (community.starknet.io/t/1230) proposed `m/44'/9004'/0'/0/index`, and Braavos noted there
that Argent X and Braavos derive the master node differently, which is why the same words give
different Starknet accounts in the two wallets to this day.

A mismatch is also a safety problem for accounts that support key rotation. As noted in the review
of this repository's migration write-up (community.starknet.io/t/116448, post 2): if a wallet
rotates to a key it cannot sign for, the account is stuck.

As of 2026-12-15 no SNIP or open SNIP pull request defines a post-quantum key derivation
(starknet-io/SNIPs: 39 SNIP files, open pull requests #177 to #181). The closest is the SNIP-44
draft (STRK20 viewing key derivation, open pull request #177 by adrienlacombe), which addresses
the same kind of agreement for viewing keys. Profile A is documented in Krusty KMS source code, not
as a standard.

## Rationale

### Why one profile

Two profiles in use means two sets of wallets that cannot restore each other's post-quantum
accounts. The SNIP exists to pick one; which one is the question for discussion.

### Facts that bear on the choice

- In use. Profile A ships in Krusty KMS 4.1.0 and Bramble v0.10.13. The Bramble maintainer closed
  issue #1140 on 2026-12-15 with "Shipped in v0.10.13. Quantum protection is on in production
  behind `pq.accounts` (experimental)." (github.com/starknet-innovation/bramble/issues/1140).
  Krusty KMS pins fn-dsa-kgen to exactly 0.4.0 ("key derivation must not change under a dependency
  update", `crates/kms/Cargo.toml`). Profile B has no wallet implementation; it exists in this
  repository as a draft.
- Tree. Profile A uses SLIP-0021, whose master key `HMAC-SHA512("Symmetric key seed", S)` is
  separate from BIP-32's `"Bitcoin seed"`; its path has no elliptic-curve nodes. Profile B uses the
  secp256k1 BIP-32 tree under BIP-85; pqhd forbids exporting extended public or private keys for
  any node on its paths, because an extended public key on the path would let a quantum attacker
  recover the scalar below it.
- Scheme numbering. Profile A labels the scheme by name in the path, and its scheme ids (1, 2) are
  the ids its account stores. Profile B takes the scheme number from the pqhd registry, which other
  chains use too: Cosmos SDK pull request 26872 (ML-DSA-65 under pqhd, open, last updated
  2026-12-10) and Celestia ADR-035 (celestia-app pull request 8885, merged 2026-12-08), under
  which governance does not turn post-quantum accounts on before that pull request is merged and
  backported.
- Key generation. Profile A seeds FN-DSA key generation (fn-dsa-kgen 0.4.0) with 32 bytes; profile
  B seeds the round-3 Falcon key generation with 48 bytes. Both are reproduced by two
  implementations each (see "Test vectors").
- Mnemonic length. Profile A accepts 12 and 24 words; profile B requires 24 (pqhd).
- Key rotation. Profile B has an `index'` level for a new key on the same account; profile A has
  one key per account number and scheme.

### Profile B details

The pqhd registry assigns index 400 to FN-DSA-512 in family block 4. pqhd indices are append-only,
so a Starknet-private index in that block would collide with a later registry assignment. pqhd
notes that FN-DSA key generation "consumes a variable amount of randomness, so its entries may need
to read the DRNG stream on demand instead of a fixed `L`"; with a fixed 48-byte seed the variable
part is drawn from the SHAKE256 stream inside key generation. Algorand's mnemonic-to-Falcon
derivation (algorandfoundation/falcon-signatures, archived 2026-11-10) also seeds the reference key
generation with 48 bytes through SHAKE256. Cardano's CIP-105 extended the existing 1852' BIP-32
tree instead of defining a new purpose, citing hardware wallet implementations; profile B follows
the same approach under BIP-85, which Krusty KMS also uses for its Bitcoin vault keys
(`m/83696968'/39'/0'/24'/index'`).

## Specification

The key words MUST, MUST NOT, SHOULD and MAY are to be interpreted as in RFC 2119. `||` is byte
concatenation; `x'` is the hardened index `x + 2^31`. A wallet implements one profile, the one this
proposal ends up selecting; until then both are described.

### Common to both profiles

- Mnemonic and seed. The mnemonic is validated against the BIP-39 English wordlist including its
  checksum; the canonical sentence is the NFKD-normalised input split on whitespace and joined with
  single spaces. `S = PBKDF2-HMAC-SHA512(password = canonical mnemonic, salt = "mnemonic" ||
  passphrase, 2048 iterations, 64 bytes)` (BIP-39), with an NFKD-normalised passphrase.
- On-chain public key. The account stores the Falcon-512 public polynomial `h` as 29 felts: the NTT
  of `h` (512 values in `[0, q)`, `q = 12289`, in the NTT ordering of the Falcon reference
  implementation), packed 18 values per felt. Each felt is `L + H * 2^128`, where `L` and `H` each
  hold 9 consecutive values in base `q` with the first value least significant
  (`L = v[0] + v[1]*q + ... + v[8]*q^8`, which stays below `2^128`); the last felt holds the
  remaining 8 values in `L` and `H = 0` (`pack` and `publicKeyFelts` in `signer/falcon_adapter.mjs`). Krusty KMS produces the same layout: in the comparison below, the
  felts this repository computes from `h` equal the felts Krusty KMS returns in 11 of 11 cases.
  A wallet restoring from the mnemonic SHOULD compare the derived felts with the key the account
  stores before it signs anything.
- Classical key. The account's STARK-curve ECDSA key is out of scope and keeps the derivation the
  account already uses. For reference, as of 2026-12-14: Argent X / Ready derive an Ethereum key at
  `m/44'/60'/0'/0/0` and use it as the master seed for `m/44'/9004'/0'/0/i`, then `grindKey`;
  the Braavos browser extension 4.19.6 uses `m/44'/9004'/0'/0/i` from the BIP-39 seed, then
  `grindKey` (the Braavos mobile app was not checked); Xverse uses `m/44'/9004'/i'/0/0`, then
  `grindKey` (secretkeylabs/xverse-core); OKX Wallet uses the 32 bytes of the Ethereum key at
  `m/44'/60'/0'/0/0` as the BIP-32 master seed for `m/44'/9004'/0'/0/i` (okx/js-wallet-sdk).
- Erasure. Every intermediate value of either profile is secret and SHOULD be erased after use.

### Profile A: Krusty KMS (`starknet-slip21-falcon-512`, in use)

As implemented in Krusty KMS v4.1.0 (`crates/kms/src/pq_account.rs`,
`pq_account/falcon/signer.rs`, `zeroizing_hmac.rs`), for account number `i` in `[0, 2^31)`. After
v4.1.0 the key generation code moved to `pq_account/falcon/keygen.rs` with the same labels, seed
length and fn-dsa-kgen version (main at 0c06eee, 2026-12-15; v4.2.0 does not touch these files):

1. Mnemonic. Krusty KMS accepts BIP-39 phrases of 12 and 24 words (both are in the vectors).
2. SLIP-0021 node. Master `m = HMAC-SHA512(key = "Symmetric key seed", msg = S)`; child
   `N' = HMAC-SHA512(key = N[0..32], msg = 0x00 || label)`, for the labels
   `"Starknet post-quantum account"`, `"Falcon-512"` and the 4-byte big-endian `i`. `K` is bytes
   32 to 63 of the last node.
3. `keygen_seed = HMAC-SHA512(K, "Falcon-512 keygen")[0..32]`.
4. `fn_dsa_seed = SHAKE256("Falcon-512 keygen randomness" || keygen_seed)[0..32]`. Krusty KMS passes
   the SHAKE256 stream as the random source of fn-dsa-kgen 0.4.0, whose key generation reads its
   32-byte seed from that source first and nothing else.
5. Key generation. `(sk, vk) = FN-DSA-512 KeyGen(fn_dsa_seed)` as in fn-dsa-kgen 0.4.0 and in
   c-fn-dsa `fndsa_keygen_seeded(9, fn_dsa_seed, 32)`. `vk` holds `h` in the NTT domain (14 bits
   per value, little-endian packing); the coefficients of `h` are obtained with the inverse NTT
   before the on-chain encoding.
6. Krusty KMS also derives a Falcon signing seed `HMAC-SHA512(K, "Falcon-512 signing")[0..32]`
   and, under the label `"SLH-DSA-BLAKE2s-128s"` (scheme id 1, the Bramble default), SLH-DSA keys.
   Both are outside this proposal.

### Profile B: pqhd (`starknet-pqhd-falcon-512`)

1. Mnemonic. Exactly 24 words (pqhd Step 1); 12, 15, 18 and 21-word phrases are rejected.
2. Path. From the BIP-32 secp256k1 master key of `S`, derive the hardened path

   ```text
   m / 83696968' / 505153' / 9004' / 400' / account' / index'
   ```

   | Level | Value | Meaning |
   | --- | --- | --- |
   | purpose | `83696968'` | BIP-85 |
   | application | `505153'` | pqhd (hex bytes of ASCII "PQS") |
   | coin_type | `9004'` | Starknet, SLIP-44 |
   | scheme | `400'` | FN-DSA-512 in the pqhd registry (reserved, see below) |
   | account | `account'` | the wallet's account number |
   | index | `index'` | key generation counter for the account, from 0 |

   If BIP-32 reports an invalid master or child key, derivation MUST fail; implementations MUST NOT
   skip to the next index (pqhd Step 2). Some BIP-32 libraries skip in some of these cases (for
   example @scure/bip32 1.7.0 `deriveChild` throws when `parse256(IL) >= n` but returns the child
   at `index + 1` when the child key is zero), so an implementation SHOULD check the index of every
   derived child. Let `k` be the 32-byte private key at the leaf.
3. `entropy = HMAC-SHA512(key = "bip-entropy-from-k", msg = k)`, 64 bytes (BIP-85).
4. `output = SHAKE256(entropy)[0..48]` (BIP-85-DRNG-SHAKE256 with `L = 48`).
5. Key generation. `(pk, sk) = Falcon-512 KeyGen(output)`: the 48 bytes initialise a SHAKE256
   stream that supplies every random value of the round-3 NTRU key generation, as
   `shake256_init_prng_from_seed(output)` followed by `falcon_keygen_make(logn = 9)` in the Falcon
   reference implementation (Falcon-impl-20211101), and as `falcon512.keygen(output)` in
   @noble/post-quantum 0.6.1. `pk` is the 897-byte Falcon-512 public key
   (`0x09 || 512 x 14-bit coefficients`), `sk` the 1281-byte secret key.

Registry status. As of 2026-12-15 the pqhd registry (registry/registry.json, version 0.1.0, last
changed 2026-10-12) lists index 400 as `FN-DSA-512`, status `reserved`, "Reserved pending a final
FIPS 206; output_bytes and inputs are not yet defined", and the pqhd specification says reserved
entries "MUST NOT be derived". The pqhd Python reference refuses scheme 400 for that reason; the
profile B vectors were checked with its lower-level step functions, below that check. No pull
request is open on the registry repository; the one open issue (#7, 2026-12-04) reports another
implementation of the v0.1.0 vectors and proposes a further hash-based scheme. Profile B is
therefore not a conforming pqhd derivation yet; it uses the reserved index with a provisional
`L = 48`. If the registry activates index 400 with another layout, keys under profile B change and
accounts move to the new key by rotation.

## Backwards Compatibility

- The same words give different Falcon keys under profiles A and B. A user who moves between
  wallets on different profiles sees a Falcon key that does not match the account.
- Profile v0.1 of this repository (`contracts/docs/key-backup-v0.md`, HKDF-SHA512 with salt
  `starknet-pq-backup-v0.1`) differs from both. Accounts created under v0.1 (Sepolia demo accounts
  only) keep their v0.1 key or move to the selected profile by the account's Falcon key rotation,
  which carries a hybrid signature by the new key pair over the new pair (domain
  `starknet-pq-rotate-v1`), so a wrong derivation cannot be installed.
- The classical key, the account, the verifiers and the signature format are not affected.

## Implementation

Profile A is implemented in Krusty KMS (Rust, with the wasm package @starknetfoundation/krusty-kms-wasm).
This repository adds, under `signer/test/krusty-ref/`, a reproduction outside Krusty KMS: the seed
steps and the felt encoding are written separately in JavaScript, and key generation is checked
with the same author's C code against his Rust crate:

- `krusty_derive.mjs`: steps 1 to 4 of profile A with @scure/bip39 and @noble/hashes, checked
  against the four example keys of SLIP-0021 itself.
- `keygen_seeded.c` and `build.sh`: step 5 with c-fn-dsa (github.com/pornin/c-fn-dsa, commit
  1b858880), the same author's C version of the Rust crate Krusty KMS uses, returning `h` as a
  round-3 Falcon public key. It calls c-fn-dsa internals (`inner.h`), so a later c-fn-dsa commit
  may need changes.
- `compare.mjs`: encodes `h` with `falcon_adapter.mjs` and compares the felts with
  `pqPublicKey(mnemonic, 2, i, passphrase)` of @starknetfoundation/krusty-kms-wasm 4.1.0.
- `../krusty_falcon.test.mjs` (in `npm run test:pqhd` and CI): recomputes the seeds of every
  vector and the SLIP-0021 example keys, offline.

Reproduction commands, from `signer/` (Node.js, gcc, git and npm are needed):

```text
npm install --no-package-lock
git clone https://github.com/pornin/c-fn-dsa /tmp/c-fn-dsa
git -C /tmp/c-fn-dsa checkout 1b858880dcac091b5e5f84f0e4d8617c35ba1392
npm pack @starknetfoundation/krusty-kms-wasm@4.1.0 --pack-destination /tmp
tar -xzf /tmp/starknetfoundation-krusty-kms-wasm-4.1.0.tgz -C /tmp
node test/krusty-ref/compare.mjs --seeds > seeds.txt
CFNDSA_SRC=/tmp/c-fn-dsa sh test/krusty-ref/build.sh
./keygen_seeded < seeds.txt > c_out.txt
node test/krusty-ref/compare.mjs c_out.txt /tmp/package
```

The last command prints one line per case and ends with `11/11 match Krusty KMS wasm 4.1.0`.

Profile B reference implementation (non-normative), under `signer/`: `pqhd.mjs` (pqhd steps for
any coin type, scheme and `L`; passes the nine pqhd registry vectors for scheme 200), and
`pqhd_falcon.mjs` (the profile and a command line that reads the words from standard input).
Its cross-checks are in `test/falcon-ref/` (pqhd Python reference for steps 2 to 4, Falcon
reference C code for step 5).

Dependencies: @scure/bip39 1.6.0, @scure/bip32 1.7.0, @noble/hashes 1.6.1,
@noble/post-quantum 0.6.1 (already pinned in `signer/package.json`).

### Test vectors

Profile A: `signer/test/vectors/krusty-falcon-512.json`. Public BIP-39 test phrases only. Each case
records the keygen seed, the FN-DSA seed, the SHA-256 of `h` encoded as a round-3 Falcon public key
(897 bytes) and the 29 felts. Only cases where this repository's reproduction and Krusty KMS 4.1.0
agree are included: 11 of 11 (2026-12-15). The rows `abandon x11 + about` with account 0 and with
"TREZOR", account 1 are the two Falcon-512 cases of Krusty KMS's own fixture; their keygen seeds and
felts equal the fixture's.

| words | mnemonic | passphrase | account | SHA-256 of `h` as a Falcon public key |
| --- | --- | --- | --- | --- |
| 24 | `abandon x23 + art` | "" | 0 | `e7e6978a403086c1af959504e072bdb388c3b8b1774677932d795e20347acc08` |
| 24 | `abandon x23 + art` | "" | 1 | `1f4b78f646f7340c4ab6ec37b51a8719b0018d1ffb38260cbe60f5caba8c82b9` |
| 24 | `abandon x23 + art` | "" | 2 | `30e9cd7f9b9f2b64d622bb0fbdcc77f37ff581495331241333fa4524ad89709c` |
| 24 | `abandon x23 + art` | "" | 2147483647 | `f3f6651e2bf9a55c4926689ae319f2d547c898deb55222b15ef433227e7613aa` |
| 24 | `abandon x23 + art` | "TREZOR" | 0 | `03ee07b0c04b2cb055a2379c8a11d2365bf02f36077380641b1280824883a580` |
| 12 | `abandon x11 + about` | "" | 0 | `6db78203ca8fcdb971de3d70e72e14191edac3439b0dd442d7a26051e92b2902` |
| 12 | `abandon x11 + about` | "TREZOR" | 1 | `2748b2300c55606fec2083fd163091cf51d526e29606ce8e7dbb9d7f07055044` |
| 12 | `legal winner ... yellow` | "TREZOR" | 0 | `2db8a1c571dbb4a6ad9cbf2798060e6edb8175750e97774a111bb59c2a6a828e` |
| 12 | `letter advice ... above` | "TREZOR" | 0 | `7e07d1d630f1adf8f00197edc6ebcb5c844aa48cdd426180485eb35a252938f9` |
| 12 | `zoo x11 + wrong` | "TREZOR" | 0 | `e1a36d63fb1c90949eb4383880584bd0754f356b35643c770c5e87c752da11de` |
| 24 | `void come ... unfold` | "TREZOR" | 0 | `21c8f00ada8e5e79b1f271fe67e17721ed5371307928e543abe37c5b49fcd4e2` |

Profile B: `signer/test/vectors/pqhd-starknet-falcon.json`, mnemonic `abandon x23 + art`.
Reproduced 2026-12-15 by the pqhd Python reference (steps 2 to 4, 5 of 5) and by the Falcon
reference C code (step 5, byte-identical keys for the 5 outputs and 100 further seeds, 105 of 105).

| passphrase | account | index | path | SHA-256 of public key |
| --- | --- | --- | --- | --- |
| "" | 0 | 0 | `m/83696968'/505153'/9004'/400'/0'/0'` | `735362f95b0186583caa7ff58d96685d279f04646915c3e086a4972dd6f5c13e` |
| "" | 0 | 1 | `m/83696968'/505153'/9004'/400'/0'/1'` | `270cad9388f602aa0373480a4f40be4a95af210908220b1488723992d5488139` |
| "" | 0 | 2 | `m/83696968'/505153'/9004'/400'/0'/2'` | `9b79aaac0de67d4f694923bebf3b71dc5a6e34abebb3c50fbb520d0397eb904b` |
| "" | 1 | 0 | `m/83696968'/505153'/9004'/400'/1'/0'` | `bbf370187bc1801e6b771ff5387a3b41ba718134584d2d7275bdbe72055ce111` |
| "TREZOR" | 0 | 0 | `m/83696968'/505153'/9004'/400'/0'/0'` | `d9c447177a046ad99743040f04005d10393b3900c2171462c51fc11cec5456c4` |

## Security Considerations

- Key generation from a seed is implementation-defined in both profiles. The c-fn-dsa header says
  of `fndsa_keygen_seeded`: the process "is not fully specified, and may differ between
  implementations. It may also change without notice between versions of the code. Thus,
  applications MUST NOT store seeds instead of encoded private keys." @noble/post-quantum says the
  same of its Falcon key generation ("all keys are implementation-specific"). A mnemonic-derived key
  is in effect a stored seed, so the selected profile MUST pin the key generation procedure and its
  test vectors, and a wallet MUST reproduce the vectors. Profile A's key generation is reproduced by
  fn-dsa-kgen 0.4.0 (in Krusty KMS) and c-fn-dsa 1b858880; profile B's by @noble/post-quantum 0.6.1
  and the Falcon reference code. A change of key generation is a change of key that accounts handle
  by rotation.
- FIPS 206 is not final. NIST's post-quantum standardization page (updated 27 October 2026, read
  2026-11-22) states that Falcon "will be published in FIPS 206 (in development)", and no public
  draft was found on csrc.nist.gov as of 2026-11-22. A re-check on 2026-12-15 could not reach
  csrc.nist.gov (HTTP 503); no report of a published draft was found elsewhere. Either profile's key
  generation may differ from the final FN-DSA key generation. This is the main reason profile B is
  testnet-only.
- Reserved registry index (profile B). Deriving under a reserved pqhd index is outside pqhd
  conformance (registry rule 3); keys under profile B MUST NOT be presented as pqhd keys.
- Entropy. A 24-word phrase carries 256 bits, a 12-word phrase 128 bits. Falcon-512 targets NIST
  security category 1. pqhd requires 24 words (pqhd Step 1); Krusty KMS accepts both lengths.
- Passphrase. A wrong passphrase yields valid but different keys with no way to detect the mistake
  except by comparing with the key stored on-chain, which the wallet SHOULD do before signing.
- Seed reuse. The same mnemonic backs the classical STARK key and, in most wallets, keys on other
  chains. In profile B a leaked extended private key at or above the pqhd path reveals every
  post-quantum key, and implementations MUST NOT export extended keys for nodes on a pqhd path. In
  profile A the SLIP-0021 tree shares only `S` with the BIP-32 trees.
- Memory hygiene. JavaScript cannot guarantee erasure. This repository's profile B code zeroes the
  byte arrays it can reach (`seed`, `k`, `entropy`, `output`, the private key bytes and chain code
  of all seven BIP-32 nodes, `sk` in the command line); the mnemonic and passphrase strings, bigint
  copies inside @scure/bip32 and the SHAKE256 state inside `falcon512.keygen` stay until garbage
  collection. Krusty KMS wraps its intermediates in wiped-on-drop buffers (`Zeroizing`). A wallet
  that needs erasure SHOULD implement the selected profile in a language with explicit memory
  control.
- Command line. The profile B command line reads the words from standard input and warns when
  `--mnemonic`, `--passphrase` or `--secret` is used; it is a test tool, not a wallet.
- Rotation safety. Because a wrong derivation would strand the account, the accounts in this
  repository require a proof of possession by the new key pair for every rotation.

## History

- 2026-11-22: draft v0 (profile B only), written in the starknet-pq-account repository, not
  submitted.
- 2026-12-15: revision. Krusty KMS v4.1.0 derivation documented as profile A, with 11 of 11
  vectors reproduced outside Krusty KMS (seed steps and felt encoding written separately, key
  generation checked with c-fn-dsa, the same author's C code). Profile B vectors reproduced by the pqhd
  Python reference and the Falcon reference C code. Registry, FIPS 206 and roadmap status
  re-checked.
- Open question: which derivation Starknet standardises, and, if it is Krusty KMS's, whether its
  authors want help writing it up as a SNIP.

References: Krusty KMS (github.com/starknet-innovation/krusty-kms, pull request #284, v4.1.0);
Bramble v0.10.13; SLIP-0021; c-fn-dsa (github.com/pornin/c-fn-dsa) and fn-dsa-kgen 0.4.0; pqhd
specification and registry (github.com/pqdh/pqhd, v0.1.0); BIP-32, BIP-39, BIP-44, BIP-85; SLIP-44
row `9004 | STRK | StarkNet`; SNIP-1; community.starknet.io /t/1230 and /t/116448;
quantum.starkware.co/roadmap; Falcon reference implementation (falcon-sign.info,
Falcon-impl-20211101); @noble/post-quantum 0.6.1; cosmos/cosmos-sdk pull request 26872;
celestiaorg/celestia-app pull request 8885 (ADR-035); Cardano
CIP-105; `contracts/docs/key-backup-v0.md`.

## Copyright

Copyright and related rights waived via [MIT](../LICENSE).
