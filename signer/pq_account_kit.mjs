// starknet-pq-account kit: what a wallet needs to move an existing account to the hybrid
// ECDSA + Falcon-512 account in place. EXPERIMENTAL, UNAUDITED, TESTNET ONLY.
//
//   const info = await inspectAccount(provider, address);          // which wallet, can it move?
//   const keys = prepareKeys(deriveAccountKeys(words, 0, "argentx"), roots);
//   const calls = migrationCalls(info, keys, { migratableClass, verifierClass });
//   // migratableClass and verifierClass: the pinned hashes in release/testnet-v1.json
//   // (verifiers.mjs: MIGRATABLE_CLASS, verifierClass("shake-baseline") or verifierClass("shake-pf-small-v1"))
//   await new Account({ provider, address, signer: keys.ecdsaPrivateKey }).execute(calls);
//   // from now on: new Account({ provider, address, signer: new HybridSigner(keys) })
//   // later, to change verifier (same scheme only):
//   await switchVerifier(hybridAccount, newVerifier, { guard, allowed });   // simulates, then sends
//   // on HybridMigratableAccountV2, to change the PQ key or its scheme:
//   await sendSimulated(hybridAccount, setPqKeyCalls(address, keys, newKeys, { verifierClass }));
import { Signer, ec, hash, num, shortString } from "starknet";
import { deriveAccountKeys } from "./pq_keys.mjs";
import { makeNtt, publicKeyFelts, signatureFelts, signTxHash } from "./falcon_adapter.mjs";
import * as mldsa from "./mldsa_adapter.mjs";

export { deriveAccountKeys };
export const REGISTER_DOMAIN = "starknet-pq-register-v1";
export const ROTATE_DOMAIN = "starknet-pq-rotate-v1";

/**
 * Verifier classes built from this repository (contracts/src/hybrid.cairo, hybrid_pf.cairo) and
 * declared on Sepolia: the same set release/testnet-v1.json pins under `verifiers`
 * (verifiers_check.mjs keeps the two equal). The verifier runs in the account's own storage and
 * decides which signatures pass, so a wallet should only ever install classes it has reviewed.
 * migrationCalls and verifierSwitchCall refuse anything not in `allowedVerifiers` (this list
 * unless the caller passes its own).
 */
export const KNOWN_VERIFIERS = {
  "0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92": "HybridShakeAccount (SHAKE-256 hash-to-point; shake-baseline)",
  "0x7f10b6f2f70e72ef87e97844b5f6f13d384c92afcfed2a1233a03524d359d6f": "HybridPoseidonAccount (Poseidon hash-to-point, needs a matching signer; poseidon)",
  "0x333aa6a603a1edcf37867d774d65220528e684ed496f5d8a73ce24fcafb0fb1": "HybridShakeVerifierPfSmall (SHAKE-256, Provably Fast small patch; shake-pf-small-v1)",
};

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
 */
export class HybridSigner extends Signer {
  constructor(keys, { pqOnly = false } = {}) { super(keys.ecdsaPrivateKey); this.keys = keys; this.pqOnly = pqOnly; }
  async signRaw(msgHash) { return this.pqOnly ? falconSignature(msgHash, this.keys) : hybridSignature(msgHash, this.keys); }
}

/**
 * Serialized MigrationData / migrate() arguments, with the proof. With `setupClass` the layout is
 * HybridMigratableAccountV2's, which takes one ("0x0" for a scheme without setup).
 */
export function migrationArgs(keys, verifierClass, setupClass) {
  const proof = hybridSignature(registrationHash(keys.ecdsaPublicKey, keys.falconFelts), keys);
  const setup = setupClass === undefined ? [] : [num.toHex(setupClass)];
  return [keys.ecdsaPublicKey, num.toHex(keys.falconFelts.length), ...keys.falconFelts, verifierClass, ...setup, num.toHex(proof.length), ...proof];
}

/**
 * The calls to sign with the account's CURRENT key. Throws if inspectAccount said no, or if the
 * migration would remove protections the user set up (info.drops) and the caller has not passed
 * acceptDroppedProtections: true after showing them to the user.
 */
