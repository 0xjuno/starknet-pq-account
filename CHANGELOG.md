# Changelog

What changed on `main`, newest first, in short entries. Dates are UTC. Coverage figures link the
survey file they come from. Contract test counts are `scarb cairo-test` in `contracts/`; the
current count is pinned in [`scripts/cairo_tests.mjs`](scripts/cairo_tests.mjs) and checked in CI.

## 2026-12-19

- Kit: `HybridSigner` refuses by default to sign a transaction with any call to the signing account
  (compared as numbers, wherever the call sits in the list) and a SNIP-9 outside execution, revision 0
  or 1, that calls the account. The owner's own rotation, verifier switch and upgrade flows sign with
  `new HybridSigner(keys, { selfCalls: "owner" })`; any other value is refused, and outside executions
  that call the account are refused in both modes. The kit's Sepolia and devnet scripts that send those
  flows now pass the option. Each signing method checks and signs one copy of what it is given
  (details, calls, typed data), so a getter or proxy cannot pass a check with one chain id, address or
  call list and the hash with another; addresses at or above the field prime are refused. Kit unit
  tests 36 to 49. Threat model (malicious dapp row, T16),
  [`wallet-integration.md`](contracts/docs/wallet-integration.md), `pq-only.md`, `scheme-switch.md`,
  `audit-prep.md` and `verifier-replacement.md` say where the check applies and where it does not.
- Wording: the Sepolia wallet matrix deploys fresh test accounts on wallet classes in use on mainnet;
  the README, `wallet-coverage.md` and six other files no longer call them real accounts.

## 2026-12-14

- Contract compatibility guide [`integration-compat.md`](contracts/docs/integration-compat.md): the
  patterns from forum thread /t/116470 that break or change when an account migrates (two-felt
  signatures, a length fixed at 2, checking the ECDSA key yourself, the get_public_key fallback,
  the validate gas limit, SRC-9, interface ids, class hash allowlists), plus camelCase calls, result
  checks and signatures made before migration, each with a fix and what backs it. Read-only scanner
  [`scripts/compat_scan.mjs`](scripts/compat_scan.mjs) (Sierra decoder, 12 rules, 17 offline tests in
  `scripts/compat_scan_test.mjs`) and its first mainnet scan of 37 contracts.

## 2026-12-12

