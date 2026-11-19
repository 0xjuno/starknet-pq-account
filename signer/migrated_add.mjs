// Adds a visitor's account to docs/migrated.json, the list on the challenge page. SEPOLIA ONLY,
// read-only on chain. Checks that the account is migrated (is_falcon_registered) and that the
// given transaction is that account's own migration, then records address, transaction and time.
//
//   node signer/migrated_add.mjs <address> <migration tx hash> [name or X handle]
//   node signer/migrated_add.mjs --check     # re-checks every listed account, changes nothing
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { RpcProvider, num } from "starknet";
import { RPC } from "./config.mjs";
import { MIGRATABLE_CLASS } from "./verifiers.mjs";

const LIST = resolve(import.meta.dirname, "..", "docs", "migrated.json");
const provider = new RpcProvider({ nodeUrl: RPC });
const rows = JSON.parse(readFileSync(LIST, "utf8"));
const same = (a, b) => BigInt(a) === BigInt(b);
const clean = (s) => (s || "").replace(/[^\w @.\-]/g, "").trim().slice(0, 40);

async function registered(address) {
  const r = await provider.callContract({ contractAddress: address, entrypoint: "is_falcon_registered", calldata: [] }, "latest");
  return BigInt(r[0]) === 1n;
}

if (process.argv[2] === "--check") {
  let bad = 0;
  for (const row of rows) {
    const ok = await registered(row.address).catch(() => false);
    if (!ok) bad++;
    console.log(ok ? "migrated    " : "NOT MIGRATED", row.address, row.name || "");
  }
  process.exit(bad ? 1 : 0);
}

const [address, txHash, ...nameParts] = process.argv.slice(2);
if (!address || !txHash) { console.error("usage: node signer/migrated_add.mjs <address> <migration tx hash> [name]"); process.exit(2); }
if (rows.some((r) => same(r.address, address))) { console.log("already listed:", address); process.exit(0); }
if (!(await registered(address))) throw new Error("the account has no registered Falcon key on Sepolia");
if (!same(await provider.getClassHashAt(address, "latest"), MIGRATABLE_CLASS)) throw new Error("the account does not run the pinned migratable class");
const tx = await provider.getTransactionByHash(txHash);
if (!same(tx.sender_address, address)) throw new Error("that transaction was not sent by this account");
if (!(tx.calldata || []).some((x) => same(x, MIGRATABLE_CLASS))) throw new Error("that transaction does not upgrade to the migratable class");
const rc = await provider.getTransactionReceipt(txHash);
if (rc.execution_status !== "SUCCEEDED") throw new Error(`that transaction did not succeed: ${rc.execution_status}`);
const block = await provider.getBlockWithTxHashes(rc.block_number);
const row = {
  name: clean(nameParts.join(" ")) || undefined,
  address: num.toHex(address),
  migrationTx: num.toHex(txHash),
  migratedAt: new Date(Number(block.timestamp) * 1000).toISOString().replace(".000Z", "Z"),
  block: rc.block_number,
};
rows.push(row);
rows.sort((a, b) => a.block - b.block);
writeFileSync(LIST, JSON.stringify(rows, null, 2) + "\n");
console.log("added:", JSON.stringify(row));
