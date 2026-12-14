# Contract compatibility with migrated accounts: patterns, fixes, scanner

When an account migrates to the hybrid ECDSA + Falcon-512 class, its address stays and its class
changes. Contracts that check that account's signatures, or call it, can then behave differently.
[Zealynx](https://zealynx.io) listed the shapes that break in
[community.starknet.io/t/116470](https://community.starknet.io/t/116470). This page takes each
one, says how to fix it in Cairo, what we checked on our own classes, and which rule of
[`scripts/compat_scan.mjs`](../../scripts/compat_scan.mjs) finds it in deployed code.

What a check costs, measured on Sepolia, and the short do and don't list are in
[`integration.md`](integration.md). What a wallet or dapp front end has to change is in
[`wallet-integration.md`](wallet-integration.md). This page does not repeat them; P5 takes only
the per-check figures it needs for its table.

> Experimental. Not yet audited. Sepolia only. The scanner is a lead finder: a finding means
> "read this contract's source", not "this contract is broken".

## What a migrated account answers

Entry points present in each class, read with `starknet_getClass` on Sepolia (2026-12-14). The
wallet classes are the ones the `testnet-v1.1` migrations started from
([`release/testnet-v1.1-evidence.json`](../../release/testnet-v1.1-evidence.json), `classBefore`).

| Entry point | OpenZeppelin `0x5b4b537e…` | Argent 0.4.0 / 0.5.0 | Braavos 1.2.0 | Migrated (`0x5045c724…`, testnet-v1.1) |
| --- | --- | --- | --- | --- |
| `is_valid_signature` | yes | yes | yes | yes |
| `isValidSignature` | yes | yes | no | no |
| `get_public_key` | yes | no | yes | no (`get_ecdsa_public_key` instead) |
| `supports_interface` | yes | yes | yes | yes, true only for SRC-5 and SRC-6 |
| `supportsInterface` | no | yes | yes | no |
| `execute_from_outside_v2` (SRC-9) | yes | yes | yes | no |

`is_valid_signature` returns `'VALID'` when both the ECDSA and the Falcon-512 parts verify and
`0` otherwise (`contracts/src/utils/execution.cairo`, `signature_result`). The signature is
`[ecdsa_r, ecdsa_s, falcon x 60]`, 62 felts.

## The patterns

Each pattern quotes the forum thread, then gives the fix and what backs it. P9 and P10 are not in
the thread; we found them while building the scanner. P11 comes from an Ethereum call agenda.

### P1. A signature taken as two felts

> "an entry point taking r: felt252, s: felt252, a struct that stores the pair"

Symptom: there is no place for the Falcon part. If the contract forwards `[r, s]` to the account,
the migrated account refuses it; if it checks `r` and `s` itself, it is P3. Argent accounts with
Secp256r1, Eip191 or WebAuthn signers (since v0.4.0, as the thread notes) do not fit either.

Fix: take the signature as `Span<felt252>` (or `Array<felt252>`) and hand it to the signer's
account unchanged, the shape OpenZeppelin's `permit` and StarkWare's privacy pool use. The
interface below is declared in
[`scripts/compat_fixtures/src/lib.cairo`](../../scripts/compat_fixtures/src/lib.cairo); its `Forward`
contract compiles the same check (Scarb 2.18.0), and `append_span` is copied from its `Relayer`.

```cairo
#[starknet::interface]
pub trait ISnip6<T> {
    fn is_valid_signature(self: @T, hash: felt252, signature: Array<felt252>) -> felt252;
}

// In the module that calls it: use super::{ISnip6Dispatcher, ISnip6DispatcherTrait};
fn assert_signed_by(owner: ContractAddress, hash: felt252, signature: Span<felt252>) {
    let mut sig = array![];
    sig.append_span(signature);
    let account = ISnip6Dispatcher { contract_address: owner };
    assert(account.is_valid_signature(hash, sig) == starknet::VALIDATED, 'bad sig');
}
```

Checked: `contracts/src/consumer.cairo` is this shape; `consumer_accepts_hybrid_signature_from_migrated_account`
and `consumer_rejects_ecdsa_only_from_migrated_account` (`tests_consumer.cairo`).
Scanner rule: `fixed_rs_args` (ABI: two felt inputs named `r`/`s`, `sig_r`/`sig_s`,
`signature_r`/`signature_s`, a two-felt struct with members `r` and `s`, or a `(felt252, felt252)`
input whose name contains `sig`).

### P2. The length fixed at two

> "an assert(signature.len() == 2)"

Symptom: every hybrid signature is refused, for every user who migrates.

Fix: do not check the length; the account knows its own format. If you must bound calldata, bound
it far above any account's need (the gateway's `max_signature_length` default is 4,000 felts,
[`bench/pf04`](../../bench/pf04/README.md)).

Checked: the scanner finds this pattern in our own classes, where it belongs: `verify_hybrid` in
`HybridPoseidonAccount` checks that the ECDSA slice it cut off is 2 felts, and the bootstrap path of
`HybridMigratableAccount.__validate__` accepts a 2-felt ECDSA signature only for `migrate`. Both
are on purpose, which also shows the rule's limit: it finds the comparison, not its meaning. Scanner rule: `len_eq_2` (Sierra: `array_len<felt252>` compared with
the constant 2 by `u32_eq`, following `store_temp`, `rename` and `dup`).

