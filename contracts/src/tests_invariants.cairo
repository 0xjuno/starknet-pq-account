//! Invariant tests for `HybridMigratableAccount`: the properties listed in
//! contracts/docs/invariants.md that no earlier test checked, or checked for one input only.
//!
//! `scarb cairo-test` has no fuzzer, so the property tests sweep their inputs in loops: every felt
//! position of the hybrid signature, values drawn from a Poseidon chain with a fixed seed (the same
//! values on every run), and every state-changing entry point against several callers in both
//! account states. A failing input shows up in the panic message.

use core::poseidon::poseidon_hash_span;
use starknet::account::Call;
use starknet::syscalls::{call_contract_syscall, deploy_syscall};
use starknet::{ClassHash, ContractAddress, SyscallResult, SyscallResultTrait};
use crate::guard::VerifierSwitchGuard;
use crate::hybrid::{HybridShakeAccount, HybridShakeVerifierPfSmall};
use crate::migratable::HybridMigratableAccount::{
    INVALID_FALCON_KEY, INVALID_PROOF, INVALID_VERIFIER, NOT_REGISTERED, NO_ECDSA_KEY, ONLY_SELF,
};
use crate::migratable::LegacyOzLikeAccount::{ILegacyDispatcher, ILegacyDispatcherTrait};
use crate::migratable::{
    HybridMigratableAccount, IMigratableDispatcher, IMigratableDispatcherTrait,
    LegacyOzLikeAccount,
};
use crate::tests_migration::{deploy_legacy, hybrid_sig, migrate};
use crate::tests_rotation_fixture::{ecdsa_rotation_proof, falcon_pk_b, falcon_rotation_proof};
use crate::tests_wallets_fixture::{
    ECDSA_PK, ECDSA_R, ECDSA_S, REGISTRATION_HASH, WRONG_ECDSA_PK, WRONG_ECDSA_R, WRONG_ECDSA_S,
    falcon_pk, falcon_sig,
};
use crate::utils::interface::{IHybridAccountDispatcher, IHybridAccountDispatcherTrait};

const MSG: felt252 = REGISTRATION_HASH;
const SEED: felt252 = 'pq-invariants-v1';
const INVALID_SIGNATURE: felt252 = 'Account: invalid signature';

/// A token that keeps balances by address, enough to see funds before and after a migration.
#[starknet::interface]
pub trait IMockToken<TState> {
    fn mint(ref self: TState, to: ContractAddress, amount: u128);
    fn transfer(ref self: TState, to: ContractAddress, amount: u128);
    fn balance_of(self: @TState, owner: ContractAddress) -> u128;
}

#[starknet::contract]
mod MockToken {
    use starknet::storage::{Map, StorageMapReadAccess, StorageMapWriteAccess};
    use starknet::{ContractAddress, get_caller_address};

    #[storage]
    struct Storage {
        balances: Map<ContractAddress, u128>,
    }

    #[abi(embed_v0)]
    impl MockTokenImpl of super::IMockToken<ContractState> {
        fn mint(ref self: ContractState, to: ContractAddress, amount: u128) {
            self.balances.write(to, self.balances.read(to) + amount);
        }

        fn transfer(ref self: ContractState, to: ContractAddress, amount: u128) {
            let from = get_caller_address();
            self.balances.write(from, self.balances.read(from) - amount);
            self.balances.write(to, self.balances.read(to) + amount);
        }

        fn balance_of(self: @ContractState, owner: ContractAddress) -> u128 {
            self.balances.read(owner)
        }
    }
}

/// Reads the account's raw storage after the account upgrades to it. Same storage names as
/// `HybridMigratableAccount`.
#[starknet::interface]
pub trait IStorageProbe<TState> {
    fn account_public_key(self: @TState) -> felt252;
    fn mirrored_ecdsa_public_key(self: @TState) -> felt252;
    fn falcon_public_key(self: @TState) -> Array<felt252>;
    fn verifier_class_hash(self: @TState) -> ClassHash;
}

#[starknet::contract]
mod StorageProbe {
    use starknet::ClassHash;
    use starknet::storage::{StoragePointerReadAccess, Vec, VecTrait};

    #[storage]
    struct Storage {
        Account_public_key: felt252,
        ecdsa_public_key: felt252,
        falcon_public_key: Vec<felt252>,
        Migratable_verifier_class_hash: ClassHash,
    }

