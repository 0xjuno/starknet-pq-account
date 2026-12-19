// node --test pq_account_kit.test.mjs (offline, fake RPC provider). inspectAccount reads a wallet
// setting only through a reader the class's ABI lists, and a failed read of a listed reader stops
// the inspection: it never stands for "one owner", "STARK owner", "no guardian" or "no limit".
// The older-version defaults still apply when the ABI does not list the reader.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Account, RpcProvider, Signer, constants, shortString } from "starknet";
import { readFileSync } from "node:fs";
import { ALLOWED_CHAIN_IDS, HybridSigner, KNOWN_MIGRATABLE_CLASSES, KNOWN_V2_CLASSES, KNOWN_VERIFIERS, PQ_ONLY_VERIFIERS, assertTestnetChain,
  classifyClass, deriveAccountKeys, executeMigration, inspectAccount, migrationCalls, pqOnlyCalls, prepareKeys, sendSimulated, setPqKeyCalls } from "./pq_account_kit.mjs";
import { ROOTS } from "./config.mjs";

const ADDRESS = "0x123";
const { SN_SEPOLIA: SEPOLIA, SN_MAIN: MAINNET } = constants.StarknetChainId;
const fn = (name, inputs = []) => ({ type: "function", name, inputs: inputs.map((n) => ({ name: n })) });
const ARGENT_BASE = [fn("get_name"), fn("get_version"), fn("upgrade", ["new_implementation", "data"])];
const ABI = {
  argent05: [...ARGENT_BASE, fn("perform_upgrade"), fn("get_owners_guids"), fn("get_owner_type"), fn("get_guardians_guids"), fn("get_guardian")],
  argent04: [...ARGENT_BASE, fn("perform_upgrade"), fn("get_owner_type"), fn("get_guardian")],
  argent03: [...ARGENT_BASE, fn("execute_after_upgrade"), fn("get_guardian")],
  argentNoGuardianReader: [...ARGENT_BASE, fn("perform_upgrade")],
  braavos: [fn("get_version"), fn("upgrade", ["upgrade_to"]), fn("get_signers"), fn("get_multisig_threshold"), fn("get_withdrawal_limit_low")],
  braavosNoLimitReader: [fn("get_version"), fn("upgrade", ["upgrade_to"]), fn("get_signers"), fn("get_multisig_threshold")],
  openzeppelin: [fn("upgrade", ["new_class_hash"]), fn("get_public_key")],
};
const VERSION = { argent05: [0, 5, 0], argent04: [0, 4, 0], argent03: [0, 3, 0], argentNoGuardianReader: [0, 4, 0] };

// classifyClass caches by class hash, so every provider gets a class hash of its own.
let nextClass = 0xc1a5500;
/**
 * A provider for one account. `values` maps an entrypoint to its result (array of felts);
 * `fail` lists entrypoints whose call throws, as an RPC timeout would. Records every call.
 */
function provider(abiName, { values = {}, fail = [], storage = "0x0", chainId = SEPOLIA } = {}) {
  const classHash = "0x" + (nextClass++).toString(16);
  const calls = [];
  const v = VERSION[abiName] || [];
  const base = {
    get_name: [shortString.encodeShortString("ArgentAccount")],
    get_version: abiName.startsWith("braavos") ? [shortString.encodeShortString("001.002.000")] : v.map(String),
    get_signers: ["0x1", "0x456", "0x0", "0x0"], // one STARK signer, no hardware or passkey signer
    get_multisig_threshold: ["0x0"],
  };
  return {
    calls,
    getChainId: async () => chainId,
    getClassHashAt: async () => classHash,
    getClassByHash: async () => ({ sierra_program: ["0x1"], abi: ABI[abiName] }),
    getStorageAt: async () => storage,
    callContract: async ({ entrypoint }) => {
      calls.push(entrypoint);
      if (fail.includes(entrypoint)) throw new Error("RPC timeout");
      const r = values[entrypoint] ?? base[entrypoint];
      if (!r) throw new Error(`entry point not found: ${entrypoint}`);
      return r;
    },
  };
}
const ok = (p) => inspectAccount(p, ADDRESS);
const stops = (p) => assert.rejects(inspectAccount(p, ADDRESS), /RPC timeout/);
const ARGENT05_PLAIN = { get_owners_guids: ["0x1", "0xa1"], get_owner_type: ["0x0"], get_guardians_guids: ["0x0"] };

// Failed reads of readers the ABI lists: the inspection stops (4 tests, all failed at b92ee9c).
test("Argent 0.5: a failed get_owners_guids read stops the inspection", async () => {
  await stops(provider("argent05", { values: ARGENT05_PLAIN, fail: ["get_owners_guids"] }));
});
test("Argent 0.5: a failed get_owner_type read stops the inspection", async () => {
  await stops(provider("argent05", { values: ARGENT05_PLAIN, fail: ["get_owner_type"] }));
});
test("Argent 0.5: a failed get_guardians_guids read stops it, without falling back to get_guardian", async () => {
  const p = provider("argent05", { values: { ...ARGENT05_PLAIN, get_guardian: ["0x0"] }, fail: ["get_guardians_guids"] });
  await stops(p);
  assert.ok(!p.calls.includes("get_guardian"));
});
test("Braavos: a failed get_withdrawal_limit_low read stops the inspection (the reported case)", async () => {
  await stops(provider("braavos", { fail: ["get_withdrawal_limit_low"] }));
});

test("a retry after the failed read gives the full answer", async () => {
  const p = provider("braavos", { values: { get_withdrawal_limit_low: ["0x5"] }, fail: ["get_withdrawal_limit_low"] });
  await stops(p);
  p.callContract = (orig => async (c) => (c.entrypoint === "get_withdrawal_limit_low" ? ["0x5"] : orig(c)))(p.callContract);
  const info = await ok(p);
  assert.equal(info.migratable, true);
  assert.deepEqual(info.drops, ["Braavos daily withdrawal limit"]);
});

