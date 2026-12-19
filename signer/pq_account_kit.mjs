// starknet-pq-account kit: what a wallet needs to move an existing account to the hybrid
// ECDSA + Falcon-512 account in place. EXPERIMENTAL, UNAUDITED, TESTNET ONLY.
//
//   const info = await inspectAccount(provider, address);          // which wallet, can it move?
//   const keys = prepareKeys(deriveAccountKeys(words, 0, "argentx"), roots);
//   const current = new Account({ provider, address, signer: keys.ecdsaPrivateKey });
//   await executeMigration(current, info, keys, { migratableClass, verifierClass });
//   // migratableClass and verifierClass: the pinned hashes in release/testnet-v1.json
//   // (verifiers.mjs: MIGRATABLE_CLASS, verifierClass("shake-baseline") or verifierClass("shake-pf-small-v1"))
//   // executeMigration checks the signing Account's chain; migrationCalls alone only checks info.chainId
//   // from now on: new Account({ provider, address, signer: new HybridSigner(keys) })
//   // the owner's own changes below call the account itself, so they need a signer built with
//   // new HybridSigner(keys, { selfCalls: "owner" }) (hybridAccount); a dapp's signer keeps the default
//   // later, to change verifier (same scheme only):
//   await switchVerifier(hybridAccount, newVerifier, { guard, allowed });   // simulates, then sends
//   // on HybridMigratableAccountV2, to change the PQ key or its scheme:
//   await sendSimulated(hybridAccount, setPqKeyCalls(address, keys, newKeys, { verifierClass }));
//
// Network guard: what sends or signs refuses every chain but Sepolia (see assertTestnetChain);
// inspectAccount only reads and works on any chain.
// Self-call guard: HybridSigner refuses a transaction that calls the signing account itself unless
// built with { selfCalls: "owner" } for the owner's own flows above, and refuses a SNIP-9 outside
// execution that calls the account in every mode (see SELF_CALL_MODES).
import { Account, Signer, constants, ec, hash, num, shortString } from "starknet";
import { deriveAccountKeys } from "./pq_keys.mjs";
import { makeNtt, publicKeyFelts, signatureFelts, signTxHash } from "./falcon_adapter.mjs";
import * as mldsa from "./mldsa_adapter.mjs";

export { deriveAccountKeys };
export const REGISTER_DOMAIN = "starknet-pq-register-v1";
export const ROTATE_DOMAIN = "starknet-pq-rotate-v1";

// ---------------------------------------------------------------- network guard

const { SN_MAIN, SN_SEPOLIA } = constants.StarknetChainId;

/**
 * The chains this kit builds and signs for. Class hashes do not depend on the network: once the
 * classes are declared on mainnet, the same calls would migrate a mainnet account. The code is
 * unaudited, so executeMigration, verifierSwitchCalls, switchVerifier and HybridSigner refuse any
 * other chain, and migrationCalls refuses an info whose chainId label is not Sepolia.
 * inspectAccount only reads; it works on any chain and records it in info.chainId.
 *
 * There is no way to turn mainnet on. `allowMainnet` and `mainnetAck` are reserved option names
 * and are refused.
 */
export const ALLOWED_CHAIN_IDS = Object.freeze([SN_SEPOLIA]);

/** A chain id as a bigint, from a felt (hex, decimal, bigint) or a short string ("SN_SEPOLIA"); null if absent or unreadable. */
function chainIdValue(chainId) {
  if (chainId === undefined || chainId === null || chainId === "") return null;
  try {
    if (typeof chainId === "bigint" || typeof chainId === "number") return BigInt(chainId);
    if (typeof chainId !== "string") return null;
    if (/^0x[0-9a-f]+$/i.test(chainId) || /^[0-9]+$/.test(chainId)) return BigInt(chainId);
    return BigInt(shortString.encodeShortString(chainId));
  } catch {
    return null;
  }
}

function chainLabel(id) {
  const hex = num.toHex(id);
  let text = "";
  try { text = shortString.decodeShortString(hex); } catch { /* not a short string */ }
  return /^[\x21-\x7e]+$/.test(text) ? `${text} (${hex})` : hex;
}

/**
 * Throws unless `chainId` is one of ALLOWED_CHAIN_IDS. `what` names the entry point in the message.
 * `allowMainnet` and `mainnetAck` are reserved option names: passing either on mainnet is refused too.
 */
export function assertTestnetChain(chainId, { allowMainnet, mainnetAck } = {}, what = "pq_account_kit") {
  // The reserved names are refused on every chain, Sepolia included, so that code written to pass
  // them fails here and now instead of the day it meets mainnet.
  if (allowMainnet !== undefined || mainnetAck !== undefined) {
    throw new Error(`${what}: allowMainnet and mainnetAck are reserved option names and are refused on every chain: the kit is unaudited and testnet only.`);
  }
  const id = chainIdValue(chainId);
  if (id === null) {
    throw new Error(`${what}: no readable chain id, refused. This kit is unaudited and testnet only, and builds or signs nothing without knowing the chain is SN_SEPOLIA.`);
  }
  if (ALLOWED_CHAIN_IDS.some((a) => BigInt(a) === id)) return;
  throw new Error(`${what}: refused on ${chainLabel(id)}. This kit is unaudited and testnet only: it builds and signs for SN_SEPOLIA (${SN_SEPOLIA}) only.`);
}

/**
 * A WalletAccount (or anything with a walletProvider) sends through the wallet, which signs for
 * the chain the wallet is on, not for account.provider's chain. The chain check cannot see that.
 */
function assertNotWalletAccount(account, what) {
  if (account?.walletProvider !== undefined) {
    throw new Error(`${what}: refused for a WalletAccount, which sends through the wallet on the wallet's own chain; use a starknet.js Account whose provider is on SN_SEPOLIA`);
  }
}

async function providerChainId(provider, what) {
  if (typeof provider?.getChainId !== "function") throw new Error(`${what}: the provider has no getChainId, so the network cannot be checked`);
  return provider.getChainId();
}

// ---------------------------------------------------------------- self-call guard

/**
 * What HybridSigner does with a call whose target is the signing account itself (key rotation,
 * verifier switch, upgrade). "refuse" (the default) refuses the whole transaction: a dapp asking
 * the user to sign should never reach the account's own key, verifier or class entry points.
 * "owner" signs such invokes; pass it only in a signer that runs the owner's own flows
 * (rotationCalls, setPqKeyCalls, pqOnlyCalls, hybridModeCalls, verifierSwitchCall, switchVerifier,
 * sendSimulated with those calls). SNIP-9 outside executions that call the account are refused in
 * both modes. The check sees the calls in the signed transaction only: it compares each call's
 * target with the signing address and does not follow what a called contract does next.
 */
