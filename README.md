# starknet-pq-account

[![tests](https://github.com/0xjuno/starknet-pq-account/actions/workflows/ci.yml/badge.svg)](https://github.com/0xjuno/starknet-pq-account/actions/workflows/ci.yml)

Move an existing Starknet account (OpenZeppelin, Argent / Ready, Braavos) to post-quantum
signatures without changing its address or funds, back up both keys with one mnemonic, and sign
from the browser.

> **Experimental. Unaudited. Testnet only.** Do not hold real funds with these contracts.

**Live:** [demo page](https://0xjuno.github.io/starknet-pq-account/) (press "Use the public demo account") | [migrate your own Sepolia account](https://0xjuno.github.io/starknet-pq-account/challenge.html) | [coverage board](https://0xjuno.github.io/starknet-pq-account/coverage/)

**Check it in three lines** (Node.js 24, no Scarb, no wallet key; the two checks only read Sepolia,
nothing is signed or sent):

```sh
git clone https://github.com/0xjuno/starknet-pq-account && cd starknet-pq-account
(cd signer && npm install --no-package-lock --no-audit --no-fund)
node scripts/release_manifest.mjs --chain && node signer/backup_fixtures_check.mjs
```

![Demo: restore both keys from the public demo words, send a hybrid-signed transfer, ECDSA-only rejected, lock the keys with a passkey](docs/media/demo.gif)

- Fresh test accounts on eleven wallet classes in use on mainnet (Argent 0.3.0 to 0.5.0, Xverse, OKX, Braavos 1.0 to
  1.2, two OpenZeppelin classes) were migrated on Sepolia.
- Of the 686 BTC delegated in Starknet staking on November 16, 2026, 631 BTC (92.0%) sat in
  accounts this kit migrates today, including all ten largest delegators.
- Measured again on November 21, 2026 (631.1 of 686.0 BTC, 92.0%) and December 15, 2026 (341.8
  of 396.3 BTC, 86.3%, all ten largest delegators still migratable). Between the two, delegated
  BTC fell from 686.0 to 396.3 as large SolvBTC delegations left; the BTC that left sat in
  migratable accounts (631.1 to 341.8) and the BTC the kit cannot migrate stayed at 54.5 (54.9
  before). The figure is taken weekly and shown on the
  [coverage board](https://0xjuno.github.io/starknet-pq-account/coverage/).
- In two samples of 400 accounts that sent mainnet transactions (October 19 and November 16,
  2026), 90.5% and 87.5% use a class this kit migrates. See [`contracts/docs/wallet-coverage.md`](contracts/docs/wallet-coverage.md).
- From November 21, 2026 that sample is a fixed 24 hour window of sampled blocks, which leans
  further toward frequent senders: 74.3% of the 191 senders seen that day, and 79.3% of the 400
  inspected on December 15, 2026 (517 seen in 2,000 sampled blocks, none failed). The weekly values
  and the definition are on the [coverage board](https://0xjuno.github.io/starknet-pq-account/coverage/).
- A validator's staker and operational accounts were migrated in place while staking on Sepolia,
  and attested with the hybrid signature the next epoch. See [`contracts/docs/validators.md`](contracts/docs/validators.md).
- With the Provably Fast small verifier from the StarkWare and Starknet Foundation Falcon
  challenge, integrated by [Ryan Williams](#credits), a hybrid transfer uses 29.6M L2 gas instead
  of 53.9M (-45%). The small verifier is optional: the default stays the OpenZeppelin baseline
  until a review covers the patch.
- StarkWare's [post-quantum roadmap](https://quantum.starkware.co/roadmap?record=R11) (last
  updated 2026-11-24) lists in-place migration of existing accounts (R11, "Demonstrated on
  testnet") and cites this project's forum post and a Sepolia transaction as its sources.

Start here: wallet teams, the [wallet integration guide](contracts/docs/wallet-integration.md);
contract developers, [checking signatures from migrated accounts](contracts/docs/integration.md);
validators, [migrating staker and operational accounts](contracts/docs/validators.md); security
reviewers, [SECURITY.md](SECURITY.md) and the proposed review scope.

**Try it:** [0xjuno.github.io/starknet-pq-account](https://0xjuno.github.io/starknet-pq-account/)
and press "Use the public demo account". The page restores both keys inside the tab and sends a
hybrid-signed Sepolia transfer. The demo account was migrated before 2026-10-19, so it still runs
an earlier account class (see [Security notes](#security-notes)).

**Check the build too:** these commands only build and read; nothing is signed or sent.
Requirements: Scarb 2.18.0, Node.js 24.

```sh
git clone https://github.com/0xjuno/starknet-pq-account && cd starknet-pq-account
(cd signer && npm install --no-package-lock --no-audit --no-fund)
(cd contracts && scarb build)
node scripts/release_manifest.mjs --check   # built classes = the pinned ones (offline)
node scripts/release_manifest.mjs --chain   # all pinned classes are declared on Sepolia
node signer/backup_fixtures_check.mjs       # the public demo words give the keys stored on the account
```

**Migrate your own account:** [the challenge page](https://0xjuno.github.io/starknet-pq-account/challenge.html)
makes a fresh Sepolia account in your tab, and you move it in place yourself. See
[Migrate your own account](#migrate-your-own-account-challenge).

## Why

StarkWare's own assessment of Starknet accounts:

- "Standard Starknet accounts still sign with elliptic-curve cryptography." ... "Account signing is
  only demonstrated. Its implementations are unaudited, and an ordinary user can't adopt it yet."
  ([StarkWare, 2026-10-13](https://starkware.co/blog/what-chains-can-become-post-quantum/))
- "Existing accounts do not change automatically. Wallet support, signing, key management,
  recovery, custody, audits and adoption remain separate work." "Wallet and custody teams decide
  whether to integrate it." ([StarkWare migration register](https://quantum.starkware.co/migration-register))
- "Starknet accounts can swap their verification logic in place, with the same address and same
  assets" ([StarkWare, 2026-07-20](https://starkware.co/blog/starknets-quantum-edge-starks-and-native-account-abstraction/))

This repository is a working prototype of that migration path for ordinary accounts: the
in-place upgrade, the hybrid signature check, key backup and recovery, and browser signing.

## What is here

| Piece | What it does |
| --- | --- |
| `HybridMigratableAccount` | Thin account class for in-place migration of an existing account, and library-calls a declared verifier class. Argent accounts migrate in one call through Argent's own `upgrade(class_hash, data)` callbacks (`perform_upgrade` from 0.4, `execute_after_upgrade` in 0.3.x); Braavos and OpenZeppelin accounts use `[upgrade, migrate]` in one transaction. Every path requires a hybrid signature by both new keys, so a wrong key reverts the migration instead of locking the account. The verifier, the Falcon key and the ECDSA key can each be replaced later by a hybrid-signed self-call, with the same kind of check (see Security notes). |
| Wallet integration kit | [`signer/pq_account_kit.mjs`](signer/pq_account_kit.mjs): `inspectAccount` tells which wallet an address is and whether it can move today (Argent owners and guardians, Braavos hardware signers and multisig); `migrationCalls` builds the transaction for that wallet and `executeMigration` sends it after checking the signing Account is on Sepolia; `HybridSigner` signs afterwards with starknet.js; `rotationCalls` and `verifierSwitchCall` build later key and verifier changes. Only verifier classes in `KNOWN_VERIFIERS` (or the caller's own `allowedVerifiers`) are accepted, and only the pinned migratable classes. Everything that sends or signs refuses any chain but Sepolia ([`wallet-integration.md`](contracts/docs/wallet-integration.md)). |
| `HybridPoseidonAccount`, `HybridShakeAccount` | Full hybrid accounts, also used as verifier classes: a transaction passes only if BOTH a STARK-curve ECDSA signature and a Falcon-512 signature verify over the same hash. |
| `HybridShakeVerifierPfSmall` | The optimized verifier class of release `testnet-v1` (`PQ_VERIFIER=shake-pf-small-v1`): the same SHAKE-256 Falcon-512 check with the Provably Fast `fj_dee1326c` patch from the StarkWare and Starknet Foundation Falcon challenge, about 45% less L2 gas per transfer than `HybridShakeAccount` (29.6M against 53.9M). Chosen because it is the cheapest variant that fits in a Sepolia block when declared ([`bench/pf04`](bench/pf04/README.md)). The unpatched `HybridShakeAccount` stays the default until a review covers the patch. |
| `HybridShakeVerifierFalcon1024` | Falcon-1024 (NIST level 5) verifier class for `HybridMigratableAccountV2`, on the Provably Fast Falcon-1024 record `fk_29560355`: 51.3M L2 gas mean validation, 54.6M worst, 4.43e9 declare (76% of a block). A V2 account moves to it, or back, with `set_pq_key`; declared on Sepolia from a scarb 2.22.0 build (`0x647ae0aa…`), the page's Falcon-1024 demo account uses it, and a Falcon-512 account moved to it with `[upgrade V2, set_pq_key]` for 115.7M L2 gas ([`bench/pf14`](bench/pf14/README.md), [scheme-switch.md](contracts/docs/scheme-switch.md)). |
| `HybridMlDsa44Verifier`, `MlDsa44KeySetup` | ML-DSA-44 (FIPS 204) for `HybridMigratableAccountV2`, on the Provably Fast record `mj_2e2f9dde`. Verifying from scratch costs about 170M, over the 100M validation cap, so the setup class computes the key-only part (tr, the expanded matrix A-hat) once, when `set_pq_key` or `migrate` installs the key, and stores it in the account; the verifier reads it. 40.6M L2 gas worst validation; 3.78e9 declare (65% of a block) for the verifier, 2.01e9 for setup. Declared on Sepolia from a scarb 2.22.0 build, with Argent, Braavos and Falcon-512 accounts moved to it; a move costs about 459M L2 gas and 45K L1 data gas, a hybrid transfer 44.7M ([`bench/pf13`](bench/pf13/README.md)). |
| `FalconOnlyVerifierPfSmall`, `FalconOnlyVerifierFalcon1024` | PQ-only mode (ARCH-01): Falcon alone, no ECDSA check, for `HybridMigratableAccountV2`. Entered and left with `set_pq_key`. Saves about 63–69K L2 gas per validation. Not recommended before a verifier review (PF-08); built and tested only, not declared ([pq-only.md](contracts/docs/pq-only.md)). |
| `VerifierSwitchGuard` | Lets a migrated account change its verifier without locking itself: the switch reverts unless the new verifier accepts the switch transaction's own signature (`switchVerifier` in the kit, [`bench/pf06`](bench/pf06/README.md)). |
| Release manifest | [`release/testnet-v1.json`](release/testnet-v1.json) pins every deployed class to its artifacts, sources and toolchain, and [`release/testnet-v2.json`](release/testnet-v2.json) the scarb 2.22.0 declarations (`HybridMigratableAccountV2`, the ML-DSA-44 verifier and setup, the Falcon-1024 verifier), and [`release/testnet-v1.1.json`](release/testnet-v1.1.json) the `testnet-v1` classes built with scarb 2.22.0, the candidate build for an independent review (not reviewed yet; declared on Sepolia, with five wallet migrations and the guarded switch repeated on it); `scripts/release_manifest.mjs --check` (offline) and `--chain` (Sepolia, read-only) verify them (`--release testnet-v2` for the second). See [`release/README.md`](release/README.md). |
| Key backup profile | One BIP39 mnemonic restores both keys. For an Argent X / Ready account, the classical key follows Argent's own derivation (checked against argent-x test vectors), so the words the user already has restore the current key and the new Falcon key. See [`contracts/docs/key-backup-v0.md`](contracts/docs/key-backup-v0.md); Falcon-1024 and ML-DSA-44 keys: [v0.2](contracts/docs/key-backup-v0.2.md). |
| Browser signer | Falcon-512 and Falcon-1024 signing in the browser with [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum) (pure JS), converted by `signer/falcon_adapter.mjs` into the layout of the standard SHAKE-256 on-chain verifier. Demo page: [`docs/index.html`](docs/index.html). |
| Passkey lock | After one restore from the words, the page can lock the 64-byte seed with a passkey: AES-GCM under a key derived (HKDF-SHA256) from the passkey's WebAuthn PRF output, stored in that browser only. Later visits unlock with Face ID, fingerprint, Windows Hello or a security key; the words stay the backup. |
| Demo scripts | Sepolia scripts for deployment, migration, negative tests, backup/recovery and the browser path (`signer/`). |
| Quantum emergency recovery (research) | [`recovery/`](recovery/): a Cairo program that derives a wallet's Starknet key from a BIP39 seed (Braavos and Argent X derivations) so that knowledge of the seed can be proven with a STARK, for accounts that never migrated. CI generates and verifies Stwo proofs of both derivations for a public test mnemonic; zero knowledge, which a real seed needs, is still open. See its README. |

## Repository map

| Folder | What is in it |
| --- | --- |
| `contracts/` | Cairo account and verifier classes, their tests (`scarb cairo-test`), and the design notes in `contracts/docs/` |
| `signer/` | Node.js wallet kit, browser signer, Sepolia demo and migration scripts, read-only mainnet surveys (`signer/survey/`) |
| `release/` | Pinned release manifests for `testnet-v1`, `testnet-v1.1`, `testnet-v2` and `testnet-v2.1`, and Sepolia evidence for `testnet-v1`, `testnet-v1.1` and `testnet-v2.1` |
| `recovery/` | Research: the Cairo program for quantum emergency recovery (see [What is here](#what-is-here)) |
| `bench/` | Gas and correctness benchmarks, one folder per work item (`arch01`, `pf01`, `pf03`, `pf04`, `pf06`, `pf13`, `pf14`) |
| `docs/` | GitHub Pages: demo page, challenge page, coverage board, the list of migrated challenge accounts, demo GIF |
| `scripts/` | Release checks, page builder, coverage board data and gate, compatibility scanner, repository rules and merge gate |
| `rules/` | Rules the CI lint job checks on every pull request |
| `vendor/` | Third-party verifier code and the Provably Fast patches; sources and patches are listed in [`NOTICE.md`](NOTICE.md) |

## How migration works

```mermaid
sequenceDiagram
    participant W as Wallet (ECDSA key + Falcon key)
    participant A as Account 0x... (same address throughout)
    participant V as Verifier class (ECDSA + Falcon-512)
    W->>A: tx 1, signed with the existing ECDSA key<br/>upgrade(HybridMigratableAccount) + migrate(keys, verifier, proof)
    A->>V: library_call: proof = hybrid signature by both new keys
    Note over A: class replaced in place, funds and nonce unchanged<br/>wrong key: the whole transaction reverts
    W->>A: tx 2, signed with ECDSA AND Falcon
    A->>V: library_call is_valid_signature(tx_hash, signature)
    V-->>A: VALID only if both signatures verify
    W--xA: ECDSA-only signature (forged by a quantum attacker): rejected in __validate__
```

The diagram shows the Braavos and OpenZeppelin form. The two calls run in one transaction, so
there is no moment where the account is upgraded but unprotected. Wallets keep the classical key
under their own storage, so the key is passed in together with a proof that the owner holds both
keys:

| Wallet | Migration transaction, signed with the wallet's current key |
| --- | --- |
| Argent / Ready 0.4, 0.5; Xverse | `upgrade(HybridMigratableAccount, MigrationData)`: Argent checks SRC6 on the new class and library-calls its `perform_upgrade`, which replaces the class and registers both keys in the same call |
| Argent 0.3.0, 0.3.1; OKX | Same call. Argent replaces the class itself, then library-calls `execute_after_upgrade` with the same data |
| Braavos 1.0 to 1.2, OpenZeppelin | `[upgrade(HybridMigratableAccount), migrate(ecdsa_key, falcon_key, verifier, proof)]` |

`proof` is a hybrid signature over `poseidon(["starknet-pq-register-v1", ecdsa_key, ...falcon_key])`.
It is checked by the verifier after the keys are written; if it fails, the whole transaction
reverts and the old account stays as it was.

## Threat model

| Threat | Covered | How |
| --- | --- | --- |
| A quantum attacker derives the account's ECDSA key | After migration only | Every transaction also needs the Falcon-512 signature. Before migration, and in the bootstrap state between `upgrade` and `migrate`, the ECDSA key alone controls the account (threat model T20, T12). |
| A flaw in the Falcon implementation or in lattice assumptions | Yes | Every transaction also needs the classical ECDSA signature. |
| Lost device or key files | Yes | One 24-word mnemonic restores both keys. |
| Someone else swaps the verifier, rotates keys or upgrades the class | Yes | All of these are self-calls that need a hybrid-signed transaction. |
| The owner rotates to a key they cannot sign with | Yes | The rotation needs a signature by the new key pair and reverts without it. |
| The owner switches to a verifier that cannot read the keys | Partly | The switch checks the transaction's own signature under the new verifier and reverts if it fails; a verifier that fails only on rare inputs passes. |
| Bridges (StarkGate, BTC wrappers), Ethereum settlement, data availability | No | Outside the account; see StarkWare's migration register. |
| Bugs in this code | No | Unaudited. Testnet only. |

The full threat model, with the code behind each row and the remaining risks:
[`contracts/docs/threat-model.md`](contracts/docs/threat-model.md).

## Security notes

Known risks, to be covered by a review before any mainnet use:

- Protections a wallet set up are not carried over. `inspectAccount` lists an Argent guardian
  (recovery and escape) and a Braavos daily withdrawal limit in `drops`, and `migrationCalls`
  refuses to build the transaction unless the caller passes `acceptDroppedProtections: true` after
  showing them to the user. It reports an account with a Braavos hardware or passkey signer, a
  Braavos multisig, several Argent owners or a non-STARK Argent owner as not migratable. Session keys
  and outside execution are not read, so they are lost without notice.
- The kit is Sepolia only: `executeMigration`, `sendSimulated`, the verifier switch and
  `HybridSigner` refuse any other chain id, and there is no option that opens mainnet. Bare-hash
  helpers and scripts with their own signer are outside that guard (`wallet-integration.md`).
- The Falcon-512 verifier (OpenZeppelin cairo-pq-verifiers) is unaudited. The hybrid check keeps
  ECDSA as a second gate.
- The demo page derives and holds keys in page memory, so a compromised page leaks them.
  Production signing belongs inside a wallet.
- Falcon signing is hard to make constant-time, and the JavaScript signer has not been reviewed
  for side channels.
- If a wallet calls `upgrade` without `migrate` in the same transaction, an OpenZeppelin account
  waits in a bootstrap state that accepts one ECDSA-signed `migrate` call (it still needs the
  key-possession proof, but could be front-run once ECDSA is broken), and a Braavos account has
  no usable key at all, because its key is not stored where this class reads it. The kit always
  puts both calls in one transaction, and Argent's upgrade callbacks do both in one call.
- Every migration path checks the key-possession proof. The first OpenZeppelin path,
  `register_falcon_public_key`, registered a Falcon key without it and was removed on
  2026-10-19; Sepolia accounts migrated before that (including the public demo account) still
  run the older class.
- Key rotation and verifier changes are checked too (since 2026-11-02, after a
  [review on the forum](https://community.starknet.io/t/116448/2)). `rotate_falcon_public_key`
  and `rotate_ecdsa_public_key` take a proof: a hybrid signature by the key pair the account
  will hold, over `poseidon(["starknet-pq-rotate-v1", ecdsa_key, ...falcon_key])`.
  `set_verifier_class_hash` checks the transaction's own signature again under the new class.
  Either way a key the owner cannot sign with, or a verifier that cannot read the keys, reverts
  the call instead of locking the account. Before this, both went through unchecked; accounts on
  earlier classes keep that behaviour until they `upgrade`.
- The verifier class decides which signatures pass, including the migration proof, so a hostile
  class passed to `migrate` or `set_verifier_class_hash` would accept anything. The contract cannot
  tell; the kit only accepts pinned class hashes, and wallets should show a verifier change with
  the same warning as `upgrade`. A verifier change only works between classes of the same
  signature scheme; a new scheme needs new keys and a class `upgrade`.
- The storage slots the class writes (`ecdsa_public_key`, `falcon_public_key`,
  `Migratable_verifier_class_hash`) were empty on 48 mainnet accounts across 14 wallet classes
  (`signer/storage_collision_check.mjs`), and `inspectAccount` checks them again before every
  migration.
- `recovery/` is research code and is not zero-knowledge. Never run it on a real seed.

## Cost on mainnet

L2 gas from Sepolia receipts (full transactions, validation included), priced with Starknet
mainnet block 17043179 (2026-10-27 22:00 UTC: L2 gas 18.88 x 10^9 fri, L1 data gas 44.0 x 10^9
fri; STRK at $0.0465, CoinGecko). Fees are what the same transaction would cost at those prices.

| Transfer from | L2 gas | Fee on mainnet |
| --- | ---: | --- |
| OpenZeppelin ECDSA account (baseline) | 1.45M | 0.027 STRK, about $0.001 |
| Migrated hybrid account, Poseidon Falcon verifier | 15.8M | 0.30 STRK, about $0.014 |
| Migrated hybrid account, OpenZeppelin SHAKE-256 verifier | 53.9M | 1.02 STRK, about $0.047 |
| Same account and page, Provably Fast small verifier (`PQ_VERIFIER=shake-pf-small-v1`) | 29.5M | 0.56 STRK, about $0.026 |

The two SHAKE-256 rows are the public demo account sending from the browser page before and after
its guarded switch ([`release/testnet-v1-evidence.json`](release/testnet-v1-evidence.json)).
The 29.6M in the summary at the top comes from other transfers on the same verifier: the Argent
and Braavos accounts in [`bench/pf04`](bench/pf04/README.md) and the clean-checkout run
(29,554,543 to 29,573,956 L2 gas); the 29.5M row is one transfer from the public demo account
(29,546,703). The browser transfer from the public demo account in the results below
([0x2f21884a…](https://sepolia.voyager.online/tx/0x2f21884a1ba148cda0b314262958cd28f1e9dd58c191a2fd4a7e4c344b675b2)),
sent from this release's page, used 28.0M (28,011,927).
Falcon verification alone, measured with snforge, is in [`bench/pf04`](bench/pf04/README.md).

One-time costs:

| Transaction | L2 gas | Fee on mainnet | Source |
| --- | ---: | --- | --- |
| Migration from Argent 0.5.0 / Braavos 1.2.0 (Sierra 1.7.0 classes), small verifier | 48.5–50.3M | about 0.95 STRK, $0.044 | `bench/pf04/sepolia.json`, clean-checkout run |
| Same, OpenZeppelin SHAKE-256 verifier | 70–75M | about 1.41 STRK, $0.066 | `bench/pf04/sepolia.json` |
| Migration from Argent 0.3.1, small verifier | 83.5M | about 1.6 STRK | `bench/pf04/sepolia.json` |
| Guarded verifier switch, either direction | 81–87M | about 1.64 STRK, $0.076 | `bench/pf06`, public demo switch |
| Declare `HybridShakeVerifierPfSmall` (once per network) | 5.44 x 10^9 | about 102.7 STRK, $4.77 (103.5 STRK paid on Sepolia) | `bench/pf04/sepolia.json` |

The guarded switch row is from an earlier account class, before the account checked the switch itself; on the current class the switch used 111.3M L2 gas to small and 143.1M back to the baseline (release `testnet-v1.1`, [`release/README.md`](release/README.md#release-testnet-v11-the-review-candidate-build)).

A switch to small pays for itself after about four transfers. Reproduce with
`node signer/mainnet_cost.mjs` (read-only).

## Results on Starknet Sepolia

| Step | Transaction |
| --- | --- |
| Hybrid account deploy (deploy tx itself hybrid-signed) | [0x18e2ed9d…](https://sepolia.voyager.online/tx/0x18e2ed9d992074cb618cc03b40618bf4de8cd7a057906ede5b96c00d46ce070) |
| In-place migration of an existing OZ account (same address) | [0x75b5c5e2…](https://sepolia.voyager.online/tx/0x75b5c5e20cb189d72f228d033627c863f781b930df07fefefc3f548186aeef0) |
| Hybrid-signed transfer after migration | [0x521ff2b3…](https://sepolia.voyager.online/tx/0x521ff2b341561abb0bc71581a4feaf650311bf0398176b5d7f1dc2c16343d57) |
| Transfer signed with keys restored from the mnemonic | [0x3ba4e173…](https://sepolia.voyager.online/tx/0x3ba4e17369011649b2ec02b97df634dfd7cd417630853300fa94b2f80484c57) |
| Account migrated with the standard SHAKE-256 verifier | [0x32e8ca84…](https://sepolia.voyager.online/tx/0x32e8ca84a51b8c78ca2a625723ee2dc60aae771da6b8ce4e1ad99bbbaccfcdb) |
| Transfer signed in a browser (ECDSA + noble Falcon-512) | [0x75c5bffb…](https://sepolia.voyager.online/tx/0x75c5bffb108e430df5cb92f3b79ba22e419a1be5a75f231bfc15289b965dd80) |
| Public demo account migrated (class with key rotation) | [0x63b59d1c…](https://sepolia.voyager.online/tx/0x63b59d1cf42250241f1c855e633ab359b6a9b5fc1fd3b8c02c0d9a2ce3962c) |
| Argent 0.5.0 account migrated in one call (`upgrade` → `perform_upgrade`) | [0x4a4d508f…](https://sepolia.voyager.online/tx/0x4a4d508ff51b0c64dbb7d4c779974b83835cfd12c6e782e277ed37233ee9d43) |
| Hybrid-signed transfer from the migrated Argent account | [0x15cae4b1…](https://sepolia.voyager.online/tx/0x15cae4b1c075e0769bb0480f4c8bbe1fc3cd46f459ae304ab80db1cadf57a91) |
| Braavos account migrated (`[upgrade, migrate]`) | [0x5ad0f10b…](https://sepolia.voyager.online/tx/0x5ad0f10bc956238502f45b420e00b82e87ba0fa58374b0767acfbfd6df3e908) |
| Hybrid-signed transfer from the migrated Braavos account | [0x1d8a44b1…](https://sepolia.voyager.online/tx/0x1d8a44b12bb51a2b5f74f2af21a1b623ed3c94a9d199a363e7137a2fb234c24) |
| Public demo account switched to the small verifier through the guard | [0xd6518422…](https://sepolia.voyager.online/tx/0xd651842233b8f5448e0453674bef2bd95afa6c2b2cc64850be84b7e7b40547) |
| Browser transfer from the public demo account, validated by small | [0x2f21884a…](https://sepolia.voyager.online/tx/0x2f21884a1ba148cda0b314262958cd28f1e9dd58c191a2fd4a7e4c344b675b2) |
| Braavos 1.2.0 migrated to small from a clean checkout (2026-10-27, when small was the default) | [0x25ca0a05…](https://sepolia.voyager.online/tx/0x25ca0a053a4ffd8dc240845876fd42ca491f24c8753c9404cc8bdec55662118) |
| OpenZeppelin account migrated to the current class `0x5faf94f2…` | [0x6c46221d…](https://sepolia.voyager.online/tx/0x6c46221d56fe476fa2df0a9bb306c7199ec14de1dd95adefe680428b5e595d8) |
| Both keys rotated with proofs (`rotationCalls`, to index 1 of the same words) | [0x6013333d…](https://sepolia.voyager.online/tx/0x6013333d18033249e7b6c835aea5a6cd88a50d27efe6eb656b74eef6c765f76) |
| Transfer signed by the rotated keys | [0x69197cda…](https://sepolia.voyager.online/tx/0x69197cdaf057cb803424e7fbff1177991d70f80f61951f55886593c08db8870) |
| Rotation to a Falcon key nobody holds: reverted (`invalid key proof`), keys unchanged | [0x65824d80…](https://sepolia.voyager.online/tx/0x65824d80561ada8f1e4137cb630556486a5fa9d71e58b2f0f9a608f47a074c7) |
| Verifier switch to the Poseidon class (another scheme): reverted (`verifier rejects`) | [0x2db3ee64…](https://sepolia.voyager.online/tx/0x2db3ee641fc2d3e1fdb8d5e9dfd950add3df0aafd4c96e3b110f672fcec2b4f) |
| Verifier switch to the SHAKE-256 class: accepted, keys and pointer re-checked | [0x7ab2c337…](https://sepolia.voyager.online/tx/0x7ab2c337279ea3723e63685f6d926d2c8f60b7782277a9802afe869011897eb) |

- Migrated account [`0x54370be5…4c41`](https://sepolia.voyager.online/contract/0x54370be5a940849f13c01f269d95d06c57d15495da594f3e01dfb6eebdb4c41):
  balance before 3.974179 STRK, after 3.750300 STRK; the difference equals the migration fee exactly.
- Argent [`0x61228909…023a`](https://sepolia.voyager.online/contract/0x61228909093cb162adc6e487f816a5c5845b219341914bf1ae0b4894c80023a)
  and Braavos [`0x2d21d503…2c43`](https://sepolia.voyager.online/contract/0x2d21d503e80d0725042bde6c2e9be84fad2c7f951e86628f263cc918e2b2c43)
  accounts were deployed from fresh words with each wallet's derivation, then migrated. After
  migration the stored classical and Falcon keys equal the keys derived from those words, and
  each balance dropped by exactly the migration fee.
- The same check on one fresh Sepolia test account of each of eleven wallet classes in active mainnet use
  (Argent 0.3.0, 0.3.1, 0.4.0, 0.5.0; Xverse; OKX; Braavos 1.0.0, 1.1.0, 1.2.0; two OpenZeppelin
  classes), driven only by `pq_account_kit.mjs`: all eleven migrated, matched their words, sent a
  hybrid-signed transfer and rejected an ECDSA-only one. Transactions in
  [`contracts/docs/wallet-coverage.md`](contracts/docs/wallet-coverage.md).
- ECDSA-only transfers from migrated accounts are rejected in `__validate__`.
- Rotation and verifier switches ran on a fresh OpenZeppelin account
  ([`0x54512ad1…9c19`](https://sepolia.voyager.online/contract/0x54512ad1451450e6713db2c7fe6f69638d0fb471d6788c193dfa199ecbb9c19))
  migrated to the current class `0x5faf94f2…9f72` (2026-11-16); after the two reverted calls, a
  final transfer still went through
  ([0x20d22a13…](https://sepolia.voyager.online/tx/0x20d22a1303dc9b5aeb741aecf3c2ad8c2fbb4fa03e0aaab3d774b13824e2318)).
  Rotating both keys used 157M L2 gas, the verifier switch 101M (it now re-reads both keys and
  the pointer after running the candidate). The same run on the 2026-11-02 class is in this
  file's history. Reproduce with `PQ_ROTATION_RUN=<tag> node signer/rotation_sepolia.mjs`.
- A validator migrated while staking: two fresh OpenZeppelin accounts staked 2 STRK, attested
  with ECDSA, migrated in place (staker and operational, same addresses), attested the next
  epoch with the hybrid signature
  ([0x25bd8eb4…](https://sepolia.voyager.online/tx/0x25bd8eb4c80cc907cba701ff89823dad9913e0c102adc3bceaea528f92db72b),
  61.4M L2 gas against 9.4M for the ECDSA one), then unstaked with the hybrid signature. The
  staking contract kept the same addresses and stake throughout. On mainnet, 111 of the 135
  validators staking today have a staker account this kit migrates, but weighted by stake that
  is 52% of STRK and 2% of delegated BTC: the large validators use multisigs, which this repo
  does not cover. Details in [`contracts/docs/validators.md`](contracts/docs/validators.md).
- Declaring the thin migratable class costs about 4 STRK on Sepolia, against about 51 STRK for a
  full hybrid class, because verification is shared through a library call.
- Signatures from `@noble/post-quantum` were cross-checked against an independent Python
  computation and pass the Cairo SHAKE-256 verifier (`contracts/src/tests_browser.cairo`).
- Passkey lock, tested end to end in headless Edge with a CDP virtual authenticator (CTAP2,
  user verification, PRF): restore from words, lock, reload, unlock with the passkey, send
  ([0x70e467c5…](https://sepolia.voyager.online/tx/0x70e467c5c159390aea87a496b27f4bc69cb5b6462c6918d7050900eca7c8a67)).
  Reproduce with `node signer/passkey_e2e.mjs`.
- STRK20 privacy pool compatibility is analysed in
  [`contracts/docs/strk20-compatibility.md`](contracts/docs/strk20-compatibility.md); an end-to-end
  run still needs a Sepolia proving service.

### Public demo account

Sepolia only. These 24 words are published on purpose so anyone can try the page; the account
holds test STRK with no value and is refilled from time to time. Never paste a real wallet's words
into any web page.

```text
clip west volume icon sibling act dirt easily magnet fuel rigid robust lunar pause deer crisp reunion slogan wrist choice wisdom scene blossom salt
```

Account: [`0x343e3df5…c0db`](https://sepolia.voyager.online/contract/0x343e3df576edca452f2cc6ac5247fc38a3641912f545e25468e3b7e7de1c0db)
(the page fills the words in for you with "Use the public demo account"). Since 2026-10-27 it
uses the small verifier; the page shows the verifier under "Verifier". The page built before that
switch still works, since signing does not depend on the verifier. `node signer/backup_fixtures_check.mjs`
checks, read-only, that these words still give the keys stored on the account.

### Migrate your own account (challenge)

[`docs/challenge.html`](docs/challenge.html), built from `signer/challenge.template.html`. Sepolia
only. The page never asks for a wallet or for existing words: it makes 24 new words in the tab,
shows them once, and saves them nowhere.

1. Make a new testnet account (24 words, both keys, the OpenZeppelin account address).
2. Get Sepolia STRK from [faucet.starknet.io](https://faucet.starknet.io); the page polls the
   balance and opens the next step.
3. Deploy the plain OpenZeppelin account (ECDSA only).
4. Migrate it in place: `upgrade(HybridMigratableAccount)` + `migrate(keys, verifier, proof)` in
   one transaction, to the Provably Fast small verifier the demo account runs.
5. Send 0.01 STRK with both signatures, then try ECDSA only; `__validate__` refuses it.
6. Share on X, or open a prefilled GitHub issue to be added to
   [`docs/migrated.json`](docs/migrated.json) (address, migration transaction, time and order of
   migration). The page checks each listed address with `is_falcon_registered` on Sepolia.
   Maintainers add entries with `node signer/migrated_add.mjs --issue <number>`, which checks the
   account and finds its migration transaction on Sepolia.

Checked with ten full runs of a local copy in headless Edge, three on 2026-11-19, one on
2026-11-21 and six on 2026-12-15 (the faucet step was played by the deployer sending 6 to 8 STRK).
The latest run, 2026-12-15:

| Step | Transaction | Time | Fee |
| --- | --- | ---: | ---: |
| Deploy | [0x4e737a17...4362](https://sepolia.voyager.online/tx/0x4e737a17af85f1183a863d4a8eecf080a14dffaccfa220acbae79d194724362) | 13.4 s | 0.045 STRK |
| Migrate in place (83.1M L2 gas) | [0x70e081ab...2cb5](https://sepolia.voyager.online/tx/0x70e081ab866dcdd7dcb1661d0c1f7c0143b10724175e0ab9212156021f42cb5) | 9.7 s | 1.655 STRK |
| Hybrid transfer | [0x121a67b6...039c](https://sepolia.voyager.online/tx/0x121a67b6a13c3bd48b502419f145b50664a9092d39e7b5502ecfb349133039c) | 9.8 s | 0.558 STRK |
| ECDSA-only transfer | refused in `__validate__`, not on-chain | 5.2 s | none |

Across the ten runs the migration used 82.7M to 83.1M L2 gas, a run took 40 to 73 s, and fees
came to 2.26 to 3.46 test STRK as the L2 gas price moved between 0.020 and 0.030 STRK per
million gas. The page works out how much to have on hand from the current gas price (5 to 7 STRK in
these runs) because Starknet checks each transaction's maximum fee against the balance. Key
derivation and signing are the demo page's code; the challenge adds `deployAccount` and the
migration call.

## Limits

- Testnet only. An independent review is still outstanding; the proposed scope is in
  [SECURITY.md](SECURITY.md#scope-proposed-for-an-independent-review). Tracked in [#9](https://github.com/0xjuno/starknet-pq-account/issues/9).
- Unaudited. The Poseidon Falcon variant uses a Poseidon hash-to-point (cheap, non-standard); the
  SHAKE-256 variants follow the standard. A transfer costs about 3.4x the Poseidon one's gas with
  the OpenZeppelin baseline (the default), and about 1.9x with the small verifier.
- Changing a migrated account's verifier with `set_verifier_class_hash` alone can lock it. Use the
  guarded switch (`VerifierSwitchGuard`, `switchVerifier` in the kit), which reverts unless the
  new verifier accepts the switch transaction's own signature. It works only between verifiers of
  the same scheme; see [`contracts/docs/verifier-replacement.md`](contracts/docs/verifier-replacement.md).
  The switch needs the active verifier to work: it validates the switch transaction itself, so it
  is no fallback if the active verifier breaks.
- Existing accounts run one of five earlier `HybridMigratableAccount` builds, the public demo
  account included (`0x7b6d5ed4…`). They are declared and listed in the manifest
  (`legacy_account_classes`, checked by `--chain`), but cannot be rebuilt from this release.
- Not supported by the guarded switch: accounts on the Poseidon verifier (a scheme change), and
  `HybridShakeAccount` deployed directly rather than through migration.
- The compact and record Provably Fast variants cannot be declared on Sepolia: their declares
  exceed the per-block L2 gas cap of 5.8 x 10^9. The small variant fits with a 6.2% margin, so a
  larger patch or a lower block cap would make it undeclarable too ([`bench/pf04`](bench/pf04/README.md)).
- After migration, wallet extras such as SRC-9 outside execution (paymasters, session keys),
  Argent guardians and escapes, and Braavos hardware signers, daily withdrawal limits and
  sessions are not available yet.
- Wallet migrations were tested on accounts with a single STARK key. An Argent account with a
  guardian needs the guardian's co-signature on the upgrade; multisig and hardware-signer
  accounts are not covered, and neither are accounts without a self-upgrade entry point. Xverse
  and OKX do not publish their key derivation, so for them only the upgrade path is tested.
- The Braavos key derivation matches third-party scripts, not published Braavos code.
- The passkey lock needs the WebAuthn PRF extension. Support differs by device, browser and
  password manager; it was tested with a Chromium virtual authenticator, not yet across real
  devices. Hardware wallet signing is open.
- The passkey protects the stored seed on one device; it does not replace the on-chain ECDSA key.
  Using the passkey itself as the classical signer (secp256r1) is a possible next step.
- Key backup reproducibility is tied to the pinned Falcon library (see the backup doc).

## Quickstart

### Reproduce release `testnet-v1` from a clean checkout

Requirements: Scarb 2.18.0 (the release's classes were built with it; later builds are not the
declared classes), Node.js 24. No Python or falcon.py needed. These commands repeat the
clean-checkout run in `release/testnet-v1-evidence.json` (2026-10-27). Small was the default
verifier then; the baseline is the default now, so the commands set `PQ_VERIFIER` to small.

```sh
git clone https://github.com/0xjuno/starknet-pq-account && cd starknet-pq-account
(cd signer && npm install --no-package-lock --no-audit --no-fund)
(cd contracts && scarb build)
node scripts/release_manifest.mjs --check   # built classes = the pinned ones
node scripts/release_manifest.mjs --chain   # read-only: all pinned classes are declared on Sepolia
mkdir -p .keys   # put a funded Sepolia deployer here: deployer-ecdsa.json {"privateKey"}, deployer-address.txt
cd signer
export PQ_VERIFIER=shake-pf-small-v1          # the verifier of the 2026-10-27 run
node wallet_migrate_demo.mjs --print-config  # verifier and migratable class it will use; sends nothing
node wallet_migrate_demo.mjs braavos-1.2.0   # deploy a Braavos account, migrate it in place, test it
```

The verifier is the OpenZeppelin baseline (`HybridShakeAccount`) unless `PQ_VERIFIER` says
otherwise: `PQ_VERIFIER=shake-pf-small-v1` uses the small Provably Fast verifier, about 45% less
L2 gas per transfer. Unknown ids and class hashes that are not in the manifest are refused.
`node scripts/build_page.mjs` rebuilds `docs/index.html` from its template.

### Everything else

Requirements: Scarb 2.22.0 (Sierra 1.10.0, the only Sierra version the Sepolia gateway accepted for a declare on 2026-11-26; snforge 0.64.1 and universal-sierra-compiler 2.10.3 for the gas benches), Node.js 20+ (24 for the STRK20 SDK), Python 3.11+ with `numpy`,
`pycryptodome` and `beartype`, and a [falcon.py](https://github.com/tprest/falcon.py) checkout at
commit `5145a818c9512b4a443507d3375e75dae3076af6`.

```sh
cd contracts
scarb build
scarb cairo-test          # 224 tests

cd ../signer
npm install
# set FALCON_PY_DIR to the falcon.py checkout (PQ_PYTHON, PQ_KEYS_DIR, PQ_RPC are optional)
node setup_keys.mjs     # testnet keys under .keys/ (gitignored); fund the printed address
                        # from the official faucet https://faucet.starknet.io
node demo.mjs           # declare + deploy a hybrid account, hybrid transfer
node migrate_demo.mjs   # migrate an OZ account in place
node backup_demo.mjs    # mnemonic backup and recovery
node browser_signer_check.mjs   # offline: noble signature vs Python vs Cairo fixture
node browser_setup.mjs  # SHAKE verifier + account for the browser demo (docs/index.html)
node mainnet_cost.mjs   # fee per transfer at current mainnet prices
node passkey_e2e.mjs    # demo page + virtual passkey: lock, reload, unlock, send (Chromium)
node wallet_profiles_check.mjs  # offline: Argent X derivation vs argent-x test vectors
node wallet_migrate_demo.mjs    # deploy and migrate fresh test accounts on eleven wallet classes
node mainnet_survey.mjs 400     # read-only: which recent mainnet senders could migrate
node btc_staking_coverage.mjs   # read-only: how much staked BTC sits in migratable accounts
node validator_coverage.mjs     # read-only: which validators' staker and operational accounts could migrate
node validator_sepolia.mjs      # stake, attest, migrate both accounts in place, attest hybrid, unstake
node consumer_sepolia.mjs       # what a contract pays to check a migrated account's signature
```

## Credits

- [Ryan Williams](https://github.com/Ryun1) (Starknet Foundation) built the Provably Fast
  verifier integration on top of this account in his fork, with the per-verifier budgets
  (`bench/pf03`, `bench/pf04`), the guarded verifier switch (`VerifierSwitchGuard`, `bench/pf06`),
  the release manifest and its checks, and the reproducible page build (`scripts/`). His commits
  are merged here as he wrote them. The small verifier uses the `fj_dee1326c` patch from the
  StarkWare and Starknet Foundation Falcon optimization challenge.
  Later, in PRs #36 to #45 of his fork (merged here with his commits as he wrote them), he added
  `HybridMigratableAccountV2` with `set_pq_key` for a change of PQ scheme, a dormant PQ key
  account, a PQ-only mode, Falcon-1024 and ML-DSA-44 verifiers, the Scarb 2.22 toolchain and
  release `testnet-v2`. These are experimental and unaudited; `testnet-v1` and its default
  verifier (`shake-baseline`) are unchanged.
- Carlos ([Zealynx](https://zealynx.io)) reviewed the migratable account at `1345ece` and
  found the two gaps fixed in `5a1269f`: key rotations without a possession proof, and verifier
  switches without a validity check ([forum thread](https://community.starknet.io/t/116448)).
- [cloudtrain16](https://github.com/cloudtrain16) reported two issues in the wallet kit at
  `b92ee9c`, fixed in `ab17186` and `a0748ba`: an account index given as text gave the same ECDSA
  key with a different Falcon key, and `inspectAccount` read a failed settings call as the
  permissive default.
- Built on [OpenZeppelin cairo-pq-verifiers](https://github.com/OpenZeppelin/cairo-pq-verifiers)
  (MIT), [falcon.py](https://github.com/tprest/falcon.py) (MIT) and
  [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum) (MIT). See
  [NOTICE.md](NOTICE.md). License: MIT.

Maintainer: [0xjuno](https://github.com/0xjuno) on GitHub, [@oxjuno](https://t.me/oxjuno) on
Telegram. Security reports go through [SECURITY.md](SECURITY.md).

## Roadmap

What changed and when, with the source of each figure: [CHANGELOG.md](CHANGELOG.md).

**Done** (on `main`)

- 2026-10-16 to 2026-10-19: in-place migration of OpenZeppelin, Argent and Braavos accounts
  with a key-possession proof, browser signing, passkey lock, one mnemonic for both keys.
- 2026-11-02: key rotation and verifier switches are checked, after the Zealynx review.
- 2026-11-04: a validator's staker and operational accounts migrated while staking on Sepolia.
- 2026-11-16: release `testnet-v1` (small verifier, guarded switch, release manifest), and what a
  contract pays to check a migrated account's signature.
- 2026-11-27: CI checks for repository rules, exact test counts and secrets.
- 2026-12-11: fixes for two privately reported wallet kit issues, and the same index check in
  `recovery/`.
- 2026-12-11: Ryan Williams's fork work merged with his commits: `HybridMigratableAccountV2`, a
  dormant PQ key, PQ-only mode, Falcon-1024, ML-DSA-44 and release `testnet-v2` (experimental,
  unaudited); `testnet-v1` unchanged.

**Started** (a first part is on `main`)

- Review scope proposed in [SECURITY.md](SECURITY.md#scope-proposed-for-an-independent-review)
  (2026-11-16): files and questions for an independent review; outside reports so far are in its
  review history (Zealynx on the forum, two private reports).
- Key backup: the [`key-backup-v0`](contracts/docs/key-backup-v0.md) profile is a draft, with the
  Argent X derivation checked against argent-x test vectors. ([#14](https://github.com/0xjuno/starknet-pq-account/issues/14))
- Wallet integration kit and [integration guide](contracts/docs/wallet-integration.md)
  (2026-11-16): eleven wallet classes migrated on Sepolia by script, not yet integrated in a
  wallet. ([#15](https://github.com/0xjuno/starknet-pq-account/issues/15))

**Planned**

1. An independent review of the scope in SECURITY.md, and fixes for what it finds. ([#9](https://github.com/0xjuno/starknet-pq-account/issues/9))
2. SRC-9 outside execution with the hybrid check, and the key-backup derivation written up as a
   pre-SNIP. ([#10](https://github.com/0xjuno/starknet-pq-account/issues/10)) ([#11](https://github.com/0xjuno/starknet-pq-account/issues/11))
3. Wallet integration with a wallet team's test build, a pilot, and a recovery write-up. ([#12](https://github.com/0xjuno/starknet-pq-account/issues/12)) ([#13](https://github.com/0xjuno/starknet-pq-account/issues/13))
