---
snip: $SNIP_ID
title: Deterministic Falcon-512 key derivation from a BIP-39 mnemonic for Starknet accounts
description: One BIP-39 mnemonic restores the Falcon-512 key of a post-quantum Starknet account identically in every wallet, on the pqhd path.
author: Juno (@0xjuno)
discussions-to:
status: Draft
type: Standards Track
category: SRC
created: 2026-11-22
---

<!-- Refer to: <https://github.com/starknet-io/SNIPs/blob/main/SNIPS/snip-1.md#snip-header-preamble> -->
<!-- discussions-to is left empty on purpose. SNIP-1 asks for a forum thread on community.starknet.io
     before a pull request; the URL of that thread goes here when it exists. -->

> Draft, not submitted. Written 2026-11-22 in the starknet-pq-account repository for discussion.
> Nothing here is a Starknet standard. Keys derived under this draft are for testnets only.

## Simple Summary

A wallet that holds a user's 24 BIP-39 words derives the account's Falcon-512 key from those words
on a fixed hardened path, so that any other wallet given the same words derives the same key.

## Abstract

Starknet post-quantum accounts (for example the hybrid STARK-curve ECDSA + Falcon-512 account in
this repository, or the OpenZeppelin Falcon-512 account) hold a Falcon-512 public key on-chain.
This proposal defines how the matching private key is derived from the BIP-39 mnemonic the user
already backs up:

```text
seed     = BIP39(mnemonic, passphrase)                                   64 bytes
k        = BIP32-secp256k1(seed) at m/83696968'/505153'/9004'/400'/account'/index'   32 bytes
entropy  = HMAC-SHA512(key = "bip-entropy-from-k", msg = k)              64 bytes (BIP-85)
output   = SHAKE256(entropy)[0..48]                                      48 bytes (BIP-85-DRNG-SHAKE256)
(pk, sk) = Falcon-512 key generation seeded with output                  897-byte pk, 1281-byte sk
```

The procedure is pqhd (post-quantum keys from BIP-39 mnemonics, draft v0.1.0) with the Starknet
SLIP-44 coin type 9004 and the pqhd registry index 400 (FN-DSA-512). The classical STARK-curve key
of the account is not changed by this proposal. The on-chain encoding of the public key (29 felts)
is the one the verifier classes in this repository already use.

The registry entry 400 is currently `reserved`, and pqhd states that reserved entries must not be
derived. This draft therefore fixes a provisional output length (48 bytes) and a provisional key
generation function, and says so. See "Registry status" and "Security Considerations".

## Motivation

A hybrid account needs two private keys. Wallets today back up one key with one mnemonic. If every
wallet derives the Falcon key from the words in its own way, a user who restores the words in
another wallet gets a different Falcon key and cannot sign for the account. The migration register
on StarkWare's quantum site lists "Wallet support, key management, audits and adoption" as the work
that remains for post-quantum accounts (quantum.starkware.co/roadmap, last updated 3 November 2026).

The classical side already shows the cost of not agreeing early: the 2022 forum thread "Account
keys and addresses derivation standard" (community.starknet.io/t/1230) proposed
`m/44'/9004'/0'/0/index`, and Braavos noted there that Argent X and Braavos derive the master node
differently, which is why the same words give different Starknet accounts in the two wallets to this
day. A post-quantum key should not repeat that.

A wrong derivation is also a safety problem for accounts that support key rotation. As noted in the
review of this repository's migration write-up (community.starknet.io/t/116448, post 2): if a
wallet rotates to a key it cannot sign for, for example because two backup profiles give different
Falcon keys from the same words, the account is stuck.

As of 2026-11-22 there is no SNIP, SNIP pull request or forum post that defines a post-quantum key
derivation for Starknet (search of starknet-io/SNIPs and community.starknet.io for mnemonic, BIP-39,
BIP-32, derivation, Falcon, post-quantum, key management, HD wallet, seed phrase). The closest items
are SNIP-32 (Keccak syscall, motivated by Falcon verification cost), SNIP-44 (STRK20 viewing key
derivation, which states it "does not introduce a separate HD path"), and the open question in
/t/116448 post 1 whether to standardise the Falcon derivation.

## Rationale

### Why pqhd rather than a Starknet-only profile

This repository's earlier profile v0.1 (`contracts/docs/key-backup-v0.md`) derives the Falcon seed
with HKDF-SHA512 and a Starknet-specific salt. It works, but it is a Starknet-only invention: the
chain and the scheme are not part of the derivation, so the same construction cannot be reused for
another chain or another scheme without a new salt agreement per wallet. pqhd puts the chain
(SLIP-44 coin type) and the scheme (registry index) in a hardened BIP-32 path under the BIP-85
application `505153'` ("PQS"), so:

- a wallet that already implements BIP-32 and BIP-85 implements pqhd once for all chains and
  schemes, and Starknet is one `coin_type` value;
- keys for different chains, schemes, accounts and indices sit on different hardened paths and
  share no secret beyond the seed (pqhd "Separation");
- scheme numbers come from a public registry, not from each chain.

pqhd is already proposed for Cosmos SDK ML-DSA-65 accounts (cosmos/cosmos-sdk pull request 26872,
open as of 2026-11-22) and is the basis of a Tezos tz5 derivation draft written alongside this one.
It is itself a draft (v0.1.0); this proposal inherits that status.

### Why hardened BIP-32 under BIP-85, not a new HD scheme

pqhd reuses the secp256k1 BIP-32 tree every multi-chain wallet has, and BIP-85 turns a child key
into application entropy. A new "Falcon HD" construction with its own HMAC key would be one more
thing for every wallet to implement and test. Cardano's CIP-105 made the same trade-off on the
classical side: it added roles under the existing 1852' tree instead of a new purpose, citing
hardware wallet implementations. On Starknet, the Krusty KMS behind wallet-core and Bramble
(starknet-innovation) already derives BIP-85 children (`m/83696968'/39'/0'/24'/index'`) for its
Bitcoin vault keys, so the BIP-85 step exists in at least one Starknet wallet stack today.

### Why 48 bytes of DRNG output

The Falcon-512 key generation used by this repository and its browser demo,
`falcon512.keygen(seed)` of @noble/post-quantum 0.6.1, takes exactly 48 bytes of seed and feeds
them to a SHAKE256 stream that drives the NTRU polynomial sampler, the same shape as the Falcon
reference C code (`shake256_init_prng_from_seed`, then `falcon_keygen_make`) and as Algorand's
mnemonic-to-Falcon derivation (algorandfoundation/falcon-signatures, archived 2026-11-10: HKDF to
48 bytes, then the reference key generation seeded through SHAKE256). 48 bytes is also the `L` the
pqhd registry uses for the 128-bit SLH-DSA parameter sets, so the DRNG step is unchanged. The pqhd
registry has not defined `L` for index 400 (see below); 48 is this draft's provisional value.

### Why registry index 400, and why not a Starknet-private index

The pqhd registry assigns index 400 to FN-DSA-512 in family block 4 (FN-DSA, FIPS 206). pqhd
indices are append-only and never reused, so a Starknet-private index in block 4 would collide with
a future registry assignment, and an index outside block 4 would misname the scheme. Using the
reserved index with a provisional `L` is the choice that stays compatible with the registry if the
entry is activated with `L = 48` and a seed-based key generation, and that is easy to retire if the
registry chooses a different layout (a new key would then be installed by key rotation, see
"Backwards Compatibility").

### Account and index

Starknet wallets number accounts at the last level of the classical path (`m/44'/9004'/0'/0/i`,
where `i` is the account number in Argent X / Ready and in Braavos-compatible scripts). This draft
maps that account number to the pqhd `account'` level and uses `index'` as a key generation counter
for the same account, starting at 0. A wallet that rotates the Falcon key of an account (for
example after a change of key generation procedure) moves to `index + 1` and keeps the same words.

## Specification

The key words MUST, MUST NOT, SHOULD and MAY are to be interpreted as in RFC 2119. `||` is byte
concatenation; `x'` is the hardened index `x + 2^31`.

### Inputs

| Input | Description |
| --- | --- |
| `mnemonic` | A BIP-39 mnemonic of exactly 24 words (256 bits of entropy), English wordlist |
| `passphrase` | A BIP-39 passphrase, possibly empty |
| `account` | The wallet's account number, the `i` of the classical path, in `[0, 2^31)` |
| `index` | Key generation counter for this account, 0 for the first Falcon key, in `[0, 2^31)` |

### Profile `starknet-pqhd-falcon-512`

1. Mnemonic. Implementations MUST validate the mnemonic against the BIP-39 English wordlist
   including its checksum, and MUST reject mnemonics that do not have exactly 24 words (pqhd
   Step 1). The canonical sentence is the NFKD-normalised input split on whitespace and joined with
   single spaces. The passphrase is NFKD-normalised and its whitespace is significant.