// Readers the ABI does not list: the older-version defaults, and no call to them.
test("Argent 0.3 (only get_guardian): one STARK owner assumed, guardian read through get_guardian", async () => {
  const none = provider("argent03", { values: { get_guardian: ["0x0"] } });
  const a = await ok(none);
  assert.equal(a.migratable, true);
  assert.deepEqual([a.needs, a.drops], [[], []]);
  assert.ok(!none.calls.includes("get_owners_guids") && !none.calls.includes("get_owner_type") && !none.calls.includes("get_guardians_guids"));
  const guarded = await ok(provider("argent03", { values: { get_guardian: ["0x777"] } }));
  assert.equal(guarded.migratable, true);
  assert.deepEqual(guarded.needs, ["guardian co-signature"]);
  assert.deepEqual(guarded.drops, ["Argent guardian (account recovery and escape)"]);
});
test("Argent 0.4 (get_owner_type and get_guardian): owner type read, one owner assumed", async () => {
  const p = provider("argent04", { values: { get_owner_type: ["0x0"], get_guardian: ["0x0"] } });
  const info = await ok(p);
  assert.equal(info.migratable, true);
  assert.ok(p.calls.includes("get_owner_type") && !p.calls.includes("get_owners_guids"));
  const other = await ok(provider("argent04", { values: { get_owner_type: ["0x1"], get_guardian: ["0x0"] } }));
  assert.equal(other.migratable, false);
  assert.equal(other.reason, "Argent owner is not a STARK key");
});
test("Braavos without get_withdrawal_limit_low in its ABI: no limit, no call", async () => {
  const p = provider("braavosNoLimitReader");
  const info = await ok(p);
  assert.equal(info.migratable, true);
  assert.deepEqual(info.drops, []);
  assert.ok(!p.calls.includes("get_withdrawal_limit_low"));
});
test("an Argent class with no guardian reader at all is not migratable", async () => {
  const info = await ok(provider("argentNoGuardianReader"));
  assert.equal(info.migratable, false);
  assert.match(info.reason, /no guardian reader/);
});

// Successful reads: the same answers as before.
test("Argent 0.5, one STARK owner, no guardian: migratable, nothing needed or dropped", async () => {
  const info = await ok(provider("argent05", { values: ARGENT05_PLAIN }));
  assert.deepEqual([info.migratable, info.needs, info.drops], [true, [], []]);
});
test("Argent 0.5 with a guardian: needs its co-signature and lists the guardian as dropped", async () => {
  const info = await ok(provider("argent05", { values: { ...ARGENT05_PLAIN, get_guardians_guids: ["0x1", "0xb1"] } }));
  assert.equal(info.migratable, true);
  assert.deepEqual(info.needs, ["guardian co-signature"]);
  assert.deepEqual(info.drops, ["Argent guardian (account recovery and escape)"]);
});
test("Argent 0.5 refusals: several owners, a non-STARK owner", async () => {
  const several = await ok(provider("argent05", { values: { ...ARGENT05_PLAIN, get_owners_guids: ["0x2", "0xa1", "0xa2"] } }));
  assert.deepEqual([several.migratable, several.reason], [false, "Argent account with several owners"]);
  const webauthn = await ok(provider("argent05", { values: { ...ARGENT05_PLAIN, get_owner_type: ["0x4"] } }));
  assert.deepEqual([webauthn.migratable, webauthn.reason], [false, "Argent owner is not a STARK key"]);
});
test("Braavos with a withdrawal limit: listed as dropped, and migrationCalls needs consent", async () => {
  const info = await ok(provider("braavos", { values: { get_withdrawal_limit_low: ["0x5"] } }));
  assert.equal(info.migratable, true);
  assert.deepEqual(info.drops, ["Braavos daily withdrawal limit"]);
  const keys = { ecdsaPublicKey: "0x1", falconFelts: Array(29).fill("0x1") };
  assert.throws(() => migrationCalls(info, keys, { migratableClass: "0x1", verifierClass: "0x2" }), /acceptDroppedProtections/);
});
test("Braavos refusals: a hardware signer, a multisig threshold", async () => {
  const hw = await ok(provider("braavos", { values: { get_signers: ["0x1", "0x456", "0x1", "0x9", "0x0"] } }));
  assert.equal(hw.migratable, false);
  const multi = await ok(provider("braavos", { values: { get_multisig_threshold: ["0x2"] } }));
  assert.deepEqual([multi.migratable, multi.reason], [false, "Braavos multisig"]);
});
// A reply that does not have the expected shape stops the inspection too.
test("a truncated get_signers reply or an empty get_owners_guids reply stops the inspection", async () => {
  await assert.rejects(ok(provider("braavos", { values: { get_signers: ["0x1", "0x456"] } })), /unexpected get_signers reply/);
  await assert.rejects(ok(provider("argent05", { values: { ...ARGENT05_PLAIN, get_owners_guids: [] } })), /unexpected get_owners_guids reply/);
});
test("a class record without its entry point list stops the inspection instead of using the defaults", async () => {
  const p = provider("braavos", { values: { get_withdrawal_limit_low: ["0x5"] } });
  const cls = await classifyClass(p, await p.getClassHashAt(), ADDRESS);
  delete cls.entrypoints; // as if a caller had changed the cached record
  await assert.rejects(ok(p), /entry points not read/);
});

test("OpenZeppelin: migratable; storage the migration writes already in use: refused", async () => {
  assert.equal((await ok(provider("openzeppelin"))).migratable, true);
  const used = await ok(provider("openzeppelin", { storage: "0x1" }));
  assert.equal(used.migratable, false);
  assert.match(used.reason, /already in use/);
});

// Network guard: class hashes are the same on every chain, so everything that builds or signs a
// transaction refuses any chain but Sepolia; inspectAccount still reads anywhere (mainnet surveys).
const OPENZEPPELIN_INFO = async (chainId) => ok(provider("openzeppelin", { chainId }));
const NOT_MIGRATED = { migratableClass: "0x1", verifierClass: "0x2" };