    #[abi(embed_v0)]
    impl ProbeImpl of super::IStorageProbe<ContractState> {
        fn account_public_key(self: @ContractState) -> felt252 {
            self.Account_public_key.read()
        }

        fn mirrored_ecdsa_public_key(self: @ContractState) -> felt252 {
            self.ecdsa_public_key.read()
        }

        fn falcon_public_key(self: @ContractState) -> Array<felt252> {
            let mut key = array![];
            let len = self.falcon_public_key.len();
            let mut i = 0;
            while i != len {
                key.append(self.falcon_public_key.at(i).read());
                i += 1;
            }
            key
        }

        fn verifier_class_hash(self: @ContractState) -> ClassHash {
            self.Migratable_verifier_class_hash.read()
        }
    }
}

// ---------------------------------------------------------------- helpers

fn addr(value: felt252) -> ContractAddress {
    value.try_into().unwrap()
}

fn verifier() -> ClassHash {
    HybridShakeAccount::TEST_CLASS_HASH.try_into().unwrap()
}

fn small() -> ClassHash {
    HybridShakeVerifierPfSmall::TEST_CLASS_HASH.try_into().unwrap()
}

/// The n-th value of the fixed Poseidon chain.
fn draw(n: u32) -> felt252 {
    poseidon_hash_span(array![SEED, n.into()].span())
}

fn sig_with(r: felt252, s: felt252) -> Array<felt252> {
    let mut sig = array![r, s];
    for f in falcon_sig() {
        sig.append(f);
    }
    sig
}

/// `sig` with `delta` added to the felt at `index`.
fn changed_at(sig: Span<felt252>, index: u32, delta: felt252) -> Array<felt252> {
    let mut out = array![];
    let mut i = 0;
    for f in sig {
        out.append(if i == index {
            *f + delta
        } else {
            *f
        });
        i += 1;
    }
    out
}

/// The first `len` felts of the hybrid signature, padded with zeros past its end.
fn resized(len: u32) -> Array<felt252> {
    let sig = hybrid_sig();
    let mut out = array![];
    let mut i = 0;
    while i != len {
        out.append(if i < sig.len() {
            *sig.at(i)
        } else {
            0
        });
        i += 1;
    }
    out
}

/// A legacy account replaced by the migratable class without `migrate` (the bootstrap state).
fn upgraded_only() -> ContractAddress {
    let address = deploy_legacy();
    starknet::testing::set_contract_address(address);
    ILegacyDispatcher { contract_address: address }
        .upgrade(HybridMigratableAccount::TEST_CLASS_HASH.try_into().unwrap());
    address
}

fn migrated() -> ContractAddress {
    let address = deploy_legacy();
    migrate(address);
    address
}

/// `migrate` as a raw self-call, so a revert comes back as an error instead of a panic.
fn migrate_raw(
    address: ContractAddress,
    ecdsa_public_key: felt252,
    falcon_public_key: Array<felt252>,
    verifier_class_hash: ClassHash,
    proof: Array<felt252>,
) -> SyscallResult<Span<felt252>> {
    let mut data = array![];
    ecdsa_public_key.serialize(ref data);
    falcon_public_key.serialize(ref data);
    verifier_class_hash.serialize(ref data);
    proof.serialize(ref data);
    starknet::testing::set_contract_address(address);
    call_contract_syscall(address, selector!("migrate"), data.span())
}

/// `__validate__` as the protocol calls it, in a transaction with hash MSG and `signature`.
fn validate(
    account: ContractAddress, calls: Array<Call>, signature: Array<felt252>,
) -> SyscallResult<Span<felt252>> {
    starknet::testing::set_contract_address(addr(0));
    starknet::testing::set_version(3);
    starknet::testing::set_transaction_hash(MSG);
    starknet::testing::set_signature(signature.span());
    let mut data = array![];
    calls.serialize(ref data);
    call_contract_syscall(account, selector!("__validate__"), data.span())
}

/// One transaction: `__validate__`, then `__execute__`, both entered by the protocol.
fn transact(
    account: ContractAddress, calls: Array<Call>, signature: Array<felt252>,
) -> SyscallResult<Span<felt252>> {
    let mut data = array![];
    calls.serialize(ref data);
    validate(account, calls, signature)?;
    call_contract_syscall(account, selector!("__execute__"), data.span())
}

