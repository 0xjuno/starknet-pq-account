// Gate for the weekly coverage board: decides whether today's two measurements may be published.
//   node scripts/coverage_gate.mjs [--date YYYY-MM-DD] [--max-change 5] [--out gate.md]
// Exit 0: publish. Exit 1: do not publish; the report (stdout, and --out if given) says why, so the
// workflow can open an issue with it. Reasons: a measurement is missing (the RPC run failed), the
// sample is too thin, too many accounts could not be classified, or a share moved by more than
// --max-change percentage points against the last published point with the same definition.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const DATE = opt("--date", new Date().toISOString().slice(0, 10));
const MAX_CHANGE = Number(opt("--max-change", 5));
const OUT = opt("--out", null);
const pctNum = (s) => Number(String(s).replace("%", ""));
const lines = [];
const problems = [];
const say = (s) => lines.push(s);
const fail = (s) => { problems.push(s); lines.push(`- FAIL: ${s}`); };
const ok = (s) => lines.push(`- ok: ${s}`);

const historyPath = resolve(REPO, "docs/coverage/data/history.json");
const history = existsSync(historyPath) ? JSON.parse(readFileSync(historyPath, "utf8")) : { btc: [], senders: [] };
const stepOutcomes = ["POOLS_OUTCOME", "BTC_OUTCOME", "SURVEY_OUTCOME"].map((k) => `${k.toLowerCase().replace("_outcome", "")}=${process.env[k] || "n/a"}`).join(", ");
say(`# Coverage board gate, ${DATE}`);
say("");
say(`Workflow steps: ${stepOutcomes}. Limit: ${MAX_CHANGE} percentage points against the last published point with the same definition.`);
say("");

const p1 = (v) => `${Number(v).toFixed(1)}%`;
function compare(label, share, previous) {
  if (!previous) { ok(`${label}: ${p1(share)} (no earlier point with the same definition to compare)`); return; }
  const delta = Number((share - previous.share).toFixed(1));
  if (Math.abs(delta) > MAX_CHANGE) fail(`${label}: ${p1(share)} is ${delta > 0 ? "+" : ""}${delta} points from ${p1(previous.share)} on ${previous.date}; check the run before publishing`);
  else ok(`${label}: ${p1(share)} (${delta > 0 ? "+" : ""}${delta} points from ${p1(previous.share)} on ${previous.date})`);
}

// BTC delegated in migratable accounts
const btcPath = resolve(REPO, `signer/survey/btc-staking-coverage-${DATE}.json`);
if (!existsSync(btcPath)) fail(`signer/survey/btc-staking-coverage-${DATE}.json is missing (btc_staking_coverage.mjs did not finish)`);
else {
  const b = JSON.parse(readFileSync(btcPath, "utf8"));
  if (!(b.stakedBtcInPools > 0) || !(b.positions > 0)) fail(`BTC measurement is empty: ${b.stakedBtcInPools} BTC in ${b.positions} positions`);
  else {
    ok(`BTC: ${b.stakedBtcInPools} BTC in ${b.positions} positions of ${b.delegatorAccounts} accounts, ${b.pools} pools`);
    const prev = [...history.btc].filter((p) => p.date < DATE).pop();
    compare("BTC share", pctNum(b.migratableShare), prev);
  }
}

// Recent senders, 24 h window
const surveyPath = resolve(REPO, `signer/survey/mainnet-summary-${DATE}.json`);
if (!existsSync(surveyPath)) fail(`signer/survey/mainnet-summary-${DATE}.json is missing (mainnet_survey.mjs did not finish)`);
else {
  const s = JSON.parse(readFileSync(surveyPath, "utf8"));
  if (s.method !== "window-sampled" || s.windowHours !== 24) fail(`sender sample is not the 24 h window definition (method ${s.method}, windowHours ${s.windowHours})`);
  else {
    const sb = s.sampledBlocks || {};
    if (!(sb.read >= 0.5 * sb.planned)) fail(`only ${sb.read} of ${sb.planned} sample blocks were read`);
    else ok(`sample: ${sb.read} of ${sb.planned} blocks read, ${sb.uniqueSenders} unique senders, ${s.uniqueSenders} inspected`);
    if (!(s.uniqueSenders >= 100)) fail(`only ${s.uniqueSenders} senders inspected (need 100)`);
    if (s.inspectErrors > 0.05 * s.uniqueSenders) fail(`${s.inspectErrors} of ${s.uniqueSenders} accounts could not be classified (RPC errors)`);
    const prev = [...history.senders].filter((p) => p.date < DATE && p.method === "window-sampled").pop();
    compare("Sender share", pctNum(s.migratableShare), prev);
  }
}

say("");
say(problems.length ? `Not published: ${problems.length} problem(s). Re-run with the force input after checking, or fix and re-run.` : "Publish.");
const report = lines.join("\n") + "\n";
process.stdout.write(report);
if (OUT) writeFileSync(resolve(OUT), report);
process.exit(problems.length ? 1 : 0);