2. Seed. `seed = PBKDF2-HMAC-SHA512(password = canonical mnemonic, salt = "mnemonic" || passphrase,
   2048 iterations, 64 bytes)` (BIP-39).
3. Path. From the BIP-32 secp256k1 master key of `seed`, derive the hardened path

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
   | index | `index'` | key generation counter |

   If BIP-32 reports an invalid master or child key, derivation MUST fail; implementations MUST NOT
   skip to the next index (pqhd Step 2). Let `k` be the 32-byte private key at the leaf.
4. Entropy. `entropy = HMAC-SHA512(key = "bip-entropy-from-k", msg = k)`, 64 bytes (BIP-85).
5. Expansion. `output = SHAKE256(entropy)[0..48]` (BIP-85-DRNG-SHAKE256 with `L = 48`).
6. Key generation. `(pk, sk) = Falcon-512 KeyGen(output)`, where KeyGen is the deterministic
   key generation of @noble/post-quantum 0.6.1 (`falcon512.keygen(seed48)`): the 48 bytes seed a
   SHAKE256 stream that supplies every random value of the round-3 Falcon NTRU key generation.
   `pk` is the 897-byte Falcon-512 public key (`0x09 || 512 x 14-bit coefficients`), `sk` the
   1281-byte secret key. The version of the key generation procedure is part of this profile; see
   "Security Considerations".
7. Erasure. `seed`, every intermediate key and chain code, `k`, `entropy` and `output` are secret
   and SHOULD be erased after use.

### On-chain public key encoding

The account stores `pk` as 29 felts: the NTT of the public polynomial `h`, packed 18 coefficients
per felt (9 in the low 128 bits, 9 in the high bits) with the last felt holding 8, in the NTT
ordering of the Falcon reference implementation. This is the layout of `publicKeyFelts` in
`signer/falcon_adapter.mjs` and of the verifier classes in `contracts/src`, unchanged by this
proposal. A wallet restoring from the mnemonic SHOULD compare the 29 derived felts with the key the
account stores before it signs anything.

### Classical key

The STARK-curve ECDSA key of the account is out of scope and MUST keep the derivation the account
already uses. The wallet profiles of `contracts/docs/key-backup-v0.md` apply unchanged:

| Profile | Classical key |
| --- | --- |
| `pq` | BIP-32 from the BIP-39 seed, `m/44'/9004'/0'/0/i`, then `grindKey` |
| `argentx` | the words give an Ethereum key (`m/44'/60'/0'/0/0`); that key is the master seed for `m/44'/9004'/0'/0/i`, then `grindKey` (argent-x source) |
| `braavos` | same computation as `pq`; Braavos publishes no wallet code, so this is unconfirmed |

### Registry status

As of 2026-11-22 the pqhd registry (registry.json version 0.1.0) lists index 400 as
`FN-DSA-512`, status `reserved`, with the note "Reserved pending a final FIPS 206; output_bytes and
inputs are not yet defined", and the pqhd specification says that reserved entries "MUST NOT be
derived". The Cosmos SDK implementation rejects the reserved FN-DSA indices. This profile is
therefore not a conforming pqhd derivation yet. It uses the reserved index with a provisional
`L = 48` and a provisional, version-pinned key generation, for test networks and for review. Before
any mainnet use, one of the following must happen, and the profile must be revised to match:

- the registry activates index 400 with `L = 48`, input `seed (48)` and a seed-based key
  generation that matches the one above, in which case keys stay the same; or
- the registry activates index 400 with a different layout or key generation (for example the
  final FIPS 206 FN-DSA key generation), in which case keys derived under this draft differ from
  the conforming keys and accounts move to the new key by rotation (`index + 1`, or the registry's
  new scheme index).

A pull request to the pqhd registry proposing the `seed (48)` layout for index 400 is the natural
companion of this SNIP; it has not been opened.

### 12-word mnemonics

pqhd requires 24 words. Many Starknet wallets create 12-word phrases today. A conforming
implementation MUST reject them. A wallet MAY offer a non-conforming mode that accepts 12 or 15
words with a warning; the reference implementation does so only behind an explicit flag
(`strict: false`, `--allow-short`), and keys derived that way are outside this profile. Whether
Starknet wallets should instead create a new 24-word phrase for the post-quantum account is an open
question for wallet teams (see "History").

## Backwards Compatibility