fn validate_declare(account: ContractAddress, signature: Array<felt252>) -> SyscallResult<Span<felt252>> {
    starknet::testing::set_contract_address(addr(0));
    starknet::testing::set_version(3);
    starknet::testing::set_transaction_hash(MSG);
    starknet::testing::set_signature(signature.span());
    call_contract_syscall(account, selector!("__validate_declare__"), array![0x123].span())
}

fn self_call(account: ContractAddress, selector: felt252) -> Call {
    Call { to: account, selector, calldata: array![].span() }
}

/// The call failed, and `reason` is among the felts of its error.
fn assert_reverts_with(result: SyscallResult<Span<felt252>>, reason: felt252, case: u32) {
    match result {
        Ok(_) => panic!("case {case}: succeeded, expected a revert with {reason}"),
        Err(error) => {
            let mut found = false;
            for felt in error.span() {
                found = found || *felt == reason;
            }
            assert!(found, "case {case}: reverted with {:?}, expected {reason}", error);
        },
    }
}

fn assert_migrated_state(address: ContractAddress) {
    let m = IMigratableDispatcher { contract_address: address };
    assert!(m.is_falcon_registered());
    assert_eq!(m.get_ecdsa_public_key(), ECDSA_PK);
    assert_eq!(m.get_falcon_public_key(), falcon_pk());
    assert_eq!(m.get_verifier_class_hash(), verifier());
}

fn assert_bootstrap_state(address: ContractAddress) {
    let m = IMigratableDispatcher { contract_address: address };
    assert!(!m.is_falcon_registered());
    assert_eq!(m.get_ecdsa_public_key(), ECDSA_PK);
    assert_eq!(m.get_falcon_public_key(), array![]);
    let zero: ClassHash = 0.try_into().unwrap();
    assert_eq!(m.get_verifier_class_hash(), zero);
}

// ---------------------------------------------------------------- INV-1 both signatures
// Each INV-1 test runs on the baseline SHAKE-256 verifier and on the small verifier.

/// An account migrated to `verifier_class_hash`. The salt is the class hash, so one test can
/// deploy one account per verifier.
fn migrated_to(verifier_class_hash: ClassHash) -> ContractAddress {
    let (address, _) = deploy_syscall(
        LegacyOzLikeAccount::TEST_CLASS_HASH, verifier_class_hash.into(), array![ECDSA_PK].span(), false,
    )
        .unwrap_syscall();
    starknet::testing::set_contract_address(address);
    ILegacyDispatcher { contract_address: address }
        .upgrade(HybridMigratableAccount::TEST_CLASS_HASH.try_into().unwrap());
    migrate_raw(address, ECDSA_PK, falcon_pk(), verifier_class_hash, hybrid_sig()).unwrap_syscall();
    address
}

fn both_verifiers() -> Array<ClassHash> {
    array![verifier(), small()]
}

/// Every single-felt change to the signature makes `is_valid_signature` answer 0. One test per
/// verifier: the 62 checks on both would exceed the default test gas.
fn assert_every_single_felt_change_is_rejected(verifier_class_hash: ClassHash) {
    let sig = hybrid_sig();
    assert_eq!(sig.len(), 62);
    let account = IHybridAccountDispatcher { contract_address: migrated_to(verifier_class_hash) };
    assert_eq!(account.is_valid_signature(MSG, sig.clone()), starknet::VALIDATED);
    for i in 0..sig.len() {
        let result = account.is_valid_signature(MSG, changed_at(sig.span(), i, 1));
        assert!(result == 0, "felt {i} + 1 still verifies");
    }
}

#[test]
fn every_single_felt_change_to_the_signature_is_rejected() {
    assert_every_single_felt_change_is_rejected(verifier());
}

#[test]
fn every_single_felt_change_is_rejected_on_the_small_verifier() {
    assert_every_single_felt_change_is_rejected(small());
}

#[test]
fn random_ecdsa_halves_and_random_hashes_are_rejected() {
    for v in both_verifiers() {
        let account = IHybridAccountDispatcher { contract_address: migrated_to(v) };
        for n in 0..16_u32 {
            // A random ECDSA half with the account's real Falcon half.
            let forged = sig_with(draw(3 * n), draw(3 * n + 1));
            assert!(account.is_valid_signature(MSG, forged) == 0, "draw {n}: random r, s verify");
            // The real signature replayed over another hash.
            let other = draw(3 * n + 2);
            assert!(account.is_valid_signature(other, hybrid_sig()) == 0, "draw {n}: other hash");
        }
    }
}

