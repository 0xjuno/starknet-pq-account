# Review preparation: static analysis, coverage, release build

What a reviewer of the scope in [`SECURITY.md`](../../SECURITY.md#scope-proposed-for-an-independent-review)
gets before the review starts, measured on 2026-12-12 at `main` `e1ec601`. The code is
experimental, has not been reviewed by an outside firm, and runs on Starknet Sepolia only.

- [1. Static analysis](#1-static-analysis): the tools that could run, what they found and how each
  result was classified
- [2. Test coverage](#2-test-coverage): measured line and branch coverage for the wallet kit; for
  the Cairo contracts, a map from every public entry point to the tests that call it
- [3. Release toolchain build](#3-release-toolchain-build): the `testnet-v1` classes built with
  Scarb 2.18.0 (Sierra 1.8.0) and 2.22.0 (Sierra 1.10.0), and which build a review should cover
- [4. Reproduce](#4-reproduce)

## 1. Static analysis

| Tool | Version | Ran on | Result |
| --- | --- | --- | --- |
| `scarb lint` (cairo-lint shipped with Scarb) | Scarb 2.22.0 | `contracts/` library code | 0 warnings |
| `scarb lint --test` | Scarb 2.22.0 | `contracts/` tests | 46 warnings, all in test files |
| Mainnet libfunc allow list (`allowed-libfuncs-deny`, list `audited`) | Scarb 2.18.0 and 2.22.0 | every contract class | both builds pass (the build fails otherwise) |
| [Caracal](https://github.com/crytic/caracal) | 0.2.3 (2024-01-25, latest release) | Scarb 2.18.0 and 2.22.0 builds | could not run: panics on the Sierra type `Const` (14 panics per run) |
| [sierra-analyzer](https://github.com/FuzzingLabs/sierra-analyzer) | commit `ec19e6c` (2025-04-22, no releases) | scope classes, Scarb 2.18.0 and 2.22.0 builds, in CI | could not run: built with Rust 1.88.0, then its Sierra text parser (cairo-lang 2.8) rejects every class of both builds |
| [semgrep](https://semgrep.dev) `p/javascript`, `p/nodejs` | 1.186.0 | `signer/pq_account_kit.mjs`, `signer/pq_keys.mjs`, in CI | 0 results, 0 errors, both files scanned |

The workflow [`static-analysis.yml`](../../.github/workflows/static-analysis.yml) runs the lint and
semgrep rows on every pull request that touches `contracts/`, `vendor/` or the two kit files. The library
lint fails the job on any warning; the others only report, and their logs are kept as the run's
artifact.

### Classification

| Class | Count | What |
| --- | ---: | --- |
| Real issue in the scope | 0 | |
| False positive | 1 | `tests_pf.cairo:275`, "Unnecessary assert on a const value" on `assert!(Record::verify(..))`: the assert is the test's check, and the three identical lines next to it for the other verifiers are not flagged |
| Out of scope | 45 | "Redundant conversion" on `TEST_CLASS_HASH.try_into()` in six test files (`tests_guard` 11, `tests_scheme` 12, `tests_pf` 8, `tests_invariants` 7, `tests_migration` 4, `tests_wallets` 3): test code style, no effect on a class |
| Not run | 2 tools | Caracal 0.2.3 reads Sierra with the Cairo 2.5.0 compiler libraries, which predate the `Const` type that the Scarb 2.18.0 and 2.22.0 builds use. sierra-analyzer at `ec19e6c` (cairo-lang 2.8) prints each program as Sierra text and fails to parse it back (`Error parsing Sierra code`, an unexpected token in the type declarations) |

### What static analysis does not cover here

The account runs its verifier by a library call into a class read from storage. The analyzers
above can at most flag that call; none follows it into the verifier class, which is chosen at run
time. The checks on that path are tests: the invariants in
[`invariants.md`](invariants.md) (INV-7 covers the verifier switch and the guard) and
threats T10, T11 and T16 in [`threat-model.md`](threat-model.md).

## 2. Test coverage

### Cairo contracts

Line or branch coverage cannot be measured for these tests today. The tests run with
`scarb cairo-test`, which has no coverage output, and
[cairo-coverage](https://github.com/software-mansion/cairo-coverage) (0.7.1) reads only Starknet
Foundry (`snforge`) traces; its README lists Cairo Test as not integrated. Moving the 224 tests to
`snforge` is a separate piece of work.

Instead, [`scripts/entrypoint_map.mjs`](../../scripts/entrypoint_map.mjs) reads the test sources
and lists, for every public entry point in the scope, the tests that call it (directly, through a
helper, or by selector through `__execute__`). A zero is exact; a count above zero is an upper
bound, since a test that names two classes counts for both.

| File | Entry point | Tests that call it | Examples |
| --- | --- | ---: | --- |
| `migratable.cairo` | `__execute__` | 65 | `tests_dormant::active_account_cannot_upgrade_to_an_earlier_class`, `tests_guard::compatible_candidate_is_installed_and_then_validates`, `tests_guard::switching_back_to_the_baseline_works` |
| `migratable.cairo` | `__validate__` | 69 | `tests_dormant::active_account_cannot_upgrade_to_an_earlier_class`, `tests_guard::compatible_candidate_is_installed_and_then_validates`, `tests_guard::switching_back_to_the_baseline_works` |
| `migratable.cairo` | `__validate_declare__` | 4 | `tests_invariants::declares_need_both_signatures`, `tests_invariants::declare_before_registration_is_rejected`, `tests_pf::each_verifier_validates_a_declare` |
| `migratable.cairo` | `is_valid_signature` | 88 | `tests_consumer::consumer_accepts_hybrid_signature_from_migrated_account`, `tests_consumer::consumer_rejects_ecdsa_only_from_migrated_account`, `tests_consumer::checking_the_ecdsa_key_yourself_accepts_what_the_account_rejects` |
| `migratable.cairo` | `supports_interface` | 0 |  |
| `migratable.cairo` | `migrate` | 124 | `tests_consumer::consumer_accepts_hybrid_signature_from_migrated_account`, `tests_consumer::consumer_rejects_ecdsa_only_from_migrated_account`, `tests_consumer::consumer_counts_repeated_checks` |
| `migratable.cairo` | `perform_upgrade` | 3 | `tests_invariants::bootstrap_accepts_only_one_self_call_to_migrate`, `tests_invariants::only_the_account_itself_can_change_keys_verifier_or_class`, `tests_wallets::perform_upgrade_after_migration_reverts` |
| `migratable.cairo` | `execute_after_upgrade` | 3 | `tests_invariants::bootstrap_accepts_only_one_self_call_to_migrate`, `tests_invariants::only_the_account_itself_can_change_keys_verifier_or_class`, `tests_wallets::execute_after_upgrade_after_migration_reverts` |
| `migratable.cairo` | `rotate_falcon_public_key` | 10 | `tests_invariants::bootstrap_accepts_only_one_self_call_to_migrate`, `tests_invariants::registration_and_rotation_reject_malformed_keys_and_verifier`, `tests_invariants::rotate_falcon_key_before_registration_is_rejected` |
| `migratable.cairo` | `rotate_ecdsa_public_key` | 13 | `tests_invariants::bootstrap_accepts_only_one_self_call_to_migrate`, `tests_invariants::only_the_account_itself_can_change_keys_verifier_or_class`, `tests_invariants::the_ecdsa_key_and_its_mirror_stay_equal` |
| `migratable.cairo` | `set_verifier_class_hash` | 35 | `tests_guard::compatible_candidate_is_installed_and_then_validates`, `tests_guard::switching_back_to_the_baseline_works`, `tests_guard::baseline_to_small_is_installed_and_then_validates` |
| `migratable.cairo` | `upgrade` | 53 | `tests_dormant::active_account_cannot_upgrade_to_an_earlier_class`, `tests_invariants::bootstrap_accepts_only_one_self_call_to_migrate`, `tests_invariants::a_mirror_change_on_the_guard_run_is_not_seen` |
| `migratable.cairo` | `get_ecdsa_public_key` | 63 | `tests_consumer::checking_the_ecdsa_key_yourself_accepts_what_the_account_rejects`, `tests_guard::switching_back_to_the_baseline_works`, `tests_guard::small_back_to_baseline_restores_the_pointer_and_keys` |
| `migratable.cairo` | `get_falcon_public_key` | 61 | `tests_guard::switching_back_to_the_baseline_works`, `tests_guard::small_back_to_baseline_restores_the_pointer_and_keys`, `tests_guard::small_to_small_key_read_and_back_keeps_the_keys` |
| `migratable.cairo` | `get_verifier_class_hash` | 63 | `tests_guard::compatible_candidate_is_installed_and_then_validates`, `tests_guard::switching_back_to_the_baseline_works`, `tests_guard::baseline_to_small_is_installed_and_then_validates` |
| `migratable.cairo` | `is_falcon_registered` | 20 | `tests_invariants::bootstrap_accepts_only_one_self_call_to_migrate`, `tests_invariants::declare_before_registration_is_rejected`, `tests_invariants::a_failed_migration_leaves_the_account_as_it_was` |
| `guard.cairo` | `assert_compatible` | 20 | `tests_guard::compatible_candidate_is_installed_and_then_validates`, `tests_guard::switching_back_to_the_baseline_works`, `tests_guard::baseline_to_small_is_installed_and_then_validates` |
| `hybrid.cairo` | `__execute__` | 64 | `tests_guard::compatible_candidate_is_installed_and_then_validates`, `tests_guard::switching_back_to_the_baseline_works`, `tests_guard::baseline_to_small_is_installed_and_then_validates` |
| `hybrid.cairo` | `__validate__` | 67 | `tests::validate_accepts_hybrid_transaction`, `tests::validate_rejects_quantum_forged_ecdsa_only_transaction`, `tests_guard::compatible_candidate_is_installed_and_then_validates` |
| `hybrid.cairo` | `__validate_declare__` | 3 | `tests_invariants::declares_need_both_signatures`, `tests_pf::each_verifier_validates_a_declare`, `tests_pf::ecdsa_only_declare_is_rejected_on_the_small_verifier` |
| `hybrid.cairo` | `is_valid_signature` | 91 | `tests::deployed_account_accepts_hybrid_signature`, `tests::deployed_account_rejects_ecdsa_only`, `tests_consumer::consumer_accepts_hybrid_signature_from_migrated_account` |
| `hybrid.cairo` | `supports_interface` | 0 |  |
| `hybrid.cairo` | `__validate_deploy__` | 0 |  |
| `hybrid.cairo` | `get_ecdsa_public_key` | 1 | `tests::deployed_account_stores_keys` |
| `hybrid.cairo` | `get_falcon_public_key` | 1 | `tests::deployed_account_stores_keys` |

Notes on the rows with few or no direct calls:

- `supports_interface`: no test calls it directly. In `migratable.cairo` it still runs: the
  Argent-like and Braavos-like stand-ins in `tests_wallets.cairo` call it on the new class during
  their own `upgrade` (`selector!("supports_interface")`). In `hybrid.cairo` no test runs it.
- `__validate_deploy__` (`hybrid.cairo`): no Cairo test. It runs only when a hybrid class is
  deployed directly as a new account, not migrated; `signer/demo.mjs` does that on Sepolia, and
  no CI job runs it.
- `is_valid_signature` of the verifier classes (`hybrid.cairo`): the migratable account
  library-calls it on every signature check, so every row of `migratable.cairo` that checks a
  signature also runs it. The map counts only calls written in the tests.
- `perform_upgrade` and `execute_after_upgrade` (3 each): these are the Argent upgrade hooks. The
  Argent-like stand-ins in `tests_wallets.cairo` call them by selector inside their own `upgrade`,
  so every Argent migration test runs one of them; the map counts only the direct calls.

### Wallet kit (JavaScript)

Measured with Node's built-in coverage (Node 24.15.0, `--experimental-test-coverage`), limited to
the two scope files:

| File | Lines | Unit tests only (42 tests): line / branch / function | With the CI offline checks (46): line / branch / function |
| --- | ---: | --- | --- |
| `signer/pq_account_kit.mjs` | 687 | 86.75% / 81.78% / 83.67% | 92.14% / 87.70% / 90.38% |
| `signer/pq_keys.mjs` | 84 | 100% / 85.71% / 100% | 100% / 85.71% / 100% |

"CI offline checks" adds the four kit scripts the `contracts` job runs
(`verifier_switch_check.mjs`, `verifiers_check.mjs`, `scheme_switch_check.mjs`,
`wallet_profiles_check.mjs`). What CI does not run:

- `rotationCalls` (the calls for a key rotation). It ran on Sepolia on 2026-11-16 against the
  `testnet-v1` class (README, "Results on Starknet Sepolia", `signer/rotation_sepolia.mjs`).
- `hybridModeCalls` and most of `pqOnlyCalls` (PQ-only mode). `signer/pq_only_check.mjs` runs
  them offline but is not in CI, and its class hash checks expect a Scarb 2.18.0 build, so two of
  its 17 checks fail on the default 2.22.0 build. With it, the kit's line coverage is 94.76%.
- Parts of `accountMode` and `classifyClass`, and the branches of `inspectAccount` that need a node
  answer the offline tests do not give.

## 3. Release toolchain build

The classes of release `testnet-v1` were declared from Scarb 2.18.0 builds (Sierra 1.8.0). On
2026-11-26 the Sepolia gateway declared only Sierra 1.10.0 classes, so the repository builds
everything else with Scarb 2.22.0. Which Sierra versions mainnet accepts was not
checked.

Both builds below are from the same source (`e1ec601`); `contracts/src/hybrid.cairo` grew by 106
lines since the release, used only by classes outside `testnet-v1`. The 2.18.0 build reproduces
all four recorded digests of every class in [`testnet-v1.json`](../../release/testnet-v1.json)
(class hash, compiled class hash, Sierra and CASM SHA-256). The 2.22.0 build gives a different
class hash for every class, and none of those hashes is declared on Sepolia (`starknet_getClass`,
2026-12-12). Both builds are byte for byte the same on Windows and on the CI runner (Ubuntu
24.04): the static analysis workflow prints the SHA-256 of each artifact.

| Class | Class hash, Scarb 2.18.0 (= `testnet-v1`) | Class hash, Scarb 2.22.0 | Sierra felts 2.18 / 2.22 | CASM felts 2.18 / 2.22 | Class bytes 2.18 / 2.22 | Declare L2 gas 2.18 / 2.22 |
| --- | --- | --- | --- | --- | --- | --- |
| `HybridMigratableAccount` | `0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72` | `0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8` | 4,124 / 4,073 | 8,866 / 8,905 | 215,322 / 212,240 | 539,115,520 / 538,624,000 |
| `VerifierSwitchGuard` | `0x44779ad7a4ea11318759272383a06d06fdf1b7c007ba1e5f38a2096e6e26178` | `0x5c9ec30a24e573e08cad04ad71204f8fd638767b8a6c80a3ba085f3bf3c38d5` | 978 / 884 | 1,164 / 1,156 | 36,318 / 32,695 | 88,408,320 / 84,230,400 |
| `HybridShakeAccount` | `0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92` | `0x57ee28a53d97b8a6d209cbbce454767546abad45332f32e394028b59c987a4c` | 53,532 / 53,497 | 53,237 / 53,237 | 2,038,866 / 2,036,270 | 4,377,213,440 / 4,375,779,840 |
| `HybridPoseidonAccount` | `0x7f10b6f2f70e72ef87e97844b5f6f13d384c92afcfed2a1233a03524d359d6f` | `0x3297fd14cdff829c74f581d9ce4d5f578fe273435d26589ef9a1483a7d5baa0` | 51,261 / 51,224 | 49,043 / 49,043 | 1,900,820 / 1,898,479 | 4,112,410,880 / 4,110,895,360 |
| `HybridShakeVerifierPfSmall` | `0x333aa6a603a1edcf37867d774d65220528e684ed496f5d8a73ce24fcafb0fb1` | `0x4321d51ad923202d31007b907a1bd39dcba06bb7e0cf090aadb33c1fbdd451b` | 68,569 / 68,563 | 64,163 / 64,163 | 3,350,894 / 3,350,677 | 5,437,624,320 / 5,437,378,560 |
| `HybridShakeVerifierPfCompact` | `0x5e121c050ad841f727873ee3412aedcfb2d7c1c9f8c79a53a73251e79d9d4c7` | `0x2ce0d858e077329001b68b43def284b3f4bd331348c941be9307ca9509e0531` | 71,809 / 71,809 | 71,580 / 71,594 | 3,149,439 / 3,148,142 | 5,874,137,600 / 5,874,711,040 |
| `HybridShakeVerifierPfRecord` | `0x281a32f3b7c2eee62405318cd8b074a44ff17f6c804a003f80276b0dc3c905a` | `0x122bf400e0a22467275bf5f33eeb7b6f5f8c3eb62be80e94bf2e8f22e1da2eb` | 76,146 / 76,143 | 77,902 / 77,916 | 3,422,453 / 3,419,647 | 6,310,728,960 / 6,311,179,520 |

Sizes use the network's own measures (as in `bench/pf04/summarize.py`): CASM bytecode and Sierra
program length in felts, the declared class as compact JSON, and the declare's code L2 gas
(1,280 per code byte). The limits are 81,920 felts, 4,089,446 bytes and 5.8 x 10^9 L2 gas per
block; the changes between the two builds are under 1.5% except the guard (about 10% smaller), and
no class moves across a limit: compact and record stay above the block's L2 gas, as recorded.

### Which build to review

| Option | For | Against |
| --- | --- | --- |
| A. The 2.18.0 build (`testnet-v1` as declared) | The bytes accounts on `testnet-v1` run; the release's Sepolia evidence (`testnet-v1-evidence.json`) and the 2026-11-16 rotation and switch run used them | A new declaration on Sepolia needs Sierra 1.10.0, so the next deployment would not be these bytes |
| B. A 2.22.0 build of the same source | What any new declaration has to be; CI already runs all 224 tests on this toolchain | No class of it is declared yet; the Sepolia evidence would have to be repeated on it |

Recommendation: review the source at one frozen commit (procedure in
[`SECURITY.md`](../../SECURITY.md#freezing-the-scope)) and name option B as the release
candidate, with both builds' digests listed. The source is the same, so findings apply to both;
what differs is the compiler output, which a review of the source does not cover in either case.
Before the freeze, declare the 2.22.0 classes on Sepolia and repeat the in-place migration and
the guarded switch on them, so the build under review is also the build with evidence.

## 4. Reproduce

```sh
# 1. Static analysis
(cd contracts && scarb lint && scarb lint --test)          # Scarb 2.22.0
# Caracal 0.2.3: add `sierra-replace-ids = true` under [cairo] in contracts/Scarb.toml first
caracal detect contracts
# semgrep and the artifact digests: .github/workflows/static-analysis.yml

# 2. Coverage
node scripts/entrypoint_map.mjs
(cd signer && npm install --no-package-lock --no-audit --no-fund && \
  node --test --experimental-test-coverage --test-coverage-include=pq_account_kit.mjs \
    --test-coverage-include=pq_keys.mjs pq_keys.test.mjs pq_account_kit.test.mjs \
    verifier_switch_check.mjs verifiers_check.mjs scheme_switch_check.mjs wallet_profiles_check.mjs)

# 3. Builds: 2.18.0 must match testnet-v1; the 2.22.0 digests are printed by the workflow
(cd contracts && ASDF_SCARB_VERSION=2.18.0 scarb build) && node scripts/release_manifest.mjs --check
```
