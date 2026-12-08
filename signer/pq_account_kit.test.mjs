// node --test pq_account_kit.test.mjs (offline, fake RPC provider). inspectAccount reads a wallet
// setting only through a reader the class's ABI lists, and a failed read of a listed reader stops
// the inspection: it never stands for "one owner", "STARK owner", "no guardian" or "no limit".
// The older-version defaults still apply when the ABI does not list the reader.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shortString } from "starknet";
import { classifyClass, inspectAccount, migrationCalls } from "./pq_account_kit.mjs";

const ADDRESS = "0x123";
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
function provider(abiName, { values = {}, fail = [], storage = "0x0" } = {}) {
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
