---
snip: $SNIP_ID
title: Falcon-512 keys from a BIP-39 mnemonic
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
     before a pull request; the URL of that thread goes here when it exists. The SNIP number is
     assigned by the SNIP editors. -->

> Draft, not submitted. Written 2026-11-22 and revised 2026-12-15 in the starknet-pq-account
> repository for discussion. Nothing here is a Starknet standard. Experimental and not audited:
> keys derived under this draft are for testnets only.

## Simple Summary

A wallet that holds a user's 24 BIP-39 words derives the account's Falcon-512 key from those words
on a fixed hardened path, so that any other wallet given the same words derives the same key.

## Abstract

Starknet post-quantum accounts (for example the hybrid STARK-curve ECDSA + Falcon-512 account in
this repository) hold a Falcon-512 public key on-chain. This proposal defines how the matching
private key is derived from the BIP-39 mnemonic the user already backs up:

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
is the one the verifiers in this repository already use.

The registry entry 400 is currently `reserved`, and pqhd states that reserved entries must not be
derived. This draft therefore fixes a provisional output length (48 bytes) and a provisional key
generation function, and says so. See "Registry status" and "Security Considerations".

## Motivation

A hybrid account needs two private keys. Wallets today back up one key with one mnemonic. If every
wallet derives the Falcon key from the words in its own way, a user who restores the words in
another wallet gets a different Falcon key and cannot sign for the account. StarkWare's quantum
roadmap lists "Wallet support, key management, audits and adoption" as the work that remains for
post-quantum accounts (quantum.starkware.co/roadmap, last updated 24 November 2026).

The classical side already shows the cost of not agreeing early: the 2022 forum thread "Account
keys and addresses derivation standard" (community.starknet.io/t/1230) proposed
`m/44'/9004'/0'/0/index`, and Braavos noted there that Argent X and Braavos derive the master node
differently, which is why the same words give different Starknet accounts in the two wallets to this
day. A post-quantum key should not repeat that.

The divergence has already started on the post-quantum side. Since Krusty KMS v4.1.0
(starknet-innovation/krusty-kms, 2026-12-07), the key manager used by the Bramble wallet derives
Starknet post-quantum account keys from the BIP-39 seed through SLIP-0021
(`m/"Starknet post-quantum account"/<scheme label>/u32be(i)`), with a 32-byte Falcon-512 key
generation seed `HMAC-SHA512(K, "Falcon-512 keygen")[0..32]` and the fn-dsa-kgen 0.4.0 key
generation (crates/kms/src/pq_account.rs). This draft and Krusty KMS give different Falcon keys for
the same words. Neither is wrong; two wallets that pick different ones cannot restore each other's
post-quantum accounts. A shared SNIP is the place to settle on one.

A wrong derivation is also a safety problem for accounts that support key rotation. As noted in the
review of this repository's migration write-up (community.starknet.io/t/116448, post 2): if a
wallet rotates to a key it cannot sign for, for example because two backup profiles give different
Falcon keys from the same words, the account is stuck.