- Profile v0.1 of this repository (`starknet-pq-backup-v0.1`: HKDF-SHA512 with salt
  `starknet-pq-backup-v0.1`, info `falcon-512/noble/account/i`, 48 bytes, same key generation)
  is not compatible. The same words give a different Falcon key: for the public BIP-39 test phrase
  (`abandon` x 23 + `art`, empty passphrase, account 0) the SHA-256 of the v0.1 public key is
  `76dc8d90001df5a824eba1449abdcaa05d5ded73eb4e915a9263925e9f19ba96`, and under this profile
  (`index 0`) it is `735362f95b0186583caa7ff58d96685d279f04646915c3e086a4972dd6f5c13e`.
- Accounts created under v0.1 (Sepolia demo accounts only, as of this draft) keep their v0.1 key.
  Two transition routes exist. (a) New accounts only: wallets use this profile for accounts they
  migrate or deploy from now on, and a restore tries this profile first and v0.1 second, accepting
  whichever matches the key stored on-chain. (b) Rotation: the account's `rotate_falcon_public_key`
  installs the key of this profile; the rotation carries a hybrid signature by the new key pair
  over the new pair (domain `starknet-pq-rotate-v1`), so a wrong derivation cannot be installed.
  This draft recommends (a) for wallets and keeps (b) for the existing demo accounts, because
  rotation costs a transaction and v0.1 never reached a mainnet account.
- The classical key, the account class, the verifier classes and the signature format are not
  affected.

## Implementation

Reference implementation (non-normative), in this repository under `signer/`:

- `pqhd.mjs`: the pqhd derivation (steps 1 to 5 for any coin type, scheme and `L`), copied from the
  Tezos kit of the same author; passes the nine pqhd registry test vectors for scheme 200
  (ML-DSA-44), including the registry's public key hashes.
- `pqhd_falcon.mjs`: this profile (`deriveFalconSeed`, `deriveFalconKeys`, `falconPath`) and a
  command line: `node pqhd_falcon.mjs --mnemonic "<24 words>" --account 0 --index 0` prints the
  path, the SHA-256 of the public key and the felt count; the secret key only with `--secret`.
- `pqhd_falcon_vectors.mjs`: regenerates the vector file below.
- `test/pqhd_falcon.test.mjs` (`npm run test:pqhd`): registry vectors, the Starknet vectors,
  determinism, the v0.1 mismatch and the pqhd rules (21 tests).

Dependencies: @scure/bip39 1.6.0, @scure/bip32 1.7.0, @noble/hashes 1.6.1,
@noble/post-quantum 0.6.1 (already pinned in `signer/package.json`).

### Test vectors

`signer/test/vectors/pqhd-starknet-falcon.json`. Mnemonic: the public BIP-39 test phrase
`abandon` x 23 + `art` (the phrase the pqhd registry vectors use). Each case records the BIP-39
seed, the BIP-85 entropy, the 48-byte output, the SHA-256 of the 897-byte public key and the 29
public key felts. Summary:

| passphrase | account | index | path | SHA-256 of public key | felts |
| --- | --- | --- | --- | --- | --- |
| "" | 0 | 0 | `m/83696968'/505153'/9004'/400'/0'/0'` | `735362f95b0186583caa7ff58d96685d279f04646915c3e086a4972dd6f5c13e` | 29 |
| "" | 0 | 1 | `m/83696968'/505153'/9004'/400'/0'/1'` | `270cad9388f602aa0373480a4f40be4a95af210908220b1488723992d5488139` | 29 |
| "" | 0 | 2 | `m/83696968'/505153'/9004'/400'/0'/2'` | `9b79aaac0de67d4f694923bebf3b71dc5a6e34abebb3c50fbb520d0397eb904b` | 29 |
| "" | 1 | 0 | `m/83696968'/505153'/9004'/400'/1'/0'` | `bbf370187bc1801e6b771ff5387a3b41ba718134584d2d7275bdbe72055ce111` | 29 |
| "TREZOR" | 0 | 0 | `m/83696968'/505153'/9004'/400'/0'/0'` | `d9c447177a046ad99743040f04005d10393b3900c2171462c51fc11cec5456c4` | 29 |

The pqhd layers (steps 1 to 5) are checked against the registry's own vectors; the composed Falcon
output has so far been produced by this one implementation only. An independent implementation
(for example the pqhd Python reference for the 48 bytes, then the Falcon reference C key generation
seeded through `shake256_init_prng_from_seed`) has not yet reproduced these hashes.

## Security Considerations

