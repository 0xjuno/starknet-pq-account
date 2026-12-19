# Wallet integration guide

For wallet teams (Ready / Argent, Xverse, Braavos, OKX and OpenZeppelin-based wallets) that want
to offer their users an in-place move to post-quantum signatures.

> Experimental. Not yet audited. Sepolia only. Do not offer this on mainnet before an independent
> review of the migration class and the verifier you install.

## What your user gets

- The same address, balance, positions and staking. Nothing is transferred.
- From the migration on, every transaction needs two signatures over the same hash: the STARK-curve
  ECDSA key the account already has, and a new Falcon-512 key. An ECDSA-only transaction is
  rejected in `__validate__`, so a forged ECDSA signature alone cannot move funds.
- Both keys restore from the words the user already has. For Argent X / Ready accounts the ECDSA
  key follows Argent's own derivation, so nothing about the backup changes.

## The flow

| Step | What the wallet does | Kit function |
| --- | --- | --- |
| 1. Check | Read the account's class and settings; decide whether it can move today, and what it would lose. If a settings read fails, it throws: retry, do not continue without it | `inspectAccount(provider, address)` |
| 2. Explain | Show `info.drops` (for example an Argent guardian) and `info.needs` (a guardian co-signature) before asking for consent | none (wallet UI) |
| 3. Derive | Derive both keys from the user's words; the Falcon key comes from the same seed | `deriveAccountKeys(words, index, profile)`, `prepareKeys(keys, roots)` |
| 4. Migrate | Build the wallet-specific migration and send it with a starknet.js `Account` that signs with the **current** ECDSA key; this checks that the Account's provider is on Sepolia (a `WalletAccount` is refused) | `executeMigration(account, info, keys, { migratableClass, verifierClass })` (builds with `migrationCalls`) |
| 5. Sign | From now on, sign every transaction with both keys | `new HybridSigner(keys)` |
| 6. Maintain | Rotate keys with proofs; move to another verifier of the same scheme through the guard. These call the account itself, so sign them with a separate signer built for the owner | `rotationCalls`, `switchVerifier`, with `new HybridSigner(keys, { selfCalls: "owner" })` |

All of it is in [`signer/pq_account_kit.mjs`](../../signer/pq_account_kit.mjs) (starknet.js 10.8,
`@noble/post-quantum` 0.6.1). The class hashes come from
[`release/testnet-v1.json`](../../release/testnet-v1.json) through
[`signer/verifiers.mjs`](../../signer/verifiers.mjs); never take them from user input.

```js
import { Account, RpcProvider } from "starknet";
import { HybridSigner, deriveAccountKeys, executeMigration, inspectAccount, prepareKeys } from "./pq_account_kit.mjs";
import { MIGRATABLE_CLASS, verifierClass } from "./verifiers.mjs";

const info = await inspectAccount(provider, address);
if (!info.migratable) throw new Error(info.reason);          // e.g. "Braavos multisig"
// show info.drops and info.needs to the user, get consent

const keys = prepareKeys(deriveAccountKeys(words, 0, "argentx"), roots); // "argentx" | "braavos" | "pq"
const current = new Account({ provider, address, signer: keys.ecdsaPrivateKey });
await executeMigration(current, info, keys, {
  migratableClass: MIGRATABLE_CLASS,
  verifierClass: verifierClass("shake-baseline"),           // or "shake-pf-small-v1"
  acceptDroppedProtections: info.drops.length > 0,          // only after the user agreed
});                                                         // refused unless the Account is on Sepolia

const hybrid = new Account({ provider, address, signer: new HybridSigner(keys) });
// only for the owner's own rotation, verifier switch or upgrade, never for a dapp's request:
const owner = new Account({ provider, address, signer: new HybridSigner(keys, { selfCalls: "owner" }) });
```

`roots` is [`signer/falcon_ntt_roots.json`](../../signer/falcon_ntt_roots.json): it converts the
Falcon public key into the felts the account stores.

## What each wallet's migration looks like

| Wallet class | Transaction the wallet signs with its current key | Calls |
| --- | --- | --- |
| Argent / Ready 0.4, 0.5; Xverse | `upgrade(migratable, data)`; Argent library-calls `perform_upgrade` | 1 |
| Argent 0.3.0, 0.3.1; OKX | same call; Argent replaces the class, then calls `execute_after_upgrade` | 1 |
| Braavos 1.0 to 1.2; OpenZeppelin | `[upgrade(migratable), migrate(ecdsa_key, falcon_key, verifier, proof)]` | 2 |