export function migrationCalls(info, keys, { migratableClass, verifierClass, setupClass, acceptDroppedProtections = false, allowedVerifiers = KNOWN_VERIFIERS }) {
  if (!info.migratable) throw new Error(`not migratable: ${info.reason}`);
  if (info.drops?.length && !acceptDroppedProtections) {
    throw new Error(`migration removes: ${info.drops.join("; ")}. Show this to the user and pass acceptDroppedProtections: true to continue.`);
  }
  // The key-possession proof is checked by this same class, so it means nothing if the class is not trusted.
  assertAllowedVerifier(verifierClass, allowedVerifiers);
  // Only when migrating to HybridMigratableAccountV2. The setup class runs in the account's storage too.
  if (setupClass !== undefined && BigInt(setupClass) !== 0n) assertAllowedVerifier(setupClass, allowedVerifiers, "setup");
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
 * Calls that move a migrated account from `current` keys to `next` keys (both prepareKeys
 * output). Sign the transaction with the CURRENT keys (HybridSigner). Each proof is signed by the
 * key pair the account holds after that call, so keys the user cannot sign with revert the
 * rotation instead of locking the account.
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
 * CURRENT keys and send it with sendSimulated. The proof is signed by the current ECDSA key and
 * the NEW PQ key and checked on chain by the NEW verifier, so a key, verifier or setup that does
 * not work reverts instead of locking the account.
 *
 * `setupClass`: for schemes that store work derived from the key; it and the verifier run in the
 * account's storage, so both must be in `allowedVerifiers`. `upgradeTo`: the V2 class hash, for
 * an account still on an earlier migratable class; the upgrade goes first in the same transaction.
 * (V2 has no rotate_falcon_public_key: this replaces the Falcon half of rotationCalls.)
 */
export function setPqKeyCalls(address, current, next, { verifierClass, setupClass = "0x0", upgradeTo, allowedVerifiers = KNOWN_VERIFIERS }) {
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
 * HybridSigner. Refuses unless acceptUnreviewedVerifier: true, because no PQ-only verifier has been
 * reviewed (PF-08). `upgradeTo`: the V2 class hash, for an account on the earlier class.
 */
export function pqOnlyCalls(address, keys, { verifierClass, upgradeTo, acceptUnreviewedVerifier = false, allowedVerifiers = PQ_ONLY_VERIFIERS }) {
  if (!acceptUnreviewedVerifier) {
    throw new Error("PQ-only drops the ECDSA check that backs up an unreviewed Falcon verifier. Show this to the user and pass acceptUnreviewedVerifier: true to continue.");
  }
  assertAllowedVerifier(verifierClass, allowedVerifiers);
  const proof = falconSignature(rotationHash(keys.ecdsaPublicKey, keys.falconFelts), keys);
  const call = { contractAddress: address, entrypoint: "set_pq_key",
    calldata: [num.toHex(keys.falconFelts.length), ...keys.falconFelts, num.toHex(verifierClass), "0x0", num.toHex(proof.length), ...proof] };
  return upgradeTo ? [{ contractAddress: address, entrypoint: "upgrade", calldata: [num.toHex(upgradeTo)] }, call] : [call];
}

/**
 * Moves a PQ-only account back to hybrid with a NEW ECDSA key (`next.ecdsa*`; `next` may also
 * carry a new Falcon key). Sign with HybridSigner(current, { pqOnly: true }). The first proof is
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
 */
export async function inspectAccount(provider, address) {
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
  const info = { address, classHash, kind: c.kind, version: c.version, migratable: false, needs: [], drops: [], reason: "" };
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
 * Read-only checks first, and throws on any problem: the account is a registered migratable
 * hybrid account with `set_verifier_class_hash`; the candidate is in `allowed` (reviewed, pinned
 * hashes chosen by the wallet), declared, exposes `is_valid_signature(hash, signature)` and is
 * not already installed; the guard is deployed and exposes `assert_compatible`. Send them with
 * switchVerifier, which simulates them first with the hybrid signature.
 */
export async function verifierSwitchCalls(provider, address, verifierClass, { guard, allowed }) {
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
 */
export async function sendSimulated(account, calls, { dryRun = false, tip, what = "transaction" } = {}) {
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
export async function switchVerifier(account, verifierClass, { guard, allowed, dryRun = false, tip }) {
  const calls = await verifierSwitchCalls(account.provider, account.address, verifierClass, { guard, allowed });
  return sendSimulated(account, calls, { dryRun, tip, what: "guarded verifier switch" });
}