As of 2026-12-15 no SNIP or open SNIP pull request defines a post-quantum key derivation for
Starknet (starknet-io/SNIPs: 39 SNIP files, open pull requests #177 to #181). The closest items are
SNIP-32 (Keccak syscall, motivated by Falcon verification cost), SNIP-44 (STRK20 viewing key
derivation, open pull request #177, which states it "does not introduce a separate HD path"), the
Krusty KMS derivation above, which is documented in code but not proposed as a standard, and the
open question in /t/116448 post 1 whether to standardise the Falcon derivation.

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
  share no secret beyond the seed (pqhd "Key separation");
- scheme numbers come from a public registry, not from each chain.

pqhd is proposed for Cosmos SDK ML-DSA-65 accounts (cosmos/cosmos-sdk pull request 26872, open,
last updated 2026-12-10) and is the basis of a Tezos tz5 derivation draft by the same author. It is
itself a draft (v0.1.0); this proposal inherits that status.

### pqhd and the Krusty KMS derivation compared

Both start from the BIP-39 seed and keep the post-quantum key apart from the STARK key. They differ
in where the tree lives and who numbers the schemes:

- Tree. pqhd uses the secp256k1 BIP-32 tree under BIP-85; Krusty KMS uses SLIP-0021, whose master
  key `HMAC-SHA512("Symmetric key seed", S)` shares nothing with BIP-32's `"Bitcoin seed"`. The
  SLIP-0021 path has no elliptic-curve nodes, so the pqhd warning about extended public keys (a
  quantum attacker who sees an xpub on the path recovers the scalar below it) does not arise there.
  pqhd answers the same risk by forbidding xpub and xprv export for any node on its paths.
- Scheme numbers. pqhd takes them from a cross-chain registry; Krusty KMS uses a Starknet label
  per scheme, and its scheme ids (`1` SLH-DSA-BLAKE2s-128s, `2` Falcon-512) are the ids its
  account stores.
- Key generation input. pqhd with `L = 48` feeds 48 bytes to a round-3 style SHAKE256-seeded key
  generation (see below); Krusty KMS feeds 32 bytes to fn-dsa-kgen 0.4.0 through its own SHAKE256
  stream.

This draft proposes pqhd for the cross-chain registry and because the same BIP-32 and BIP-85 code
already serves other chains in multi-chain wallets. Documenting the Krusty KMS derivation as the
Starknet profile instead is a reasonable outcome too; the forum discussion should decide between
them before either is used for mainnet keys.

### Why hardened BIP-32 under BIP-85, not a new HD scheme

pqhd reuses the secp256k1 BIP-32 tree every multi-chain wallet has, and BIP-85 turns a child key
into application entropy. A new "Falcon HD" construction with its own HMAC key would be one more
thing for every wallet to implement and test. Cardano's CIP-105 made the same trade-off on the
classical side: it added roles under the existing 1852' tree instead of a new purpose, citing
hardware wallet implementations. Krusty KMS already derives BIP-85 children
(`m/83696968'/39'/0'/24'/index'`) for its Bitcoin vault keys, so the BIP-85 step exists in at
least one Starknet wallet stack today.

### Why 48 bytes of DRNG output

The Falcon-512 key generation used by this repository and its browser demo,
`falcon512.keygen(seed)` of @noble/post-quantum 0.6.1, takes exactly 48 bytes of seed and feeds
them to a SHAKE256 stream that drives the NTRU polynomial sampler. This is the shape of the Falcon
reference C code (`shake256_init_prng_from_seed`, then `falcon_keygen_make`), and the two produce
byte-identical key pairs from the same 48 bytes (see "Test vectors"). Algorand's
mnemonic-to-Falcon derivation (algorandfoundation/falcon-signatures, archived 2026-11-10) also
expands to 48 bytes and seeds the reference key generation through SHAKE256. pqhd notes that
FN-DSA key generation "consumes a variable amount of randomness, so its entries may need to read
the DRNG stream on demand instead of a fixed `L`"; with a fixed 48-byte seed the variable part is
drawn from the SHAKE256 stream inside key generation, so `L` stays fixed. 48 bytes is also the `L`
the pqhd registry uses for the 128-bit SLH-DSA parameter sets. The pqhd registry has not defined
`L` for index 400 (see below); 48 is this draft's provisional value.

### Why registry index 400, and why not a Starknet-private index

The pqhd registry assigns index 400 to FN-DSA-512 in family block 4 (FN-DSA, FIPS 206). pqhd
indices are append-only and never reused, so a Starknet-private index in block 4 would collide with
a future registry assignment, and an index outside block 4 would misname the scheme. Using the
reserved index with a provisional `L` is the choice that stays compatible with the registry if the
entry is activated with `L = 48` and a seed-based key generation, and that is easy to retire if the
registry chooses a different layout (a new key would then be installed by key rotation, see
"Backwards Compatibility").

### Account and index

Starknet wallets number accounts in the classical path (`m/44'/9004'/0'/0/i` in Argent X / Ready
and Braavos, `m/44'/9004'/i'/0/0` in Xverse). This draft maps that account number to the pqhd
`account'` level and uses `index'` as a key generation counter for the same account, starting at
0. A wallet that rotates the Falcon key of an account (for example after a change of key
generation procedure) moves to `index + 1` and keeps the same words.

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
   skip to the next index (pqhd Step 2). Some BIP-32 libraries skip in some of these cases (for
   example @scure/bip32 1.7.0 `deriveChild` throws when `parse256(IL) >= n` but returns the child
   at `index + 1` when the child key is zero), so an implementation SHOULD check the index of every
   derived child. Let `k` be the 32-byte private key at the leaf.
4. Entropy. `entropy = HMAC-SHA512(key = "bip-entropy-from-k", msg = k)`, 64 bytes (BIP-85).
5. Expansion. `output = SHAKE256(entropy)[0..48]` (BIP-85-DRNG-SHAKE256 with `L = 48`).
6. Key generation. `(pk, sk) = Falcon-512 KeyGen(output)`, where KeyGen is the round-3 Falcon key
   generation seeded through SHAKE256: the 48 bytes initialise a SHAKE256 stream that supplies every
   random value of the NTRU key generation, as `shake256_init_prng_from_seed(output)` followed by
   `falcon_keygen_make(logn = 9)` in the Falcon reference implementation (Falcon-impl-20211101),
   and as `falcon512.keygen(output)` in @noble/post-quantum 0.6.1. `pk` is the 897-byte Falcon-512
   public key (`0x09 || 512 x 14-bit coefficients`), `sk` the 1281-byte secret key. The key
   generation procedure is part of this profile; see "Security Considerations".
7. Erasure. `seed`, every intermediate key and chain code, `k`, `entropy`, `output` and `sk` are
   secret and SHOULD be erased after use.

### On-chain public key encoding

The account stores `pk` as 29 felts: the NTT of the public polynomial `h`, packed 18 coefficients
per felt (9 in the low 128 bits, 9 in the high bits) with the last felt holding 8, in the NTT
ordering of the Falcon reference implementation. This is the layout of `publicKeyFelts` in
`signer/falcon_adapter.mjs` and of the verifiers in `contracts/src`, unchanged by this proposal. A
wallet restoring from the mnemonic SHOULD compare the 29 derived felts with the key the account
stores before it signs anything.

### Classical key

The STARK-curve ECDSA key of the account is out of scope and MUST keep the derivation the account
already uses. For reference, the classical derivations wallets publish today (as of 2026-12-14):

| Wallet | Classical key |
| --- | --- |
| Argent X / Ready | the words give an Ethereum key (`m/44'/60'/0'/0/0`); that key is the master seed for `m/44'/9004'/0'/0/i`, then `grindKey` (argent-x source, profile `argentx` in `contracts/docs/key-backup-v0.md`) |
| Braavos | BIP-32 from the BIP-39 seed, `m/44'/9004'/0'/0/i`, then `grindKey`, as computed by the Braavos browser extension 4.19.6 for new accounts (profile `braavos`); the Braavos mobile app was not checked |
| Xverse | BIP-32 from the BIP-39 seed, `m/44'/9004'/i'/0/0`, then `grindKey` (secretkeylabs/xverse-core, starknet/utils.ts) |
| OKX Wallet | an Ethereum key at `m/44'/60'/0'/0/0`, its 32 bytes used as the BIP-32 master seed for `m/44'/9004'/0'/0/i` (okx/js-wallet-sdk, coin-starknet) |

### Registry status

As of 2026-12-15 the pqhd registry (registry/registry.json, version 0.1.0, last changed
2026-10-12) lists index 400 as `FN-DSA-512`, status `reserved`, with the note "Reserved pending a
final FIPS 206; output_bytes and inputs are not yet defined", and the pqhd specification says that
reserved entries "MUST NOT be derived". The pqhd Python reference refuses scheme 400 for that
reason, and the Cosmos SDK implementation rejects the reserved FN-DSA indices. The one open pull
request on the registry repository (#7, 2026-12-04) concerns other schemes. This profile is
therefore not a conforming pqhd derivation yet. It uses the reserved index with a provisional
`L = 48` and a provisional, pinned key generation, for test networks and for review. Before any
mainnet use, one of the following must happen, and the profile must be revised to match:

- the registry activates index 400 with `L = 48`, input `seed (48)` and a seed-based key
  generation that matches the one above, in which case keys stay the same; or
- the registry activates index 400 with a different layout or key generation (for example the
  final FIPS 206 FN-DSA key generation), in which case keys derived under this draft differ from
  the conforming keys and accounts move to the new key by rotation (`index + 1`, or the registry's
  new scheme index).

A pull request to the pqhd registry proposing the `seed (48)` layout for index 400 is the natural
companion of this SNIP; it has not been opened.

### 12-word mnemonics

pqhd requires 24 words, and so does this profile: implementations MUST reject 12, 15, 18 and
21-word phrases, with no override. Keys derived from a shorter phrase under this path would not be
recoverable by a conforming wallet, which is the failure this proposal exists to prevent. Many
Starknet wallets create 12-word phrases today. How such a wallet adds a post-quantum key (for
example by creating a separate 24-word phrase for it) is an open question for wallet teams.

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
  whichever matches the key stored on-chain. (b) Rotation: the account's Falcon key rotation
  installs the key of this profile; the rotation carries a hybrid signature by the new key pair
  over the new pair (domain `starknet-pq-rotate-v1`), so a wrong derivation cannot be installed.
  This draft recommends (a) for wallets and keeps (b) for the existing demo accounts, because
  rotation costs a transaction and v0.1 never reached a mainnet account.
- Keys from the Krusty KMS derivation (see "Motivation") are not compatible either; an account
  created by one cannot be restored by the other.
- The classical key, the account, the verifiers and the signature format are not affected.

## Implementation

Reference implementation (non-normative), in this repository under `signer/`:

- `pqhd.mjs`: the pqhd derivation (steps 1 to 5 for any coin type, scheme and `L`), started from the
  Tezos kit of the same author; walks the hardened path one level at a time, fails on a skipped
  index and zeroes each node's private key and chain code once its child exists. It passes the
  nine pqhd registry test vectors for scheme 200 (ML-DSA-44), including the registry's public key
  hashes.
- `pqhd_falcon.mjs`: this profile (`deriveFalconSeed`, `deriveFalconKeys`, `falconPath`) and a
  command line that reads the words from standard input (line 1, optional passphrase on line 2):
  `node pqhd_falcon.mjs --account 0 --index 0 < phrase.txt` prints the path, the SHA-256 of the
  public key and the felt count; the secret key only with `--secret`, with a warning.
  `--mnemonic` and `--passphrase` exist for the public test phrase and print a warning, since
  arguments end up in shell history and the process list.
- `pqhd_falcon_vectors.mjs`: regenerates the vector file below.
- `test/pqhd_falcon.test.mjs` (`npm run test:pqhd`, also run in CI): registry vectors, the
  Starknet vectors, determinism, the v0.1 mismatch, the pqhd rules, the skipped-index failure, the
  wiping of every node on the path and the command line (27 tests).
- `test/falcon-ref/`: the cross-checks of "Test vectors" (a C program built against the Falcon
  reference implementation, its comparison script, and a script that recomputes steps 1 to 5 with
  the pqhd Python reference). They need a C compiler and the downloaded sources, so they are not
  part of `npm test`.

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

Independent reproduction (2026-12-15):

- Steps 1 to 5: the pqhd Python reference (pqdh/pqhd `reference/python/pqhd.py`, called through
  its `bip39_seed`, `bip85_entropy` and `drng` functions because its `derive` refuses the reserved
  index) gives the same BIP-39 seed, BIP-85 entropy and 48-byte output for all 5 cases.
- Step 6: the Falcon reference implementation (Falcon-impl-20211101.zip from falcon-sign.info,
  `shake256_init_prng_from_seed` + `falcon_keygen_make`, logn 9, gcc 13.3.0) gives public and secret
  keys byte-identical to `falcon512.keygen` for the 5 vector outputs and for 100 further 48-byte
  seeds (105 of 105). The reference implementation's own known-answer self-test passed in the same
  build.

## Security Considerations

- Key generation is implementation-defined. The Falcon round-3 specification does not pin every
  step of key generation. @noble/post-quantum says so in its source: "all keys are
  implementation-specific", and "we cannot use any key derivation schemes here: same seed will
  return different keys in different implementations" (`falcon.js`, header comment). For this
  profile the two implementations checked (the Falcon reference C code and @noble/post-quantum
  0.6.1) agree byte for byte on 105 seeds, which makes the key reproducible from published code. A
  different Falcon or FN-DSA implementation may still produce a different key from the same 48
  bytes; Krusty KMS's fn-dsa-kgen is one example of a different key generation input and stream.
  A wallet MUST use a key generation that reproduces the vectors, and a change of key generation
  procedure is a change of key that accounts handle by rotation, not by re-deriving.
- FIPS 206 is not final. NIST's post-quantum standardization page (updated 27 October 2026, read
  2026-11-22) states that Falcon "will be published in FIPS 206 (in development)", and no public
  draft was found on csrc.nist.gov as of 2026-11-22. A re-check on 2026-12-15 could not reach csrc.nist.gov (HTTP 503);
  no report of a published draft was found elsewhere. The round-3 key generation pinned here uses
  floating-point arithmetic, and the final FN-DSA key generation may differ from it. In that case
  the pqhd registry will define the conforming layout for index 400 and keys under this draft will
  differ from it. This is the main reason the draft is testnet-only.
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
- Memory hygiene. JavaScript cannot guarantee erasure. The reference implementation zeroes the
  byte arrays it can reach: `seed`, `k`, `entropy`, `output` (also when key generation throws), the
  private key bytes and chain code of all seven BIP-32 nodes on the path, and `sk` in the command
  line. Copies it cannot reach stay in memory until garbage collection: the mnemonic and passphrase
  strings, the BIP-32 private keys held as bigints and the HMAC outputs inside @scure/bip32, and,
  inside `falcon512.keygen`, the SHAKE256 state seeded with `output`, rejected candidate
  polynomials and bigint and floating-point intermediates. A wallet that needs erasure SHOULD
  implement the profile in a language with explicit memory control and erase `seed`, every
  intermediate key and chain code, `k`, `entropy`, `output` and `sk` after use.
- Command line. Secrets passed as arguments end up in shell history and the process list, and a
  printed secret key stays in terminal scrollback. The reference command line reads the words from
  standard input and warns when `--mnemonic`, `--passphrase` or `--secret` is used; it is a test
  tool, not a wallet.
- Rotation safety. Because a wrong derivation would strand the account, the accounts in this
  repository require a proof of possession by the new key pair for every rotation. This profile
  does not remove that requirement.
- Hardware wallets. The path has six hardened levels, within BIP-32 limits; the 48-byte output can
  be derived on a device that implements BIP-32 and SHAKE256. Falcon key generation itself needs
  floating-point or fixed-point arithmetic on the device and is outside this proposal.

## History

- 2026-11-22: draft v0, written in the starknet-pq-account repository, not submitted.
- 2026-12-15: revision. Title shortened to the SNIP-1 limit. Independent reproduction of the
  vectors (pqhd Python reference for steps 1 to 5, Falcon reference C code for step 6). The
  reference implementation fails on a skipped BIP-32 index, zeroes every node on the path, reads
  the words from standard input and no longer has a 12-word mode. Added the Krusty KMS derivation
  as prior art, the classical derivations of Xverse and OKX Wallet, and re-checked the registry,
  FIPS 206 and roadmap status.
- Open questions for wallet teams and reviewers: (1) pqhd or the Krusty KMS derivation as the one
  Starknet profile; (2) the pqhd registry layout for index 400 (`L = 48`, `seed (48)`), to be
  proposed upstream; (3) whether v0.1 demo accounts rotate or stay; (4) how wallets with 12-word
  phrases add a post-quantum key.

References: pqhd specification and registry (github.com/pqdh/pqhd, v0.1.0, last commit
2026-10-12); BIP-32, BIP-39, BIP-44, BIP-85 (v2.1.0, application numbers
`m/83696968'/{app_no}'/...`); SLIP-0021; SLIP-44 row `9004 | STRK | StarkNet`; SNIP-1;
community.starknet.io /t/1230 and /t/116448; quantum.starkware.co/roadmap; Falcon reference
implementation (falcon-sign.info, Falcon-impl-20211101); @noble/post-quantum 0.6.1;
starknet-innovation/krusty-kms (v4.1.0 and later, crates/kms/src/pq_account.rs);
cosmos/cosmos-sdk pull request 26872; Cardano CIP-105; `contracts/docs/key-backup-v0.md`.

## Copyright

Copyright and related rights waived via [MIT](../LICENSE).