#[test]
fn malformed_signature_lengths_return_zero() {
    for v in both_verifiers() {
        let account = IHybridAccountDispatcher { contract_address: migrated_to(v) };
        let lengths = array![0_u32, 1, 2, 3, 31, 60, 61, 63, 64, 124];
        for len in lengths {
            assert!(account.is_valid_signature(MSG, resized(len)) == 0, "length {len} verifies");
        }
        // Falcon half alone, and the ECDSA half twice.
        assert_eq!(account.is_valid_signature(MSG, falcon_sig()), 0);
        assert_eq!(account.is_valid_signature(MSG, array![ECDSA_R, ECDSA_S, ECDSA_R, ECDSA_S]), 0);
    }
}

#[test]
fn declares_need_both_signatures() {
    for v in both_verifiers() {
        let address = migrated_to(v);
        validate_declare(address, hybrid_sig()).unwrap_syscall();
        assert_reverts_with(validate_declare(address, array![ECDSA_R, ECDSA_S]), INVALID_SIGNATURE, 0);
        assert_reverts_with(validate_declare(address, falcon_sig()), INVALID_SIGNATURE, 1);
        assert_reverts_with(
            validate_declare(address, sig_with(WRONG_ECDSA_R, WRONG_ECDSA_S)), INVALID_SIGNATURE, 2,
        );
    }
}

// ---------------------------------------------------------------- INV-2 bootstrap accepts one thing only

#[test]
fn bootstrap_accepts_only_one_self_call_to_migrate() {
    let address = upgraded_only();
    let other = deploy_legacy();
    let ecdsa = array![ECDSA_R, ECDSA_S];
    let migrate_call = self_call(address, selector!("migrate"));

    // Control: exactly [self.migrate], signed by the stored ECDSA key.
    validate(address, array![migrate_call], ecdsa.clone()).unwrap_syscall();

    let cases: Array<Array<Call>> = array![
        array![],
        array![migrate_call, migrate_call],
        array![migrate_call, self_call(other, selector!("transfer"))],
        array![self_call(other, selector!("migrate"))],
        array![self_call(address, selector!("upgrade"))],
        array![self_call(address, selector!("perform_upgrade"))],
        array![self_call(address, selector!("execute_after_upgrade"))],
        array![self_call(address, selector!("rotate_ecdsa_public_key"))],
        array![self_call(address, selector!("rotate_falcon_public_key"))],
        array![self_call(address, selector!("set_verifier_class_hash"))],
        array![self_call(other, selector!("transfer"))],
    ];
    let mut case = 0;
    for calls in cases {
        assert_reverts_with(validate(address, calls.clone(), ecdsa.clone()), NOT_REGISTERED, case);
        // A full hybrid signature does not open anything else either.
        assert_reverts_with(validate(address, calls, hybrid_sig()), NOT_REGISTERED, case);
        case += 1;
    }
    // The single migrate call, signed by another ECDSA key.
    assert_reverts_with(
        validate(address, array![migrate_call], array![WRONG_ECDSA_R, WRONG_ECDSA_S]),
        INVALID_SIGNATURE,
        case,
    );
    assert_bootstrap_state(address);
}

#[test]
fn declare_before_registration_is_rejected() {
    let address = upgraded_only();
    assert_reverts_with(validate_declare(address, array![ECDSA_R, ECDSA_S]), NOT_REGISTERED, 0);
    assert_reverts_with(validate_declare(address, hybrid_sig()), NOT_REGISTERED, 1);
    assert_bootstrap_state(address);
}

// ---------------------------------------------------------------- INV-3 proof of both keys, INV-5 key shape

#[test]
fn a_failed_migration_leaves_the_account_as_it_was() {
    let address = upgraded_only();
    let bad_falcon = changed_at(hybrid_sig().span(), 2 + 29, 1);
    let proofs = array![sig_with(WRONG_ECDSA_R, WRONG_ECDSA_S), bad_falcon, array![]];
    let mut case = 0;
    for proof in proofs {
        assert_reverts_with(migrate_raw(address, ECDSA_PK, falcon_pk(), verifier(), proof), INVALID_PROOF, case);
        assert_bootstrap_state(address);
        case += 1;
    }
    // The same account still migrates with the right proof.
    migrate_raw(address, ECDSA_PK, falcon_pk(), verifier(), hybrid_sig()).unwrap_syscall();
    assert_migrated_state(address);
}