In every case the transaction carries a proof: a hybrid signature by both new keys over
`poseidon("starknet-pq-register-v1", ecdsa_key, ...falcon_key)`. If the wallet derived a key the
user cannot sign with, the proof fails and the whole transaction reverts, so the account is never
left in a state nobody can sign for. One fresh test account of each class was deployed and migrated
this way on Sepolia: [`wallet-coverage.md`](wallet-coverage.md).

## Keys

| Profile | ECDSA key | Use for |
| --- | --- | --- |
| `argentx` | The Ethereum key at `m/44'/60'/0'/0/0` from the BIP39 words is the BIP32 seed for `m/44'/9004'/0'/0/i`, then `grindKey` (argent-x `ArgentSigner.ts`) | Argent X / Ready |
| `braavos` | Braavos derivation as implemented by third-party scripts (not from published Braavos code) | Braavos |
| `pq` | `m/44'/9004'/0'/0/i` from the BIP39 seed, then `grindKey` | OpenZeppelin, and wallets whose derivation is not published |

The Falcon-512 key is the same for every profile: HKDF-SHA512 over the BIP39 seed with salt
`starknet-pq-backup-v0.1` and info `falcon-512/noble/account/{i}`, 48 bytes, as the seed of
`falcon512.keygen`. `{i}` is the account index as a JavaScript number, an integer from 0 to
2^31 - 1; `deriveAccountKeys` refuses a string such as `"01"`. Details and test evidence:
[`key-backup-v0.md`](key-backup-v0.md).
`node signer/wallet_profiles_check.mjs` checks the Argent derivation against argent-x's own test
vectors.

## Signatures

A hybrid signature is 62 felts: `[r, s]` (STARK-curve ECDSA), then the Falcon-512 part in the
layout of the standard SHAKE-256 verifier: the packed `s2` (29 felts), the salt (2) and the
`s2 × h` hint (29). `HybridSigner` builds it; [`signer/falcon_adapter.mjs`](../../signer/falcon_adapter.mjs)
converts a `@noble/post-quantum` signature into that layout, and the demo page does the same in the
browser.

## Things the wallet has to handle

- **Fees.** A hybrid transfer uses about 29.6M L2 gas with the small verifier and 53.9M with the
  OpenZeppelin verifier, against 1.45M for an ECDSA account. A migration uses 70M to 153M
  depending on the wallet class. Set resource bounds from these, or estimate with validation on
  (`skipValidate: false`): starknet.js estimates with `skipValidate: true` by default, which signs
  nothing and under-counts the Falcon check.
- **Tip on Sepolia.** Sepolia evicts zero-tip transactions; use `getEstimateTip`.
- **Guardians.** An Argent account with a guardian needs the guardian's co-signature on the upgrade
  (`info.needs`), and the guardian is gone afterwards (`info.drops`).
- **Not supported yet.** Braavos accounts with a hardware or passkey signer, multisig accounts,
  Cairo 0 accounts and accounts without a self-upgrade entry point (`inspectAccount` says why).
- **After migration.** Paymasters and session keys (SRC-9 outside execution) are not available
  yet; neither are Argent escapes nor Braavos withdrawal limits.
- **Contracts your users sign for.** Dapps that check signatures through `is_valid_signature` keep
  working; ones that read the ECDSA key and verify it themselves do not. See [`integration.md`](integration.md).
- **Verifier choice.** `migrationCalls` and `switchVerifier` refuse verifier classes outside the
  pinned list, and `migrationCalls` refuses a migratable class (the class `upgrade` installs)
  outside `KNOWN_MIGRATABLE_CLASSES`; `upgradeTo` in `setPqKeyCalls` and `pqOnlyCalls` takes only
  `KNOWN_V2_CLASSES`. The verifier runs in the account's storage and decides which signatures
  pass: install only classes you have reviewed.
- **V2 is testnet-v2.1 only.** The testnet-v2 `HybridMigratableAccountV2` (`0x7c7c9de0…b154`) is
  deprecated: it has no check on its own `upgrade`, so the kit refuses it in any list
  (`DEPRECATED_MIGRATABLE_CLASSES`). `KNOWN_V2_CLASSES` holds its replacement, testnet-v2.1
  (`0x39b39bcd…9fbc`), whose `upgrade` installs only classes with the upgrade guard mark. The
  default migration (`HybridMigratableAccount`, testnet-v1) is not affected.
