# Changing the post-quantum key or scheme: `HybridMigratableAccountV2`

Status: experimental, unaudited, testnet only. The class (`contracts/src/migratable_v2.cairo`,
tests in `tests_scheme.cairo`) is declared on Sepolia as release `testnet-v2.1`
([`release/testnet-v2.1.json`](../../release/testnet-v2.1.json)); the earlier `testnet-v2` build is
deprecated. It is not in `release/testnet-v1.json`. It has been tested with SHAKE-256 Falcon-512, Falcon-1024
(`HybridShakeVerifierFalcon1024`, PF-14, [`bench/pf14`](../../bench/pf14/README.md)), ML-DSA-44
(`HybridMlDsa44Verifier` with the setup class `MlDsa44KeySetup`, PF-13,
[`bench/pf13`](../../bench/pf13/README.md)) and a mock scheme with a setup class (see [Tests](#tests)).

## Why a new account class

The verifier is a replaceable class, but `HybridMigratableAccount` itself fixes the PQ key at 29
felts in three places (`_register`, `_falcon_registered`, `rotate_falcon_public_key`). A
Falcon-1024 key (57 felts) or an ML-DSA-44 key (43) cannot be stored, and
`set_verifier_class_hash` only moves between verifiers that accept the same signature
([verifier-replacement.md](verifier-replacement.md)).

V2 is the same account without that length. It does not know the scheme: the verifier class
decides what a valid key and signature are, and every path that writes a key requires a proof,
checked through that verifier, that the owner can sign with it. It is needed once, not per scheme.

## What changed against `HybridMigratableAccount`

| | Earlier class | V2 |
| --- | --- | --- |
| Registered | key length is 29 | a key is stored |
| PQ key | `rotate_falcon_public_key(key, proof)`, 29 felts, same verifier | `set_pq_key(key, verifier, setup, proof)`, any length, any verifier |
| `migrate`, `MigrationData`, constructor | key, verifier | key, verifier, setup class |
| `upgrade` | not checked | installs only a class with the upgrade guard mark that reads the key as registered |
| `set_verifier_class_hash`, `rotate_ecdsa_public_key` | | as before, and revert if a library-called class replaced the account's class |
| getters, bootstrap | | unchanged |

Storage names and types are the same, so an account that upgrades keeps its keys and verifier.
`falcon_public_key` is the PQ key's storage name whatever the scheme, because the declared
verifier classes read it by that name through the library call. `get_falcon_public_key` and
`is_falcon_registered` keep their names for the same reason: wallets and the guard call them.

## `set_pq_key`

```
account.set_pq_key(pq_public_key, verifier_class_hash, setup_class_hash, proof)
```

A self-call in a hybrid-signed transaction. It:

1. writes the new key, replacing the old one whatever their lengths, and the verifier pointer;
2. if `setup_class_hash` is not zero, library-calls its `setup_pq_key()`, for schemes that store
   work derived from the key (ML-DSA's expanded matrix);
3. requires `proof` to verify through the new verifier;
4. requires the classical key, its mirror, the PQ key and the verifier pointer to be what it
   wrote, since the verifier and the setup class ran in the account's storage.

`proof` is a hybrid signature by the current classical key and the **new** PQ key over
`rotation_hash(ecdsa_public_key, pq_public_key)`, the message key rotation already uses.

The transaction is validated by the **old** key and verifier in `__validate__`, and the proof by
the **new** ones in `__execute__`. So nothing has to verify under both schemes, and the proof
check does not count against the validation gas cap. If any step fails the call reverts and the
account keeps its old key and verifier. The fee is charged and the nonce advances.

## Routes

| From → to | Route |
| --- | --- |
| Same scheme, another verifier, same key | `set_verifier_class_hash` or the guarded `switchVerifier`, as before |
| Migrated account on an earlier class → another scheme | one hybrid-signed multicall `[upgrade(V2), set_pq_key(...)]` |
| Migrated account on an earlier class, same scheme | `upgrade(V2)` alone keeps the key and verifier |
| V2 account → another scheme, or a new PQ key | `set_pq_key` |
| Unmigrated Argent / Braavos / OpenZeppelin → any scheme | the existing migration flows with the V2 class and its `MigrationDataV2` |
| Directly deployed `HybridShakeAccount` / `HybridPoseidonAccount` | none, as before: no upgrade entry point |

Kit: `setPqKeyCalls(address, current, next, { verifierClass, setupClass, upgradeTo })` builds the
calls and the proof, and `sendSimulated(account, calls)` simulates them with validation before
sending (`signer/pq_account_kit.mjs`). The calls go to the account itself, so `account` signs with
`new HybridSigner(keys, { selfCalls: "owner" })`; the default signer refuses them. `migrationCalls` takes `setupClass` when the target is V2.

## Limits

- **Trusted code.** The verifier and the setup class run in the account's storage and can read or
  write anything there. The state check sees the keys and the verifier pointer, not every slot.
  The kit refuses a verifier or setup class that is not in its allowed list; allow only reviewed,
  pinned class hashes.
- **One signature.** The proof shows that this key, verifier and setup accept one signature. It
  does not show the verifier is correct on other inputs; that is what a differential suite is for.
- **The proof is not an authorization.** It prevents lock-out. Authority comes from the
  transaction's own hybrid signature, so an ECDSA-only transaction cannot call `set_pq_key`.
- **Downgrades are possible.** An account can move to a weaker scheme by its own hybrid signature.
- **`upgrade` installs only a class with the upgrade guard mark.** Right after the class is
  replaced, the account calls itself: the new class must return `UPGRADE_GUARD_VERSION` (1) or
  more from `upgrade_guard_version()` and `true` from `is_falcon_registered()`, or the upgrade
  reverts. The mark is a promise the new class makes, not a proof: use only reviewed class hashes
  from a release manifest. Earlier classes have no mark, so `upgrade` does not move an account
  back to them.
- **The class does not change in the other entry points.** `migrate` (and the Argent upgrade
  callbacks), `set_pq_key`, `set_verifier_class_hash` and `rotate_ecdsa_public_key` on V2, and
  `activate` on the dormant account, library-call a setup or verifier class that runs in the
  account's context. Each reads the account's class before and after and reverts if it changed.
  This covers the `upgrade` path and these entry points only: the setup and verifier classes are
  still the owner's choice, so use only reviewed hashes for them too.
- **What a class with the mark promises** (the ABI the next class keeps):
  `upgrade_guard_version() -> u32` returns 1 or more; `is_falcon_registered() -> bool` is true for
  any PQ key the scheme verifiers use, not only a 29-felt one; its own `upgrade` makes the same
  two checks; and the entry points above keep the class check.
- **Earlier build.** The `testnet-v2` build of V2 (`0x7c7c9de0…b154`) has no guard in `upgrade`.
  Accounts that run it should upgrade to the `testnet-v2.1` class, and until then should not
  upgrade to an earlier class.
- **Setup must fit one transaction.** A scheme whose setup exceeds the execution gas cap (ML-DSA-87
  at about 3.1B, external figure) cannot use `set_pq_key` as it is.
- `rotate_falcon_public_key` no longer exists on V2. `rotationCalls` in the kit targets the
  earlier class; on V2 use `setPqKeyCalls` for the PQ key.

## Tests

`contracts/src/tests_scheme.cairo`, 58 cases, run as transactions (`__validate__`, then
`__execute__`). Each failing case asserts its revert reason and that the keys, the verifier
pointer and signature checks are as before.

| Case | Result |
| --- | --- |
| earlier-class account, `upgrade(V2)` alone, then a transaction | keys and verifier kept, validates |
| earlier-class account, `[upgrade(V2), set_pq_key]` to the mock scheme (3-felt key, setup class) | installed; old signature rejected in a check and in a transaction |
| back to SHAKE-256 Falcon-512 with another key, signed with the mock scheme | installed; key grows from 3 to 29 felts |
| `set_pq_key` with the same verifier and a new Falcon key | rotated |
| proof by the current key; a key nobody holds; a 3-felt key under the Falcon verifier; the Poseidon verifier for a SHAKE-256 proof; a scheme that needs setup without it | reverts: `Migratable: invalid key proof` |
| empty key; zero verifier | reverts: `Migratable: empty pq key`; `Migratable: invalid verifier` |
| undeclared verifier; setup class without `setup_pq_key` | reverts: `CLASS_HASH_NOT_DECLARED`; `ENTRYPOINT_NOT_FOUND` |
| setup class that rewrites the mirrored classical key | reverts: `Migratable: state changed` |
| ECDSA-only transaction calling `set_pq_key` | rejected in `__validate__` |
| outsider; unmigrated account | `Migratable: only self`; `Migratable: not registered` |
| raw `set_verifier_class_hash` to another scheme | reverts: `Migratable: verifier rejects` |
| OpenZeppelin, Argent 0.4+ and Argent 0.3.x migration straight to V2; to the mock scheme with setup | migrated |
| bootstrap; migrate twice; fresh deployment; `rotate_ecdsa_public_key` | as on the earlier class |
| Falcon-512 → Falcon-1024 → Falcon-512 with `set_pq_key` (57 felts, then 29); a v1 account moved to Falcon-1024 by `[upgrade, set_pq_key]`; an Argent account migrated straight to Falcon-1024 | switched; each scheme's signatures pass only while it is installed |
| a 29-felt key under the Falcon-1024 verifier; a Falcon-1024 key under a Falcon-512 verifier | reverts: `Migratable: invalid key proof` |
| raw `set_verifier_class_hash` to the Falcon-1024 verifier | reverts: `Migratable: verifier rejects` |
| Falcon-512 → ML-DSA-44 → Falcon-512 with `set_pq_key` (43 felts with setup, then 29 without); a v1 account moved to ML-DSA-44 by `[upgrade, set_pq_key]`; an Argent account migrated straight to ML-DSA-44 | switched; each scheme's signatures pass only while it is installed |
| ML-DSA-44 key without its setup class; ML-DSA-44 key under a Falcon-512 verifier | reverts: `Migratable: invalid key proof` |
| ML-DSA-44 setup class on a Falcon key | reverts: `MlDsa44: malformed key` |
| raw `set_verifier_class_hash` to the ML-DSA-44 verifier | reverts: `Migratable: verifier rejects` |
| ML-DSA-44 key A → key B: without the setup (stale cache), then with it | reverts, then rotated; key A's signatures then fail |

Removing the proof check from `set_pq_key` fails six of these, removing its state check fails the
key-rewriting case, and not clearing the old key before writing the new one fails three.

The mock scheme has no cryptography: its signature is `[hash + key[0]]`. It tests the account (a
key of another length, a setup class, a proof checked by the new verifier), not a verifier.
Falcon-1024 (issue #22) is the first real second scheme; its fixture is
`tests_falcon1024_fixture.cairo` (`signer/falcon1024_fixture.mjs`). ML-DSA-44 (#21) is the first real
scheme with a setup class; its fixture is `tests_mldsa_fixture.cairo` (`signer/mldsa_fixture.mjs`).
`set_pq_key` from Falcon-512 to Falcon-1024 costs 78.8M L2 gas in `__execute__`, and a migration
straight to Falcon-1024 84.3M ([`bench/pf14`](../../bench/pf14/README.md)). To ML-DSA-44, where the
setup computes the key's cache, 414M and 420M ([`bench/pf13`](../../bench/pf13/README.md)).

`signer/scheme_switch_check.mjs` checks offline that the kit's `set_pq_key` and V2 `migrate`
calldata match the compiled ABI, and that the proof signs the hash the Cairo test verifies, for
Falcon-512, Falcon-1024 and ML-DSA-44 (where the kit's proof and signature equal the Cairo fixture's).

## Size

testnet-v2.1 build (Scarb 2.22.0, audited libfunc list, CI 2026-12-11): 10,493 CASM felts, 4,817
Sierra felts, 634,821,120 declare L2 gas by the PF-04 formula (10.9% of the 5.8e9 block cap). The
budgets are in `bench/pf13/gas/budgets.json` and `bench/pf14/gas/budgets.json`.