### P3. Reading the key and checking ECDSA yourself

> "Some contracts don't ask the account at all. They read its public key and run
> check_ecdsa_signature themselves. After migration that read fails, because the migrated class has
> get_ecdsa_public_key and no get_public_key. So the quick fix is to point the contract at the new
> getter and keep checking ECDSA."

Symptom before the quick fix: calls revert for migrated users (the getter is missing, see the
table). Symptom after it: the contract accepts an ECDSA-only signature that the account itself
rejects, so the ECDSA key alone can again authorize a permit or an order.

Fix: P1. Never re-point the contract at `get_ecdsa_public_key`.

Checked: `checking_the_ecdsa_key_yourself_accepts_what_the_account_rejects`
(`tests_consumer.cairo`) reads the migrated account's ECDSA key, checks an ECDSA-only signature
with `check_ecdsa_signature` and gets `true`, for the signature the account refuses. On chain, the
`testnet-v1.1` migrated class has no `get_public_key` entry point (table above).
Scanner rules: `own_ecdsa_account_key` (stark-curve ECDSA in the contract, plus a call to
`get_public_key`, `getPublicKey`, `get_signer`, `getSigner`, `get_owner` or `getOwner` on another
contract) and `own_ecdsa_other_key` (stark-curve ECDSA with no such call: usually a backend or
oracle key in storage, which migration does not touch; listed so a reader can rule it out). A
third rule, `own_secp256_check`, flags secp256k1 or secp256r1 checks (Ethereum or P-256 keys,
for example a bridge's attesters): the same question, whose key is it.

### P4. Try the old getter, fall back on failure

> "A call to an entry point the account doesn't have fails inside call_contract_syscall, and that
> can't be caught on Starknet, the whole transaction reverts"

The Cairo book's system call appendix says the same: "If call_contract_syscall fails, this can't
be caught and will therefore result in the entire transaction being reverted." So a
`get_public_key`-then-fallback contract simply stops working for migrated users.

Fix: forward the span to `is_valid_signature` for every account (P1). An account that has not
migrated checks the same `r` and `s` against the same key there, so nothing changes for it. If a
contract really must branch, branch on something that cannot revert:

```cairo
use starknet::syscalls::get_class_hash_at_syscall;
use starknet::SyscallResultTrait;

// `legacy_ecdsa_classes` lists class hashes known to sign with exactly [r, s].
let class_hash = get_class_hash_at_syscall(owner).unwrap_syscall();
if self.legacy_ecdsa_classes.read(class_hash) {
    // old path
} else {
    // forward the whole span to is_valid_signature
}
```

Checked: not tested here (it is a property of the network, quoted above). Scanner: no dedicated
rule; such a contract shows up under `own_ecdsa_account_key`.

### P5. Who pays for the check, and the validate limit

> "when your contract calls is_valid_signature on someone else's signature, the gas lands on
> whoever sent the transaction ... The chain info page lists 10^8 L2 gas as the limit for validate,
> so by those numbers two SHAKE-256 checks inside one __validate__ are already over it."

Numbers: one `is_valid_signature` check, measured on Sepolia in [`integration.md`](integration.md),
costs 0.28M L2 gas against an ECDSA account, 49.6M against a migrated account on the OpenZeppelin
SHAKE-256 verifier and 25.8M on the Provably Fast small verifier, when the transaction is sent from
a Sierra 1.7+ class (123.8M and 69.4M from an older one); the worst case measured with snforge on
the baseline is 52.4M (`bench/pf04`). A whole hybrid transfer, validation included, is 53.9M on the
baseline and 29.6M on small (README), and the `testnet-v1.1` transfers are 49.6M to 53.95M on the
baseline (`release/testnet-v1.1-evidence.json`, for example 49,609,081 for Argent 0.4.0).
Validation may use 10^8 Sierra gas (`validate_max_sierra_gas`, versioned constants 0.14.4).

| Checks of migrated signers in one `__validate__` | SHAKE-256 baseline | Small verifier |
| --- | ---: | ---: |
| 1 | 49.6M | 25.8M |
| 2 | 99.2M to 104.7M (worst case), at or over | 51.6M |
| 3 | over | 77.4M |
| 4 | over | 103.2M, over |

Per-check figures are L2 gas from Sepolia receipts, used as an estimate of the Sierra gas the limit
counts, as in [`integration.md`](integration.md). If the account doing the validation is itself a
hybrid account, its own check shares the same 10^8 (worst case 52.2M on the baseline, 28.7M on
small, [`bench/pf04`](../../bench/pf04/README.md)): beside it, no migrated check fits on the
baseline (52.2M + 49.6M) and two fit on small (28.7M + 2 x 25.8M = 80.3M).

Fix: check signatures in `__execute__` (or a normal entry point), not in `__validate__`; budget N
times the per-check figure for a relayer settling N orders; collapse signers where the protocol
allows; prefer the small verifier, which the account can switch to without moving
([`verifier-replacement.md`](verifier-replacement.md)).

Checked: `consumer_counts_repeated_checks` (`tests_consumer.cairo`) and the Sepolia measurements in
`signer/survey/consumer-gas-2026-11-17.json`. Scanner rules: `isv_in_loop` (`is_valid_signature`
reachable from a recursive function, which is how Sierra compiles loops) and `isv_in_validate`.

### P6. Outside execution (SRC-9): paymasters and session keys

> "SRC-9 outside execution, so paymasters and session keys, isn't available after migration yet
> ... A dapp that sends users through execute_from_outside needs a normal transaction as a fallback
> for those accounts."

Symptom: a relayer or paymaster that calls `execute_from_outside_v2` on a migrated account reverts
(the entry point is missing).

Fix: ask first; `supports_interface` exists on every account class in the table, so asking does
not revert for them. (`ISrc5`, `ISrc9` and `OutsideExecution` as declared in the `Relayer` fixture.)

```cairo
const ISRC9_V2_ID: felt252 = 0x1d1144bb2138366ff28d8e9ab57456b1d332ac42196230c3a602003c89872;

let src5 = ISrc5Dispatcher { contract_address: account };
if src5.supports_interface(ISRC9_V2_ID) {
    ISrc9Dispatcher { contract_address: account }.execute_from_outside_v2(call, signature);
} else {
    // tell the client to send a normal invoke from the account instead
}
```

The interface id is SNIP-9's (Version 2 section). Checked: the migrated class has no
`execute_from_outside_v2` (table above). How SRC-9 could come back to the hybrid account is a
separate design note, not part of this release. Scanner rules: `calls_execute_from_outside`, and
`interface_id_not_src6` when the contract asks for an SRC-9 id.

### P7. Interface checks

> "the migrated account's supports_interface only answers true for SRC-5 and SRC-6"

Symptom: a contract that requires another id from its users (SRC-9, an old account id such as
`0xa66bd575`) refuses migrated accounts.

Fix: require only what you call. For signature checks that is SRC-6
(`0x2ceccef7f994940b3962a6c67e0ba4fcd37df7d131417c604f91e03caecc1cd`). Scanner rule:
`interface_id_not_src6` (fires when the contract calls `supports_interface` and holds one of these
ids: SRC-9 v1 and v2, `0xa66bd575`, `0x3943f10f`).

```cairo
// Before: assert(src5.supports_interface(0xa66bd575), 'not an account');
assert(src5.supports_interface(ISRC6_ID), 'not an account');
```

### P8. Class hash allowlists

> "if you allowlist account class hashes anywhere, a migrated account keeps its address but not its
> class hash."

Symptom: the user's address passes, then fails after migration.

Fix: decide on behavior (`is_valid_signature`) instead of class. If an allowlist is needed, add the
released classes: the migrated class of each release is in `release/testnet-v1.json`,
`testnet-v1.1.json`, `testnet-v2.json` and `testnet-v2.1.json` (`HybridMigratableAccount` or
`HybridMigratableAccountV2`); `testnet-v1.json` also lists earlier builds that accounts still run. A verifier switch
(`set_verifier_class_hash`) does not change the account's class hash; `upgrade` to a later release
does.

Scanner rule: `reads_class_hash` (`get_class_hash_at_syscall` in the contract). Allowlists kept off
chain, or applied only at deployment through a factory, are invisible to the scanner.

### P9. camelCase entry points (not in the thread)

Symptom: a contract that calls `isValidSignature` or `supportsInterface` reverts for migrated
accounts, which implement only the snake_case names. Note that Braavos 1.2.0 already has
no `isValidSignature` (table above), so such a contract fails for some users today.

Fix: call the snake_case names (`is_valid_signature`, `supports_interface`); every account class in
the table answers them, so this works today without waiting for anything on our side.

Planned (candidate, not scheduled): camelCase aliases on the migrated account class. Adding them
changes the class hash, so it waits for the next release rather than the build now under review.

Scanner rule: `camel_case_only` (camelCase selector called, snake_case not).

### P10. Reading the result some other way (not in the thread)

Symptom: depends on the comparison. The migrated account returns `'VALID'` or `0`
(`signature_result`). Against it, `!= 0` still works; `== 1` or `== true` never passes; ignoring the result accepts anything.

Fix: compare with `starknet::VALIDATED`. Scanner rule: `isv_result_not_valid` (the contract calls
`is_valid_signature` and holds no `'VALID'` constant). It needs a reading of the source: some
contracts pass the result through to their own caller on purpose.

### P11. Signed before migration, submitted after (not in the thread)

The same case was raised for Ethereum in the agenda thread of the EF PQAI call "App and Wallet
Impact" ([ethereum/pm#2343](https://github.com/ethereum/pm/issues/2343)): an ERC-2612 permit or
ERC-3009 payment signed before a wallet migrates, then submitted by a relayer after. The comment
is a question; its reading of EIP-8151 is that the token call rejects the signature unless the
account vouches for it.

On Starknet: a SNIP-12 permit, an order or an SRC-9 outside execution signed before migration
carries a 2-felt ECDSA signature. After migration the account's `is_valid_signature` refuses
ECDSA-only signatures, so a contract following P1 rejects it, correctly. Signing again with the
same ECDSA key does not help; the owner has to sign again with both keys.

Fix (relayers, order books, front ends): call `is_valid_signature` with `starknet_call` against
the latest state right before submitting, and drop or re-request signatures that no longer pass.
Checked: `consumer_rejects_ecdsa_only_from_migrated_account` is this case (an ECDSA-only signature
checked against the migrated account). Scanner: nothing to find in contract code; the fix is off
chain.

## The scanner

```sh
node scripts/compat_scan.mjs 0x049d…dc7 0x04718f…38d            # addresses, mainnet
node scripts/compat_scan.mjs --targets list.json --out result.json  # [{ "name", "address" }]
node scripts/compat_scan.mjs --class-file contracts/target/dev/X.contract_class.json
node --test scripts/compat_scan_test.mjs                          # offline tests
```

It only reads: `starknet_getClassHashAt`, `starknet_getClass`, and for a Cairo 0 proxy either
`starknet_call` on its implementation getter or `starknet_getStorageAt` on
`Proxy_implementation_hash` (OpenZeppelin's Cairo 0 proxy). Default RPC is the public ZAN mainnet endpoint, at 2 requests per
second (`--rate`, at most 5), with backoff on HTTP 429. No keys, no signing, no dependencies.

How it reads code: `sierra_program` is decoded the way `cairo-lang-starknet-classes` does it
(`felt252_serde.rs`, `felt252_vec_compression.rs`), which gives the libfunc declarations, the
statements and the functions. Entry point names come from the ABI. Selectors in the code are
matched against `starknet_keccak` of the names above; constants come from both `felt252_const` and
`Const<...>` types. A selector counts as a call to another contract only when the function that
holds it reaches `call_contract_syscall`, so the account's own `library_call` to its verifier is not
counted.

Tests (`scripts/compat_scan_test.mjs`, 17): the rules against a contract compiled from
[`scripts/compat_fixtures/src/lib.cairo`](../../scripts/compat_fixtures/src/lib.cairo) with Scarb
2.18.0 (one contract per pattern, plus `Forward`, the P1 shape, which must give no finding), and
against synthetic Sierra fragments with near misses (a length compared with 3, a selector reached
only through `library_call`, an interface id of SRC-6). The decoder is checked against the
compiler's own debug names for every libfunc of the five fixtures.

### Limits

- Cairo 0 classes get only the ABI rule (`fixed_rs_args`); proxies are followed one level.
- Selectors chosen at run time (a forwarder that takes the entry point as calldata) are missed.
- Rules look at libfuncs, constants and the call graph, not function names, so inlining does not
  change what they see in the fixtures; a contract that builds a selector at run time, or calls through a library class it
  does not hold, is missed.
- `len_eq_2` follows only direct copies; a length stored, compared with `>= 2`, or matched in a
  `match` is missed, and any `felt252` array compared with 2 is reported, signature or not.
- `own_ecdsa_*` needs both `ec_state_add_mul` and a stark-curve constant (order or generator x);
  hand-written curve code without those constants is missed.
- `own_ecdsa_*` also fires on other stark-curve proofs (an EC-VRF verifier in the first scan).
- `isv_result_not_valid` cannot tell a deliberate pass-through from a weak check.
- Measured in the first scan: 1 false positive in 7 findings checked by hand. Of the 32 contracts
  with no finding, 5 were drawn at random (the first five by SHA-256 of a fixed seed and the
  contract's label) and checked by hand: 4 hold none of the patterns (3 against their source, 1
  against its ABI because no official source is published) and 1 is the dynamic call below, so 1
  miss in 5. The other 27 were not checked by hand.
- The rules see the contract, not whose key it checks. A fixed `(r, s)` checked against a service's
  key (a price quote, an attestation) is the pattern but does not affect migrated users.

### First scan (mainnet, 2026-12-14)

Sample: 37 contracts chosen from public sources (DefiLlama's Starknet TVL ranking of 2026-12-14 for
DeFi, the projects' own docs or repositories for the rest): 15 DeFi, 5 NFT and naming, 8 bridges,
6 contracts that check signatures or relay calls, 3 tokens. The signature category was chosen
because it checks signatures, so the detection rate is not a rate for Starknet as a whole.

- Read: 37 of 37, no error; 34 Sierra contracts on 31 distinct classes (Sierra 1.3.0 to 1.9.3, all
  decoded), 3 Cairo 0,
  1 Cairo 0 proxy followed to its Sierra implementation. Our own `testnet-v1.1` classes (Sierra
  1.10.0, Sepolia) decode too.
- Detections: 5 contracts, 7 findings: `fixed_rs_args` 3, `own_ecdsa_other_key` 3,
  `own_secp256_check` 1. No contract hit `len_eq_2`, `own_ecdsa_account_key`, the
  `is_valid_signature` rules, `camel_case_only`, the SRC-9 rules or `reads_class_hash`.
- Checked by hand against source: 6 of 7 findings are the pattern named; the seventh is an EC-VRF
  proof check, not ECDSA. All 5 contracts check a service's key (quote server, identity verifier,
  attesters, VRF operator), so none of them treats a migrated user differently: 0 of 5.
- Known miss: a paymaster forwarder that takes the target entry point as calldata and is used, per
  its operator's open-source server, to call users' `execute_from_outside` (which version was not
checked). That is P6 for every
  migrated user of that paymaster, and the scanner cannot see a selector chosen at run time.

## Pattern map

| Thread item (quoted above) | Pattern | Scanner rule | Our check |
| --- | --- | --- | --- |
| r, s as fixed arguments or a pair struct | P1 | `fixed_rs_args` | `tests_consumer.cairo` (2 tests) |
| `assert(signature.len() == 2)` | P2 | `len_eq_2` | fixtures, our own classes |
| read the key, `check_ecdsa_signature` | P3 | `own_ecdsa_account_key`, `own_ecdsa_other_key` | `checking_the_ecdsa_key_yourself_…`, chain ABI |
| try `get_public_key`, fall back (reply) | P4 | none (shows as P3) | Cairo book quote |
| gas, 10^8 validate limit | P5 | `isv_in_loop`, `isv_in_validate` | `consumer_counts_repeated_checks`, Sepolia figures |
| SRC-9 outside execution | P6 | `calls_execute_from_outside`, `interface_id_not_src6` | chain ABI |
| `supports_interface` only SRC-5, SRC-6 | P7 | `interface_id_not_src6` | `execution.cairo`, chain ABI |
| class hash allowlists | P8 | `reads_class_hash` | release manifests |
| (ours) camelCase calls | P9 | `camel_case_only` | chain ABI |
| (ours) result not compared with `'VALID'` | P10 | `isv_result_not_valid` | `execution.cairo` |
| (ethereum/pm#2343) signed before, submitted after | P11 | none (off chain) | `consumer_rejects_ecdsa_only_from_migrated_account` |
