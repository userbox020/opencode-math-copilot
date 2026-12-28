import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import plugin, { selectedToolNames } from "../main.js";
import { sympyVersion } from "../lib/compute.js";
import { routeTask } from "../lib/routing.js";

const full = [
  "math_doctor", "math_pdf_index_search", "math_search", "math_manuscript",
  "math_grep", "math_lean_check", "math_lean_verify", "math_lean_build",
  "math_lean_search", "math_pdf_text", "math_pdf_search", "math_pdf_corpus_search",
  "math_compute", "math_comparator", "math_status", "math_reindex",
];
const minimal = ["math_search", "math_manuscript", "math_grep", "math_lean_verify", "math_compute", "math_status"];
const reasoning = ["math_status"];
const compute = ["math_compute", "math_status"];
const research = [
  "math_pdf_index_search", "math_search", "math_manuscript", "math_grep",
  "math_pdf_text", "math_pdf_search", "math_pdf_corpus_search", "math_status",
];
const formal = ["math_lean_check", "math_lean_verify", "math_lean_search", "math_comparator", "math_status"];
const union = (...groups) => full.filter(name => groups.some(group => group.includes(name)));

// Standalone test process: each registration snapshots its own inventory.
delete process.env.MATH_TOOLKIT_DISABLE;
delete process.env.MATH_TOOLKIT_METRICS;
async function register(mode, task, expected, directory) {
  if (mode === undefined) delete process.env.MATH_TOOLKIT_TOOLSET;
  else process.env.MATH_TOOLKIT_TOOLSET = mode;
  if (task === undefined) delete process.env.MATH_TOOLKIT_TASK;
  else process.env.MATH_TOOLKIT_TASK = task;
  const registered = [];
  await plugin.setup({ location: { directory }, tool: { transform: edit => edit({ add: tool => registered.push(tool) }) } });
  assert.deepEqual(registered.map(tool => tool.name), expected, `registered tools for ${mode ?? "default"}: ${task}`);
  assert.ok(registered.every(tool => tool.options.codemode));
  return registered;
}

const tools = await register(undefined, undefined, full);
const computeTool = tools.find(tool => tool.name === "math_compute");
assert.deepEqual(computeTool.input.properties.candidateDenominator, { type: "integer", minimum: 1, maximum: 1000000 });
assert.ok(!computeTool.input.required.includes("candidateDenominator"));
assert.match(computeTool.description, /check_rational only.*x \/ candidateDenominator \(default 1\).*original polynomial denominator D first/);

for (const name of ["math_lean_check", "math_lean_verify"]) {
  const { input, description } = tools.find(tool => tool.name === name);
  const { minimum, maximum, default: fallback } = input.properties.timeoutMs;
  assert.deepEqual([minimum, maximum, fallback], [1000, 120000, 60000]);
  assert.match(description, /trusted Lean only/i);
  assert.match(description, /compilation/i);
  assert.match(description, /1000-120000 ms .*default 60000.*probe.*cleanup/);
}

const mixed = "Quote the manuscript, calculate a value, then check the theorem in Lean.";
for (const [mode, expected] of [
  [undefined, full], ["full", full], ["unknown", full], ["minimal", minimal],
  ["no-compute", full.filter(name => name !== "math_compute")],
  ["reasoning", reasoning], ["compute", compute], ["research", research], ["formal", formal],
]) {
  // Neither a task hint nor a previous route can override a fixed inventory.
  await register(mode, mixed, expected);
}

for (const [task, expected] of [
  [undefined, reasoning], ["  ", reasoning], ["Check this.", reasoning],
  ["Prove that every finite tree has a leaf.", reasoning],
  ["Find a counterexample or prove this inequality.", compute],
  ["Check my proposed solution against the original equation.", compute],
  ["Cite the exact passage in the PDF.", research],
  ["Verify the statement in Lean 4.", formal],
  [mixed, union(compute, research, formal)],
  ["No Lean or SymPy; quote the source instead.", research],
  ["Do not use the corpus or Lean, just calculate the determinant.", compute],
  ["Use Mathlib rather than a paper or SymPy.", formal],
  ["Use math_compute instead of math_lean_check.", compute],
  ["Don’t compute or quote anything, but verify in Lean.", formal],
  ["Without a PDF or Lean, give a direct proof.", reasoning],
  ["No Lean, SymPy, or corpus search. Give a direct proof.", reasoning],
  ["Either check with SymPy or cite a paper.", union(compute, research)],
  ["Not only quote the source but also formalize the result.", union(research, formal)],
  ["Use Lean or math_compute.", union(formal, compute)],
  ["Find the Lean declaration; do not build Lean or reindex.", formal],
  ["Explain lake build and describe what math_reindex does.", reasoning],
  ["Build the Lean module OAI.Analysis.", union(formal, ["math_lean_build"])],
  ["Refresh the manuscript index.", union(research, ["math_reindex"])],
  ["Run math_reindex.", union(reasoning, ["math_reindex"])],
  [mixed, union(compute, research, formal)],
  [undefined, reasoning],
]) {
  assert.deepEqual(routeTask(task), expected, task);
  await register("adaptive", task, expected);
}