- Release `testnet-v1.1`: the `testnet-v1` classes built with Scarb 2.22.0 (Sierra 1.10.0), the
  candidate build for an independent review, not yet reviewed. Its five declarable classes are
  declared on Sepolia, and the in-place migration (Argent 0.4.0 and 0.5.0, Braavos 1.2.0,
  OpenZeppelin, Xverse) and the guarded switch were repeated on them
  ([`release/README.md`](release/README.md#release-testnet-v11-the-review-candidate-build)). The
  kit's allow lists hold both builds; scripts use `testnet-v1` unless `PQ_RELEASE=testnet-v1.1`.
  `testnet-v1` is unchanged.
- Review preparation: [`audit-prep.md`](contracts/docs/audit-prep.md) (static analysis of the
  review scope with each result classified: the tools that could run reported no issue in scope,
  and two Cairo analyzers could not read today's Sierra; measured coverage of the
  wallet kit and a map from each Cairo entry point to its tests; the `testnet-v1` classes built
  with Scarb 2.18.0 and 2.22.0 compared), a scope freeze procedure in
  [SECURITY.md](SECURITY.md#freezing-the-scope), and a static analysis workflow (Cairo lint on the
  library code, semgrep on the kit, build digests).

## 2026-12-11

- `HybridMigratableAccountV2` and the dormant account: `upgrade` installs only a class that
  carries the upgrade guard mark (`upgrade_guard_version`) and still reads the stored PQ key as
  registered. Release `testnet-v2.1` pins the new builds, declared on Sepolia; the `testnet-v2` V2
  build is marked deprecated. Entry points that library-call a setup or verifier class revert if
  that class replaced the account's class. Contract tests go from 201 to 224.
- Threat model and invariants: [`threat-model.md`](contracts/docs/threat-model.md) (assets, actors,
  trust boundaries, 20 threats with the code that answers each, remaining risks) and
  [`invariants.md`](contracts/docs/invariants.md) (12 invariants of the migratable account, each
  with its tests). `tests_invariants.cairo` adds 17 tests; contract tests go from 184 to 201.
- Ryan Williams's fork work merged with his commits (his PRs #36 to #45, here
  [#17](https://github.com/0xjuno/starknet-pq-account/pull/17)): `HybridMigratableAccountV2` and
  `set_pq_key`, a dormant PQ key, PQ-only mode, Falcon-1024 and ML-DSA-44 verifiers, Scarb 2.22.0
  and release `testnet-v2`; contract tests go from 109 to 184. These are experimental and
  unaudited. `testnet-v1` classes and the default verifier are unchanged.
- Wallet kit: fixes for two privately reported low-severity issues; its key and inspection tests
  now run in CI ([#6](https://github.com/0xjuno/starknet-pq-account/pull/6), review history in
  [SECURITY.md](SECURITY.md#review-history)).
- `recovery/` refuses an account index of 2^31 or more, the same range as `signer/pq_keys.mjs`
  ([#7](https://github.com/0xjuno/starknet-pq-account/pull/7)); its tests go from 7 to 9.
- [`key-backup-v0.md`](contracts/docs/key-backup-v0.md) states the seed as `BIP39(mnemonic, "")`:
  the BIP39 passphrase is empty, as in the code (#7).

## 2026-11-27

- CI guardrails: repository rules checker, exact test counts (contracts 109, recovery 7), secret
  scan and lint jobs ([#5](https://github.com/0xjuno/starknet-pq-account/pull/5)).

## 2026-11-19

- Credits: the Zealynx reviewer's name corrected ([#4](https://github.com/0xjuno/starknet-pq-account/pull/4)).

## 2026-11-16: release `testnet-v1`

- Release [`testnet-v1`](https://github.com/0xjuno/starknet-pq-account/releases/tag/testnet-v1):
  Ryan Williams' work from his fork (2026-10-26 to 2026-10-29), merged as he wrote it: the
  Provably Fast small verifier, the guarded switch, the release manifest. One allow list, the
  OpenZeppelin baseline as the default, the migratable class of 2026-11-16
  ([#1](https://github.com/0xjuno/starknet-pq-account/pull/1)). `set_verifier_class_hash` now
  re-reads both keys and the pointer after running the candidate (`4832ddd`). Contract tests 65
  to 105.
- Demo page: clearer layout, current costs, links to the release
  ([#2](https://github.com/0xjuno/starknet-pq-account/pull/2)).
- Wallet integration guide, SECURITY.md with a proposed review scope, and mainnet figures of
  2026-11-16 (`e728b27`). Staked BTC in accounts this kit migrates: 564 of 621 BTC (90.7%) on
  2026-10-19, 631 of 686 BTC (92.0%) on 2026-11-16
  ([`btc-staking-coverage-2026-10-19.json`](signer/survey/btc-staking-coverage-2026-10-19.json),
  [`btc-staking-coverage-2026-11-16.json`](signer/survey/btc-staking-coverage-2026-11-16.json)).
  Recent mainnet senders on a class this kit migrates: 90.5% of 400 on 2026-10-19, 87.5% of 400
  on 2026-11-16 ([`mainnet-summary-2026-10-19.json`](signer/survey/mainnet-summary-2026-10-19.json),
  [`mainnet-summary-2026-11-16.json`](signer/survey/mainnet-summary-2026-11-16.json)).
- Contract integration: what a dapp pays to check a migrated account's signature
  ([#3](https://github.com/0xjuno/starknet-pq-account/pull/3),
  [`consumer-gas-2026-11-17.json`](signer/survey/consumer-gas-2026-11-17.json)). Contract tests
  105 to 109.

## 2026-11-04

- Validators: mainnet census, and a validator's staker and operational accounts migrated while
  staking on Sepolia (`ded561a`, `2e0d4ca`, [`validators.md`](contracts/docs/validators.md),
  [`validator-coverage-2026-11-04.json`](signer/survey/validator-coverage-2026-11-04.json)).

## 2026-11-02

- Key rotation and verifier switches are checked, after the Zealynx review of `1345ece`
  (`5a1269f`). Contract tests 54 to 65.
- Wallet coverage: accounts of all eleven wallet classes migrated again, to the new class
  (`e5324c0`).
- From Ryan Williams' fork (written 2026-10-27 and 2026-10-28): demo scripts pay a tip so Sepolia
  does not evict transactions; the SHAKE verifier is described as round-three Falcon-512, not
  FIPS 206 (`4beed2e`, `cf172cc`, `b072f1b`).

## 2026-10-19

- The proof-less `register_falcon_public_key` path is removed from the migratable class
  (`1345ece`). Contract tests 52 to 54.
- Wallet integration kit and Argent 0.3.x through its upgrade callbacks (`1b3cdfc`, contract
  tests 49 to 52), then Xverse and OKX: eleven wallet classes (`fc50782`). Staked BTC coverage
  first measured: 564 of 621 BTC (90.7%).
- Quantum emergency recovery research prototype; Stwo proofs of both wallet profiles are generated
  and verified in CI (`6149f0a` to `8654739`). Recovery tests: 7.
- Kit safety gates and security notes (`1bb3533`); contract and recovery tests run on every push
  (`d449287`).

## 2026-10-17

- Argent and Braavos accounts migrate, with a key-possession proof (`f7bce1e`). Contract tests 38
  to 49.

## 2026-10-16

- First version: hybrid ECDSA + Falcon-512 accounts with in-place migration, browser signing with
  noble Falcon-512, ECDSA key rotation and negative tests, mainnet costs, a public demo account,
  passkey lock (`9800398` to `f4054d1`). Contract tests 23 to 38.