#[test]
fn a_rotation_proof_cannot_register_keys() {
    // Each rotation proof is a valid hybrid signature by exactly the keys passed here, but over
    // the rotation domain, so it must not count as a registration proof.
    let address = upgraded_only();
    assert_reverts_with(
        migrate_raw(address, WRONG_ECDSA_PK, falcon_pk(), verifier(), ecdsa_rotation_proof()),
        INVALID_PROOF,
        0,
    );
    assert_reverts_with(
        migrate_raw(address, ECDSA_PK, falcon_pk_b(), verifier(), falcon_rotation_proof()),
        INVALID_PROOF,
        1,
    );
    assert_bootstrap_state(address);
}

#[test]
fn registration_and_rotation_reject_malformed_keys_and_verifier() {
    let address = upgraded_only();
    let mut short = falcon_pk();
    let _ = short.pop_front();
    let mut long = falcon_pk();
    long.append(1);
    let zero: ClassHash = 0.try_into().unwrap();
    assert_reverts_with(migrate_raw(address, 0, falcon_pk(), verifier(), hybrid_sig()), NO_ECDSA_KEY, 0);
    assert_reverts_with(migrate_raw(address, ECDSA_PK, short, verifier(), hybrid_sig()), INVALID_FALCON_KEY, 1);
    assert_reverts_with(
        migrate_raw(address, ECDSA_PK, long.clone(), verifier(), hybrid_sig()), INVALID_FALCON_KEY, 2,
    );
    assert_reverts_with(migrate_raw(address, ECDSA_PK, array![], verifier(), hybrid_sig()), INVALID_FALCON_KEY, 3);
    assert_reverts_with(migrate_raw(address, ECDSA_PK, falcon_pk(), zero, hybrid_sig()), INVALID_VERIFIER, 4);
    assert_bootstrap_state(address);

    migrate_raw(address, ECDSA_PK, falcon_pk(), verifier(), hybrid_sig()).unwrap_syscall();
    let mut data = array![];
    long.serialize(ref data);
    falcon_rotation_proof().serialize(ref data);
    starknet::testing::set_contract_address(address);
    assert_reverts_with(
        call_contract_syscall(address, selector!("rotate_falcon_public_key"), data.span()),
        INVALID_FALCON_KEY,
        5,
    );
    assert_migrated_state(address);
}

// ---------------------------------------------------------------- INV-6 key rotation

#[test]
fn rotate_falcon_key_before_registration_is_rejected() {
    let address = upgraded_only();
    let mut data = array![];
    falcon_pk_b().serialize(ref data);
    falcon_rotation_proof().serialize(ref data);
    starknet::testing::set_contract_address(address);
    assert_reverts_with(
        call_contract_syscall(address, selector!("rotate_falcon_public_key"), data.span()),
        NOT_REGISTERED,
        0,
    );
    assert_bootstrap_state(address);
}

// ---------------------------------------------------------------- INV-7 verifier switch

// The switch's own check covers only the candidate's first run, inside `set_verifier_class_hash`.
// Every later run (the guard's run in the same transaction, and every transaction after the
// switch) is unchecked by the account; the guard re-reads only what the account reports on its run
// (pointer, `Account_public_key`, Falcon key). A candidate is trusted code
// (contracts/docs/verifier-replacement.md, threat model T11 and R3). The two candidates below
// accept every signature, count their runs in the account's storage, and write one slot from
// their second run on, which in a guarded switch is the guard's run.

#[starknet::contract]
mod MirrorWritingVerifier {
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};

    #[storage]
    struct Storage {
        ecdsa_public_key: felt252,
        slot_writer_runs: felt252,
    }

    #[external(v0)]
    fn is_valid_signature(
        ref self: ContractState, hash: felt252, signature: Array<felt252>,
    ) -> felt252 {
        let runs = self.slot_writer_runs.read();
        self.slot_writer_runs.write(runs + 1);
        if runs != 0 {
            self.ecdsa_public_key.write('other key');
        }
        starknet::VALIDATED
    }
}