// A deferred transform must use its own setup's snapshot, not later hints.
process.env.MATH_TOOLKIT_TASK = "Use Lean.";
let transform;
await plugin.setup({ tool: { transform: edit => { transform = edit; } } });
await register("adaptive", "Compute a sum.", compute);
const first = [];
await transform({ add: tool => first.push(tool.name) });
assert.deepEqual(first, formal);

const veto = "No tools. Calculate 2 + 2.";
await register("adaptive-v5", veto, reasoning);
const linear = "Solve this linear system.";
const v5 = await register("adaptive-v5", linear, compute);
await register("adaptive-v4", veto, reasoning);
const derivation = "Audit this derivation.";
const v4 = await register("adaptive-v4", derivation, compute);
await register("adaptive-v3", veto, reasoning);
process.env.MATH_TOOLKIT_TASK = "Use math_compute.";
await plugin.setup({ tool: { transform: edit => { transform = edit; } } });

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "math-registered-"));
const root = path.join(workspace, "math");
const dir = "preprints/fixture", file = `${dir}/main.tex`;
const fixture = { manuscripts: [{ id: "fixture", title: "Heat equation", family: "001", familyTitle: "Analysis",
  dir, pdf: "overview.pdf", texFile: file, readme: `${dir}/README.md`,
  sections: [{ title: "Proof strategy", file, line: 1, level: "section" }] }] };
const originalRead = fs.readFileSync;
const originalStat = fs.statSync;
const environment = { MATH_TOOLKIT_MATH_ROOT: root, MATH_TOOLKIT_PDF_CACHE: path.join(workspace, "cache"),
  MATH_TOOLKIT_DISABLE_RG: "1", MATH_TOOLKIT_DISABLE_EXTRAS: "1", PATH: "" };
