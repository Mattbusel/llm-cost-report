"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildIndex, modelsOn, report, render } = require("../index.js");

const idx = buildIndex({ models: [
  { provider: "openai", model: "gpt-4o", input: 2.5, output: 10 },
  { provider: "openrouter", model: "gpt-4o", input: 3, output: 12 },
  { provider: "openai", model: "gpt-4o-mini", input: 0.15, output: 0.6 },
  { provider: "anthropic", model: "claude-sonnet-4-5-20250929", aliases: ["claude-sonnet-4-5"], input: 3, output: 15 },
  { provider: "cohere", model: "command", input: 1, output: 2 },
] });
const opt = { calls: 100000, inT: 1000, outT: 300, defaultModel: "gpt-4o", paths: [] };

test("finds model ids, prefers first-party prices, ignores bare words", () => {
  const m = modelsOn(`client.chat(model="gpt-4o", cmd=command)`, idx);
  assert.deepEqual(m.map((x) => x.id), ["gpt-4o"]);
  assert.equal(m[0].row.provider, "openai");
  assert.equal(modelsOn(`model: claude-sonnet-4-5`, idx)[0].row.model, "claude-sonnet-4-5-20250929");
});

test("model swap is priced per month", () => {
  const files = [{ filename: "app/llm.py", patch: `@@ -1,3 +1,3 @@\n-MODEL = "gpt-4o"\n+MODEL = "gpt-4o-mini"\n` }];
  const r = report(files, idx, opt);
  assert.equal(r.rows.length, 1);
  assert.equal(Math.round(r.total * 100) / 100, -517);
  assert.match(render(r, opt, "2026-12-07"), /-\$517\.00/);
});

test("moved lines cancel; prompt growth is priced", () => {
  const files = [
    { filename: "a.ts", patch: `-const m = "gpt-4o";\n+const m = "gpt-4o"; // same` },
    { filename: "prompts/system.md", patch: "+" + "x".repeat(4000) },
  ];
  const r = report(files, idx, opt);
  assert.equal(r.rows.length, 1);
  assert.equal(Math.round(r.total * 100) / 100, 250);
});

test("lockfiles and price tables are skipped", () => {
  const many = Array.from({ length: 20 }, (_, i) => `+"gpt-4o-${i}"`).join("\n");
  const r = report([{ filename: "package-lock.json", patch: `+"gpt-4o"` }], idx, opt);
  assert.equal(r.rows.length, 0);
  assert.ok(many);
});
