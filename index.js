// LLM cost report: estimates the change in monthly LLM spend from the model swaps and prompt
// edits in a pull request, then posts it as one comment and in the job summary. No dependencies.
"use strict";
const fs = require("fs");

const MARK = "<!-- llm-cost-report -->";
const SPEND = "https://spend.tensorust.com";
const CH = "gh-action-cost";
const FIRST_PARTY = ["openai", "anthropic", "google", "deepseek", "mistral", "xai", "cohere", "perplexity"];
const SKIP_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum|composer\.lock|Gemfile\.lock)$|\.(min\.js|map|svg|png|jpg|gif|pdf|ipynb)$/i;
const PROMPT_FILE = /prompt|\.prompty$|\.poml$|\.jinja2?$|\.j2$|\.mustache$|\.hbs$|(^|\/)(instructions|system)[^/]*\.(md|txt)$/i;
const PROMPT_LINE = /prompt|instruction|system|"role"\s*:\s*"(system|user)"|role:\s*["']?(system|user)/i;

function input(name, def = "") {
  const v = process.env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`];
  return v === undefined || v === "" ? def : v.trim();
}
function num(name, def) {
  const n = Number(input(name, String(def)));
  return Number.isFinite(n) && n >= 0 ? n : def;
}
function setOutput(k, v) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
}
const usd = (x) => (x < 0 ? "-" : x > 0 ? "+" : "") + "$" + Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---- price table ---------------------------------------------------------------------------

function buildIndex(table) {
  const idx = new Map();
  const rank = (r) => (FIRST_PARTY.includes(r.provider) ? 0 : 1);
  const add = (k, r) => {
    if (!k || k.length < 3) return;
    k = k.toLowerCase();
    const cur = idx.get(k);
    if (!cur || rank(r) < rank(cur)) idx.set(k, r);
  };
  for (const r of table.models || []) {
    if (typeof r.input !== "number" || typeof r.output !== "number") continue;
    add(r.model, r);
    add(`${r.provider}/${r.model}`, r);
    for (const a of r.aliases || []) add(a, r);
  }
  // Short names find their dated snapshot: claude-sonnet-4-5 -> claude-sonnet-4-5-20250929.
  for (const [k, r] of [...idx.entries()].sort((a, b) => b[0].localeCompare(a[0]))) {
    const short = k.replace(/[-@](\d{8}|\d{4}-\d{2}-\d{2})$/, "");
    if (short !== k && !idx.has(short)) idx.set(short, r);
  }
  return idx;
}

// Model ids named on a line. A token counts when it has a digit or a dash (gpt-4o, claude-sonnet-4-5)
// or sits in quotes, so plain words that happen to be model names are not counted.
function modelsOn(line, idx) {
  const out = [];
  const re = /(["'`]?)([A-Za-z0-9][A-Za-z0-9._:/@-]{2,})\1/g;
  let m;
  while ((m = re.exec(line))) {
    let tok = m[2].replace(/[.:/@-]+$/, "");
    const quoted = m[1] !== "";
    if (!quoted && !/[0-9-]/.test(tok)) continue;
    let r = idx.get(tok.toLowerCase());
    if (!r) {
      const undated = tok.replace(/[-@](\d{8}|\d{4}-\d{2}-\d{2})$/, "");
      if (undated !== tok) r = idx.get(undated.toLowerCase());
    }
    if (r) out.push({ id: tok, row: r });
  }
  return out;
}

// Characters of prompt text on a line: string literals on prompt-like lines, the whole line in prompt files.
function promptChars(line, promptFile) {
  if (promptFile) return line.trim().length;
  if (!PROMPT_LINE.test(line)) return 0;
  let n = 0;
  for (const m of line.matchAll(/"((?:[^"\\]|\\.){12,})"|'((?:[^'\\]|\\.){12,})'|`([^`]{12,})`/g)) n += (m[1] || m[2] || m[3]).length;
  return n;
}

// ---- diff analysis -------------------------------------------------------------------------

