# Invariants

What `HybridMigratableAccount` (`contracts/src/migratable.cairo`), the guard
(`contracts/src/guard.cairo`) and the hybrid check (`contracts/src/hybrid.cairo`) must keep true,
and the tests that check each one. The threats they answer are in
[`threat-model.md`](threat-model.md). Tests run with `scarb cairo-test` in `contracts/`;
`scripts/cairo_tests.mjs` checks their exact number in CI.

`scarb cairo-test` has no fuzzer. The property tests in `tests_invariants.cairo` sweep their inputs
in loops instead: every felt position of the signature, values from a Poseidon chain with a fixed
seed (the same on every run), and every state-changing entry point against several callers in both
account states. They are checks over many inputs, not random fuzzing.

Test names below are function names; the file is given once per group.

## INV-1 Both signatures, every time

Once the account is registered, `__validate__`, `__validate_declare__` and `is_valid_signature`
accept a signature only if the STARK-curve ECDSA half verifies against the stored key and the
Falcon-512 half verifies under the installed verifier, over the same hash. A malformed signature
gets a rejection (0, or `Account: invalid signature` in validation), not a panic.

Enforced by `_verify` in `migratable.cairo` and `verify_hybrid` in `hybrid.cairo`.

- `tests.cairo`: `broken_ecdsa_part_fails`, `broken_falcon_part_fails`, `ecdsa_only_signature_fails`,
  `falcon_only_signature_fails`, `wrong_message_fails`, `deployed_account_rejects_ecdsa_only`,
  `validate_rejects_quantum_forged_ecdsa_only_transaction`
- `tests_migration.cairo`: `migrated_account_rejects_ecdsa_only`,
  `migrated_account_rejects_forged_ecdsa_with_bad_falcon`,
  `migrated_validate_rejects_ecdsa_only_transaction`, `tampered_falcon_hint_is_rejected`,
  `truncated_signature_is_rejected`
- `tests_pf.cairo`: `each_verifier_rejects_a_bad_ecdsa_or_a_bad_falcon_half`,
  `ecdsa_only_declare_is_rejected_on_the_small_verifier`
- `tests_guard.cairo`: `ecdsa_only_switch_is_rejected_in_validate`,
  `falcon_only_switch_is_rejected_in_validate`, `wrong_ecdsa_key_switch_is_rejected_in_validate`
- `tests_consumer.cairo`: `consumer_rejects_ecdsa_only_from_migrated_account`
- New in `tests_invariants.cairo`, each run on the baseline SHAKE-256 verifier and on the small
  verifier: `every_single_felt_change_to_the_signature_is_rejected` and
  `every_single_felt_change_is_rejected_on_the_small_verifier` (all 62 positions),
  `random_ecdsa_halves_and_random_hashes_are_rejected` (16 draws each),
  `malformed_signature_lengths_return_zero` (10 lengths and two layouts),
  `declares_need_both_signatures`

## INV-2 Bootstrap accepts one thing only

Before registration (class replaced, `migrate` not run), `__validate__` accepts exactly one call,
to the account itself, with selector `migrate`, signed with ECDSA by `Account_public_key`.
Declares are rejected and `is_valid_signature` answers 0.

Enforced by the bootstrap branch of `__validate__`, `__validate_declare__` and
`is_valid_signature` in `migratable.cairo`.

- `tests_migration.cairo`: `bootstrap_accepts_ecdsa_only_migrate_call`,
  `bootstrap_rejects_the_removed_register_call`, `bootstrap_rejects_any_other_call`,
  `unregistered_account_signature_check_returns_zero`
- New: `bootstrap_accepts_only_one_self_call_to_migrate` (11 call lists, each with an ECDSA and a
  hybrid signature, and the single `migrate` call signed by another key),
  `declare_before_registration_is_rejected`

This narrows the bootstrap window; it does not close it (threat model R2).

## INV-3 Keys are registered only with proof that the owner holds them

`migrate`, `perform_upgrade` and `execute_after_upgrade` keep the new keys only if a hybrid
signature by exactly those keys over `registration_hash(ecdsa_key, falcon_key)` verifies under the
chosen verifier. Otherwise the whole call reverts and the account stays as it was. A proof made
for the rotation domain does not count.

Enforced by `_migrate` and `_migrate_from_data` in `migratable.cairo`.

