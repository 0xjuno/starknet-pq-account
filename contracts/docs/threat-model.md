# Threat model

Scope: the contracts in [`SECURITY.md`](../../SECURITY.md#scope-proposed-for-an-independent-review)
(`migratable.cairo`, `guard.cairo`, the hybrid check in `hybrid.cairo`) and the parts of the wallet
kit (`signer/pq_account_kit.mjs`) that decide what the contracts receive. Written against `main`
at `805f577` (2026-12-11). Experimental and unaudited; Sepolia only. The classes merged from the
fork in PR #17 (`migratable_v2.cairo`, `dormant.cairo`, `mldsa.cairo`, the PQ-only and
Falcon-1024 verifiers) are not covered here.

The invariants these threats rely on, with the tests that check each one, are in
[`invariants.md`](invariants.md). The short table in the README
([Threat model](../../README.md#threat-model)) is the summary of this page.

## Assets

| ID | Asset | Where it lives |
| --- | --- | --- |
| A1 | Funds held by the account | Token contracts, keyed by the account address |
| A2 | Control of the account: which signatures pass validation | `Account_public_key`, the mirror `ecdsa_public_key`, `falcon_public_key`, `Migratable_verifier_class_hash` in the account's storage |
| A3 | Liveness: the owner can still get a transaction validated | The same storage, plus the verifier class it points at |
| A4 | Key material: the BIP39 mnemonic, the STARK-curve private key, the Falcon-512 secret key | Off chain, with the owner or the wallet |
| A5 | Signatures other contracts accept through `is_valid_signature` (SNIP-6) | The account's answer to `is_valid_signature` |

## Actors

| Actor | Can do | Trusted for |
| --- | --- | --- |
| Owner | Signs with both keys; holds the mnemonic | Everything (A1 to A4) |
| Holder of the ECDSA key (a quantum attacker, or a leaked key) | Produces valid STARK-curve signatures for the account | Nothing |
| Holder of the Falcon key (a leaked key, or a flaw in the Falcon verifier or its assumptions) | Produces Falcon signatures that the active verifier accepts | Nothing |
| Malicious dapp | Asks the wallet to sign arbitrary calls, including self-calls to the account | Nothing. The kit's `HybridSigner` refuses by default to sign a transaction with a call to the signing account (T16); a wallet that signs another way, or builds the signer with `selfCalls: "owner"`, decides itself |
| Verifier class | Runs by library call in the account's storage, with write access to all of it, and decides which signatures pass | Fully trusted once installed (it is code the account runs) |
| Wallet and the kit | Classify the account, build the migration, rotation and switch calls, choose the class hashes | Choosing reviewed classes, showing what the migration removes |
| RPC provider | Answers the kit's reads (class hash, ABI, storage, wallet settings) and simulations | The answers `inspectAccount` and `switchVerifier` act on; a false answer can make the kit misjudge an account |
| Anyone | Calls any external entry point of the account or the guard | Nothing |
| Sequencer and protocol | Call `__validate__`, `__validate_declare__` and `__execute__` with caller address zero | Ordering and inclusion (not covered here) |

## Trust boundaries

- B1 Protocol to account. `__validate__` decides; `__execute__` runs only when entered by the
  protocol (`execution::assert_protocol_caller`, caller zero) with a supported transaction version
  (`execution::assert_valid_tx_version`).
- B2 Account to verifier class. `HybridMigratableAccount::_verify` library-calls
  `is_valid_signature` on `Migratable_verifier_class_hash`. The callee runs in the account's
  storage context, so it is inside the trust boundary of the account, not outside it.
- B3 Old wallet class to this class. The migration transaction is validated by the wallet's
  current class with its current key only. Everything this class checks during migration happens
  after that validation (`perform_upgrade`, `execute_after_upgrade`, `migrate`).
- B4 Off chain to on chain. The kit picks the class hashes, reads the account's wallet settings
  through an RPC provider (`inspectAccount`) and builds the calls. The contract does not see these
  checks.
- B5 Account to other contracts. A contract that checks the account's signature through
  `is_valid_signature` gets the hybrid answer; a contract that checks the ECDSA key itself does not
  (`tests_consumer.cairo`).

## Threats and what stops them

"Code" names the file and function that enforce the control. "Invariant" points into
[`invariants.md`](invariants.md).

| ID | Threat | Actor | Code | Invariant | Status |
| --- | --- | --- | --- | --- | --- |
| T1 | A transaction, declare or SNIP-6 signature forged with the ECDSA key alone | ECDSA key holder | `migratable.cairo` `__validate__`, `__validate_declare__`, `is_valid_signature` through `_verify`; `hybrid.cairo` `verify_hybrid` (ECDSA first, then Falcon over the same hash) | INV-1 | Covered |
| T2 | The same with the Falcon key alone, or with a Falcon verifier flaw | Falcon key holder | Same functions: `verify_hybrid` needs the ECDSA half as well | INV-1 | Covered while the ECDSA key is safe |
| T3 | A malformed signature makes `is_valid_signature` panic instead of answering, so a caller's check reverts | Anyone | `verify_hybrid` returns false for a signature of 2 felts or fewer; the Falcon verifier returns false on a wrong length or an undecodable value | INV-1 | Covered |
| T4 | Someone other than the account rotates a key, switches the verifier, migrates or upgrades | Anyone | `_assert_only_self` at the top of `migrate`, `perform_upgrade`, `execute_after_upgrade`, `rotate_falcon_public_key`, `rotate_ecdsa_public_key`, `set_verifier_class_hash`, `upgrade` | INV-8 | Covered |
| T5 | `__execute__` entered by a contract instead of the protocol, or with transaction version 0 | Anyone | `execution::assert_protocol_caller`, `execution::assert_valid_tx_version` | INV-9 | Covered |
| T6 | Migration to keys the owner cannot sign with (wrong derivation, typo, a key chosen by someone else) leaves the account locked | Owner, wallet | `_migrate`: writes both keys, then requires a hybrid signature by them over `registration_hash`; the call reverts otherwise | INV-3 | Covered |
| T7 | A second registration overwrites the keys | Anyone who gets a self-call through | `migrate`, `perform_upgrade`, `execute_after_upgrade` assert `!_falcon_registered()` | INV-4 | Covered |
| T8 | Keys or verifier of the wrong shape (zero ECDSA key, Falcon key of another length, zero class hash) | Owner, wallet | `_register`, `_migrate`, `rotate_*`, `set_verifier_class_hash`, `HybridAccountComponent::initializer` | INV-5 | Covered |
| T9 | Rotation to a key the owner cannot sign with | Owner, wallet | `rotate_falcon_public_key`, `rotate_ecdsa_public_key`: proof by the resulting key pair over `rotation_hash` | INV-6 | Covered (since `5a1269f`, Zealynx review) |
| T10 | Verifier switch to a class that rejects the owner's signatures | Owner, wallet | `set_verifier_class_hash`: the new class must accept this transaction's hash and signature; `VerifierSwitchGuard::assert_compatible` repeats the check for accounts on earlier classes | INV-7 | Partly: one signature is checked, so a class that fails only on rare inputs passes (R4) |
| T11 | A candidate verifier that passes the check while changing the account's state | Verifier class | `set_verifier_class_hash` re-reads `Account_public_key`, the mirror, the Falcon key and the pointer after the candidate runs. The guard re-reads only what the account reports: the pointer, `Account_public_key` and the Falcon key | INV-7 | Partly: the switch's own check covers only the candidate's first run. Every later run (the guard's run, which re-reads only the slots it lists, and every transaction after the switch) is unchecked, and other slots are never checked. A candidate is trusted code (R3) |
| T12 | In the bootstrap state (class replaced, `migrate` not yet run) the ECDSA key alone authorizes anything | ECDSA key holder | `__validate__` bootstrap branch: exactly one call, to the account, selector `migrate`, ECDSA-signed by `Account_public_key`; declares rejected; `is_valid_signature` answers 0 | INV-2 | Narrowed, not closed; see R2 |
| T13 | The ECDSA key and its mirror diverge, so `get_ecdsa_public_key` and validation disagree | Owner, verifier class | The account's own writes go to both slots (`_migrate`, `_register`, `rotate_ecdsa_public_key`); `set_verifier_class_hash` re-reads both | INV-11 | Partly: covered for the account's own code; a verifier class can write the mirror (T11, R3) |
| T14 | Migration moves the account or its funds | Owner, wallet | Only `replace_class_syscall`; the address, nonce and balances held by token contracts do not change | INV-12 | Covered |
| T15 | Old wallet storage collides with the slots this class reads or writes | Wallet | Off chain: `inspectAccount` refuses an account whose `ecdsa_public_key`, `falcon_public_key` or `Migratable_verifier_class_hash` slot is non-zero; `signer/storage_collision_check.mjs` found them empty on 48 mainnet accounts across 14 wallet classes | OFF-1 | Covered by the kit only |
| T16 | A malicious dapp gets the owner to sign `upgrade` or `set_verifier_class_hash` to a hostile class | Malicious dapp | Not in the contract. The kit refuses verifier classes outside its allow list (`allowedVerifiers` in `migrationCalls` and `verifierSwitchCall`, `allowed` in `verifierSwitchCalls` and `switchVerifier`); wallets should show a verifier change like an `upgrade`. `HybridSigner` refuses by default any transaction with a call to the signing account, wherever it sits in the call list, and any SNIP-9 outside execution that calls it; only a signer built with `selfCalls: "owner"` signs such invokes, for the owner's own flows. It compares call targets with the signing address and does not see what a called contract does next. The classes here do not implement outside execution (R6), so that part matters only for a class that adds it | None (kit) | Partly: by default in `HybridSigner` only; a wallet that signs another way, or with `selfCalls: "owner"`, is not covered; see R5 |
| T17 | Migration removes protections the owner set up | Wallet | `inspectAccount`: an Argent guardian and a Braavos daily withdrawal limit are listed in `drops`, and `migrationCalls` throws unless the caller passes `acceptDroppedProtections: true`. A Braavos hardware or passkey signer, a Braavos multisig and an Argent account with several owners or a non-STARK owner are refused (`migratable: false`). Session keys and outside execution are not read, so they go without notice | None (kit) | Partly; see R6 |
| T18 | A proof is replayed on another chain or account | Anyone | Proofs commit to the keys and a domain string (`starknet-pq-register-v1`, `starknet-pq-rotate-v1`), not to the address or chain. A proof is only accepted inside a self-call of the account being changed | INV-3 | Open question 4 in SECURITY.md |
| T19 | The class installed by the migration is not the reviewed `HybridMigratableAccount` | Wallet, malicious dapp | Not in the contract. `migrationCalls` refuses a `migratableClass` outside its allow list: by default `KNOWN_MIGRATABLE_CLASSES` (testnet-v1 `HybridMigratableAccount`, which `signer/verifiers_check.mjs` keeps equal to the manifest, plus `KNOWN_V2_CLASSES`), or the caller's `allowedMigratableClasses` instead. The `upgradeTo` class of `setPqKeyCalls` and `pqOnlyCalls` is checked the same way, against `KNOWN_V2_CLASSES` or the caller's `allowedUpgradeClasses`. `KNOWN_V2_CLASSES` holds testnet-v2.1's V2, and the deprecated testnet-v2 V2 is refused in any list | None (kit) | Covered by the kit only; see R5 |
| T20 | Before migration, a holder of the ECDSA key migrates the account first, to a Falcon key of their own | ECDSA key holder | None: before migration the account is an ordinary ECDSA account | None | Not covered: migration protects only accounts that migrate before their ECDSA key is exposed |

## Remaining risks

- R1 Unaudited Falcon verifier. The Falcon-512 arithmetic (OpenZeppelin cairo-pq-verifiers at
  `bece5c07`) and the Provably Fast patches have had no review. A flaw that accepts a forged
  Falcon signature leaves the ECDSA key as the only gate (T2). A flaw that rejects valid
  signatures locks the account (R4).
- R2 Bootstrap window. If a wallet runs `upgrade` without `migrate` in the same transaction, an
  OpenZeppelin account accepts one ECDSA-signed `migrate`. Whoever holds the ECDSA key can send it
  first with a Falcon key of their own and the proof for it, and take the account. A Braavos
  account in that state has no key this class reads and cannot leave it. The kit and the Argent
  callbacks always do both in one transaction; the contract cannot enforce that.
- R3 The verifier is trusted code. It runs in the account's storage. The checks after it runs
  cover the slots listed in T11, not every slot, so a hostile class passed to `migrate` or
  `set_verifier_class_hash` can accept anything or change other state. Only reviewed, pinned class
  hashes should be installed.
- R4 No fallback verifier. A switch needs the active verifier to validate the switch transaction,
  so if the active verifier starts rejecting valid signatures (a verifier flaw, a signer that no
  longer matches it, a gas change that pushes `__validate__` over its limit), nothing in the
  account can recover it. The switch check also tests one signature only; a candidate that fails
  on rare inputs passes.
- R5 Nothing on chain limits which class `upgrade` or `set_verifier_class_hash` installs. The kit
  checks both against allow lists: verifier classes (T16), and the class `upgrade` installs in a
  migration or through `upgradeTo` (T19). The defaults are lists pinned in the kit; a list the
  caller passes replaces the default, so its safety is the caller's. A tool other than the kit
  checks neither. On chain, testnet-v2.1's V2 and dormant classes let `upgrade` install only a
  class with the upgrade guard mark ([`scheme-switch.md`](scheme-switch.md)); the mark is the
  class's own promise, not a proof, and `set_verifier_class_hash` is still unlimited.
- R6 Lost wallet features. After migration the account has no guardian, no withdrawal limit, no
  hardware signer, no session keys and no outside execution, and current wallet extensions do not
  produce the Falcon half of the signature, so the account moves through scripts that hold both
  keys. Of these, the kit reports guardians and withdrawal limits, refuses hardware signers, and
  does not detect session keys or outside execution (T17).
- R7 One mnemonic for both keys. The backup profile (`key-backup-v0.md`) derives both keys from
  the same words, so a leaked mnemonic gives both halves.
- R8 Older classes. Accounts migrated to earlier `HybridMigratableAccount` builds, the public demo
  account included, keep their class until they `upgrade`. Builds before 2026-11-02 do not check
  rotations or verifier switches. Builds before `4832ddd` (2026-11-16) check the new verifier
  against the switch transaction's signature but do not re-read the keys and the pointer after it
  runs; for them the guard is the only re-read.
- R9 Build and network. The classes of release `testnet-v1`, declared on Sepolia, are Scarb 2.18
  builds (Sierra 1.8.0); `main` now builds with Scarb 2.22.0 (release `testnet-v2`). A rebuild
  changes the class hashes, and the kit has no check of the chain it talks to.

## Out of scope

- The Falcon-512 verifier arithmetic and the Provably Fast patches (each needs its own review).
- The classes merged from the fork in PR #17 (see Scope above).
- The browser demo page and its key handling; side channels in the JavaScript Falcon signer.
- `recovery/` (research code, not zero-knowledge).
- Wallet code (Argent, Braavos, OpenZeppelin classes) beyond the `upgrade` paths tested here.
- Bridges, Ethereum settlement, data availability, sequencer ordering and censorship.
- Mainnet deployment: nothing here is declared on mainnet.

## Review history

Carlos ([Zealynx](https://zealynx.io)) reviewed `HybridMigratableAccount` at `1345ece` and found
the gaps behind T9 and T10 (fixed in `5a1269f`). Ryan Williams (Starknet Foundation) built the
guarded verifier switch (`VerifierSwitchGuard`) behind T10 and T11. The full list is in
[SECURITY.md](../../SECURITY.md#review-history).

## Glossary

- Hybrid signature: `[ecdsa_r, ecdsa_s, falcon...]`, 62 felts; valid only if the STARK-curve ECDSA
  signature and the Falcon-512 signature both verify over the same hash.
- Migratable class: `HybridMigratableAccount`, the thin account class an existing account replaces
  its own class with. It stores the keys and delegates signature checks to a verifier class.
- Verifier class: a declared class with `is_valid_signature(hash, signature)` (for example
  `HybridShakeAccount`, `HybridShakeVerifierPfSmall`), library-called by the migratable class.
- Library call: running another class's code in the caller's own storage context.
- Self-call: a call from the account to itself, which only a transaction the account validated can
  make.
- Registration: the first write of both keys and the verifier (`migrate`, `perform_upgrade`,
  `execute_after_upgrade`, or the constructor). Registered means the Falcon key has 29 felts.
- Bootstrap state: the class has been replaced but no keys are registered yet.
- Key-possession proof: a hybrid signature by the new keys over `registration_hash` (migration)
  or `rotation_hash` (rotation).
- Mirror: `ecdsa_public_key`, the copy of `Account_public_key` that verifier classes read.
- Guard: `VerifierSwitchGuard`, a deployed contract whose `assert_compatible` repeats the switch
  check for accounts on earlier classes.
- SHAKE-256 and Poseidon hash-to-point: the two ways the Falcon verifiers map a message to a
  point. Signatures of one do not verify under the other, so a switch between them fails.
- Provably Fast patch: an optimized Falcon-512 verifier from the StarkWare and Starknet Foundation
  Falcon optimization challenge (`small`, `compact`, `record`).
- `KNOWN_VERIFIERS`, `allowedVerifiers`, `allowed`: the verifier class hashes the kit accepts.
- `drops`: the wallet protections `inspectAccount` reports the migration would remove.
- SNIP-6: Starknet's account interface; `is_valid_signature` returns `VALIDATED` or 0.