function analyzeFile(file, idx) {
  const patch = file.patch || "";
  const removed = [], added = [];
  let promptDelta = 0, mentioned = null;
  const promptFile = PROMPT_FILE.test(file.filename);
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("@@") || raw.startsWith("+++") || raw.startsWith("---")) continue;
    const sign = raw[0], line = raw.slice(1);
    const ms = modelsOn(line, idx);
    if (ms.length && (sign === "+" || !mentioned)) mentioned = ms[ms.length - 1].row;
    if (sign === "-") { removed.push(...ms); promptDelta -= promptChars(line, promptFile); }
    else if (sign === "+") { added.push(...ms); promptDelta += promptChars(line, promptFile); }
  }
  // A price table or model catalog, not a call site.
  const distinct = new Set([...removed, ...added].map((m) => m.row.provider + "/" + m.row.model));
  if (distinct.size > 12) return { skipped: true, swaps: [], promptDelta: 0, mentioned };
  // Cancel models that appear on both sides (moved or reformatted lines).
  const key = (m) => m.row.provider + "/" + m.row.model;
  const rem = [...removed], add = [...added];
  for (let i = rem.length - 1; i >= 0; i--) {
    const j = add.findIndex((a) => key(a) === key(rem[i]));
    if (j >= 0) { add.splice(j, 1); rem.splice(i, 1); }
  }
  const swaps = [];
  const n = Math.max(rem.length, add.length);
  for (let i = 0; i < n; i++) swaps.push({ from: rem[i] || null, to: add[i] || null });
  return { skipped: false, swaps, promptDelta, mentioned };
}

function monthly(row, calls, inT, outT) {
  return (calls * (inT * row.input + outT * row.output)) / 1e6;
}

function report(files, idx, opt) {
  const rows = [];
  let total = 0;
  const defaultRow = idx.get(opt.defaultModel.toLowerCase()) || null;
  for (const f of files) {
    if (SKIP_FILE.test(f.filename)) continue;
    if (opt.paths.length && !opt.paths.some((p) => f.filename.includes(p))) continue;
    const a = analyzeFile(f, idx);
    if (a.skipped) continue;
    for (const s of a.swaps) {
      const before = s.from ? monthly(s.from.row, opt.calls, opt.inT, opt.outT) : 0;
      const after = s.to ? monthly(s.to.row, opt.calls, opt.inT, opt.outT) : 0;
      const d = after - before;
      const what = s.from && s.to ? `\`${s.from.id}\` → \`${s.to.id}\`` : s.to ? `new call site \`${s.to.id}\`` : `removed \`${s.from.id}\``;
      rows.push({ file: f.filename, what, before, after, d });
      total += d;
    }
    if (Math.abs(a.promptDelta) >= 40) {
      const row = a.mentioned || defaultRow;
      if (row) {
        const tokens = Math.round(a.promptDelta / 4);
        const d = (opt.calls * tokens * row.input) / 1e6;
        rows.push({ file: f.filename, what: `prompt ${tokens > 0 ? "+" : ""}${tokens.toLocaleString("en-US")} tokens per request (priced on \`${row.model}\`)`, before: null, after: null, d });
        total += d;
      }
    }
  }
  return { rows, total };
}

function render(r, opt, asOf) {
  const lines = [MARK, "### LLM cost report"];
  if (!r.rows.length) {
    lines.push("", "No model swaps or prompt edits found in this pull request.");
  } else {
    lines.push("", `**Estimated change in monthly LLM spend: ${usd(r.total)}** (${usd(r.total * 12)} a year)`, "", "| File | Change | Before / month | After / month | Change / month |", "|---|---|---:|---:|---:|");
    for (const x of r.rows.slice(0, 50)) {
      const b = x.before == null ? "" : "$" + x.before.toFixed(2), a = x.after == null ? "" : "$" + x.after.toFixed(2);
      lines.push(`| \`${x.file}\` | ${x.what} | ${b} | ${a} | ${usd(x.d)} |`);
    }
    if (r.rows.length > 50) lines.push(`| | ${r.rows.length - 50} more | | | |`);
  }
  lines.push(
    "",
    `<sub>Assumes ${opt.calls.toLocaleString("en-US")} requests/month per call site, ${opt.inT.toLocaleString("en-US")} input and ${opt.outT.toLocaleString("en-US")} output tokens each (set \`calls-per-month\`, \`input-tokens\`, \`output-tokens\`). List prices as of ${asOf}.</sub>`,
    "",
    `**What does your real bill look like?** [Free audit of your OpenAI, Anthropic, Bedrock, Vertex AI or Azure OpenAI usage export](${SPEND}/?channel=${CH}#audit) shows your monthly spend and how much of it can be saved. [AI Spend](${SPEND}/?channel=${CH}) tracks spend by team, project and key, alerts on runaway spend and enforces budgets.`
  );
  return lines.join("\n");
}