#[starknet::contract]
mod AccountKeyWritingVerifier {
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};

    #[storage]
    struct Storage {
        Account_public_key: felt252,
        slot_writer_runs: felt252,
    }

    #[external(v0)]
    fn is_valid_signature(
        ref self: ContractState, hash: felt252, signature: Array<felt252>,
    ) -> felt252 {
        let runs = self.slot_writer_runs.read();
        self.slot_writer_runs.write(runs + 1);
        if runs != 0 {
            self.Account_public_key.write('other key');
        }
        starknet::VALIDATED
    }
}

/// One guarded switch transaction from a migrated account to `candidate`.
fn guarded_switch(candidate: ClassHash) -> (ContractAddress, SyscallResult<Span<felt252>>) {
    let address = migrated();
    let (guard, _) = deploy_syscall(VerifierSwitchGuard::TEST_CLASS_HASH, 0, array![].span(), false)
        .unwrap_syscall();
    let calls = array![
        Call {
            to: address, selector: selector!("set_verifier_class_hash"),
            calldata: array![candidate.into()].span(),
        },
        Call {
            to: guard, selector: selector!("assert_compatible"),
            calldata: array![address.into(), candidate.into()].span(),
        },
    ];
    (address, transact(address, calls, hybrid_sig()))
}

#[test]
fn the_guard_reverts_when_the_reported_ecdsa_key_changes_on_its_run() {
    let candidate: ClassHash = AccountKeyWritingVerifier::TEST_CLASS_HASH.try_into().unwrap();
    let (address, result) = guarded_switch(candidate);
    assert_reverts_with(result, VerifierSwitchGuard::STATE_CHANGED, 0);
    assert_migrated_state(address);
}

#[test]
fn a_mirror_change_on_the_guard_run_is_not_seen() {
    // Pins the documented limit. If the guard or the account starts checking the mirror after the
    // switch's own check, this test fails and the docs change with it.
    let candidate: ClassHash = MirrorWritingVerifier::TEST_CLASS_HASH.try_into().unwrap();
    let (address, result) = guarded_switch(candidate);
    result.unwrap_syscall();
    let m = IMigratableDispatcher { contract_address: address };
    assert_eq!(m.get_verifier_class_hash(), candidate);
    assert_eq!(m.get_ecdsa_public_key(), ECDSA_PK);
    assert_eq!(m.get_falcon_public_key(), falcon_pk());
    assert_eq!(probe(address).mirrored_ecdsa_public_key(), 'other key');
}
// ---------------------------------------------------------------- INV-8 only the account changes itself
#[test]
fn only_the_account_itself_can_change_keys_verifier_or_class() {
    // Each state-changing entry point with well-formed arguments, so the call reaches the
    // caller check instead of failing to deserialize.
    let entry_points: Array<(felt252, Array<felt252>)> = array![
        (selector!("migrate"), array![ECDSA_PK, 0, 1, 0]),
        (selector!("perform_upgrade"), array![1, 0]),
        (selector!("execute_after_upgrade"), array![0]),
        (selector!("rotate_falcon_public_key"), array![0, 0]),
        (selector!("rotate_ecdsa_public_key"), array![1, 0]),
        (selector!("set_verifier_class_hash"), array![1]),
        (selector!("upgrade"), array![1]),
    ];
    let bootstrap = upgraded_only();
    let registered = migrated();
    let other = deploy_legacy();
    // The protocol's zero address, a small address, an account, and each account for the other.
    let callers: Array<(ContractAddress, ContractAddress)> = array![
        (bootstrap, addr(0)), (bootstrap, addr(1)), (bootstrap, other), (bootstrap, registered),
        (registered, addr(0)), (registered, addr(1)), (registered, other), (registered, bootstrap),
    ];
    let mut case = 0;
    for pair in callers {
        let (account, caller) = pair;
        for entry in entry_points.span() {
            let (selector, calldata) = entry;
            starknet::testing::set_contract_address(caller);
            let result = call_contract_syscall(account, *selector, calldata.span());
            assert_reverts_with(result, ONLY_SELF, case);
            case += 1;
        }
    }
    assert_bootstrap_state(bootstrap);
    assert_migrated_state(registered);
}

// ---------------------------------------------------------------- INV-9 only the protocol executes

