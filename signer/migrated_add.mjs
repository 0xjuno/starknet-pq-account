// Adds a visitor's account to docs/migrated.json, the list on the challenge page. SEPOLIA ONLY,
// read-only on chain. Checks that the account runs the pinned migratable class with a registered
// Falcon key, finds or checks its migration transaction, and records address, transaction, time
// and n (order of migration by block, the cohort number used for any later recognition).
//
//   node signer/migrated_add.mjs --issue <number>                    # reads the prefilled issue with gh
//   node signer/migrated_add.mjs <address> [migration tx] [name]     # tx is found on chain if omitted
//   node signer/migrated_add.mjs --check                             # re-checks every listed account
//
// The issue mode reads the issue with `gh issue view`, so nothing from the issue body passes
// through a shell.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { RpcProvider, num } from "starknet";
import { RPC } from "./config.mjs";
import { MIGRATABLE_CLASS } from "./verifiers.mjs";

const LIST = resolve(import.meta.dirname, "..", "docs", "migrated.json");
const REPO = "0xjuno/starknet-pq-account";
const provider = new RpcProvider({ nodeUrl: RPC });
const rows = JSON.parse(readFileSync(LIST, "utf8"));
const same = (a, b) => BigInt(a) === BigInt(b);
const clean = (s) => (s || "").replace(/[^\p{L}\p{N} @._\-]/gu, "").trim().slice(0, 40);

async function registered(address) {
  const r = await provider.callContract({ contractAddress: address, entrypoint: "is_falcon_registered", calldata: [] }, "latest");
  return BigInt(r[0]) === 1n;
}
async function classAtBlock(address, block) {
  try { return BigInt(await provider.getClassHashAt(address, block)); } catch { return null; }
}
// First block where the account runs the migratable class, then its own transaction in that block.
async function findMigration(address) {
  let hi = (await provider.getBlockLatestAccepted()).block_number, lo = 0;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await classAtBlock(address, mid)) === BigInt(MIGRATABLE_CLASS)) hi = mid; else lo = mid + 1;
  }
  const block = await provider.getBlockWithTxs(lo);
  const tx = block.transactions.find((t) => t.sender_address && same(t.sender_address, address) && (t.calldata || []).some((x) => same(x, MIGRATABLE_CLASS)));
  if (!tx) throw new Error(`no migration transaction from ${address} found in block ${lo}`);
  return tx.transaction_hash;
}

if (process.argv[2] === "--check") {
  let bad = 0;
  for (const row of rows) {
    const ok = await registered(row.address).catch(() => false);
    if (!ok) bad++;
    console.log(ok ? "migrated    " : "NOT MIGRATED", row.n ?? "-", row.address, row.name || "");
  }
  process.exit(bad ? 1 : 0);
}

let address, txHash, name;
if (process.argv[2] === "--issue") {
  const issue = JSON.parse(execFileSync("gh", ["issue", "view", String(Number(process.argv[3])), "--repo", REPO, "--json", "body"], { encoding: "utf8" }));
  const field = (label) => (issue.body.match(new RegExp(`^${label}:\\s*(.*)$`, "m")) || [])[1]?.trim() || "";
  address = (field("Account").match(/0x[0-9a-fA-F]{1,64}/) || [])[0];
  txHash = (field("Migration tx").match(/0x[0-9a-fA-F]{1,64}/) || [])[0];
  name = field("Name or X handle").replace(/^\(none\)$/, "");
  if (!address) throw new Error("no account address in the issue");
} else {
  [address, txHash, ...name] = process.argv.slice(2);
  name = (name || []).join(" ");
  if (txHash && !/^0x[0-9a-fA-F]+$/.test(txHash)) { name = [txHash, name].join(" "); txHash = undefined; }
}
if (!address) { console.error("usage: node signer/migrated_add.mjs --issue <n> | <address> [migration tx] [name]"); process.exit(2); }
if (rows.some((r) => same(r.address, address))) { console.log("already listed:", address); process.exit(0); }
if (!(await registered(address))) throw new Error("the account has no registered Falcon key on Sepolia");
if (!same(await provider.getClassHashAt(address, "latest"), MIGRATABLE_CLASS)) throw new Error("the account does not run the pinned migratable class");
if (!txHash) { txHash = await findMigration(address); console.log("migration found on chain:", txHash); }
const tx = await provider.getTransactionByHash(txHash);
if (!same(tx.sender_address, address)) throw new Error("that transaction was not sent by this account");
if (!(tx.calldata || []).some((x) => same(x, MIGRATABLE_CLASS))) throw new Error("that transaction does not upgrade to the migratable class");
const rc = await provider.getTransactionReceipt(txHash);
if (rc.execution_status !== "SUCCEEDED") throw new Error(`that transaction did not succeed: ${rc.execution_status}`);
const block = await provider.getBlockWithTxHashes(rc.block_number);
const row = {
  name: clean(name) || undefined,
  address: num.toHex(address),
  migrationTx: num.toHex(txHash),
  migratedAt: new Date(Number(block.timestamp) * 1000).toISOString().replace(".000Z", "Z"),
  block: rc.block_number,
};
rows.push(row);
rows.sort((a, b) => a.block - b.block);
rows.forEach((r, i) => { r.n = i + 1; });
writeFileSync(LIST, JSON.stringify(rows, null, 2) + "\n");
console.log("added:", JSON.stringify(row));