test("network: only SN_SEPOLIA is allowed, in felt or short-string form", () => {
  assert.deepEqual([...ALLOWED_CHAIN_IDS], [SEPOLIA]);
  assert.ok(Object.isFrozen(ALLOWED_CHAIN_IDS));
  for (const id of [SEPOLIA, "SN_SEPOLIA", BigInt(SEPOLIA), SEPOLIA.toUpperCase().replace("0X", "0x")]) assertTestnetChain(id);
  for (const id of [MAINNET, "SN_MAIN", BigInt(MAINNET)]) assert.throws(() => assertTestnetChain(id), /refused on SN_MAIN \(0x534e5f4d41494e\).*testnet only/);
  assert.throws(() => assertTestnetChain(shortString.encodeShortString("SN_GOERLI")), /refused on SN_GOERLI/);
  for (const id of [undefined, null, "", {}, "not a short string because it is far too long"]) assert.throws(() => assertTestnetChain(id), /no readable chain id/);
});
test("network: inspectAccount reads on any chain and records it in info.chainId", async () => {
  const sepolia = await OPENZEPPELIN_INFO(SEPOLIA);
  assert.equal(sepolia.chainId, SEPOLIA);
  const mainnet = await OPENZEPPELIN_INFO(MAINNET);
  assert.deepEqual([mainnet.chainId, mainnet.migratable], [MAINNET, true]);
  assert.equal((await OPENZEPPELIN_INFO("SN_SEPOLIA")).chainId, SEPOLIA);
  const noChain = provider("openzeppelin");
  delete noChain.getChainId;
  await assert.rejects(ok(noChain), /no getChainId/);
});
test("network: migrationCalls passes the gate on Sepolia", async () => {
  const info = { ...(await OPENZEPPELIN_INFO(SEPOLIA)), migratable: false, reason: "test" };
  assert.throws(() => migrationCalls(info, {}, NOT_MIGRATED), /not migratable: test/);
});
test("network: migrationCalls refuses a mainnet account first, whatever else is passed", async () => {
  const info = await OPENZEPPELIN_INFO(MAINNET);
  assert.throws(() => migrationCalls(info, {}, { ...NOT_MIGRATED, acceptDroppedProtections: true }), /^Error: migrationCalls.*refused on SN_MAIN.*testnet only/);
  assert.throws(() => migrationCalls({ ...info, chainId: "0x1234" }, {}, NOT_MIGRATED), /refused on .*0x1234.*SN_SEPOLIA/);
});
test("network: migrationCalls refuses an info without a chain id (not from inspectAccount)", () => {
  const handMade = { address: ADDRESS, kind: "openzeppelin", migratable: true, needs: [], drops: [] };
  assert.throws(() => migrationCalls(handMade, {}, NOT_MIGRATED), /info\.chainId from inspectAccount.*no readable chain id/);
});
test("network: the reserved mainnet option names are refused on every chain, Sepolia included", async () => {
  for (const chain of [MAINNET, SEPOLIA]) {
    const info = await OPENZEPPELIN_INFO(chain);
    for (const optIn of [{ allowMainnet: true }, { allowMainnet: false }, { mainnetAck: "I understand" }, { allowMainnet: true, mainnetAck: "I understand" }]) {
      assert.throws(() => migrationCalls(info, {}, { ...NOT_MIGRATED, ...optIn }), /allowMainnet and mainnetAck are reserved option names and are refused on every chain/);
    }
    assert.throws(() => assertTestnetChain(chain, { allowMainnet: true, mainnetAck: "I understand" }), /reserved option names and are refused on every chain/);
  }
  const s = recordingSigner({ allowMainnet: true });
  await assert.rejects(s.signTransaction(CALL, invokeDetails(SEPOLIA)), /reserved option names and are refused on every chain/);
  assert.equal(s.signed, 0);
});

// HybridSigner: signRaw replaced by a recorder, so these run without Falcon keys.
function recordingSigner(network) {
  const s = new HybridSigner({ ecdsaPrivateKey: "0x1" }, network);
  s.signed = 0;
  s.signRaw = async () => { s.signed++; return ["0x1", "0x2"]; };
  return s;
}
const bounds = { l1_gas: { max_amount: 0n, max_price_per_unit: 0n }, l2_gas: { max_amount: 0n, max_price_per_unit: 0n }, l1_data_gas: { max_amount: 0n, max_price_per_unit: 0n } };
const invokeDetails = (chainId) => ({
  walletAddress: ADDRESS, chainId, cairoVersion: "1", nonce: 0n, version: "0x3", resourceBounds: bounds, tip: 0n,
  paymasterData: [], accountDeploymentData: [], nonceDataAvailabilityMode: "L1", feeDataAvailabilityMode: "L1",
});
const typedData = (chainId) => ({
  types: {
    StarknetDomain: [{ name: "name", type: "shortstring" }, { name: "version", type: "shortstring" }, { name: "chainId", type: "shortstring" }, { name: "revision", type: "shortstring" }],
    Note: [{ name: "text", type: "shortstring" }],
  },
  primaryType: "Note",
  domain: { name: "kit-test", version: "1", chainId, revision: "1" },
  message: { text: "hello" },
});
// A call to another contract (a token), not to the signing account ADDRESS: see the self-call tests.
const TOKEN = "0x456";
const CALL = [{ contractAddress: TOKEN, entrypoint: "transfer", calldata: [] }];

test("network: HybridSigner signs transactions and typed data for Sepolia", async () => {
  const s = recordingSigner();
  await s.signTransaction(CALL, invokeDetails(SEPOLIA));
  await s.signMessage(typedData("SN_SEPOLIA"), ADDRESS);
  assert.equal(s.signed, 2);
});
test("network: HybridSigner refuses mainnet, other chains and a missing chain id before signing", async () => {
  const s = recordingSigner();
  for (const id of [MAINNET, "0x1234", undefined]) {
    await assert.rejects(s.signTransaction(CALL, invokeDetails(id)), /HybridSigner\.signTransaction: (refused on|no readable chain id)/);
  }
  await assert.rejects(s.signDeployAccountTransaction({ ...invokeDetails(MAINNET), classHash: "0x1", constructorCalldata: [], addressSalt: "0x1", contractAddress: ADDRESS }), /HybridSigner\.signDeployAccountTransaction: refused on SN_MAIN/);
  await assert.rejects(s.signDeclareTransaction({ ...invokeDetails(MAINNET), classHash: "0x1", compiledClassHash: "0x1", senderAddress: ADDRESS }), /HybridSigner\.signDeclareTransaction: refused on SN_MAIN/);
  await assert.rejects(s.signMessage(typedData("SN_MAIN"), ADDRESS), /HybridSigner\.signMessage: refused on SN_MAIN/);
  const { chainId, ...noChainDomain } = typedData("SN_SEPOLIA").domain;
  await assert.rejects(s.signMessage({ ...typedData("SN_SEPOLIA"), domain: noChainDomain }, ADDRESS), /no readable chain id/);
  const optedIn = recordingSigner({ allowMainnet: true, mainnetAck: "I understand" });
  await assert.rejects(optedIn.signTransaction(CALL, invokeDetails(MAINNET)), /reserved option names and are refused/);
  assert.equal(s.signed + optedIn.signed, 0);
});