- **Allow lists.** The defaults are the pinned lists above. A list you pass
  (`allowedVerifiers`, `allowedMigratableClasses`, `allowedUpgradeClasses`) replaces that check
  entirely, so build it from hashes you reviewed, never from user input. `switchVerifier` has no
  default: its `allowed` list is required.
- **Sepolia only.** Class hashes are the same on every network, so the kit refuses any chain
  but `SN_SEPOLIA` where it can see the chain. There is no mainnet switch: `allowMainnet` and
  `mainnetAck` are reserved names and are refused on every chain.
  - Checked: `executeMigration` and `sendSimulated` check `account.provider`'s chain. For a
    starknet.js `Account` that is the chain in the signed hash; `executeMigration` accepts only
    that class, and both refuse a `WalletAccount`, whose wallet signs for its own chain.
    `verifierSwitchCalls` and `switchVerifier` check the provider before any read. `HybridSigner`
    checks the chain id in what it signs, and needs a `chainId` field in the typed data domain
    type.
  - Label only: `migrationCalls` checks the `info.chainId` that `inspectAccount` records, not the
    chain of the Account that signs. Send the migration with `executeMigration`.
  - Not checked: `inspectAccount` (reads on any chain). `migrationArgs` and the proofs inside
    `rotationCalls`, `setPqKeyCalls`, `pqOnlyCalls` and `hybridModeCalls`, like
    `hybridSignature`, `falconSignature` and `HybridSigner.signRaw`, sign bare hashes that do not
    commit to a chain. Those builders and `verifierSwitchCall` only build calls; the chain is
    checked when `HybridSigner` signs them or `sendSimulated` sends them.
  - Scripts outside the guard: `docs/index.html` and the scripts with their own `Signer`
    subclass (`backup_demo.mjs`, `browser_setup.mjs`, `demo.mjs`, `migrate_demo.mjs`,
    `negative_test.mjs`, `pf06_sepolia.mjs`, `pf13_sepolia.mjs`, `pq_demo_setup.mjs`,
    `public_demo_setup.mjs`, `wallet_migrate_demo.mjs`); and `rotation_sepolia.mjs` and
    `validator_sepolia.mjs`, which send `migrationCalls` with a plain ECDSA Account instead of
    `executeMigration`.
- **Self-calls.** By default `HybridSigner` refuses to sign a transaction with any call to the
  signing account (`details.walletAddress`), wherever the call sits in the list, and a SNIP-9
  outside execution (revision 0 `calls[].to`, revision 1 `Calls[].To`) that calls the account.
  Addresses are compared as numbers. The owner's own flows (`rotationCalls`, `setPqKeyCalls`,
  `pqOnlyCalls`, `hybridModeCalls`, `verifierSwitchCall`, `switchVerifier`, `sendSimulated` with
  those calls) need a signer built with `selfCalls: "owner"`; any other value is refused, and
  outside executions that call the account are refused in both modes. Keep that signer out of
  the path that signs dapp requests. The check compares call targets only; it does not see what a
  called contract does next. `executeMigration` signs with the plain ECDSA key, not
  `HybridSigner`, and is not affected.
- **Mainnet senders this covers.** In two samples of 400 recent mainnet senders, 90.5% and 87.5%
  used a class this kit migrates ([`wallet-coverage.md`](wallet-coverage.md)).

## A test build in five checks

1. `inspectAccount` on your own Sepolia accounts gives the kind and version you expect.
2. Your derivation of both keys from a fixed test mnemonic matches `deriveAccountKeys`.
3. The migration succeeds on Sepolia with the pinned classes, and the stored keys equal the derived ones.
4. A hybrid-signed transfer succeeds and an ECDSA-only transfer is rejected.
5. On a fresh device, the user's words alone restore both keys and can sign.

`node signer/wallet_migrate_demo.mjs <wallet>` runs checks 1 to 4 end to end on Sepolia for one
wallet class.

## Contact

Juno, on Telegram [@oxjuno](https://t.me/oxjuno) or X [@ox_juno](https://x.com/ox_juno), or through
issues on this repository.
