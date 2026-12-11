# Changelog

What changed on `main`, newest first, one line per change. Dates are UTC. Each figure names the
file it comes from. Contract test counts are `scarb cairo-test` in `contracts/`; the current count
is pinned in [`scripts/cairo_tests.mjs`](scripts/cairo_tests.mjs) and checked in CI.

## 2026-12-11

- Wallet kit: fixes for two privately reported issues, both low, in the off-chain kit; kit tests
  run in CI ([#6](https://github.com/0xjuno/starknet-pq-account/pull/6), review history in
  [SECURITY.md](SECURITY.md#review-history)).
- Recovery: the account index check follows the kit
  ([#7](https://github.com/0xjuno/starknet-pq-account/pull/7)). Recovery tests 7 to 9.

## 2026-11-27

- CI guardrails: repository rules checker, exact test counts (contracts 109, recovery 7), secret
  scan and lint jobs ([#5](https://github.com/0xjuno/starknet-pq-account/pull/5)).

## 2026-11-19

- Credits: the Zealynx reviewer's name ([#4](https://github.com/0xjuno/starknet-pq-account/pull/4)).

## 2026-11-16: release `testnet-v1`

- Release [`testnet-v1`](https://github.com/0xjuno/starknet-pq-account/releases/tag/testnet-v1):
  Ryan Williams' work from his fork (2026-10-26 to 2026-10-29), merged as he wrote it: the
  Provably Fast small verifier, the guarded verifier switch, the release manifest. One verifier
  allow list, the OpenZeppelin baseline as the default verifier, the migratable class of
  2026-11-16 ([#1](https://github.com/0xjuno/starknet-pq-account/pull/1)). Contract tests 65 to 105.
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
- Wallet coverage: all eleven wallet classes migrated again on the current class (`e5324c0`).
- Demo scripts pay a tip so Sepolia does not evict transactions; the SHAKE verifier is described
  as round-three Falcon-512, not FIPS 206 (`4beed2e`, `cf172cc`, `b072f1b`, written 2026-10-27
  and 2026-10-28).

## 2026-10-19

- The proof-less `register_falcon_public_key` path is removed from the migratable class
  (`1345ece`). Contract tests 52 to 54.
- Wallet integration kit, Argent 0.3.x, Xverse and OKX: eleven wallet classes (`1b3cdfc`,
  `fc50782`). Staked BTC coverage first measured: 564 of 621 BTC (90.7%).
- Quantum emergency recovery research prototype; Stwo proofs of both wallet profiles are generated
  and verified in CI (`6149f0a` to `8654739`). Recovery tests: 7.
- Kit safety gates and security notes (`1bb3533`); contract and recovery tests run on every push
  (`d449287`). Contract tests 49 to 52 over the day.

## 2026-10-17

- Argent and Braavos accounts migrate, with a key-possession proof (`f7bce1e`). Contract tests 38
  to 49.

## 2026-10-16

- First version: hybrid ECDSA + Falcon-512 accounts with in-place migration, browser signing with
  noble Falcon-512, ECDSA key rotation and negative tests, mainnet costs, a public demo account,
  passkey lock (`9800398` to `f4054d1`). Contract tests 23 to 38.