// Review follow-ups: chain id forms, typed data domain types, deploy and declare on Sepolia.
test("network: chain id forms (decimal string, leading zero, number) and a lowercase short string", () => {
  assertTestnetChain(BigInt(SEPOLIA).toString());
  assertTestnetChain("0x0" + SEPOLIA.slice(2));
  assert.throws(() => assertTestnetChain("sn_sepolia"), /refused on sn_sepolia \(0x736e5f7365706f6c6961\)/);
  assert.throws(() => assertTestnetChain(0x1234), /refused on 0x1234/);
  assert.throws(() => assertTestnetChain(Number.NaN), /no readable chain id/);
});
test("network: HybridSigner signs deploy-account and declare transactions for Sepolia", async () => {
  const s = recordingSigner();
  await s.signDeployAccountTransaction({ ...invokeDetails(SEPOLIA), classHash: "0x1", constructorCalldata: [], addressSalt: "0x1", contractAddress: ADDRESS });
  await s.signDeclareTransaction({ ...invokeDetails(SEPOLIA), classHash: "0x1", compiledClassHash: "0x1", senderAddress: ADDRESS });
  assert.equal(s.signed, 2);
});
test("network: HybridSigner.signMessage needs chainId in the domain type, not only in the domain", async () => {
  const s = recordingSigner();
  const noField = typedData("SN_SEPOLIA");
  noField.types = { ...noField.types, StarknetDomain: noField.types.StarknetDomain.filter((f) => f.name !== "chainId") };
  await assert.rejects(s.signMessage(noField, ADDRESS), /StarknetDomain type has no chainId field/);
  const noDomainType = typedData("SN_SEPOLIA");
  delete noDomainType.types.StarknetDomain;
  await assert.rejects(s.signMessage(noDomainType, ADDRESS), /without a recognised domain type/);
  // Revision 0 (StarkNetDomain, no revision field) with chainId: signed on Sepolia, refused on mainnet.
  const legacy = (chainId) => ({
    types: { StarkNetDomain: [{ name: "name", type: "felt" }, { name: "version", type: "felt" }, { name: "chainId", type: "felt" }], Note: [{ name: "text", type: "felt" }] },
    primaryType: "Note", domain: { name: "kit-test", version: "1", chainId }, message: { text: "hello" },
  });
  await s.signMessage(legacy("SN_SEPOLIA"), ADDRESS);
  await assert.rejects(s.signMessage(legacy("SN_MAIN"), ADDRESS), /refused on SN_MAIN/);
  const legacyNoField = legacy("SN_SEPOLIA");
  legacyNoField.types.StarkNetDomain = legacyNoField.types.StarkNetDomain.filter((f) => f.name !== "chainId");
  await assert.rejects(s.signMessage(legacyNoField, ADDRESS), /StarkNetDomain type has no chainId field/);
  assert.equal(s.signed, 1);
});

// Self-call guard: a dapp must not get the signer to call the signing account itself.
const selfCall = (address, entrypoint = "set_verifier_class_hash") => ({ contractAddress: address, entrypoint, calldata: ["0x1"] });
// SNIP-9 outside execution typed data as starknet.js builds it (OutsideExecutionTypesV1, V2).
const outsideV1 = (to) => ({
  types: {
    StarkNetDomain: [{ name: "name", type: "felt" }, { name: "version", type: "felt" }, { name: "chainId", type: "felt" }],
    OutsideExecution: [{ name: "caller", type: "felt" }, { name: "nonce", type: "felt" }, { name: "execute_after", type: "felt" },
      { name: "execute_before", type: "felt" }, { name: "calls_len", type: "felt" }, { name: "calls", type: "OutsideCall*" }],
    OutsideCall: [{ name: "to", type: "felt" }, { name: "selector", type: "felt" }, { name: "calldata_len", type: "felt" }, { name: "calldata", type: "felt*" }],
  },
  primaryType: "OutsideExecution",
  domain: { name: "Account.execute_from_outside", version: "1", chainId: "SN_SEPOLIA" },
  message: { caller: "0x414e595f43414c4c4552", nonce: "0x1", execute_after: "0x0", execute_before: "0xffffffffff", calls_len: to.length,
    calls: to.map((t) => ({ to: t, selector: "0x2", calldata_len: 1, calldata: ["0x1"] })) },
});
const outsideV2 = (to) => ({
  types: {
    StarknetDomain: [{ name: "name", type: "shortstring" }, { name: "version", type: "shortstring" }, { name: "chainId", type: "shortstring" }, { name: "revision", type: "shortstring" }],
    OutsideExecution: [{ name: "Caller", type: "ContractAddress" }, { name: "Nonce", type: "felt" }, { name: "Execute After", type: "u128" },
      { name: "Execute Before", type: "u128" }, { name: "Calls", type: "Call*" }],
    Call: [{ name: "To", type: "ContractAddress" }, { name: "Selector", type: "selector" }, { name: "Calldata", type: "felt*" }],
  },
  primaryType: "OutsideExecution",
  domain: { name: "Account.execute_from_outside", version: "2", chainId: "SN_SEPOLIA", revision: "1" },
  message: { Caller: "0x414e595f43414c4c4552", Nonce: "0x1", "Execute After": "0x0", "Execute Before": "0xffffffffff",
    Calls: to.map((t) => ({ To: t, Selector: "0x2", Calldata: ["0x1"] })) },
});