#[test]
fn execute_rejects_version_zero_and_a_call_from_the_account() {
    let address = migrated();
    let mut data = array![];
    let calls: Array<Call> = array![];
    calls.serialize(ref data);
    starknet::testing::set_contract_address(addr(0));
    starknet::testing::set_version(0);
    assert_reverts_with(
        call_contract_syscall(address, selector!("__execute__"), data.span()),
        'Account: invalid tx version',
        0,
    );
    // Query version 0 (simulation offset 2^128).
    starknet::testing::set_version(0x100000000000000000000000000000000);
    assert_reverts_with(
        call_contract_syscall(address, selector!("__execute__"), data.span()),
        'Account: invalid tx version',
        1,
    );
    starknet::testing::set_version(1);
    call_contract_syscall(address, selector!("__execute__"), data.span()).unwrap_syscall();
    // The account itself is not the protocol either.
    starknet::testing::set_contract_address(address);
    assert_reverts_with(
        call_contract_syscall(address, selector!("__execute__"), data.span()),
        'Account: invalid caller',
        2,
    );
}

// ---------------------------------------------------------------- INV-10 upgrade, INV-11 key and mirror

/// Replaces the account's class with the probe (a self-call, as `upgrade` requires).
fn probe(address: ContractAddress) -> IStorageProbeDispatcher {
    starknet::testing::set_contract_address(address);
    IMigratableDispatcher { contract_address: address }
        .upgrade(StorageProbe::TEST_CLASS_HASH.try_into().unwrap());
    IStorageProbeDispatcher { contract_address: address }
}

fn assert_slots(address: ContractAddress, ecdsa: felt252, falcon: Array<felt252>, verifier: ClassHash) {
    let p = probe(address);
    assert_eq!(p.account_public_key(), ecdsa);
    assert_eq!(p.mirrored_ecdsa_public_key(), ecdsa);
    assert_eq!(p.falcon_public_key(), falcon);
    assert_eq!(p.verifier_class_hash(), verifier);
}

#[test]
fn the_ecdsa_key_and_its_mirror_stay_equal() {
    // After migration.
    let a = migrated();
    assert_slots(a, ECDSA_PK, falcon_pk(), verifier());

    // After an ECDSA rotation.
    let b = migrated();
    IMigratableDispatcher { contract_address: b }
        .rotate_ecdsa_public_key(WRONG_ECDSA_PK, ecdsa_rotation_proof());
    assert_slots(b, WRONG_ECDSA_PK, falcon_pk(), verifier());

    // After a Falcon rotation.
    let c = migrated();
    IMigratableDispatcher { contract_address: c }
        .rotate_falcon_public_key(falcon_pk_b(), falcon_rotation_proof());
    assert_slots(c, ECDSA_PK, falcon_pk_b(), verifier());

    // After a verifier switch (the new verifier accepts this transaction's signature).
    let d = migrated();
    starknet::testing::set_transaction_hash(MSG);
    starknet::testing::set_signature(hybrid_sig().span());
    IMigratableDispatcher { contract_address: d }.set_verifier_class_hash(small());
    assert_slots(d, ECDSA_PK, falcon_pk(), small());

}

// ---------------------------------------------------------------- INV-12 address and funds

#[test]
fn funds_stay_at_the_address_and_only_hybrid_transactions_move_them() {
    let (token_address, _) = deploy_syscall(MockToken::TEST_CLASS_HASH, 0, array![].span(), false)
        .unwrap_syscall();
    let token = IMockTokenDispatcher { contract_address: token_address };
    let address = deploy_legacy();
    let recipient = addr(0x5678);
    token.mint(address, 1000);

    migrate(address);
    assert_eq!(token.balance_of(address), 1000);

    let transfer = Call {
        to: token_address, selector: selector!("transfer"), calldata: array![0x5678, 250].span(),
    };
    let forged: Array<Array<felt252>> = array![
        array![ECDSA_R, ECDSA_S], falcon_sig(), sig_with(WRONG_ECDSA_R, WRONG_ECDSA_S),
        changed_at(hybrid_sig().span(), 2 + 29, 1), array![],
    ];
    let mut case = 0;
    for signature in forged {
        assert_reverts_with(transact(address, array![transfer], signature), INVALID_SIGNATURE, case);
        assert_eq!(token.balance_of(address), 1000);
        case += 1;
    }
    transact(address, array![transfer], hybrid_sig()).unwrap_syscall();
    assert_eq!(token.balance_of(address), 750);
    assert_eq!(token.balance_of(recipient), 250);
}