export const SELF_CALL_MODES = Object.freeze(["refuse", "owner"]);

/** The STARK field prime. A felt is in [0, P); a larger number would alias a smaller address. */
const STARK_P = 2n ** 251n + 17n * 2n ** 192n + 1n;

/**
 * An address as a bigint, from a felt (hex with or without leading zeros, decimal string, bigint,
 * number); null if absent, unreadable, negative or not below the field prime (so 0x123 + P is not
 * read as 0x123 or as anything else).
 */
function addressValue(address) {
  if (address === undefined || address === null || address === "") return null;
  let v = null;
  try {
    if (typeof address === "bigint") v = address;
    else if (typeof address === "number") v = Number.isSafeInteger(address) ? BigInt(address) : null;
    else if (typeof address === "string" && (/^0x[0-9a-f]+$/i.test(address) || /^[0-9]+$/.test(address))) v = BigInt(address);
  } catch {
    return null;
  }
  return v !== null && v >= 0n && v < STARK_P ? v : null;
}

/**
 * A plain copy of typed data or call lists: arrays and objects are rebuilt from their own
 * enumerable values, each property and index read exactly once, so getters and proxies cannot
 * answer a check with one value and the hash with another. Primitives are kept as they are.
 */
function plainCopy(value, depth = 0) {
  if (depth > 64) throw new Error("HybridSigner: typed data nested more than 64 levels deep; refused");
  if (Array.isArray(value)) {
    const n = value.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = plainCopy(value[i], depth + 1);
    return out;
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    // defineProperty, not out[k] = ...: a key named "__proto__" stays an own property, as in the
    // original, instead of becoming the copy's prototype.
    for (const k of Object.keys(value)) {
      Object.defineProperty(out, k, { value: plainCopy(value[k], depth + 1), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return value;
}

/**
 * Throws if any of `targets` (call targets, in order) is `account`. `owner` lets the caller skip
 * the check (HybridSigner with selfCalls: "owner"); `how` is the sentence that says how to turn it on.
 */
function assertNoSelfCall(targets, account, what, how) {
  const self = addressValue(account);
  if (self === null) {
    throw new Error(`${what}: no readable signing account address (${account}), so calls to the account itself cannot be checked; refused.`);
  }
  for (let i = 0; i < targets.length; i++) {
    const to = addressValue(targets[i]);
    if (to === null) throw new Error(`${what}: call ${i + 1} of ${targets.length} has no readable target address (${targets[i]}); refused.`);
    if (to === self) {
      throw new Error(`${what}: refused, call ${i + 1} of ${targets.length} is to the signing account itself (${num.toHex(self)}), and a dapp must not reach the account's own key, verifier or class entry points through this signer; ${how}`);
    }
  }
}

/**
 * Verifier classes built from this repository (contracts/src/hybrid.cairo, hybrid_pf.cairo) and
 * declared on Sepolia: the sets release/testnet-v1.json and release/testnet-v1.1.json (the same
 * source built with scarb 2.22.0) pin under `verifiers` (verifiers_check.mjs keeps them equal). The
 * verifier runs in the account's own storage and decides which signatures pass, so a wallet should
 * only ever install classes it has reviewed. migrationCalls and verifierSwitchCall refuse anything
 * not in `allowedVerifiers` (this list unless the caller passes its own). Callers pick the class;
 * the scripts default to testnet-v1's shake-baseline (verifiers.mjs).
 */
export const KNOWN_VERIFIERS = {
  "0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92": "HybridShakeAccount (SHAKE-256 hash-to-point; shake-baseline)",
  "0x7f10b6f2f70e72ef87e97844b5f6f13d384c92afcfed2a1233a03524d359d6f": "HybridPoseidonAccount (Poseidon hash-to-point, needs a matching signer; poseidon)",
  "0x333aa6a603a1edcf37867d774d65220528e684ed496f5d8a73ce24fcafb0fb1": "HybridShakeVerifierPfSmall (SHAKE-256, Provably Fast small patch; shake-pf-small-v1)",
  "0x57ee28a53d97b8a6d209cbbce454767546abad45332f32e394028b59c987a4c": "HybridShakeAccount, release testnet-v1.1 (shake-baseline)",
  "0x3297fd14cdff829c74f581d9ce4d5f578fe273435d26589ef9a1483a7d5baa0": "HybridPoseidonAccount, release testnet-v1.1 (poseidon)",
  "0x4321d51ad923202d31007b907a1bd39dcba06bb7e0cf090aadb33c1fbdd451b": "HybridShakeVerifierPfSmall, release testnet-v1.1 (shake-pf-small-v1)",
};

/**
 * Migratable classes the kit refuses even when a caller lists them. testnet-v2's
 * HybridMigratableAccountV2 has no check on its own `upgrade` (M1); release/testnet-v2.json marks it
 * deprecated and testnet-v2.1 replaces it. verifiers_check.mjs checks that testnet-v2's V2 is listed
 * here and in no allow list.
 */
export const DEPRECATED_MIGRATABLE_CLASSES = {
  "0x7c7c9de03f30291427331176d5e64922c6f457c0ebf86ce09555f485091b154": "HybridMigratableAccountV2 of release testnet-v2: no check on upgrade (M1), replaced by testnet-v2.1",
};

/**
 * HybridMigratableAccountV2 builds: a migration to V2 and the `upgradeTo` of setPqKeyCalls and
 * pqOnlyCalls may install these. V2 is the newer, experimental lane (release/README.md: same
 * limits as testnet-v1, experimental, unaudited, testnet only); the default migration stays on
 * testnet-v1. Holds testnet-v2.1's HybridMigratableAccountV2 (release/testnet-v2.1.json), whose
 * `upgrade` installs only classes with the upgrade guard mark. Pinned by hand because the kit reads
 * no files (it runs in wallets); verifiers_check.mjs compares it with the manifest.
 */
export const KNOWN_V2_CLASSES = {
  "0x39b39bcde75ac1c1b1adae4dff8ce400bc6e27795b8919c0eea200cf74b9fbc": "HybridMigratableAccountV2 (release testnet-v2.1)",
};

/**
 * The migratable account classes a migration may install: HybridMigratableAccount as pinned in
 * release/testnet-v1.json and in release/testnet-v1.1.json (verifiers_check.mjs keeps them equal to
 * the manifests), and KNOWN_V2_CLASSES. The class replaces the wallet's code and runs the registration proof check, so
 * migrationCalls refuses any other class unless the caller passes its own
 * `allowedMigratableClasses`, and refuses DEPRECATED_MIGRATABLE_CLASSES in any list. Earlier builds
 * that existing Sepolia accounts still run are listed in testnet-v1's `legacy_account_classes`,
 * not here: new migrations use these.
 */
export const KNOWN_MIGRATABLE_CLASSES = {
  "0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72": "HybridMigratableAccount (release testnet-v1)",
  "0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8": "HybridMigratableAccount (release testnet-v1.1)",
  ...KNOWN_V2_CLASSES,
};

function assertAllowedMigratable(migratableClass, allowedMigratableClasses, list = "allowedMigratableClasses", what = "migratable class") {
  const allowed = Object.keys(allowedMigratableClasses ?? {}).map((h) => BigInt(h));
  let h = null;
  try { h = BigInt(migratableClass); } catch { /* refused below */ }
  const deprecated = h === null ? undefined : Object.entries(DEPRECATED_MIGRATABLE_CLASSES).find(([d]) => BigInt(d) === h);
  if (deprecated) throw new Error(`${what} ${String(migratableClass)} is deprecated and refused in any list: ${deprecated[1]}`);
  if (h === null || !allowed.includes(h)) {
    throw new Error(`${what} ${String(migratableClass)} is not in ${list}`);
  }
}

function assertAllowedVerifier(verifierClass, allowedVerifiers, what = "verifier") {
  const allowed = Object.keys(allowedVerifiers).map((h) => BigInt(h));
  if (!allowed.includes(BigInt(verifierClass))) {
    throw new Error(`${what} class ${num.toHex(verifierClass)} is not in allowedVerifiers`);
  }
}

// The PQ scheme of a key pair, from its public key length (Falcon keys go through falcon_adapter).
const MLDSA44_PK_BYTES = 1312;
const isMlDsa44 = (keys) => keys.falconPublicKey.length === MLDSA44_PK_BYTES;

/** Adds the on-chain PQ public key felts. Falcon needs the NTT roots exported from falcon.py; ML-DSA-44 does not. */
export function prepareKeys(keys, roots) {
  const felts = isMlDsa44(keys) ? mldsa.publicKeyFelts(keys.falconPublicKey) : publicKeyFelts(keys.falconPublicKey, makeNtt(roots));
  return { ...keys, falconFelts: felts.map(num.toHex) };
}

/** Message of the key-possession proof, same as `registration_hash` in migratable.cairo. */
export function registrationHash(ecdsaPublicKey, falconFelts) {
  return hash.computePoseidonHashOnElements([shortString.encodeShortString(REGISTER_DOMAIN), ecdsaPublicKey, ...falconFelts]);
}

/** Message of the rotation proof, same as `rotation_hash` in migratable.cairo: the key pair after the rotation. */
export function rotationHash(ecdsaPublicKey, falconFelts) {
  return hash.computePoseidonHashOnElements([shortString.encodeShortString(ROTATE_DOMAIN), ecdsaPublicKey, ...falconFelts]);
}

/** The PQ half of a hybrid signature, alone (PQ-only, ARCH-01): Falcon x60 (x116 at n = 1024), or ML-DSA-44 x79. */
export function falconSignature(msgHash, keys) {
  const pq = isMlDsa44(keys)
    ? mldsa.signatureFelts(mldsa.signTxHash(BigInt(msgHash), keys.falconSecretKey))
    : signatureFelts(signTxHash(BigInt(msgHash), keys.falconSecretKey), keys.falconPublicKey);
  return pq.map(num.toHex);
}

/** [r, s, pq...]: STARK-curve ECDSA and the PQ scheme (Falcon SHAKE-256, or ML-DSA-44) over the same hash. */
export function hybridSignature(msgHash, keys) {
  const e = ec.starkCurve.sign(num.toHex(msgHash), keys.ecdsaPrivateKey);
  return [num.toHex(e.r), num.toHex(e.s), ...falconSignature(msgHash, keys)];
}

/**
 * Signs transactions for a migrated account. `pqOnly: true` (an account on a PQ_ONLY_VERIFIERS
 * class, see accountMode) signs with Falcon alone; the account refuses a hybrid signature then.
 *
 * Transactions and typed data are signed only when their chain id (details.chainId,
 * typedData.domain.chainId) is in ALLOWED_CHAIN_IDS; anything else, or no chain id, throws before
 * signing. Typed data must also declare chainId in its domain type, otherwise the hash would not
 * commit to the chain. signRaw (and hybridSignature, falconSignature) sign a bare hash and cannot
 * see the chain or the calls: call them only for hashes you built for Sepolia, for calls you checked. `allowMainnet` and `mainnetAck`
 * are reserved option names, which are refused.
 *
 * Self-calls (see SELF_CALL_MODES): by default a transaction with any call to the signing account
 * (details.walletAddress) is refused, wherever the call sits in the list, and so is a SNIP-9
 * OutsideExecution (revision 0 `calls[].to`, revision 1 `Calls[].To`) with a call to
 * `accountAddress`. Addresses are compared as numbers, so "0x0123", "0x123" and "291" are the same
 * account. `selfCalls: "owner"` signs self-call invokes (not outside executions) for the owner's
 * own key, verifier and upgrade flows; any other value, true included, is refused. Each method
 * copies what it is given (details, calls, typed data) once, checks the copy and signs the copy.
 * Addresses must be felts: at or above the field prime, or negative, they are refused.
 */
export class HybridSigner extends Signer {
  constructor(keys, { pqOnly = false, selfCalls = "refuse", allowMainnet, mainnetAck } = {}) {
    if (!SELF_CALL_MODES.includes(selfCalls)) {
      throw new Error(`HybridSigner: selfCalls must be "refuse" (the default) or "owner", got ${typeof selfCalls === "string" ? JSON.stringify(selfCalls) : String(selfCalls)}; refused.`);
    }
    super(keys.ecdsaPrivateKey); this.keys = keys; this.pqOnly = pqOnly; this.network = { allowMainnet, mainnetAck };
    // Fixed for the signer's life: a dapp-facing signer cannot be switched to "owner" later.
    Object.defineProperty(this, "selfCalls", { value: selfCalls, writable: false, enumerable: true, configurable: false });
  }
  async signRaw(msgHash) { return this.pqOnly ? falconSignature(msgHash, this.keys) : hybridSignature(msgHash, this.keys); }
  // Every check below runs on a copy made before it, and the copy is what gets signed: a getter or
  // proxy cannot pass a check with one value (chain id, address, call list) and the hash with another.
  async signTransaction(transactions, details) {
    const what = "HybridSigner.signTransaction";
    const signing = { ...details };
    const calls = (Array.isArray(transactions) ? [...transactions] : [transactions]).map((c) => ({ ...c }));
    assertTestnetChain(signing.chainId, this.network, what);
    if (this.selfCalls !== "owner") {
      assertNoSelfCall(calls.map((c) => c.contractAddress), signing.walletAddress, what,
        `for the owner's own key, verifier and upgrade flows, build the signer with new HybridSigner(keys, { selfCalls: "owner" }).`);
    }
    return super.signTransaction(calls, signing);
  }
  async signDeployAccountTransaction(details) {
    const signing = { ...details };
    assertTestnetChain(signing.chainId, this.network, "HybridSigner.signDeployAccountTransaction");
    return super.signDeployAccountTransaction(signing);
  }
  async signDeclareTransaction(details) {
    const signing = { ...details };
    assertTestnetChain(signing.chainId, this.network, "HybridSigner.signDeclareTransaction");
    return super.signDeclareTransaction(signing);
  }
  async signMessage(original, accountAddress) {
    const what = "HybridSigner.signMessage";
    const typedData = plainCopy(original);
    // The domain type starknet.js hashes with (same rule as its identifyRevision): revision 1
    // uses StarknetDomain, revision 0 StarkNetDomain. Without a chainId field there, the value in
    // domain.chainId is not part of the hash and the signature is valid on every chain.
    const types = typedData?.types ?? {};
    const revision = typedData?.domain?.revision;
    const domainType = "StarknetDomain" in types && revision?.toString() === "1" ? "StarknetDomain"
      : "StarkNetDomain" in types && (revision ?? "0") === "0" ? "StarkNetDomain" : null;
    if (!domainType) throw new Error(`${what}: typed data without a recognised domain type (StarknetDomain or StarkNetDomain), refused`);
    if (!Array.isArray(types[domainType]) || !types[domainType].some((f) => f?.name === "chainId")) {
      throw new Error(`${what}: the ${domainType} type has no chainId field, so the signature would not be bound to a chain; refused`);
    }
    assertTestnetChain(typedData.domain.chainId, this.network, what);
    // SNIP-9 outside execution: revision 0 (V1) lists calls as message.calls[].to, revision 1 (V2)
    // as message.Calls[].To (type names as in SNIP-9 and starknet.js OutsideExecutionTypesV1, V2).
    if (typedData.primaryType === "OutsideExecution" || "OutsideExecution" in types) {
      const [field, to] = domainType === "StarknetDomain" ? ["Calls", "To"] : ["calls", "to"];
      const calls = typedData.primaryType === "OutsideExecution" ? typedData.message?.[field] : undefined;
      if (!Array.isArray(calls)) {
        throw new Error(`${what}: an OutsideExecution typed data whose ${field} list cannot be read (primaryType ${typedData.primaryType}), so calls to the account itself cannot be checked; refused.`);
      }
      assertNoSelfCall(calls.map((c) => c?.[to]), accountAddress, `${what} (OutsideExecution)`,
        `outside executions that call the account are refused in every mode; send the owner's own changes as an invoke with new HybridSigner(keys, { selfCalls: "owner" }).`);
    }
    return super.signMessage(typedData, accountAddress);
  }
}

/**
 * Serialized MigrationData / migrate() arguments, with the proof. With `setupClass` the layout is
 * HybridMigratableAccountV2's, which takes one ("0x0" for a scheme without setup). No network
 * check: the proof commits to the keys and a domain string, not to the chain. Use executeMigration.
 */
export function migrationArgs(keys, verifierClass, setupClass) {
  const proof = hybridSignature(registrationHash(keys.ecdsaPublicKey, keys.falconFelts), keys);
  const setup = setupClass === undefined ? [] : [num.toHex(setupClass)];
  return [keys.ecdsaPublicKey, num.toHex(keys.falconFelts.length), ...keys.falconFelts, verifierClass, ...setup, num.toHex(proof.length), ...proof];
}

/**
 * The calls to sign with the account's CURRENT key. Throws if inspectAccount said no, or if the
 * migration would remove protections the user set up (info.drops) and the caller has not passed
 * acceptDroppedProtections: true after showing them to the user. Also throws if verifierClass is
 * not in allowedVerifiers (KNOWN_VERIFIERS) or migratableClass is not in allowedMigratableClasses
 * (KNOWN_MIGRATABLE_CLASSES).
 *
 * Network: this only checks the info.chainId label (recorded by inspectAccount) and refuses
 * unless it says Sepolia. It does not see the chain of the Account that signs: the migration is
 * signed with the plain ECDSA key, outside HybridSigner, so an info read on Sepolia (or edited)
 * and an Account on mainnet would pass here. Send the migration with executeMigration, which
 * checks the signing Account's chain.
 */
export function migrationCalls(info, keys, { migratableClass, verifierClass, setupClass, acceptDroppedProtections = false, allowedVerifiers = KNOWN_VERIFIERS,
  allowedMigratableClasses = KNOWN_MIGRATABLE_CLASSES, allowMainnet, mainnetAck }) {
  assertTestnetChain(info?.chainId, { allowMainnet, mainnetAck }, "migrationCalls (info.chainId from inspectAccount)");
  if (!info.migratable) throw new Error(`not migratable: ${info.reason}`);
  if (info.drops?.length && !acceptDroppedProtections) {
    throw new Error(`migration removes: ${info.drops.join("; ")}. Show this to the user and pass acceptDroppedProtections: true to continue.`);
  }
  // The key-possession proof is checked by this same class, so it means nothing if the class is not trusted.
  assertAllowedVerifier(verifierClass, allowedVerifiers);
  // Only when migrating to HybridMigratableAccountV2. The setup class runs in the account's storage too.
  if (setupClass !== undefined && BigInt(setupClass) !== 0n) assertAllowedVerifier(setupClass, allowedVerifiers, "setup");
  // The class `upgrade` installs replaces the wallet's code; it must be a pinned build too.
  assertAllowedMigratable(migratableClass, allowedMigratableClasses);
  const args = migrationArgs(keys, verifierClass, setupClass);
  if (info.kind === "argent") {
    // Argent's upgrade(class, data) checks SRC6 and library-calls perform_upgrade (0.4+) or,
    // after replacing the class, execute_after_upgrade (0.3.x) with the same data.
    return [{ contractAddress: info.address, entrypoint: "upgrade", calldata: [migratableClass, num.toHex(args.length), ...args] }];
  }
  return [
    { contractAddress: info.address, entrypoint: "upgrade", calldata: [migratableClass] },
    { contractAddress: info.address, entrypoint: "migrate", calldata: args },
  ];
}

/**
 * The recommended way to send the migration. `account` is a starknet.js Account (this kit's
 * starknet.js, the Account class itself, not a subclass such as WalletAccount and not a look-alike
 * object) that signs with the account's CURRENT ECDSA key. Only that class's execute puts
 * account.provider's chain id into the transaction hash (it reads it from the provider; `details`
 * cannot override it), so only for it does checking account.provider check the signed chain.
 * Refuses, before building or sending anything, unless the Account is such an Account, its
 * provider's chain is Sepolia, info.chainId names the same chain, and info.address is the
 * Account's address. Then builds migrationCalls(info, keys, options) and executes them with
 * `details` (resource bounds, tip).
 */
export async function executeMigration(account, info, keys, options, details = {}) {
  const what = "executeMigration";
  assertNotWalletAccount(account, what);
  if (!account || Object.getPrototypeOf(account) !== Account.prototype || Object.hasOwn(account, "execute")) {
    throw new Error(`${what}: needs a starknet.js Account (the class itself, from the starknet.js this kit imports, with its own execute), because only its execute signs for account.provider's chain`);
  }
  const { allowMainnet, mainnetAck } = options ?? {};
  const signing = await providerChainId(account?.provider, `${what} (account.provider)`);
  assertTestnetChain(signing, { allowMainnet, mainnetAck }, `${what} (signing account)`);
  if (chainIdValue(info?.chainId) !== chainIdValue(signing)) {
    throw new Error(`${what}: info.chainId ${info?.chainId} is not the signing account's chain ${signing}; run inspectAccount with the account's provider`);
  }
  if (!info?.address || BigInt(info.address) !== BigInt(account.address)) {
    throw new Error(`${what}: info.address ${info?.address} is not the signing account ${account.address}`);
  }
  const calls = migrationCalls(info, keys, options);
  return account.execute(calls, details);
}

/**
 * Calls that move a migrated account from `current` keys to `next` keys (both prepareKeys
 * output). Sign the transaction with the CURRENT keys (HybridSigner with selfCalls: "owner"). Each proof is signed by the
 * key pair the account holds after that call, so keys the user cannot sign with revert the
 * rotation instead of locking the account. No network check here: the proofs are signed as bare
 * hashes (hybridSignature) and commit to the keys, not the chain, and the transaction's chain is
 * checked only when HybridSigner signs it.
 */
export function rotationCalls(address, current, next) {
  const calls = [];
  const sameFalcon = current.falconFelts.length === next.falconFelts.length &&
    current.falconFelts.every((f, i) => BigInt(f) === BigInt(next.falconFelts[i]));
  if (!sameFalcon) {
    const pair = { ecdsaPrivateKey: current.ecdsaPrivateKey, falconSecretKey: next.falconSecretKey, falconPublicKey: next.falconPublicKey };
    const proof = hybridSignature(rotationHash(current.ecdsaPublicKey, next.falconFelts), pair);
    calls.push({ contractAddress: address, entrypoint: "rotate_falcon_public_key",
      calldata: [num.toHex(next.falconFelts.length), ...next.falconFelts, num.toHex(proof.length), ...proof] });
  }
  if (BigInt(current.ecdsaPublicKey) !== BigInt(next.ecdsaPublicKey)) {
    const proof = hybridSignature(rotationHash(next.ecdsaPublicKey, next.falconFelts), next);
    calls.push({ contractAddress: address, entrypoint: "rotate_ecdsa_public_key",
      calldata: [next.ecdsaPublicKey, num.toHex(proof.length), ...proof] });
  }
  return calls;
}

/**
 * HybridMigratableAccountV2: the calls that replace the PQ key and its verifier, for a key
 * rotation (same verifier) or a change of scheme. `current` and `next` are prepareKeys output;
 * `next.falconFelts` is the new PQ key's felts whatever the scheme. Sign the transaction with the
 * CURRENT keys (HybridSigner with selfCalls: "owner") and send it with sendSimulated. The proof is signed by the current ECDSA key and
 * the NEW PQ key and checked on chain by the NEW verifier, so a key, verifier or setup that does
 * not work reverts instead of locking the account.
 *
 * `setupClass`: for schemes that store work derived from the key; it and the verifier run in the
 * account's storage, so both must be in `allowedVerifiers`. `upgradeTo`: the V2 class hash, for
 * an account still on an earlier migratable class; the upgrade goes first in the same transaction.
 * It must be in `allowedUpgradeClasses` (KNOWN_V2_CLASSES unless the caller passes its own).
 * (V2 has no rotate_falcon_public_key: this replaces the Falcon half of rotationCalls.)
 */
export function setPqKeyCalls(address, current, next, { verifierClass, setupClass = "0x0", upgradeTo, allowedVerifiers = KNOWN_VERIFIERS,
  allowedUpgradeClasses = KNOWN_V2_CLASSES }) {
  if (upgradeTo !== undefined) assertAllowedMigratable(upgradeTo, allowedUpgradeClasses, "allowedUpgradeClasses", "upgradeTo class");
  assertAllowedVerifier(verifierClass, allowedVerifiers);
  if (BigInt(setupClass) !== 0n) assertAllowedVerifier(setupClass, allowedVerifiers, "setup");
  const pair = { ...next, ecdsaPrivateKey: current.ecdsaPrivateKey };
  const proof = hybridSignature(rotationHash(current.ecdsaPublicKey, next.falconFelts), pair);
  const call = { contractAddress: address, entrypoint: "set_pq_key",
    calldata: [num.toHex(next.falconFelts.length), ...next.falconFelts, num.toHex(verifierClass), num.toHex(setupClass), num.toHex(proof.length), ...proof] };
  return upgradeTo ? [{ contractAddress: address, entrypoint: "upgrade", calldata: [num.toHex(upgradeTo)] }, call] : [call];
}

/**
 * The call that points a migrated account at another verifier class. The account checks this
 * transaction's own signature against the new class and reverts if it fails, so estimate and
 * simulate with validation on (skipValidate: false): without a signature the call always reverts.
 * Builds the call only, with no network check; the chain is checked when HybridSigner signs it.
 */
export function verifierSwitchCall(address, verifierClass, { allowedVerifiers = KNOWN_VERIFIERS } = {}) {
  assertAllowedVerifier(verifierClass, allowedVerifiers);
  return { contractAddress: address, entrypoint: "set_verifier_class_hash", calldata: [num.toHex(verifierClass)] };
}

// ---------------------------------------------------------------- PQ-only mode (ARCH-01)

/**
 * Falcon-only verifier classes (contracts/src/hybrid.cairo, Scarb 2.18.0). Built and tested, NOT
 * declared on Sepolia and NOT reviewed: an account on one of them has no ECDSA check left to catch
 * a Falcon or verifier bug (contracts/docs/pq-only.md). pq_only_check.mjs keeps these equal to the
 * compiled classes.
 */
export const PQ_ONLY_VERIFIERS = {
  "0x558436837d4127533bac1d2485d3e1354c8e752aa7db825ddb10747fc5f8f2f": "FalconOnlyVerifierPfSmall (Falcon-512 SHAKE-256 alone, Provably Fast small patch)",
  "0x3dba9bb9e3fdf77c8a8308088dc09085ce4aa48786032e9d64e26b4f1f371b4": "FalconOnlyVerifierFalcon1024 (Falcon-1024 alone, Provably Fast record)",
};

/** "pq-only" if the account's verifier is in `pqOnlyVerifiers`, else "hybrid". For HybridSigner's pqOnly. */
export async function accountMode(provider, address, { pqOnlyVerifiers = PQ_ONLY_VERIFIERS } = {}) {
  const [verifier] = await view(provider, address, "get_verifier_class_hash");
  return Object.keys(pqOnlyVerifiers).some((h) => BigInt(h) === verifier) ? "pq-only" : "hybrid";
}

/**
 * Moves a HybridMigratableAccountV2 to PQ-only, keeping its keys: set_pq_key with the same PQ key,
 * a Falcon-only verifier, and a Falcon-only proof over rotation_hash. Sign with the hybrid
 * HybridSigner built with selfCalls: "owner". Refuses unless acceptUnreviewedVerifier: true, because no PQ-only verifier has been
 * reviewed (PF-08). `upgradeTo`: the V2 class hash, for an account on the earlier class; it must
 * be in `allowedUpgradeClasses` (KNOWN_V2_CLASSES unless the caller passes its own).
 */
export function pqOnlyCalls(address, keys, { verifierClass, upgradeTo, acceptUnreviewedVerifier = false, allowedVerifiers = PQ_ONLY_VERIFIERS,
  allowedUpgradeClasses = KNOWN_V2_CLASSES }) {
  if (!acceptUnreviewedVerifier) {
    throw new Error("PQ-only drops the ECDSA check that backs up an unreviewed Falcon verifier. Show this to the user and pass acceptUnreviewedVerifier: true to continue.");
  }
  assertAllowedVerifier(verifierClass, allowedVerifiers);
  if (upgradeTo !== undefined) assertAllowedMigratable(upgradeTo, allowedUpgradeClasses, "allowedUpgradeClasses", "upgradeTo class");
  const proof = falconSignature(rotationHash(keys.ecdsaPublicKey, keys.falconFelts), keys);
  const call = { contractAddress: address, entrypoint: "set_pq_key",
    calldata: [num.toHex(keys.falconFelts.length), ...keys.falconFelts, num.toHex(verifierClass), "0x0", num.toHex(proof.length), ...proof] };
  return upgradeTo ? [{ contractAddress: address, entrypoint: "upgrade", calldata: [num.toHex(upgradeTo)] }, call] : [call];
}

/**
 * Moves a PQ-only account back to hybrid with a NEW ECDSA key (`next.ecdsa*`; `next` may also
 * carry a new Falcon key). Sign with HybridSigner(current, { pqOnly: true, selfCalls: "owner" }). The first proof is
 * Falcon-only by the current key, checked by the PQ-only verifier; the second is hybrid by the
 * next pair, checked by `verifierClass`, so it proves the new ECDSA key. The contract would accept
 * the old ECDSA key back; the kit refuses it, since a PQ-only account's ECDSA key may have leaked.
 */
export function hybridModeCalls(address, current, next, { verifierClass, allowedVerifiers = KNOWN_VERIFIERS }) {
  assertAllowedVerifier(verifierClass, allowedVerifiers);
  if (BigInt(next.ecdsaPublicKey) === BigInt(current.ecdsaPublicKey)) {
    throw new Error("returning to hybrid needs a new ECDSA key: the old one was unused, and may be exposed, while the account was PQ-only");
  }
  const rotateProof = falconSignature(rotationHash(next.ecdsaPublicKey, current.falconFelts), current);
  const setProof = hybridSignature(rotationHash(next.ecdsaPublicKey, next.falconFelts), next);
  return [
    { contractAddress: address, entrypoint: "rotate_ecdsa_public_key",
      calldata: [num.toHex(next.ecdsaPublicKey), num.toHex(rotateProof.length), ...rotateProof] },
    { contractAddress: address, entrypoint: "set_pq_key",
      calldata: [num.toHex(next.falconFelts.length), ...next.falconFelts, num.toHex(verifierClass), "0x0", num.toHex(setProof.length), ...setProof] },
  ];
}

// ---------------------------------------------------------------- account inspection

const classCache = new Map();
const ARGENT_NAMES = ["ArgentAccount", "ArgentAccountXverse", "OkxAccount"];

function abiFunctions(abi) {
  const list = typeof abi === "string" ? JSON.parse(abi) : abi || [];
  const fns = new Map();
  for (const e of list) {
    const items = e.type === "interface" ? e.items : [e];
    for (const it of items || []) if (it.type === "function") fns.set(it.name, (it.inputs || []).map((i) => i.name));
  }
  return fns;
}

const view = async (provider, address, entrypoint) =>
  (await provider.callContract({ contractAddress: address, entrypoint, calldata: [] }, "latest")).map((x) => BigInt(x));

// Storage the migratable class writes. Before migration these must be empty (an OpenZeppelin
// account's Account_public_key is the key being kept, so it is not checked).
const MIGRATION_SLOTS = ["ecdsa_public_key", "falcon_public_key", "Migratable_verifier_class_hash"].map((n) => [n, hash.starknetKeccak(n)]);
async function usedMigrationSlots(provider, address) {
  const used = [];
  for (const [name, slot] of MIGRATION_SLOTS) {
    const r = await provider.getStorageAt(address, num.toHex(slot), "latest");
    if (BigInt(typeof r === "object" ? r.value : r) !== 0n) used.push(name);
  }
  return used;
}
const shortStr = (x) => { try { return shortString.decodeShortString(num.toHex(x)); } catch { return num.toHex(x); } };

/** Wallet family of a class, from its ABI (one RPC call per class, cached). */
export async function classifyClass(provider, classHash, sampleAddress) {
  const key = num.toHex(classHash);
  if (classCache.has(key)) return classCache.get(key);
  const cls = await provider.getClassByHash(key);
  let out;
  if (!cls.sierra_program) {
    out = { kind: "cairo0" };
  } else {
    const f = abiFunctions(cls.abi);
    const up = f.get("upgrade");
    if (f.has("is_falcon_registered")) out = { kind: "pq-hybrid" };
    else if (f.has("get_name") && (f.has("perform_upgrade") || f.has("execute_after_upgrade")) &&
      ["new_implementation,data", "new_implementation,calldata"].includes(up?.join())) {
      const name = shortStr((await view(provider, sampleAddress, "get_name"))[0]);
      const v = await view(provider, sampleAddress, "get_version");
      // Argent code under other names, with the same upgrade callbacks: Xverse (0.4.0 base), OKX (0.3.0 base).
      out = { kind: ARGENT_NAMES.includes(name) ? "argent" : "argent-other", name, version: v.slice(0, 3).map(Number).join(".") };
    } else if (f.has("get_signers") && f.has("get_multisig_threshold") && up?.join() === "upgrade_to") {
      out = { kind: "braavos", version: shortStr((await view(provider, sampleAddress, "get_version"))[0]) };
    } else if (up?.join() === "new_class_hash" && (f.has("get_public_key") || f.has("getPublicKey"))) {
      out = { kind: "openzeppelin" };
    } else if (f.has("get_public_key") || f.has("getPublicKey")) {
      out = { kind: "fixed-key", note: "no self upgrade entry point" };
    } else {
      out = { kind: "other" };
    }
    out.functions = f.size;
    out.entrypoints = [...f.keys()];
  }
  classCache.set(key, out);
  return out;
}

const atLeast = (v, min) => {
  const a = v.split(".").map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  return true;
};

/**
 * Which wallet the account is and whether this kit can migrate it today.
 * needs: extra signatures the migration transaction requires besides the owner key.
 * drops: protections the user set up that the hybrid account does not keep.
 * A settings reader the class's ABI lists is read without a fallback: if that read fails (RPC
 * error, timeout) or replies in an unexpected shape, this throws and the caller retries, so a
 * failed read never stands for "one owner", "no guardian" or "no limit". The older-version
 * defaults apply only when the ABI does not list the reader.
 * info.chainId is the provider's chain (hex). Reading works on any chain; migrationCalls refuses
 * an info whose chainId is not Sepolia.
 */
export async function inspectAccount(provider, address) {
  const chain = chainIdValue(await providerChainId(provider, "inspectAccount"));
  if (chain === null) throw new Error("inspectAccount: unexpected getChainId reply");
  const chainId = num.toHex(chain);
  const classHash = num.toHex(await provider.getClassHashAt(address, "latest"));
  const c = await classifyClass(provider, classHash, address);
  const has = (entrypoint) => {
    if (!Array.isArray(c.entrypoints)) throw new Error(`class ${classHash}: ABI entry points not read`);
    return c.entrypoints.includes(entrypoint);
  };
  const count = (x, what) => {
    if (typeof x !== "bigint") throw new Error(`unexpected ${what} reply`);
    return x;
  };
  const info = { address, chainId, classHash, kind: c.kind, version: c.version, migratable: false, needs: [], drops: [], reason: "" };
  switch (c.kind) {
    case "pq-hybrid":
      info.reason = "already a hybrid account";
      break;
    case "argent": {
      // 0.4+ calls perform_upgrade, 0.3.x calls execute_after_upgrade; both are implemented.
      if (!atLeast(c.version, "0.3.0")) { info.reason = `Argent ${c.version}: no upgrade callback`; break; }
      // A class without these readers is older: one owner (no get_owners_guids), a STARK owner
      // (no get_owner_type), one guardian slot read by get_guardian.
      const owners = has("get_owners_guids") ? count((await view(provider, address, "get_owners_guids"))[0], "get_owners_guids") : 1n;
      if (owners > 1n) { info.reason = "Argent account with several owners"; break; }
      const ownerType = has("get_owner_type") ? await view(provider, address, "get_owner_type") : [0n];
      if (ownerType[0] !== 0n) { info.reason = "Argent owner is not a STARK key"; break; }
      let guardians;
      if (has("get_guardians_guids")) guardians = (await view(provider, address, "get_guardians_guids"))[0];
      else if (has("get_guardian")) guardians = (await view(provider, address, "get_guardian"))[0] === 0n ? 0n : 1n;
      else { info.reason = `Argent ${c.version}: no guardian reader in the ABI`; break; }
      if (guardians !== 0n) {
        info.needs.push("guardian co-signature");
        info.drops.push("Argent guardian (account recovery and escape)");
      }
      info.migratable = true;
      break;
    }
    case "braavos": {
      const s = await view(provider, address, "get_signers"); // [n, stark..., m, secp256r1..., k, webauthn...]
      const nStark = Number(s[0]), nSecp = Number(s[1 + nStark]), nWebauthn = Number(s[2 + nStark + nSecp]);
      if (![nStark, nSecp, nWebauthn].every(Number.isInteger)) throw new Error("unexpected get_signers reply");
      const threshold = (await view(provider, address, "get_multisig_threshold"))[0];
      if (nStark !== 1) info.reason = `Braavos with ${nStark} STARK signers`;
      else if (nSecp + nWebauthn > 0) info.reason = "Braavos with a hardware or passkey signer (would be dropped)";
      else if (threshold !== 0n) info.reason = "Braavos multisig";
      else {
        info.migratable = true;
        const limit = has("get_withdrawal_limit_low") ? await view(provider, address, "get_withdrawal_limit_low") : [0n];
        if (limit[0] !== 0n) info.drops.push("Braavos daily withdrawal limit");
      }
      break;
    }
    case "openzeppelin":
      info.migratable = true;
      break;
    case "cairo0":
      info.reason = "Cairo 0 account: the wallet must upgrade it to Cairo 1 first";
      break;
    default:
      info.reason = `${c.kind} account`;
  }
  if (info.migratable) {
    const used = await usedMigrationSlots(provider, address);
    if (used.length) {
      info.migratable = false;
      info.reason = `storage the migration writes is already in use: ${used.join(", ")}`;
    }
  }
  return info;
}

// ---------------------------------------------------------------- verifier switch (PF-05)

/**
 * The guarded verifier switch for a migrated account: one hybrid-signed multicall that sets the
 * new verifier and then has the guard check that this same transaction's signature verifies
 * through it, so an incompatible verifier reverts the whole transaction. Only works between
 * verifiers of the same scheme (e.g. two SHAKE-256 verifiers). See contracts/src/guard.cairo.
 *
 * Read-only checks first, and throws on any problem: the provider's chain is Sepolia
 * (assertTestnetChain; `allowMainnet`, `mainnetAck` are the reserved opt-in, refused in this
 * release); the account is a registered migratable
 * hybrid account with `set_verifier_class_hash`; the candidate is in `allowed` (reviewed, pinned
 * hashes chosen by the wallet), declared, exposes `is_valid_signature(hash, signature)` and is
 * not already installed; the guard is deployed and exposes `assert_compatible`. Send them with
 * switchVerifier, which simulates them first with the hybrid signature.
 */
export async function verifierSwitchCalls(provider, address, verifierClass, { guard, allowed, allowMainnet, mainnetAck }) {
  assertTestnetChain(await providerChainId(provider, "verifierSwitchCalls"), { allowMainnet, mainnetAck }, "verifierSwitchCalls");
  const candidate = num.toHex(verifierClass);
  if (!Array.isArray(allowed) || !allowed.map((h) => num.toHex(h)).includes(candidate)) {
    throw new Error(`verifier ${candidate} is not in the allowed list of reviewed class hashes`);
  }
  if (BigInt(candidate) === 0n) throw new Error("verifier class hash is zero");
  const accountClass = num.toHex(await provider.getClassHashAt(address, "latest"));
  const a = abiFunctions((await provider.getClassByHash(accountClass)).abi);
  if (!a.has("is_falcon_registered") || a.get("set_verifier_class_hash")?.join() !== "verifier_class_hash") {
    throw new Error(`account class ${accountClass} has no set_verifier_class_hash: not a migratable hybrid account`);
  }
  if (BigInt((await view(provider, address, "is_falcon_registered"))[0]) === 0n) throw new Error("account has not migrated yet");
  const current = num.toHex((await view(provider, address, "get_verifier_class_hash"))[0]);
  if (current === candidate) throw new Error(`verifier ${candidate} is already installed`);
  const cls = await provider.getClassByHash(candidate).catch(() => null);
  if (!cls) throw new Error(`verifier class ${candidate} is not declared`);
  if (abiFunctions(cls.abi).get("is_valid_signature")?.join() !== "hash,signature") {
    throw new Error(`verifier class ${candidate} has no is_valid_signature(hash, signature)`);
  }
  const guardClass = await provider.getClassHashAt(guard, "latest").catch(() => null);
  if (!guardClass) throw new Error(`no guard deployed at ${guard}`);
  const g = abiFunctions((await provider.getClassByHash(num.toHex(guardClass))).abi);
  if (g.get("assert_compatible")?.join() !== "account,verifier_class_hash") throw new Error(`${guard} is not a verifier switch guard`);
  return [
    { contractAddress: address, entrypoint: "set_verifier_class_hash", calldata: [candidate] },
    { contractAddress: num.toHex(guard), entrypoint: "assert_compatible", calldata: [num.toHex(address), candidate] },
  ];
}

/**
 * Simulates `calls` from `account` (an Account whose signer is a HybridSigner) and, unless
 * `dryRun`, sends them with the simulated resource bounds. Throws if the simulation reverts,
 * before anything is sent.
 *
 * The simulation must run with validation and a real signature. starknet.js simulates and
 * estimates with `skipValidate: true` by default, which signs nothing: bounds built that way
 * leave no gas for the hybrid validation, and a call that checks the transaction's own signature
 * (the guard, set_verifier_class_hash) sees an empty one and reverts.
 *
 * `tip` (fri per L2 gas), if given, is used for both the simulation and the send. Without it,
 * starknet.js estimates the recommended tip for each call; never pass 0n on Sepolia, which evicts
 * zero-tip transactions.
 *
 * Refuses before simulating unless the Account's chain (account.provider.getChainId()) is Sepolia,
 * and refuses a WalletAccount, whose wallet picks the chain. The check covers starknet.js Account,
 * whose execute signs for account.provider's chain; the transaction itself is also checked by
 * HybridSigner when the Account signs with it.
 */
export async function sendSimulated(account, calls, { dryRun = false, tip, what = "transaction", allowMainnet, mainnetAck } = {}) {
  assertNotWalletAccount(account, what);
  assertTestnetChain(await providerChainId(account?.provider, `${what} (account.provider)`), { allowMainnet, mainnetAck }, what);
  const withTip = tip === undefined ? {} : { tip };
  const { simulated_transactions: [sim] } = await account.simulateTransaction(
    [{ type: "INVOKE", payload: calls }], { skipValidate: false, ...withTip })
    .catch((e) => { throw new Error(`${what} would fail: ${e.message}`); });
  const trace = sim.transaction_trace;
  const reason = trace.execute_invocation?.revert_reason ?? trace.validate_invocation?.revert_reason;
  if (reason) throw new Error(`${what} would revert: ${reason}`);
  if (dryRun) return { calls, simulation: sim };
  const { transaction_hash } = await account.execute(calls, { resourceBounds: sim.resourceBounds, ...withTip });
  return { calls, simulation: sim, transaction_hash };
}

/** Builds the guarded switch (verifierSwitchCalls) and sends it with sendSimulated. */
export async function switchVerifier(account, verifierClass, { guard, allowed, dryRun = false, tip, allowMainnet, mainnetAck }) {
  const calls = await verifierSwitchCalls(account.provider, account.address, verifierClass, { guard, allowed, allowMainnet, mainnetAck });
  return sendSimulated(account, calls, { dryRun, tip, what: "guarded verifier switch", allowMainnet, mainnetAck });
}