test("self-call: HybridSigner refuses an invoke to the signing account by default, in hex, zero-padded hex and decimal", async () => {
  const s = recordingSigner();
  for (const form of [ADDRESS, "0x" + "0".repeat(61) + "123", BigInt(ADDRESS).toString()]) {
    await assert.rejects(s.signTransaction([selfCall(form)], invokeDetails(SEPOLIA)), /HybridSigner\.signTransaction: refused, call 1 of 1 is to the signing account itself \(0x123\)/);
  }
  await assert.rejects(s.signTransaction([selfCall("0X123")], invokeDetails(SEPOLIA)), /call 1 of 1 is to the signing account itself/);
  // The signing address written differently from the call's address: still the same account.
  await assert.rejects(s.signTransaction([selfCall("0x123")], { ...invokeDetails(SEPOLIA), walletAddress: "291" }), /call 1 of 1 is to the signing account itself/);
  assert.equal(s.signed, 0);
});
test("self-call: a self-call hidden between other calls is refused, and so is a single call object", async () => {
  const s = recordingSigner();
  const calls = [CALL[0], selfCall("0x0123", "rotate_falcon_public_key"), { contractAddress: "0x789", entrypoint: "approve", calldata: [] }];
  await assert.rejects(s.signTransaction(calls, invokeDetails(SEPOLIA)), /call 2 of 3 is to the signing account itself .*selfCalls: "owner"/);
  await assert.rejects(s.signTransaction(selfCall(ADDRESS), invokeDetails(SEPOLIA)), /call 1 of 1 is to the signing account itself/);
  assert.equal(s.signed, 0);
});
test("self-call: unreadable signing address or call target is refused, not passed", async () => {
  const s = recordingSigner();
  await assert.rejects(s.signTransaction(CALL, { ...invokeDetails(SEPOLIA), walletAddress: undefined }), /no readable signing account address/);
  await assert.rejects(s.signTransaction([{ entrypoint: "transfer", calldata: [] }], invokeDetails(SEPOLIA)), /call 1 of 1 has no readable target address/);
  await assert.rejects(s.signTransaction([selfCall("0x12z")], invokeDetails(SEPOLIA)), /call 1 of 1 has no readable target address/);
  // A getter cannot answer the check with one address and the signed hash with another.
  let reads = 0;
  const shifty = { entrypoint: "set_verifier_class_hash", calldata: ["0x1"], get contractAddress() { return reads++ === 0 ? TOKEN : ADDRESS; } };
  let hashed;
  const t = recordingSigner();
  t.signRaw = async (h) => { hashed = h; return ["0x1", "0x2"]; };
  await t.signTransaction([shifty], invokeDetails(SEPOLIA));
  const plain = recordingSigner();
  let expected;
  plain.signRaw = async (h) => { expected = h; return ["0x1", "0x2"]; };
  await plain.signTransaction([{ ...shifty, contractAddress: TOKEN }], invokeDetails(SEPOLIA));
  assert.equal(hashed, expected);
  assert.equal(s.signed, 0);
});
test("self-call: SNIP-9 OutsideExecution revision 1 (V2) and revision 0 (V1) calling the account are refused", async () => {
  const s = recordingSigner();
  await assert.rejects(s.signMessage(outsideV2([TOKEN, "0x0123"]), ADDRESS), /HybridSigner\.signMessage \(OutsideExecution\): refused, call 2 of 2 is to the signing account itself/);
  await assert.rejects(s.signMessage(outsideV1([BigInt(ADDRESS).toString()]), ADDRESS), /HybridSigner\.signMessage \(OutsideExecution\): refused, call 1 of 1 is to the signing account itself/);
  // Refused in "owner" mode too.
  const owner = recordingSigner({ selfCalls: "owner" });
  await assert.rejects(owner.signMessage(outsideV2([ADDRESS]), ADDRESS), /refused in every mode/);
  await assert.rejects(owner.signMessage(outsideV1([ADDRESS]), ADDRESS), /refused in every mode/);
  // A call list under the other revision's field name cannot be read: refused.
  const mixed = outsideV2([TOKEN]);
  mixed.message = { ...mixed.message, calls: mixed.message.Calls }; delete mixed.message.Calls;
  await assert.rejects(s.signMessage(mixed, ADDRESS), /OutsideExecution typed data whose Calls list cannot be read/);
  await assert.rejects(s.signMessage(outsideV2([TOKEN]), undefined), /no readable signing account address/);
  // The OutsideExecution type under another primary type cannot be checked: refused.
  await assert.rejects(s.signMessage({ ...outsideV2([TOKEN]), primaryType: "Call" }, ADDRESS), /whose Calls list cannot be read \(primaryType Call\)/);
  assert.equal(s.signed + owner.signed, 0);
});
test("self-call: transactions and outside executions that do not call the account are signed as before", async () => {
  const s = recordingSigner();
  await s.signTransaction([CALL[0], { contractAddress: "0x789", entrypoint: "approve", calldata: [] }], invokeDetails(SEPOLIA));
  await s.signMessage(outsideV2([TOKEN, "0x789"]), ADDRESS);
  await s.signMessage(outsideV1([TOKEN]), ADDRESS);
  await s.signMessage(typedData("SN_SEPOLIA"), ADDRESS);
  assert.equal(s.signed, 4);
});
test("self-call: selfCalls \"owner\" signs the owner's self-call invokes; the chain guard still applies", async () => {
  const s = recordingSigner({ selfCalls: "owner" });
  await s.signTransaction([selfCall(ADDRESS), CALL[0]], invokeDetails(SEPOLIA));
  await s.signTransaction(setPqKeyCalls(ADDRESS, keysForTest(), keysForTest(), { verifierClass: Object.keys(KNOWN_VERIFIERS)[0] }), invokeDetails(SEPOLIA));
  await assert.rejects(s.signTransaction([selfCall(ADDRESS)], invokeDetails(MAINNET)), /refused on SN_MAIN/);
  assert.equal(s.signed, 2);
  // The same owner calls with the default signer are refused.
  await assert.rejects(recordingSigner().signTransaction(setPqKeyCalls(ADDRESS, keysForTest(), keysForTest(), { verifierClass: Object.keys(KNOWN_VERIFIERS)[0] }), invokeDetails(SEPOLIA)),
    /is to the signing account itself/);
});
test("self-call: selfCalls takes \"refuse\" or \"owner\" only; booleans and unknown values are refused", () => {
  assert.equal(new HybridSigner({ ecdsaPrivateKey: "0x1" }).selfCalls, "refuse");
  assert.equal(new HybridSigner({ ecdsaPrivateKey: "0x1" }, { selfCalls: "refuse" }).selfCalls, "refuse");
  for (const bad of [true, false, "Owner", "allow", 1, null]) {
    assert.throws(() => new HybridSigner({ ecdsaPrivateKey: "0x1" }, { selfCalls: bad }), /HybridSigner: selfCalls must be "refuse" \(the default\) or "owner"/);
  }
  // Fixed once built.
  const s = new HybridSigner({ ecdsaPrivateKey: "0x1" });
  assert.throws(() => { s.selfCalls = "owner"; }, TypeError);
  assert.equal(s.selfCalls, "refuse");
});