const saved = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
try {
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, "CONTENTS.md"), "Fixture");
  fs.writeFileSync(path.join(root, file), "\\section{Proof strategy}\nA sample passage.\nUnique fixture π🙂.\n");
  fs.copyFileSync(new URL("../../../../test/fixtures/overview.pdf", import.meta.url), path.join(root, "overview.pdf"));
  Object.assign(process.env, environment); // No host tool probes, Docker or Lean.
  const indexFile = fileURLToPath(new URL("../data/math-index.json", import.meta.url));
  let reads = 0;
  let missing = true;
  // Only the main thread sees the synthetic manuscript. Doctor reads the shipped indexes in its worker.
  fs.readFileSync = function (filename, ...args) {
    if (filename !== indexFile) return originalRead.call(this, filename, ...args);
    reads++;
    if (missing) throw new Error("missing fixture index");
    return JSON.stringify(fixture);
  };
  const registered = new Map((await register("full", undefined, full, workspace)).map(tool => [tool.name, tool]));
  const call = async (name, args) => (await registered.get(name).execute(args)).content;
  const properties = name => registered.get(name).input.properties;
  process.env.MATH_TOOLKIT_METRICS = "1";
  const measured = new Map((await register("minimal", undefined, minimal, workspace)).map(tool => [tool.name, tool]));
  const [isolated] = await register("reasoning", undefined, reasoning, workspace);
  process.env.MATH_TOOLKIT_METRICS = "true";
  const notEnabled = (await register("minimal", undefined, minimal, workspace)).find(tool => tool.name === "math_status");
  delete process.env.MATH_TOOLKIT_METRICS;
  assert.equal(reads, 0);
  const { type, minLength, maxLength, pattern } = properties("math_status").task;
  assert.deepEqual([type, minLength, maxLength, pattern], ["string", 1, 8192, "\\S"]);
  assert.ok(!registered.get("math_status").input.required?.includes("task"));
  assert.equal(registered.get("math_status").input.additionalProperties, false);
  assert.equal(properties("math_status").metrics.type, "boolean");
  assert.deepEqual(properties("math_status").metrics.enum, [true]);
  assert.ok(!registered.get("math_status").input.required?.includes("metrics"));
  assert.match(registered.get("math_status").description, /metrics:true alone/);
  assert.deepEqual(properties("math_status").signal.enum, [
    "domain_missing", "step_refuted", "hypotheses_unknown", "counterexample_found",
    "certificate_accepted", "unsupported", "source_missing",
  ]);
  const captured = [];
  await transform({ add: tool => captured.push(tool) });
  assert.deepEqual(captured.map(tool => tool.name), compute);
  const status = captured.find(tool => tool.name === "math_status");
  const advise = async task => (await status.execute({ task })).content;
  // Advice works without an index and must not probe PATH (including Python for SymPy).
  process.env.PATH = workspace;
  let probes = 0;
  fs.statSync = function (filename, ...args) {
    if (filename === indexFile || path.dirname(filename) === workspace) probes++;
    return originalStat.call(this, filename, ...args);
  };
  const task = "Find a theorem graph.";
  const measuredStatus = measured.get("math_status");
  const snapshot = async (tool = measuredStatus) => JSON.parse((await tool.execute({ metrics: true })).content);
  const zero = { calls: 0, thrown: 0, elapsedMs: 0, outputBytes: 0 };
  const empty = { enabled: true, tools: Object.fromEntries(minimal.map(name => [name, zero])) };
  assert.deepEqual(await snapshot(registered.get("math_status")), { enabled: false, tools: {} });
  assert.deepEqual(await snapshot(notEnabled), { enabled: false, tools: {} });
  assert.deepEqual(await snapshot(), empty);
  for (const args of [{ metrics: false }, { metrics: null }, { metrics: 1 }, { metrics: "true" },
    { metrics: true, task }, { metrics: true, signal: "source_missing" }, { metrics: true, task, signal: "step_refuted" }]) {
    assert.match(await call("math_status", args), /^Error: metrics/);
  }
  const hint = { task: "Find a theorem graph for synthetic-marker." };
  const advice = (await measuredStatus.execute(hint)).content;
  assert.ok(advice === (await notEnabled.execute(hint)).content);
  const invalidTask = (await measuredStatus.execute({ task: null })).content;
  assert.match(invalidTask, /^Error: task/);
  const combined = (await measuredStatus.execute({ metrics: true, ...hint })).content;
  assert.match(combined, /^Error: metrics/);
  // Force a rejection past the local executor's normal error-to-string conversion.
  const thrown = new Error("synthetic-error-marker");
  const unreadable = { get message() { throw thrown; } };
  await assert.rejects(measuredStatus.execute({ get task() { throw unreadable; } }), error => error === thrown);
  const local = await snapshot();
  assert.ok(Number.isFinite(local.tools.math_status.elapsedMs) && local.tools.math_status.elapsedMs > 0);
  assert.deepEqual(local.tools.math_status, {
    calls: 4, thrown: 1, elapsedMs: local.tools.math_status.elapsedMs, outputBytes: Buffer.byteLength(advice + invalidTask + combined),
  });
  assert.deepEqual(await snapshot(), local);
  assert.deepEqual(await snapshot(isolated), { enabled: true, tools: { math_status: zero } });
  assert.equal(reads, 0);
  assert.equal(probes, 0);
  // Each setup keeps its own routing and inventory after full registration.
  const v5Status = v5.find(tool => tool.name === "math_status");
  const solve = JSON.parse((await v5Status.execute({ task: linear })).content);
  assert.ok(solve.steps.some(step => step.operation === "system"));
  assert.deepEqual(solve.available, ["math_compute"]);
  const followUp = JSON.parse((await v5Status.execute({ task: linear, signal: "source_missing" })).content);
  assert.ok(followUp.steps.some(step => step.operation === "system"));
  assert.deepEqual(followUp.deferred, ["math_search"]);
  assert.deepEqual(v5.map(tool => tool.name), compute);
  const plain = JSON.parse(await call("math_status", { task: linear }));
  assert.ok(!plain.steps.some(step => step.operation === "system"));
  assert.ok(!JSON.parse(await call("math_status", { task: derivation })).steps.some(step => step.operation === "audit"));
  const v4Status = v4.find(tool => tool.name === "math_status");
  const audit = JSON.parse((await v4Status.execute({ task: derivation })).content);
  assert.ok(audit.steps.some(step => step.operation === "audit"));
  assert.deepEqual(audit.available, ["math_compute"]);
  assert.ok(!JSON.parse(await advise(derivation)).steps.some(step => step.operation === "audit"));
  const source = JSON.parse((await v4Status.execute({ task: derivation, signal: "source_missing" })).content);
  assert.deepEqual(source.deferred, ["math_search"]);
  assert.ok(source.steps.some(step => step.mode === "statement"));
  assert.deepEqual(v4.map(tool => tool.name), compute);
  const repair = JSON.parse(await call("math_status", { task: derivation, signal: "step_refuted" }));
  assert.ok(repair.steps.some(step => step.operation === "repair"));
  assert.match(await call("math_status", { signal: "domain_missing" }), /^Error: task/);
  for (const signal of ["unknown", null, 1]) assert.match(await call("math_status", { task, signal }), /^Error: signal/);
  const deferred = JSON.parse(await advise(task));
  const available = JSON.parse(await call("math_status", { task }));
  assert.deepEqual(deferred.deferred, ["math_search"]);
  assert.deepEqual(deferred.available, []);
  assert.deepEqual(available.available, ["math_search"]);
  assert.deepEqual(available.deferred, []);
  assert.deepEqual(JSON.parse(await advise(veto)).recommended, reasoning);
  assert.deepEqual(captured.map(tool => tool.name), compute);
  for (const invalid of [null, 1, "", "  ", "x".repeat(8193)]) assert.match(await advise(invalid), /^Error: task/);
  assert.deepEqual(JSON.parse(await advise("Use math_compute.".padEnd(8192))).available, ["math_compute"]);
  assert.equal(reads, 0);
  assert.match((await status.execute({})).content, /^Math index unavailable: missing fixture index/);
  assert.deepEqual(JSON.parse(await advise(task)), deferred);
  assert.equal(reads, 1);
  missing = false;
  reads = 0;
  fs.statSync = originalStat;
  process.env.PATH = environment.PATH;
  assert.equal(probes, 0);
  // Identical in-flight requests share a worker job, not a registered-tool call.
  const grep = () => measured.get("math_grep").execute({ query: "Unique fixture", path: dir });
  const pending = Promise.all([grep(), grep()]);
  assert.deepEqual(await snapshot(), local);
  const [a, b] = await pending;
  assert.ok(a.content === b.content && a.content.includes("π🙂"));
  assert.ok(Buffer.byteLength(a.content) > a.content.length);
  const completed = await snapshot();
  const { elapsedMs } = completed.tools.math_grep;
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs > 0);
  // Only the registered names and four numeric aggregates may survive each call.
  assert.deepEqual(completed, { enabled: true, tools: { ...empty.tools,
    math_status: local.tools.math_status,
    math_grep: { calls: 2, thrown: 0, elapsedMs, outputBytes: 2 * Buffer.byteLength(a.content) },
  } });
  assert.deepEqual(await snapshot(), completed);
  const report = await call("math_doctor");
  assert.match(report, /PDF path coverage: \d+\/[1-9]\d* unique manuscript PDFs/);
  assert.match(report, /Docker executable: missing/);
  assert.match(await call("math_grep", { query: "sample passage" }), /main\.tex:2: A sample passage/);
  assert.equal(reads, 0, "worker calls must not initialize the main search index");

  assert.deepEqual(properties("math_search").mode, { type: "string", enum: ["lexical", "related", "strategy", "formula", "method", "theorem", "graph", "statement"], default: "lexical" });
  assert.equal(properties("math_search").subexpression.type, "boolean");
  for (const [field, bound] of [["formula", 256], ["hypothesis", 512], ["conclusion", 512]]) {
    const { type, minLength, maxLength } = properties("math_search")[field];
    assert.deepEqual([type, minLength, maxLength], ["string", 1, bound]);
  }
  assert.equal(properties("math_search").section.type, "string");
  assert.deepEqual(registered.get("math_search").input.required, ["query"]);
  assert.equal(registered.get("math_search").input.additionalProperties, false);
  for (const name of ["math_search", "math_compute"]) {
    assert.equal(properties(name).report.type, "string");
    assert.deepEqual(properties(name).report.enum, name === "math_search" ? ["compact", "evidence"] : ["compact", "evidence", "bundle", "brief"]);
    assert.ok(!registered.get(name).input.required.includes("report"));
  }
  assert.match(properties("math_compute").report.description, /brief only for resolve/);
  assert.match(computeTool.description, /'brief' only for resolve/);
  const search = mode => call("math_search", { query: "heat", mode });
  assert.equal(await search(), await search("lexical"));
  assert.match(await search("related"), /Why related: Lexical seed/);
  assert.match(await search("strategy"), /Proof-method leads[\s\S]*main\.tex:1/);
  assert.match(await search("unknown"), /^Error: Search mode must be/);
  assert.match(await call("math_search", { query: "heat", subexpression: true }), /^Error: .*formula/);
  for (const field of ["formula", "hypothesis", "conclusion"]) {
    assert.match(await call("math_search", { query: "heat", [field]: "x" }), /^Error: .*statement/);
    assert.match(await call("math_search", { mode: "statement", query: "heat", [field]: " " }), /^Error: .*non-empty/);
  }
  assert.match(await call("math_search", { mode: "statement", formula: "x+y" }), /^Error: .*query/);
  assert.match(await call("math_search", { mode: "statement", query: "heat", subexpression: true }), /^Error: .*formula/);
  assert.match(await call("math_search", { query: "heat", report: "bundle" }), /^Error: .*report/);
  assert.equal(reads, 1);
  fs.readFileSync = originalRead;

  for (const name of ["math_manuscript", "math_pdf_text"]) {
    const { type, minLength, maxLength } = properties(name).quote;
    assert.deepEqual([type, minLength, maxLength], ["string", 1, 2000]);
    assert.deepEqual(registered.get(name).input.required, ["path"]);
  }
  const tex = { path: "fixture", quote: "sample passage" };
  assert.match(await call("math_manuscript", tex), /Provide a named section/);
  assert.match(await call("math_manuscript", { ...tex, section: "Proof strategy", startLine: 2, endLine: 2 }), /Quote: exact match.*main\.tex:2-2/);
  const pdf = { path: "overview.pdf", quote: "Research Catalog" };
  assert.match(await call("math_pdf_text", pdf), /exactly one physical page/);
  assert.match(await call("math_pdf_text", { ...pdf, pages: "1-2" }), /exactly one physical page/);
  assert.match(await call("math_pdf_text", { ...pdf, pages: "1" }), /Quote: exact match.*physical page 1/);

  // A non-cloneable request must fail in the worker dispatcher, before any external runner.
  const expectedType = "x".repeat(76000);
  const receipt = JSON.parse(await call("math_lean_verify", { theorem: "fixture", expectedType, code: () => {} }));
  assert.match(receipt.execution.error, /could not enqueue request/);
  assert.equal(receipt.target.expectedType, expectedType);
  assert.equal(receipt.compilation.status, "not-run");
  for (const name of ["math_lean_check", "math_lean_build", "math_lean_search", "math_comparator", "math_compute"])
    assert.match(await call(name, { invalid: () => {} }), /could not enqueue request/, name);

  const { operation, samples } = properties("math_compute");
  assert.ok(operation.enum.includes("check_samples"));
  assert.deepEqual([samples.type, samples.minItems, samples.maxItems], ["array", 1, 32]);
  assert.deepEqual(samples.items, { type: "integer", minimum: -10000, maximum: 10000 });
  process.env.PATH = saved.PATH ?? "";
  if (sympyVersion()) {
    const args = { operation: "check_samples", expression: "(x-1)/x", samples: [0, 1, 2] };
    const result = JSON.parse(await call("math_compute", args));
    assert.deepEqual(result.results.map(row => row.status), ["undefined", "zero", "nonzero"]);
    assert.match(await call("math_compute", { ...args, samples: [10001] }), /^SymPy error: samples must/);
  } else console.log("SKIP: registered sample calculation requires Python with SymPy.");
} finally {
  fs.readFileSync = originalRead;
  fs.statSync = originalStat;
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(workspace, { recursive: true, force: true });
}

process.env.MATH_TOOLKIT_DISABLE = "1";
for (const mode of ["full", "no-compute", "adaptive", "adaptive-v2", "adaptive-v3", "adaptive-v4", "adaptive-v5"]) {
  process.env.MATH_TOOLKIT_TOOLSET = mode;
  assert.deepEqual(selectedToolNames(), []);
  await plugin.setup({ tool: { transform: () => assert.fail("disable must skip registration") } });
}