- `tests_migration.cairo`: `migrate_without_valid_proof_fails`
- `tests_wallets.cairo`: `registration_hash_matches_off_chain_signer`,
  `argent_upgrade_with_wrong_ecdsa_proof_reverts`, `argent_upgrade_with_tampered_falcon_proof_reverts`,
  `argent_upgrade_with_trailing_data_reverts`, `argent_0_3_upgrade_with_wrong_ecdsa_proof_reverts`,
  `braavos_migrate_with_wrong_ecdsa_proof_reverts`,
  `argent_upgrade_to_small_with_tampered_falcon_proof_reverts`,
  `argent_0_3_upgrade_to_small_with_tampered_falcon_proof_reverts`,
  `argent_0_3_upgrade_to_small_with_wrong_ecdsa_proof_reverts`,
  `braavos_migrate_to_small_with_tampered_falcon_proof_reverts`
- `tests_pf.cairo`: `migration_with_a_wrong_key_proof_reverts_on_the_compact_verifier`, the same on
  the record and small verifiers
- New: `a_failed_migration_leaves_the_account_as_it_was` (three bad proofs on one account, then the
  right one), `a_rotation_proof_cannot_register_keys`

## INV-4 Registration happens once

After registration, `migrate`, `perform_upgrade` and `execute_after_upgrade` revert
(`Migratable: already registered`).

- `tests_migration.cairo`: `migrate_twice_fails`
- `tests_wallets.cairo`: `migrate_twice_reverts`, `perform_upgrade_after_migration_reverts`,
  `execute_after_upgrade_after_migration_reverts`

## INV-5 Keys and verifier have the right shape

The ECDSA key is non-zero, the Falcon key is exactly 29 felts and the verifier class hash is
non-zero, at deployment, migration, rotation and switch.

Enforced by `_register`, `_migrate`, `rotate_falcon_public_key`, `rotate_ecdsa_public_key`,
`set_verifier_class_hash` in `migratable.cairo`, and `HybridAccountComponent::initializer`.

- `tests_migration.cairo`: `migrate_with_short_falcon_key_fails`, `rotate_short_falcon_key_fails`,
  `rotate_ecdsa_key_to_zero_fails`, `set_verifier_to_zero_fails`
- `tests_guard.cairo`: `zero_class_hash_reverts`
- New: `registration_and_rotation_reject_malformed_keys_and_verifier` (zero ECDSA key, Falcon keys
  of 0, 28 and 30 felts, zero verifier at migration, a 30-felt Falcon key at rotation, each with its
  revert reason)

## INV-6 Key rotation needs proof by the new key pair

`rotate_falcon_public_key` and `rotate_ecdsa_public_key` keep the new key only if a hybrid
signature by the key pair the account will hold verifies over `rotation_hash(ecdsa_key,
falcon_key)`. Before registration both revert.

- `tests_migration.cairo`: `rotation_hash_matches_off_chain_signer`,
  `rotate_ecdsa_key_switches_the_classical_key`, `rotate_ecdsa_key_without_proof_by_new_key_fails`,
  `rotate_ecdsa_key_with_proof_over_other_message_fails`, `rotate_ecdsa_key_nobody_can_sign_for_fails`,
  `rotate_ecdsa_key_before_registration_fails`, `falcon_key_rotation_takes_effect`,
  `rotate_falcon_key_without_proof_by_new_key_fails`, `rotate_falcon_key_nobody_can_sign_for_fails`
- New: `rotate_falcon_key_before_registration_is_rejected`

## INV-7 A verifier switch is checked

`set_verifier_class_hash` keeps the new class only if it accepts this transaction's own hash and
signature, and `Account_public_key`, the mirror `ecdsa_public_key`, the Falcon key and the pointer
read the same after it ran. Otherwise the transaction reverts and the old verifier stays.
`VerifierSwitchGuard::assert_compatible` repeats the signature check in the same multicall, for
accounts on earlier classes, and only for the account that calls it. It runs the candidate again and
re-reads what the account reports: the pointer, `Account_public_key` and the Falcon key.

- `tests_migration.cairo`: `set_verifier_accepting_the_transaction_signature_succeeds`,
  `set_verifier_of_another_scheme_fails`, `set_verifier_to_a_class_that_is_not_a_verifier_fails`,
  `set_verifier_without_a_transaction_signature_fails`
- `tests_guard.cairo`: `compatible_candidate_is_installed_and_then_validates`,
  `switching_back_to_the_baseline_works`, `baseline_to_small_is_installed_and_then_validates`,
  `small_back_to_baseline_restores_the_pointer_and_keys`,
  `small_to_small_key_read_and_back_keeps_the_keys`, `incompatible_scheme_reverts_the_whole_transaction`,
  `undeclared_class_hash_reverts`, `class_without_is_valid_signature_reverts`,
  `class_with_a_wrong_answer_reverts`, `candidate_that_rewrites_the_key_reverts_and_the_key_is_restored`,
  `direct_switch_to_a_key_rewriting_candidate_reverts`, `direct_switch_to_an_incompatible_scheme_reverts`,
  `guard_before_the_switch_reverts`, `guard_naming_another_class_reverts`,
  `guard_called_by_someone_else_panics`