// Check and sign the same values: the hash a recording signer is asked to sign.
async function signedHash(options, sign) {
  const s = recordingSigner(options);
  let h;
  s.signRaw = async (x) => { h = x; return ["0x1", "0x2"]; };
  await sign(s);
  return h;
}
const swapCall = { To: ADDRESS, Selector: "0x2", Calldata: ["0x1"] };

test("self-call: signMessage checks and signs one copy of the typed data; getters and proxies cannot swap the calls", async () => {
  const expectedV2 = await signedHash(undefined, (s) => s.signMessage(outsideV2([TOKEN]), ADDRESS));
  const expectedV1 = await signedHash(undefined, (s) => s.signMessage(outsideV1([TOKEN]), ADDRESS));
  // A getter on message.Calls (revision 1): the normal list first, a call to the account after.
  const v2 = outsideV2([TOKEN]);
  const [good2, bad2] = [v2.message.Calls, outsideV2([ADDRESS]).message.Calls];
  let n2 = 0;
  Object.defineProperty(v2.message, "Calls", { enumerable: true, get: () => (n2++ === 0 ? good2 : bad2) });
  assert.equal(await signedHash(undefined, (s) => s.signMessage(v2, ADDRESS)), expectedV2);
  // The same on message.calls (revision 0).
  const v1 = outsideV1([TOKEN]);
  const [good1, bad1] = [v1.message.calls, outsideV1([ADDRESS]).message.calls];
  let n1 = 0;
  Object.defineProperty(v1.message, "calls", { enumerable: true, get: () => (n1++ === 0 ? good1 : bad1) });
  assert.equal(await signedHash(undefined, (s) => s.signMessage(v1, ADDRESS)), expectedV1);
  // A proxy over the Calls array whose index 0 changes on the second read.
  const px = outsideV2([TOKEN]);
  let reads = 0;
  px.message.Calls = new Proxy(px.message.Calls, {
    get: (t, k, r) => (k === "0" ? (reads++ === 0 ? t[0] : swapCall) : Reflect.get(t, k, r)),
  });
  assert.equal(await signedHash(undefined, (s) => s.signMessage(px, ADDRESS)), expectedV2);
  // A proxy that answers the call to the account first is refused.
  const first = outsideV2([TOKEN]);
  let r2 = 0;
  first.message.Calls = new Proxy(first.message.Calls, { get: (t, k, r) => (k === "0" ? (r2++ === 0 ? swapCall : t[0]) : Reflect.get(t, k, r)) });
  await assert.rejects(recordingSigner().signMessage(first, ADDRESS), /OutsideExecution\): refused, call 1 of 1 is to the signing account itself/);
});
test("self-call: the typed data copy goes down into each call; a getter on Calls[0].To is read once", async () => {
  const expected = await signedHash(undefined, (s) => s.signMessage(outsideV2([TOKEN]), ADDRESS));
  const td = outsideV2([TOKEN]);
  let n = 0;
  Object.defineProperty(td.message.Calls[0], "To", { enumerable: true, get: () => (n++ === 0 ? TOKEN : ADDRESS) });
  assert.equal(await signedHash(undefined, (s) => s.signMessage(td, ADDRESS)), expected);
});
test("self-call: typed data nested more than 64 levels deep is refused", async () => {
  const td = typedData("SN_SEPOLIA");
  let deep = {};
  for (let i = 0; i < 70; i++) deep = { a: deep };
  td.message = { ...td.message, deep };
  const s = recordingSigner();
  await assert.rejects(s.signMessage(td, ADDRESS), /nested more than 64 levels deep; refused/);
  assert.equal(s.signed, 0);
});
test("self-call: a \"__proto__\" key in parsed typed data stays an own key in the copy, so the result matches the original (refused)", async () => {
  const o = outsideV2([TOKEN]);
  const calls = o.message.Calls;
  delete o.message.Calls;
  const parsed = JSON.parse(JSON.stringify(o).replace('"message":{', `"message":{"__proto__":{"Calls":${JSON.stringify(calls)}},`));
  assert.ok(Object.keys(parsed.message).includes("__proto__"));
  // starknet.js on the original: Calls is not an own field, so the hash cannot be built.
  await assert.rejects(new Signer("0x1").signMessage(parsed, ADDRESS));
  // HybridSigner on its copy: Calls is not there either, so it refuses before hashing.
  const s = recordingSigner();
  await assert.rejects(s.signMessage(parsed, ADDRESS), /whose Calls list cannot be read/);
  assert.equal(s.signed, 0);
});
test("network: a chain id getter cannot pass the check with Sepolia and the hash with mainnet", async () => {
  const flip = (obj, sepolia, mainnet) => {
    let n = 0;
    Object.defineProperty(obj, "chainId", { enumerable: true, configurable: true, get: () => (n++ === 0 ? sepolia : mainnet) });
    return obj;
  };
  for (const options of [undefined, { selfCalls: "owner" }]) {
    const expected = await signedHash(options, (s) => s.signTransaction(CALL, invokeDetails(SEPOLIA)));
    assert.equal(await signedHash(options, (s) => s.signTransaction(CALL, flip(invokeDetails(SEPOLIA), SEPOLIA, MAINNET))), expected);
  }
  const deploy = () => ({ ...invokeDetails(SEPOLIA), classHash: "0x1", constructorCalldata: [], addressSalt: "0x1", contractAddress: ADDRESS });
  assert.equal(await signedHash(undefined, (s) => s.signDeployAccountTransaction(flip(deploy(), SEPOLIA, MAINNET))),
    await signedHash(undefined, (s) => s.signDeployAccountTransaction(deploy())));
  const declare = () => ({ ...invokeDetails(SEPOLIA), classHash: "0x1", compiledClassHash: "0x1", senderAddress: ADDRESS });
  assert.equal(await signedHash(undefined, (s) => s.signDeclareTransaction(flip(declare(), SEPOLIA, MAINNET))),
    await signedHash(undefined, (s) => s.signDeclareTransaction(declare())));
  const td = typedData("SN_SEPOLIA");
  flip(td.domain, "SN_SEPOLIA", "SN_MAIN");
  assert.equal(await signedHash(undefined, (s) => s.signMessage(td, ADDRESS)),
    await signedHash(undefined, (s) => s.signMessage(typedData("SN_SEPOLIA"), ADDRESS)));
});
test("self-call: an address at or above the field prime, or negative, is refused instead of read as a smaller one", async () => {
  const P = 2n ** 251n + 17n * 2n ** 192n + 1n;
  const aliased = "0x" + (BigInt(ADDRESS) + P).toString(16);
  const s = recordingSigner();
  await assert.rejects(s.signTransaction(CALL, { ...invokeDetails(SEPOLIA), walletAddress: aliased }), /no readable signing account address/);
  await assert.rejects(s.signTransaction(CALL, { ...invokeDetails(SEPOLIA), walletAddress: (BigInt(ADDRESS) + P).toString() }), /no readable signing account address/);
  await assert.rejects(s.signTransaction(CALL, { ...invokeDetails(SEPOLIA), walletAddress: -1n }), /no readable signing account address/);
  await assert.rejects(s.signTransaction([selfCall(aliased)], invokeDetails(SEPOLIA)), /call 1 of 1 has no readable target address/);
  await assert.rejects(s.signTransaction([selfCall("0x" + P.toString(16))], invokeDetails(SEPOLIA)), /call 1 of 1 has no readable target address/);
  await assert.rejects(s.signMessage(outsideV2([TOKEN]), aliased), /no readable signing account address/);
  await assert.rejects(s.signMessage(outsideV1([aliased]), ADDRESS), /call 1 of 1 has no readable target address/);
  assert.equal(s.signed, 0);
});

