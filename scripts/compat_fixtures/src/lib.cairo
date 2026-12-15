//! Fixtures for scripts/compat_scan_test.mjs: one contract per pattern from
//! community.starknet.io/t/116470, plus a contract that does it the SNIP-6 way. Built with
//! Scarb 2.18.0; the compiled classes are in ../classes/. Test fixtures only, never deploy.

use starknet::ContractAddress;

#[starknet::interface]
pub trait ILegacyAccount<T> {
    fn get_public_key(self: @T) -> felt252;
}

#[starknet::interface]
pub trait ISnip6<T> {
    fn is_valid_signature(self: @T, hash: felt252, signature: Array<felt252>) -> felt252;
}

#[starknet::interface]
pub trait ICamelAccount<T> {
    fn isValidSignature(self: @T, hash: felt252, signature: Array<felt252>) -> felt252;
}

#[starknet::interface]
pub trait ISrc5<T> {
    fn supports_interface(self: @T, interface_id: felt252) -> bool;
}

#[derive(Copy, Drop, Serde)]
pub struct OutsideExecution {
    pub caller: ContractAddress,
    pub nonce: felt252,
    pub execute_after: u64,
    pub execute_before: u64,
}

#[starknet::interface]
pub trait ISrc9<T> {
    fn execute_from_outside_v2(
        ref self: T, outside_execution: OutsideExecution, signature: Span<felt252>,
    ) -> Array<Span<felt252>>;
}

#[derive(Copy, Drop, Serde)]
pub struct Sig {
    pub r: felt252,
    pub s: felt252,
}

/// Fixed r and s, the owner's key read from the account, ECDSA checked here.
#[starknet::interface]
pub trait IOwnKeyCheck<T> {
    fn fill_order(ref self: T, owner: ContractAddress, order_hash: felt252, r: felt252, s: felt252);
    fn fill_order_sig(ref self: T, owner: ContractAddress, order_hash: felt252, sig: Sig);
}

#[starknet::contract]
pub mod OwnKeyCheck {
    use core::ecdsa::check_ecdsa_signature;
    use starknet::ContractAddress;
    use super::{ILegacyAccountDispatcher, ILegacyAccountDispatcherTrait, Sig};

    #[storage]
    struct Storage {}

    fn check(owner: ContractAddress, hash: felt252, r: felt252, s: felt252) {
        let key = ILegacyAccountDispatcher { contract_address: owner }.get_public_key();
        assert(check_ecdsa_signature(hash, key, r, s), 'bad signature');
    }

    #[abi(embed_v0)]
    impl Impl of super::IOwnKeyCheck<ContractState> {
        fn fill_order(
            ref self: ContractState, owner: ContractAddress, order_hash: felt252, r: felt252, s: felt252,
        ) {
            check(owner, order_hash, r, s);
        }

        fn fill_order_sig(ref self: ContractState, owner: ContractAddress, order_hash: felt252, sig: Sig) {
            check(owner, order_hash, sig.r, sig.s);
        }
    }
}

/// Signature as a span, but its length fixed at 2 and checked against a stored key.
#[starknet::interface]
pub trait ILenTwo<T> {
    fn claim(ref self: T, hash: felt252, signature: Span<felt252>);
}

#[starknet::contract]
pub mod LenTwo {
    use core::ecdsa::check_ecdsa_signature;
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};

    #[storage]
    struct Storage {
        signer_key: felt252,
    }

    #[constructor]
    fn constructor(ref self: ContractState, key: felt252) {
        self.signer_key.write(key);
    }

    #[abi(embed_v0)]
    impl Impl of super::ILenTwo<ContractState> {
        fn claim(ref self: ContractState, hash: felt252, signature: Span<felt252>) {
            assert(signature.len() == 2, 'bad signature length');
            let key = self.signer_key.read();
            assert(check_ecdsa_signature(hash, key, *signature[0], *signature[1]), 'bad signature');
        }
    }
}