- New: `the_guard_reverts_when_the_reported_ecdsa_key_changes_on_its_run` (the guard's re-check
  reverts the switch), `a_mirror_change_on_the_guard_run_is_not_seen` (pins the limit below, as
  `contracts/docs/verifier-replacement.md` says)

Not an invariant: the switch's own check covers only the candidate's first run. Every later run is
unchecked by the account: the guard's run, where the guard re-reads only the pointer,
`Account_public_key` and the Falcon key, and every transaction after the switch. Other slots are
never checked. A candidate runs as trusted code (threat model R3, T11).

## INV-8 Only the account changes itself

`migrate`, `perform_upgrade`, `execute_after_upgrade`, `rotate_falcon_public_key`,
`rotate_ecdsa_public_key`, `set_verifier_class_hash` and `upgrade` revert unless the caller is the
account (`Migratable: only self`). After registration, a self-call needs a transaction that passed
INV-1, so changing a key, the verifier or the class needs both signatures.

Enforced by `_assert_only_self` in `migratable.cairo`.

- `tests_migration.cairo`: `migrate_from_outsider_fails`, `rotate_ecdsa_key_from_outsider_fails`,
  `rotate_falcon_key_from_outsider_fails`, `set_verifier_from_outsider_fails`,
  `upgrade_from_outsider_fails`
- `tests_wallets.cairo`: `braavos_migrate_from_outsider_reverts`
- `tests_guard.cairo`: `external_caller_cannot_execute_or_switch`
- New: `only_the_account_itself_can_change_keys_verifier_or_class` (7 entry points, 4 callers
  including address zero, bootstrap and registered state: 56 calls, state unchanged after)

## INV-9 Only the protocol executes

`__execute__` runs only when the caller is address zero and the transaction version is at least 1
(query versions likewise).

Enforced by `execution::assert_protocol_caller` and `execution::assert_valid_tx_version`.

- `tests_guard.cairo`: `external_caller_cannot_execute_or_switch`
- New: `execute_rejects_version_zero_and_a_call_from_the_account` (version 0, query version 0, a call
  from the account itself; version 1 passes)

## INV-10 `upgrade` replaces the class and nothing else

`upgrade` is a self-call (INV-8) that installs any class without checking it, as account upgrades
do. The address and storage stay.

- `tests_migration.cairo`: `upgrade_from_outsider_fails`
- New: `the_ecdsa_key_and_its_mirror_stay_equal` upgrades four accounts to a storage probe class and
  reads their storage at the same address

## INV-11 The ECDSA key and its mirror stay equal

After every change the account's own code makes (migration, either rotation, verifier switch),
`Account_public_key` (what wallets and `get_ecdsa_public_key` read) equals `ecdsa_public_key` (what
the verifier reads), the Falcon key is the one registered or rotated to, and the pointer is the one
installed. A verifier class runs in the same storage and can write these slots (INV-7).

Enforced by `_migrate`, `_register` and `rotate_ecdsa_public_key` writing both slots, and the
re-read in `set_verifier_class_hash`.

- `tests_migration.cairo`: `migration_keeps_address_and_ecdsa_key`,
  `rotate_ecdsa_key_switches_the_classical_key` (indirectly: through the getters and the signature
  check)
- New: `the_ecdsa_key_and_its_mirror_stay_equal` (reads the raw slots after each of the four changes)

## INV-12 Address and funds stay

Migration replaces the class at the same address; balances held for that address do not move,
and after migration only a hybrid-signed transaction moves them.

- `tests_migration.cairo`: `migration_keeps_address_and_ecdsa_key`
- New: `funds_stay_at_the_address_and_only_hybrid_transactions_move_them` (a token balance before
  and after migration; five forged signatures revert and leave it unchanged; the hybrid one moves it)
- On Sepolia, the migrated account `0x54370be5…4c41` lost exactly the migration fee (README,
  Results on Starknet Sepolia).

## OFF-1 Migration slots are empty before migration (off chain)

Not enforced by the contract. `inspectAccount` in `signer/pq_account_kit.mjs` refuses an account
whose `ecdsa_public_key`, `falcon_public_key` or `Migratable_verifier_class_hash` slot is non-zero.
`signer/storage_collision_check.mjs` found them empty on 48 mainnet accounts across 14 wallet
classes. SECURITY.md question 2 asks the review to confirm it.

## Count

12 contract invariants and one off-chain check. Only INV-4 needed no new test.
`tests_invariants.cairo` adds 17 tests across the other eleven: gaps in INV-1, 2, 3, 5, 8, 9, 10, 11
and 12, one missing case in INV-6, and the guard's re-check and its documented limit in INV-7.