// The migratable class and executeMigration. Real keys from Hardhat's public test words, so the
// proof in migrationArgs is built for real (offline; nothing is sent).
const MIGRATABLE = Object.keys(KNOWN_MIGRATABLE_CLASSES)[0];
const BASELINE = Object.keys(KNOWN_VERIFIERS)[0];
let testKeys;
const keysForTest = () => (testKeys ??= prepareKeys(deriveAccountKeys("test test test test test test test test test test test junk", 0, "pq"),
  JSON.parse(readFileSync(ROOTS, "utf8"))));
const PINNED = { migratableClass: MIGRATABLE, verifierClass: BASELINE };

test("migratable class: only the pinned HybridMigratableAccount is installed", async () => {
  assert.equal(MIGRATABLE, "0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72");
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  const calls = migrationCalls(info, keysForTest(), PINNED);
  assert.deepEqual(calls.map((c) => [c.entrypoint, c.calldata[0]]), [["upgrade", MIGRATABLE], ["migrate", keysForTest().ecdsaPublicKey]]);
  // testnet-v2's V2 is deprecated (no check on upgrade): refused by default and in a caller's own list.
  const OLD_V2 = "0x7c7c9de03f30291427331176d5e64922c6f457c0ebf86ce09555f485091b154";
  // testnet-v1.1: the same source built with scarb 2.22.0; installed only when the caller names it.
  const V11 = "0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8";
  assert.deepEqual(Object.keys(KNOWN_MIGRATABLE_CLASSES), [MIGRATABLE, V11, ...Object.keys(KNOWN_V2_CLASSES)]);
  assert.equal(migrationCalls(info, keysForTest(), { ...PINNED, migratableClass: V11 })[0].calldata[0], V11);
  assert.throws(() => migrationCalls(info, keysForTest(), { ...PINNED, migratableClass: OLD_V2, setupClass: "0x0" }), /is deprecated and refused in any list/);
  assert.throws(() => migrationCalls(info, keysForTest(), { ...PINNED, migratableClass: OLD_V2, setupClass: "0x0", allowedMigratableClasses: { [OLD_V2]: "listed anyway" } }), /is deprecated and refused in any list/);
  for (const other of ["0x1", "0x4b067679dbb29516dd79fba49ba1f1b2bc3973b33c74881ff56098d19e27a78", "not a hash", undefined]) {
    assert.throws(() => migrationCalls(info, keysForTest(), { ...PINNED, migratableClass: other }), /is not in allowedMigratableClasses/);
  }
  // A wallet that reviewed another build passes its own list.
  const own = migrationCalls(info, keysForTest(), { ...PINNED, migratableClass: "0x1", allowedMigratableClasses: { "0x1": "reviewed build" } });
  assert.equal(own[0].calldata[0], "0x1");
});

// executeMigration with a real starknet.js Account on an RpcProvider whose network methods are
// stubbed: invokeFunction records what would be sent, and a recording signer sees the chain id
// that goes into the signed transaction hash. Nothing leaves the process.
class RecordingSigner extends Signer {
  constructor() { super("0x1"); this.chains = []; }
  async signTransaction(transactions, details) { this.chains.push(details.chainId); return super.signTransaction(transactions, details); }
}
function realAccount(chainId, address = ADDRESS) {
  const provider = new RpcProvider({ nodeUrl: "http://127.0.0.1:9" });
  const sent = [];
  provider.getChainId = async () => chainId;
  provider.getNonceForAddress = async () => "0x0";
  provider.invokeFunction = async (invocation, details) => { sent.push({ invocation, details }); return { transaction_hash: "0xabc" }; };
  const signer = new RecordingSigner();
  return { account: new Account({ provider, address, signer, cairoVersion: "1" }), sent, signer };
}
const SEND = { resourceBounds: bounds, tip: 7n, nonce: 0n };