// ---- GitHub --------------------------------------------------------------------------------

async function gh(token, method, path, body) {
  const r = await fetch(`${process.env.GITHUB_API_URL || "https://api.github.com"}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "llm-cost-report", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    const e = new Error(`GitHub ${method} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    e.status = r.status;
    throw e;
  }
  return r.status === 204 ? null : r.json();
}

async function main() {
  const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const pr = ev.pull_request || (ev.issue && ev.issue.pull_request ? ev.issue : null);
  if (!pr) {
    console.log("::notice::LLM cost report runs on pull_request events; nothing to do.");
    return;
  }
  const [owner, repo] = process.env.GITHUB_REPOSITORY.split("/");
  const token = input("github-token");
  const opt = {
    calls: num("calls-per-month", 100000),
    inT: num("input-tokens", 1000),
    outT: num("output-tokens", 300),
    defaultModel: input("default-model", "gpt-4o"),
    paths: input("paths").split(",").map((s) => s.trim()).filter(Boolean),
  };
  const pr_ = await fetch(input("prices-url", "https://raw.githubusercontent.com/Mattbusel/llm-prices/main/prices.json"));
  if (!pr_.ok) throw new Error(`price table unavailable (${pr_.status})`);
  const table = await pr_.json();
  const idx = buildIndex(table);

  const files = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await gh(token, "GET", `/repos/${owner}/${repo}/pulls/${pr.number}/files?per_page=100&page=${page}`);
    files.push(...batch);
    if (batch.length < 100) break;
  }
  const r = report(files, idx, opt);
  const body = render(r, opt, table.generated || "the latest table");
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, body.replace(MARK, "") + "\n");
  console.log(body.replace(MARK, "").trim());
  setOutput("monthly-delta-usd", r.total.toFixed(2));
  setOutput("changes", String(r.rows.length));

  if (input("comment", "true") !== "false") {
    try {
      let existing = null;
      for (let page = 1; page <= 10 && !existing; page++) {
        const cs = await gh(token, "GET", `/repos/${owner}/${repo}/issues/${pr.number}/comments?per_page=100&page=${page}`);
        existing = cs.find((c) => typeof c.body === "string" && c.body.startsWith(MARK)) || null;
        if (cs.length < 100) break;
      }
      if (existing) await gh(token, "PATCH", `/repos/${owner}/${repo}/issues/comments/${existing.id}`, { body });
      else if (r.rows.length) await gh(token, "POST", `/repos/${owner}/${repo}/issues/${pr.number}/comments`, { body });
    } catch (e) {
      if (e.status === 403 || e.status === 404) console.log("::warning::Could not comment (the token needs pull-requests: write; pull requests from forks get a read-only token). The report is in the job summary.");
      else throw e;
    }
  }
  const limit = input("fail-above-usd");
  if (limit !== "" && Number.isFinite(Number(limit)) && r.total > Number(limit)) {
    console.log(`::error::Estimated monthly LLM spend increase ${usd(r.total)} is above fail-above-usd ($${Number(limit).toFixed(2)}).`);
    process.exitCode = 1;
  }
}

module.exports = { buildIndex, modelsOn, analyzeFile, report, render };
if (require.main === module) {
  main().catch((e) => {
    console.log(`::error::${e.message}`);
    process.exitCode = 1;
  });
}
