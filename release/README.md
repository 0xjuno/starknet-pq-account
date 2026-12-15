# Release `testnet-v1`

> **Experimental. Unaudited. Testnet only (Starknet Sepolia).** An independent review is still
> outstanding ([#9](https://github.com/Ryun1/starknet-pq-account/issues/9)). Do not hold real funds.

The first versioned release of the hybrid ECDSA + Falcon-512 account integration with the small
Provably Fast verifier (issue #8). It is what a wallet developer needs to reproduce the Sepolia
integration from a clean checkout.

## Contents

[`testnet-v1.json`](testnet-v1.json) pins, for every class this release builds:

| Class | Role | Class hash | On Sepolia |
| --- | --- | --- | --- |
| `HybridShakeVerifierPfSmall` | verifier, optimized (`shake-pf-small-v1`) | `0x333aa6a603a1edcf37867d774d65220528e684ed496f5d8a73ce24fcafb0fb1` | declared ([0x18feecd7…](https://sepolia.voyager.online/tx/0x18feecd71b354a738babe560822d471232d6ec6ff5b5097877bc458b3c0cd62)) |
| `HybridShakeAccount` | verifier, **default** (`shake-baseline`) | `0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92` | declared |
| `HybridPoseidonAccount` | verifier (`poseidon`, other scheme) | `0x7f10b6f2f70e72ef87e97844b5f6f13d384c92afcfed2a1233a03524d359d6f` | declared |
| `HybridMigratableAccount` | account | `0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72` | declared (2026-11-16) |
| `VerifierSwitchGuard` | guard | `0x44779ad7a4ea11318759272383a06d06fdf1b7c007ba1e5f38a2096e6e26178` | declared ([0x687a8500…](https://sepolia.voyager.online/tx/0x687a8500c3732f619db3a0f8db15ae271a8391282cb52f91b0f3cab69169e23)); instance `0x5093253f…945e` |
| `HybridShakeVerifierPfCompact`, `HybridShakeVerifierPfRecord` | verifiers | see the manifest | cannot be declared (over the block's L2 gas cap) |

The default verifier is the unpatched OpenZeppelin `HybridShakeAccount`; the small Provably Fast
verifier is selected with `PQ_VERIFIER=shake-pf-small-v1` until a review covers its patch.

It also lists, under `legacy_account_classes`, five earlier `HybridMigratableAccount` builds
that existing accounts still run, with the accounts known to use each:

| Account class | Run by |
| --- | --- |
| `0x7efafbfbaf02af30bc17d55366392e129fea252d7597650da45a61d0869f75a` | the 2026-11-02 wallet-coverage run (eleven accounts), the rotation account and the Sepolia validator's two accounts |
| `0x4b067679dbb29516dd79fba49ba1f1b2bc3973b33c74881ff56098d19e27a78` | the 2026-10-19 wallet-coverage run (eleven accounts); the class this release first pinned |
| `0x7b6d5ed4cbb6c7a2633dd9139c25ffb76bb608cafbba9e424a277a885432b25` | the public demo account `0x343e3df5…c0db` (the switch and browser evidence below ran on it) |
| `0x660679aa09bef2ef29e1a2ebe21ee85d87bacde8746430b380425db5dd3c31b` | the README's Argent and Braavos demo accounts |
| `0xae4154b7e35c9475f4875757bcfa2b19ca88fc2e9bd9fa793e82a91ef5815f` | the README's in-place OpenZeppelin migration, the browser-setup account |

Their sources are earlier commits of this repository, and this commit doesn't rebuild them, so
they have no artifact hashes. `--chain` checks that each is declared and that each listed account
still runs it. All five have `set_verifier_class_hash` and `is_valid_signature`, so the guarded
switch works on them ([`verifier-replacement.md`](../contracts/docs/verifier-replacement.md#deployed-accounts));
from `0x7efafbfb…` on, the account also checks the switch itself. New migrations use the pinned
`HybridMigratableAccount`.

For each built class it also records the Blake2s compiled class hash (what a declare signs since Starknet
0.14.1) and the SHA-256 of the Sierra and CASM artifacts. It pins the sources (OpenZeppelin
cairo-pq-verifiers `bece5c07…ae40`, the three Provably Fast patch digests) and the toolchain
(Scarb and Cairo 2.18.0, Sierra 1.8.0, snforge 0.59.0, universal-sierra-compiler 2.10.3,
starknet.js 10.8.0, @noble/post-quantum 0.6.1).

The tooling reads its class hashes only from this file (`signer/verifiers.mjs`), and no longer
from `.keys/*-state.json` files. Set `PQ_VERIFIER=<id>` to choose a verifier.

## Verify it

```sh
(cd signer && npm install --no-package-lock --no-audit --no-fund)
(cd contracts && ASDF_SCARB_VERSION=2.18.0 scarb build)   # the release toolchain; the repo default is 2.22.0
node scripts/release_manifest.mjs --check   # offline; also run by CI
node scripts/release_manifest.mjs --chain   # read-only: declared on Sepolia, guard instance, declare txs
node scripts/build_page.mjs --check         # docs/index.html is built from its template
node signer/verifiers_check.mjs             # verifier choice, page label, clean-checkout scripts
node signer/backup_fixtures_check.mjs       # read-only: demo words = on-chain keys
```

A fresh build reproduces every pinned hash; this was checked in a fresh clone on 2026-10-27.

## Evidence

- [`testnet-v1-evidence.json`](testnet-v1-evidence.json) (2026-10-27): the public demo account's
  guarded switch to small (86.8M L2 gas, keys unchanged). Three headless-browser passkey runs of
  the demo page, each ending in a transfer: the previous page before the switch (53.9M L2 gas), the
  same page after it (29.5M), and this release's page (28.0M, showing the small verifier). One
  Braavos 1.2.0 migration from a clean checkout with default settings: 48.5M, keys equal the
  words, balance drop equals the fee, hybrid transfer succeeded, ECDSA-only rejected.
- [`bench/pf04`](../bench/pf04/README.md): verifier selection and budgets; migrations of Argent
  0.5.0, Argent 0.3.1 and Braavos 1.2.0 to small.
- [`bench/pf06`](../bench/pf06/README.md): every migration path and the guarded switch in both
  directions.

## Costs

See the README's [cost tables](../README.md#cost-on-mainnet): per-transfer and one-time costs,
from Sepolia receipts priced at a recorded mainnet block.

## Limits

See the README's [Limits](../README.md#limits). In short: testnet only, unaudited, independent
review outstanding (#9). The guarded switch needs a working active verifier, and it doesn't support
Poseidon-verifier accounts or directly deployed `HybridShakeAccount` accounts. Compact and record
can't be declared, and small fits in a block with a 6.2% margin.

## Release `testnet-v1.1`: the review candidate build

[`testnet-v1.1.json`](testnet-v1.1.json) pins the `testnet-v1` classes built from the same source
with Scarb and Cairo 2.22.0 (Sierra 1.10.0), the build
[`audit-prep.md`](../contracts/docs/audit-prep.md#3-release-toolchain-build) names as the candidate
for an independent review. It is not reviewed yet. `testnet-v1` stays as declared, and accounts on
it keep running its classes. The five declarable classes were declared on Sepolia on 2026-12-12
(`signer/declare_release.mjs`, which checks each built artifact against the manifest before
sending):

| Class | Role | Class hash | Declare tx |
| --- | --- | --- | --- |
| `HybridShakeVerifierPfSmall` | verifier, optimized (`shake-pf-small-v1`) | `0x4321d51ad923202d31007b907a1bd39dcba06bb7e0cf090aadb33c1fbdd451b` | [0x4f5b2226…](https://sepolia.voyager.online/tx/0x4f5b222601332f7b6cbd5e087d9839ce403f16bfa3815d7a65ec472c7e747b8) |
| `HybridShakeAccount` | verifier, **default** (`shake-baseline`) | `0x57ee28a53d97b8a6d209cbbce454767546abad45332f32e394028b59c987a4c` | [0x1c5dbfd6…](https://sepolia.voyager.online/tx/0x1c5dbfd6eb054d959e4a94161d3dc8e8c09e0843e8da0f3e29f5cd378edd502) |
| `HybridPoseidonAccount` | verifier (`poseidon`, other scheme) | `0x3297fd14cdff829c74f581d9ce4d5f578fe273435d26589ef9a1483a7d5baa0` | [0x22505f48…](https://sepolia.voyager.online/tx/0x22505f48f8fd14fe290b9bce8ee424d95870d36c2a7c0df32a5551d699011f9) |
| `HybridMigratableAccount` | account | `0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8` | [0x6bf0ff8b…](https://sepolia.voyager.online/tx/0x6bf0ff8b7c5a77acba905e6901c756f7964633623bbddccce502e7eaf349006) |
| `VerifierSwitchGuard` | guard | `0x5c9ec30a24e573e08cad04ad71204f8fd638767b8a6c80a3ba085f3bf3c38d5` | [0x700036ae…](https://sepolia.voyager.online/tx/0x700036aec790e285579ff628b0aedd6106af0041abb2073f869b2bacae3b3b3); instance `0x62d63d5c…9bce` |
| `HybridShakeVerifierPfCompact`, `HybridShakeVerifierPfRecord` | verifiers | see the manifest | cannot be declared (over the block's L2 gas cap) |

Checked on Sepolia the same day, with `PQ_RELEASE=testnet-v1.1` (the scripts then read this
manifest; the default stays `testnet-v1`):

- [`testnet-v1.1-evidence.json`](testnet-v1.1-evidence.json): fresh accounts of Argent 0.4.0,
  Argent 0.5.0, Braavos 1.2.0, OpenZeppelin and Xverse migrated in place to the
  `testnet-v1.1` account with the baseline verifier (`PQ_MATRIX_RUN=v11 wallet_migrate_demo.mjs`).
  For each: the stored keys equal the words, the balance dropped by exactly the fee, a hybrid
  transfer succeeded, an ECDSA-only transfer was rejected in `__validate__`.
- [`testnet-v1.1-switch.json`](testnet-v1.1-switch.json): on the Argent 0.5.0 account, the guarded
  switch baseline to small, a transfer, an ECDSA-only transfer rejected, a switch to Poseidon
  refused in simulation (`Migratable: verifier rejects`), the switch back to baseline and a
  transfer (`PQ_PF06_RUN=v11 pf06_sepolia.mjs`).

L2 gas next to the `testnet-v1` runs of the same transaction from the same wallet class with the
same verifier (`testnet-v1`: wallet matrix of 2026-11-16 on `0x5faf94f2…`):

| Transaction | `testnet-v1` (Scarb 2.18.0) | `testnet-v1.1` (Scarb 2.22.0) |
| --- | ---: | ---: |
| Migration, Argent 0.5.0 | 74.7M | 70.4M |
| Migration, Braavos 1.2.0 | 70.1M | 74.5M |
| Migration, OpenZeppelin | 137.6M | 137.6M |
| Migration, Argent 0.4.0 / Xverse (classes older than Sierra 1.7, Cairo-steps accounting) | 153.5M / 138.0M | 138.0M / 153.5M |
| Hybrid transfer, baseline verifier (five accounts) | 49.6M to 53.95M | 49.6M to 53.95M |

Every `testnet-v1.1` value lies within the spread the `testnet-v1` runs show for the same kind of
transaction: transfers of 49.6M and 53.95M occur in both builds, and the Argent 0.4.0 and Xverse
migrations take the same two values in swapped order. The labels were checked: in both runs each
account ran its listed wallet class in the block before its migration (`starknet_getClassHashAt`).
The value follows the account, not the build: three more transfers from the `testnet-v1.1` Argent
0.5.0 account used 53,947,303, 53,947,343 and 53,952,793 L2 gas, the same value as its first
transfer, while other accounts of the same build used 49.6M. Why an account lands on one value or
the other was not checked. The guarded switch on `testnet-v1.1` used 111.3M L2 gas to small and 143.1M back to the
baseline, and a transfer on small 29.6M. There is no guarded switch on record for the
`testnet-v1` class `0x5faf94f2…`: the 81M to 87M in the README's cost table and in
`testnet-v1-evidence.json` ran on an earlier account class, before the account itself checked the
switch transaction's signature under the new verifier.

```sh
(cd contracts && ASDF_SCARB_VERSION=2.22.0 scarb build)
node scripts/release_manifest.mjs --check --release testnet-v1.1   # offline; also run by CI
node scripts/release_manifest.mjs --chain --release testnet-v1.1   # read-only: declared, declare txs, guard instance
```

The kit's allow lists (`KNOWN_VERIFIERS`, `KNOWN_MIGRATABLE_CLASSES`) hold both builds;
`signer/verifiers_check.mjs` keeps them equal to the two manifests. Same limits as `testnet-v1`.

## Release `testnet-v2`: ML-DSA-44

[`testnet-v2.json`](testnet-v2.json) pins the three classes PF-13 declared on Sepolia on
2026-11-26 ([`bench/pf13`](../bench/pf13/README.md#sepolia-receipts-plan-step-10-2026-11-26)) and
the Falcon-1024 verifier PF-14 declared the same day ([`bench/pf14`](../bench/pf14/README.md#sepolia-receipts-a9-2026-11-26)):

| Class | Role | Class hash | Declare tx |
| --- | --- | --- | --- |
| `HybridMigratableAccountV2` | account (scheme switch, `set_pq_key`) | `0x7c7c9de03f30291427331176d5e64922c6f457c0ebf86ce09555f485091b154` | [0x531e2875…](https://sepolia.voyager.online/tx/0x531e2875a033559659bcd9e82030c2a903aea90c7aa87529af97d2c5b2e43e3) |
| `HybridMlDsa44Verifier` | verifier (`ml-dsa-44`, setup `MlDsa44KeySetup`) | `0x35cd62eef749b97d512003946b8e286c6a642352c83aa3a018598f6d15a5974` | [0x55b2e1cf…](https://sepolia.voyager.online/tx/0x55b2e1cf3bb6962e1778f77c6fce731d77953a12f6bfa59ecdf44a24718514b) |
| `MlDsa44KeySetup` | setup (writes the key's cache once) | `0x7aa0d9ef9ad35319d5170fc1d2661ff03f98c8fd7df0fd8122c03f20cd7e088` | [0x65cbd374…](https://sepolia.voyager.online/tx/0x65cbd374c750205134da3561e820eb62e71996c7fb0633b42d2b49dbe12b990) |
| `HybridShakeVerifierFalcon1024` | verifier (`falcon-1024`, no setup) | `0x647ae0aa39903ec2e15c33bee124ff72120e63ad39adc5368cc52799cd4661d` | [0x62cffff0…](https://sepolia.voyager.online/tx/0x62cffff0c2ef735b3537812a4de33dc7f183322202ca726b3ce735bef4ccc62) |

Each verifier entry names its `scheme` and, if it has one, its `setup` class. The source pins are
the two lanes' baseline bundles (ML-DSA-44 `78c83599…`, Falcon-1024 `bf7fd878…`; parent of both:
cairo-pq-verifiers `bece5c07…`), the ML-DSA-44 record patch `mj_2e2f9dde` and the ported
`cache.cairo`, and the Falcon-1024 record patch `fk_29560355` (each lane's `SHA256SUMS`; patch keys
are prefixed with the lane).
Toolchain: scarb and Cairo 2.22.0, Sierra 1.10.0 (the only version Sepolia declared that day),
snforge 0.64.1, universal-sierra-compiler 2.11.0-rc.1. Falcon-512 verifiers stay in
`testnet-v1`; a V2 account can use them.

```sh
(cd contracts && ASDF_SCARB_VERSION=2.22.0 scarb build)
node scripts/release_manifest.mjs --check --release testnet-v2   # offline; also run by CI
node scripts/release_manifest.mjs --chain --release testnet-v2   # read-only: declared, declare txs match
```

Same limits as `testnet-v1`: experimental, unaudited, testnet only. The kit does not yet read this
manifest: `signer/verifiers.mjs` reads `testnet-v1` only, and the scheme table that would dispatch
on `scheme` is PF-14 work.

The `HybridMigratableAccountV2` build above is deprecated (`deprecated` in `testnet-v2.json`): its
`upgrade` does not check the class it installs. `--check` lists it without rebuilding it.

## Release `testnet-v2.1`: upgrade guard

[`testnet-v2.1.json`](testnet-v2.1.json) pins `HybridMigratableAccountV2` and
`HybridDormantAccount` with the upgrade guard: `upgrade` installs only a class that returns
`UPGRADE_GUARD_VERSION` or more from `upgrade_guard_version()` and still reads the stored PQ key as
registered ([`scheme-switch.md`](../contracts/docs/scheme-switch.md)). The two verifiers and the
setup are the `testnet-v2` declarations, unchanged. The two accounts were declared on Sepolia on
2026-12-11: `HybridMigratableAccountV2` `0x39b39bcd…9fbc`
([0x436df73c…](https://sepolia.voyager.online/tx/0x436df73c23e37bd02045245b5e7c01163e898536d983dbf19a733b3a5b15cdd)) and `HybridDormantAccount`
`0x53b2c208…d4e8` ([0x2aa73b37…](https://sepolia.voyager.online/tx/0x2aa73b37b3a7912ca6b98d854e19f48222f5177e288c5fe6e00086ccb1ffffc)).

Checked on Sepolia the same day ([`testnet-v2.1-evidence.json`](testnet-v2.1-evidence.json),
`signer/v21_guard_sepolia.mjs`): from a V2.1 account with a Falcon-1024 key, `upgrade` to the
`testnet-v1` class and to the `testnet-v2` V2 both revert with `Migratable: unguarded class`;
`upgrade` to V2.1 succeeds; a dormant account, once activated, upgrades to V2.1.

```sh
(cd contracts && ASDF_SCARB_VERSION=2.22.0 scarb build)
node scripts/release_manifest.mjs --check --release testnet-v2.1   # offline; also run by CI
node scripts/release_manifest.mjs --chain --release testnet-v2.1   # read-only: declared, declare txs match
```

## Tagging

After the PR is merged, the maintainer tags the merge commit:

```sh
git tag -a testnet-v1 <merge commit> -m "testnet-v1: small Provably Fast verifier on Sepolia"
git push origin testnet-v1
```
