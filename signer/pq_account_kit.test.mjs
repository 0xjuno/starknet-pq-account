// node --test pq_account_kit.test.mjs (offline, fake RPC provider). inspectAccount reads a wallet
// setting only through a reader the class's ABI lists, and a failed read of a listed reader stops
// the inspection: it never stands for "one owner", "STARK owner", "no guardian" or "no limit".
// The older-version defaults still apply when the ABI does not list the reader.
import { test } from "node:test";
import assert from "node:assert/strict";
import { constants, shortString } from "starknet";
import { readFileSync } from "node:fs";
import { ALLOWED_CHAIN_IDS, HybridSigner, KNOWN_MIGRATABLE_CLASSES, KNOWN_VERIFIERS, assertTestnetChain, classifyClass, deriveAccountKeys,
  executeMigration, inspectAccount, migrationCalls, prepareKeys } from "./pq_account_kit.mjs";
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
test("network: the reserved mainnet option names are refused", async () => {
  const info = await OPENZEPPELIN_INFO(MAINNET);
  for (const optIn of [{ allowMainnet: true }, { mainnetAck: "I understand" }, { allowMainnet: true, mainnetAck: "I understand" }]) {
    assert.throws(() => migrationCalls(info, {}, { ...NOT_MIGRATED, ...optIn }), /refused on SN_MAIN.*allowMainnet and mainnetAck are reserved option names and are refused/);
  }
  assert.throws(() => assertTestnetChain(MAINNET, { allowMainnet: true, mainnetAck: "I understand" }), /reserved option names and are refused/);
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
const CALL = [{ contractAddress: ADDRESS, entrypoint: "transfer", calldata: [] }];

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
  const V2 = "0x7c7c9de03f30291427331176d5e64922c6f457c0ebf86ce09555f485091b154"; // release/testnet-v2.json
  assert.equal(migrationCalls(info, keysForTest(), { ...PINNED, migratableClass: V2, setupClass: "0x0" })[0].calldata[0], V2);
  for (const other of ["0x1", "0x4b067679dbb29516dd79fba49ba1f1b2bc3973b33c74881ff56098d19e27a78", "not a hash", undefined]) {
    assert.throws(() => migrationCalls(info, keysForTest(), { ...PINNED, migratableClass: other }), /is not in allowedMigratableClasses/);
  }
  // A wallet that reviewed another build passes its own list.
  const own = migrationCalls(info, keysForTest(), { ...PINNED, migratableClass: "0x1", allowedMigratableClasses: { "0x1": "reviewed build" } });
  assert.equal(own[0].calldata[0], "0x1");
});

function stubAccount(chainId, address = ADDRESS) {
  const sent = [];
  return { sent, address, provider: { getChainId: async () => chainId }, execute: async (calls, details) => { sent.push({ calls, details }); return { transaction_hash: "0xabc" }; } };
}
test("executeMigration: sends on Sepolia when the account, info.chainId and info.address agree", async () => {
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  const acc = stubAccount(SEPOLIA);
  const r = await executeMigration(acc, info, keysForTest(), PINNED, { tip: 7n });
  assert.equal(r.transaction_hash, "0xabc");
  assert.equal(acc.sent.length, 1);
  assert.deepEqual([acc.sent[0].calls.length, acc.sent[0].calls[0].calldata[0], acc.sent[0].details.tip], [2, MIGRATABLE, 7n]);
});
test("executeMigration: refuses a mainnet signing account even with info read on Sepolia, and sends nothing", async () => {
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  const acc = stubAccount(MAINNET);
  await assert.rejects(executeMigration(acc, info, keysForTest(), PINNED), /executeMigration \(signing account\): refused on SN_MAIN/);
  await assert.rejects(executeMigration(acc, info, keysForTest(), { ...PINNED, allowMainnet: true, mainnetAck: "I understand" }), /reserved option names and are refused/);
  assert.equal(acc.sent.length, 0);
});
test("executeMigration: refuses an info from another chain, without a chain id, or for another address", async () => {
  const acc = stubAccount(SEPOLIA);
  const info = await OPENZEPPELIN_INFO(SEPOLIA);
  await assert.rejects(executeMigration(acc, { ...info, chainId: MAINNET }, keysForTest(), PINNED), /info\.chainId 0x534e5f4d41494e is not the signing account's chain/);
  const { chainId, ...noChain } = info;
  await assert.rejects(executeMigration(acc, noChain, keysForTest(), PINNED), /is not the signing account's chain/);
  await assert.rejects(executeMigration(stubAccount(SEPOLIA, "0x999"), info, keysForTest(), PINNED), /info\.address 0x123 is not the signing account 0x999/);
  await assert.rejects(executeMigration({ address: ADDRESS, execute: async () => {} }, info, keysForTest(), PINNED), /no getChainId/);
  assert.equal(acc.sent.length, 0);
});