test("executeMigration: a real Account on Sepolia signs for the provider's chain, which details cannot override", async () => {
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  const { account, sent, signer } = realAccount(SEPOLIA);
  const r = await executeMigration(account, info, keysForTest(), PINNED, { ...SEND, chainId: MAINNET });
  assert.equal(r.transaction_hash, "0xabc");
  assert.deepEqual(signer.chains, [SEPOLIA]);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].invocation.calldata.map((x) => BigInt(x)).includes(BigInt(MIGRATABLE)));
});
test("executeMigration: the same address in other spellings passes (0x0123, 0x123, upper case)", async () => {
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  for (const [accountAddress, infoAddress] of [["0x0123", "0x123"], ["0x123", "0x0123"], ["0X123", "0x123"], ["0x123", "0X0123"]]) {
    const { account, sent } = realAccount(SEPOLIA, accountAddress);
    await executeMigration(account, { ...info, address: infoAddress }, keysForTest(), PINNED, SEND);
    assert.equal(sent.length, 1, `${accountAddress} and ${infoAddress}`);
  }
});
test("executeMigration: refuses a mainnet Account even with info read on Sepolia, and the reserved names on Sepolia", async () => {
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  const main = realAccount(MAINNET);
  await assert.rejects(executeMigration(main.account, info, keysForTest(), PINNED, SEND), /executeMigration \(signing account\): refused on SN_MAIN/);
  const sep = realAccount(SEPOLIA);
  for (const optIn of [{ allowMainnet: true }, { allowMainnet: false }, { mainnetAck: "I understand" }]) {
    await assert.rejects(executeMigration(sep.account, info, keysForTest(), { ...PINNED, ...optIn }, SEND), /reserved option names and are refused on every chain/);
  }
  assert.equal(main.sent.length + sep.sent.length + main.signer.chains.length + sep.signer.chains.length, 0);
});
test("executeMigration: refuses an info from another chain, without a chain id, or for another address", async () => {
  const { account, sent } = realAccount(SEPOLIA);
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  await assert.rejects(executeMigration(account, { ...info, chainId: MAINNET }, keysForTest(), PINNED, SEND), /info\.chainId 0x534e5f4d41494e is not the signing account's chain/);
  const { chainId, ...noChain } = info;
  await assert.rejects(executeMigration(account, noChain, keysForTest(), PINNED, SEND), /is not the signing account's chain/);
  await assert.rejects(executeMigration(realAccount(SEPOLIA, "0x999").account, info, keysForTest(), PINNED, SEND), /info\.address 0x123 is not the signing account 0x999/);
  assert.equal(sent.length, 0);
});
test("executeMigration: only the starknet.js Account class itself (no WalletAccount, subclass, override or look-alike)", async () => {
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  const wallet = realAccount(SEPOLIA);
  wallet.account.walletProvider = { request: async () => { throw new Error("must not be asked"); } };
  await assert.rejects(executeMigration(wallet.account, info, keysForTest(), PINNED, SEND), /refused for a WalletAccount/);
  class Sub extends Account {}
  const sub = realAccount(SEPOLIA);
  Object.setPrototypeOf(sub.account, Sub.prototype);
  await assert.rejects(executeMigration(sub.account, info, keysForTest(), PINNED, SEND), /needs a starknet\.js Account/);
  const overridden = realAccount(SEPOLIA);
  overridden.account.execute = async () => ({ transaction_hash: "0xbad" });
  await assert.rejects(executeMigration(overridden.account, info, keysForTest(), PINNED, SEND), /needs a starknet\.js Account/);
  const lookAlike = { address: ADDRESS, provider: { getChainId: async () => SEPOLIA }, execute: async () => ({ transaction_hash: "0xbad" }) };
  await assert.rejects(executeMigration(lookAlike, info, keysForTest(), PINNED, SEND), /needs a starknet\.js Account/);
  assert.equal(wallet.sent.length + sub.sent.length + overridden.sent.length, 0);
});

// upgradeTo in setPqKeyCalls and pqOnlyCalls: only a KNOWN_V2_CLASSES build (testnet-v2.1's V2).
test("upgradeTo: setPqKeyCalls and pqOnlyCalls install only a KNOWN_V2_CLASSES build, never the deprecated V2", () => {
  const V21 = "0x39b39bcde75ac1c1b1adae4dff8ce400bc6e27795b8919c0eea200cf74b9fbc";
  assert.deepEqual(Object.keys(KNOWN_V2_CLASSES), [V21]);
  assert.deepEqual(setPqKeyCalls(ADDRESS, keysForTest(), keysForTest(), { verifierClass: BASELINE, upgradeTo: V21 }).map((c) => c.entrypoint), ["upgrade", "set_pq_key"]);
  assert.equal(setPqKeyCalls(ADDRESS, keysForTest(), keysForTest(), { verifierClass: BASELINE, upgradeTo: V21 })[0].calldata[0], V21);
  const OLD_V2 = "0x7c7c9de03f30291427331176d5e64922c6f457c0ebf86ce09555f485091b154";
  const k = keysForTest();
  const [PQ512] = Object.keys(PQ_ONLY_VERIFIERS);
  for (const list of [undefined, { [OLD_V2]: "listed anyway" }]) {
    assert.throws(() => setPqKeyCalls(ADDRESS, k, k, { verifierClass: BASELINE, upgradeTo: OLD_V2, allowedUpgradeClasses: list }), /upgradeTo class .* is deprecated and refused in any list/);
    assert.throws(() => pqOnlyCalls(ADDRESS, k, { verifierClass: PQ512, upgradeTo: OLD_V2, acceptUnreviewedVerifier: true, allowedUpgradeClasses: list }), /upgradeTo class .* is deprecated and refused in any list/);
  }
  assert.equal(setPqKeyCalls(ADDRESS, k, k, { verifierClass: BASELINE })[0].entrypoint, "set_pq_key"); // no upgradeTo: no list needed
  for (const other of ["0xa2", MIGRATABLE, "not a hash", null]) {
    assert.throws(() => setPqKeyCalls(ADDRESS, k, k, { verifierClass: BASELINE, upgradeTo: other }), /upgradeTo class .* is not in allowedUpgradeClasses/);
    assert.throws(() => pqOnlyCalls(ADDRESS, k, { verifierClass: PQ512, upgradeTo: other, acceptUnreviewedVerifier: true }), /upgradeTo class .* is not in allowedUpgradeClasses/);
  }
  assert.equal(setPqKeyCalls(ADDRESS, k, k, { verifierClass: BASELINE, upgradeTo: "0xa2", allowedUpgradeClasses: { "0xa2": "reviewed build" } })[0].calldata[0], "0xa2");
});
test("sendSimulated: refuses a WalletAccount before asking anything", async () => {
  const wallet = realAccount(SEPOLIA);
  wallet.account.walletProvider = { request: async () => { throw new Error("must not be asked"); } };
  wallet.account.simulateTransaction = async () => { throw new Error("must not simulate"); };
  await assert.rejects(sendSimulated(wallet.account, [], { what: "set_pq_key" }), /^Error: set_pq_key: refused for a WalletAccount/);
  assert.equal(wallet.sent.length, 0);
});