- Key generation is implementation-defined. The Falcon round-3 specification does not pin every
  step of key generation. The library this profile pins says so in its source: "all keys are
  implementation-specific", and "we cannot use any key derivation schemes here: same seed will
  return different keys in different implementations" (@noble/post-quantum `falcon.js`, header
  comment). The same library's test suite checks `keygen(seed48)` byte for byte against the
  Round 3 `falcon512` KAT key pairs, which the reference C code produced from those 48-byte seeds
  through its SHAKE256 PRNG, so the two agree on the KAT seeds. The vectors of this draft have not
  been reproduced with the reference C code or any second implementation. Until they are, the key
  is defined by the pinned library version, and the profile MUST state that version. A change of
  the key generation procedure is a change of key; accounts handle it by rotation, not by
  re-deriving.
- FIPS 206 is not final. NIST's standardization page states that Falcon "will be published in
  FIPS 206 (in development)" (csrc.nist.gov, updated 27 October 2026); no public draft was found on
  csrc.nist.gov as of 2026-11-22. Discussion on the NIST pqc-forum (28 September 2026) describes a
  plan to fix the key generation to one procedure with fixed-point arithmetic. If the final FN-DSA
  key generation differs from the round-3 procedure pinned here, the pqhd registry will define the
  conforming layout for index 400 and keys under this draft will differ from it. This is the main
  reason the draft is testnet-only.
- Reserved registry index. Deriving under a reserved pqhd index is outside pqhd conformance
  (registry rule 3). Wallets MUST NOT present keys derived under this draft as pqhd keys, and
  SHOULD refuse mainnet use until the entry is active.
- Entropy and 24 words. All keys are bounded by the mnemonic's 256 bits of entropy and by the
  256-bit secp256k1 scalar at each node. Falcon-512 targets NIST security category 1, so a 12-word
  (128-bit) phrase is not below the scheme's target, but it is below the pqhd requirement and
  below the 256-bit bound every other pqhd key relies on. This draft follows pqhd and requires 24
  words.
- Passphrase. A wrong passphrase yields valid but different keys with no way to detect the mistake
  except by comparing with the key stored on-chain, which the wallet SHOULD do before signing.
- Seed reuse and classical exposure. The same mnemonic backs the classical STARK key and, in most
  wallets, keys on other chains. All pqhd keys descend from the secp256k1 master key through
  hardened steps only, so no public key reveals them, but a leaked extended private key at or above
  the pqhd path reveals every post-quantum key, and an extended public key at or above
  `m/83696968'` lets a quantum attacker recover the scalar below it. Implementations MUST NOT
  export extended public or private keys for any node on a pqhd path (pqhd "Security
  considerations"). Whether wallets prefer one shared mnemonic (simpler recovery) or a separate
  post-quantum mnemonic (independent failure domains) is unchanged from `key-backup-v0.md` and
  remains open.
- Memory hygiene. The reference implementation zeroes the intermediates it holds, but JavaScript
  cannot guarantee erasure; a wallet implementation in a language with explicit memory control
  SHOULD erase `seed`, `k`, `entropy`, `output` and `sk` after use.
- Rotation safety. Because a wrong derivation would strand the account, the account contracts in
  this repository require a proof of possession by the new key pair for every rotation. This
  profile does not remove that requirement.
- Hardware wallets. The path has six hardened levels, within BIP-32 limits; the 48-byte output can
  be derived on a device that implements BIP-32 and SHAKE256. Falcon key generation itself needs
  floating-point or fixed-point arithmetic on the device and is outside this proposal.

## History

- 2026-11-22: draft v0, written in the starknet-pq-account repository, not submitted. Open
  questions for wallet teams and reviewers: (1) the pqhd registry layout for index 400 (`L = 48`,
  `seed (48)`), to be proposed upstream; (2) whether v0.1 demo accounts rotate or stay; (3)
  12-word phrases: reject, warn, or require a new 24-word phrase for the post-quantum account;
  (4) an independent key generation (reference C) reproducing the vectors.

References: pqhd specification and registry (github.com/pqdh/pqhd, v0.1.0, last commit
2026-10-12); BIP-32, BIP-39, BIP-44, BIP-85 (v2.1.0, application numbers
`m/83696968'/{app_no}'/...`); SLIP-44 row `9004 | STRK | StarkNet`; SNIP-1; community.starknet.io
/t/1230 and /t/116448; quantum.starkware.co/roadmap; @noble/post-quantum 0.6.1; cosmos/cosmos-sdk
pull request 26872; Cardano CIP-105; `contracts/docs/key-backup-v0.md`.

## Copyright

Copyright and related rights waived via [MIT](../LICENSE).