/// The SNIP-6 way: pass the signature through, compare with 'VALID'. No finding expected.
#[starknet::interface]
pub trait IForward<T> {
    fn permit(ref self: T, owner: ContractAddress, hash: felt252, signature: Array<felt252>);
}

#[starknet::contract]
pub mod Forward {
    use starknet::ContractAddress;
    use super::{ISnip6Dispatcher, ISnip6DispatcherTrait};

    #[storage]
    struct Storage {}

    #[abi(embed_v0)]
    impl Impl of super::IForward<ContractState> {
        fn permit(ref self: ContractState, owner: ContractAddress, hash: felt252, signature: Array<felt252>) {
            let account = ISnip6Dispatcher { contract_address: owner };
            assert(account.is_valid_signature(hash, signature) == starknet::VALIDATED, 'invalid');
        }
    }
}

/// camelCase only, and the result read as "not zero" instead of 'VALID'.
#[starknet::contract]
pub mod CamelNonZero {
    use starknet::ContractAddress;
    use super::{ICamelAccountDispatcher, ICamelAccountDispatcherTrait};

    #[storage]
    struct Storage {}

    #[abi(embed_v0)]
    impl Impl of super::IForward<ContractState> {
        fn permit(ref self: ContractState, owner: ContractAddress, hash: felt252, signature: Array<felt252>) {
            let account = ICamelAccountDispatcher { contract_address: owner };
            assert(account.isValidSignature(hash, signature) != 0, 'invalid');
        }
    }
}

/// A relayer: checks each signer in a loop, asks for SRC-9, calls execute_from_outside_v2,
/// and keeps a class hash allowlist.
#[starknet::interface]
pub trait IRelayer<T> {
    fn approve_all(self: @T, signers: Span<ContractAddress>, hash: felt252, signatures: Span<Span<felt252>>) -> u32;
    fn relay(ref self: T, account: ContractAddress, call: OutsideExecution, signature: Span<felt252>);
    fn allowed(self: @T, account: ContractAddress) -> bool;
}

#[starknet::contract]
pub mod Relayer {
    use starknet::storage::{Map, StorageMapReadAccess};
    use starknet::syscalls::get_class_hash_at_syscall;
    use starknet::{ClassHash, ContractAddress, SyscallResultTrait};
    use super::{
        ISnip6Dispatcher, ISnip6DispatcherTrait, ISrc5Dispatcher, ISrc5DispatcherTrait,
        ISrc9Dispatcher, ISrc9DispatcherTrait, OutsideExecution,
    };

    const ISRC9_V2_ID: felt252 = 0x1d1144bb2138366ff28d8e9ab57456b1d332ac42196230c3a602003c89872;

    #[storage]
    struct Storage {
        allowed_class: Map<ClassHash, bool>,
    }

    #[abi(embed_v0)]
    impl Impl of super::IRelayer<ContractState> {
        fn approve_all(
            self: @ContractState, signers: Span<ContractAddress>, hash: felt252, signatures: Span<Span<felt252>>,
        ) -> u32 {
            let mut ok = 0;
            let mut i = 0;
            while i < signers.len() {
                let account = ISnip6Dispatcher { contract_address: *signers[i] };
                let mut sig = array![];
                sig.append_span(*signatures[i]);
                if account.is_valid_signature(hash, sig) == starknet::VALIDATED {
                    ok += 1;
                }
                i += 1;
            }
            ok
        }

        fn relay(ref self: ContractState, account: ContractAddress, call: OutsideExecution, signature: Span<felt252>) {
            let src5 = ISrc5Dispatcher { contract_address: account };
            assert(src5.supports_interface(ISRC9_V2_ID), 'no SRC-9');
            ISrc9Dispatcher { contract_address: account }.execute_from_outside_v2(call, signature);
        }

        fn allowed(self: @ContractState, account: ContractAddress) -> bool {
            let class_hash = get_class_hash_at_syscall(account).unwrap_syscall();
            self.allowed_class.read(class_hash)
        }
    }
}
