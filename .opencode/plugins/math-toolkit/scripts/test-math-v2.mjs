import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import plugin, { selectedToolNames } from "../main.js";
import { compute as runCompute, validSampleOutput } from "../lib/compute.js";
import { VERIFICATION_SCHEMA } from "../lib/verification-domain.js";
import { findExecutable } from "../lib/paths.js";

// Standalone, synthetic inputs only. Never request an index or corpus read.
delete process.env.MATH_TOOLKIT_DISABLE;
delete process.env.MATH_TOOLKIT_MATH_ROOT;
const directory = fileURLToPath(new URL(".", import.meta.url));
async function register(mode, task) {
  if (mode === undefined) delete process.env.MATH_TOOLKIT_TOOLSET;
  else process.env.MATH_TOOLKIT_TOOLSET = mode;
  process.env.MATH_TOOLKIT_TASK = task;
  const tools = [];
  await plugin.setup({
    location: { directory },
    tool: { transform: edit => edit({ add: tool => tools.push(tool) }) },
  });
  assert.deepEqual(tools.map(tool => tool.name), selectedToolNames());
  return tools;
}

const hint = "What is 2^10 mod 17?";
const full = await register(undefined, hint);
assert.equal(full.length, 16);
assert.deepEqual(full.map(tool => tool.name), selectedToolNames({ MATH_TOOLKIT_TOOLSET: "full" }));
assert.deepEqual((await register("adaptive", hint)).map(tool => tool.name), ["math_status"]);
assert.deepEqual((await register("adaptive-v2", "By hand only. What is 2^10 mod 17?")).map(tool => tool.name), ["math_status"]);
const tools = await register("adaptive-v2", hint);
assert.deepEqual(tools.map(tool => tool.name), ["math_compute", "math_status"]);
const compute = tools[0];
const { operation, values } = compute.input.properties;
const reasoning = [
  "analyze", "certify", "audit", "grid", "applicability", "repair", "batch",
  "problem", "cases", "proof", "strategy", "discover",
  "construct", "system", "apply", "argument", "counterexample", "domain_check", "resolve",
];
assert.deepEqual(operation.enum, [
  "simplify", "factor", "expand", "solve", "diff", "integrate", "limit", "series",
  "evalf", "det", "eigenvalues", "check_samples", "verify", ...reasoning,
  "mod_pow", "choose", "integer_search", "check_candidate", "check_rational",
]);
assert.equal(compute.input.additionalProperties, false);
assert.deepEqual(compute.input.required, ["operation"]);
assert.deepEqual(compute.input.properties.verification, VERIFICATION_SCHEMA);
assert.deepEqual([values.type, values.minItems, values.maxItems], ["array", 2, 28]);
assert.deepEqual(values.items, { type: "integer", minimum: -1000000, maximum: 1000000 });
{
  const fields = compute.input.properties;
  assert.doesNotMatch(JSON.stringify(compute.input), /"oneOf":/);
  assert.deepEqual(fields.domain.enum, ["real", "integer"]);
  assert.deepEqual(fields.direction.enum, ["equivalent", "implies"]);
  assert.deepEqual(fields.goal.enum, ["solutions", "counterexample"]);
  assert.equal(fields.symmetry.type, "boolean");
  assert.equal(fields.exact.type, "boolean");
  assert.equal(fields.guide.type, "string");
  assert.deepEqual(fields.parameter, { type: "string", pattern: "^[a-zA-Z]$" });
  for (const [key, min, max] of [
    ["steps", 2, 10], ["variables", 1, 4], ["constraints", 1, 8], ["items", 1, 12], ["branches", 1, 6], ["nodes", 1, 12],
  ]) assert.deepEqual([fields[key].type, fields[key].minItems, fields[key].maxItems], ["array", min, max]);
  for (const key of ["steps", "variables", "assumptions", "constraints", "squares"]) assert.equal(fields[key].items.type, "string");
  assert.deepEqual(fields.substitutions.items.required, ["variable", "expression"]);
  assert.equal(fields.substitutions.items.additionalProperties, false);
  assert.equal(fields.replacements.maxItems, 3);
  assert.equal(fields.replacements.items.items.type, "string");
  for (const spec of [fields.problem, fields.compare]) {
    assert.equal(spec.type, "object");
    assert.equal(spec.additionalProperties, false);
    assert.deepEqual(spec.required, ["variables", "domain", "quantifier", "claim"]);
    const p = spec.properties;
    assert.deepEqual(p.variables, fields.variables);
    assert.deepEqual(p.domain, fields.domain);
    assert.deepEqual(p.quantifier.enum, ["forall", "exists", "solve"]);
    assert.equal(p.claim.type, "string");
    for (const list of [p.assumptions, p.obligations]) {
      assert.deepEqual([list.type, list.items.type, list.minItems, list.maxItems], ["array", "string", 0, 8]);
    }
    assert.equal(p.obligations.items.maxLength, 120);
  }
  const id = new RegExp(fields.problemId.pattern);
  assert.match("sha256:" + "af".repeat(32), id);
  assert.doesNotMatch("sha256:" + "af".repeat(31), id);
  assert.equal(fields.split.type, "string");
  const branch = fields.branches.items;
  assert.equal(branch.additionalProperties, false);
  assert.deepEqual(branch.required, ["when"]);
  assert.equal(branch.properties.when.type, "string");
  const { steps } = branch.properties;
  assert.deepEqual([steps.type, steps.items.type, steps.minItems, steps.maxItems], ["array", "string", 2, 8]);
  assert.equal(fields.application.additionalProperties, false);
  assert.deepEqual(fields.application.required, ["guide"]);
  for (const key of ["guide", "points", "weights", "other", "interval"])
    assert.deepEqual(fields.application.properties[key], fields[key]);
  assert.equal(fields.application.properties.expression.type, "string");
  const node = fields.nodes.items;
  assert.equal(node.additionalProperties, false);
  assert.deepEqual(node.required, ["id", "claim"]);
  assert.deepEqual(node.properties.id, { type: "string", minLength: 1, maxLength: 32 });
  assert.deepEqual(node.properties.dependsOn, { type: "array", items: node.properties.id, minItems: 0, maxItems: 12 });
  assert.deepEqual(node.properties.quantifier, fields.problem.properties.quantifier);
  assert.deepEqual(node.properties.domain, fields.domain);
  assert.equal(node.properties.claim.type, "string");
  assert.deepEqual([fields.conclusion.type, fields.conclusion.minLength, fields.conclusion.maxLength], ["string", 1, 32]);
  assert.equal(fields.check.additionalProperties, false);
  assert.deepEqual(fields.check.required, ["kind"]);
  const check = fields.check.properties;
  assert.deepEqual(check.kind.enum, [
    "divisibility", "binomial", "sum", "sequence", "probability", "derivative", "monotonicity", "dot", "matrix_product",
  ]);
  assert.deepEqual(check.identity.enum, ["pascal", "symmetry", "vandermonde"]);
  assert.deepEqual(check.property.enum, ["increasing", "nondecreasing", "decreasing", "nonincreasing"]);
  for (const key of ["dividend", "divisor", "n", "k", "m"]) assert.deepEqual(check[key], values.items);
  for (const key of ["expression", "expectedExpression"]) assert.equal(check[key].type, "string");
  assert.deepEqual(check.range, fields.ranges.items);
  assert.deepEqual(check.expected, fields.points.items);
  assert.deepEqual(check.event, { type: "array", items: values.items, minItems: 0, maxItems: 64 });
  assert.deepEqual(check.weights, { type: "array", items: check.expected, minItems: 1, maxItems: 64 });
  for (const key of ["points", "other", "interval"]) assert.deepEqual(check[key], fields[key]);
  for (const key of ["leftMatrix", "rightMatrix", "expectedMatrix"]) {
    const matrix = check[key];
    for (const axis of [matrix, matrix.items]) assert.deepEqual([axis.type, axis.minItems, axis.maxItems], ["array", 1, 6]);
    assert.deepEqual(matrix.items.items, check.expected);
  }
  const { type, minimum, maximum } = fields.budget;
  assert.deepEqual([type, minimum, maximum], ["integer", 1, 4]);
  for (const pair of [fields.range, fields.ranges.items, fields.tuples.items.items,
    ...["points", "weights", "other", "interval"].map(key => fields[key].items)]) {
    assert.deepEqual([pair.type, pair.minItems, pair.maxItems, pair.items.type], ["array", 2, 2, "integer"]);
  }
  const item = fields.items.items;
  assert.equal(item.additionalProperties, false);
  assert.deepEqual(item.required, ["operation"]);
  assert.deepEqual(Object.keys(item.properties).sort(), ["expression", "matrix", "operation", "order", "point", "values", "variable"]);
  assert.deepEqual(item.properties.operation.enum, ["choose", "mod_pow", ...operation.enum.slice(0, 11)]);
  for (const operation of reasoning) assert.match(runCompute(null, { operation }, { benchmark: true }), /error: .*benchmark/i);
}
const execute = async args => (await compute.execute(args)).content;

// Exercise the same response check as compute(), without Python or transport mocks.
{
  const args = { operation: "check_samples", expression: "(x-1)/(2*x)", samples: [2, 0, 1, -1, 2] };
  const report = {
    operation: args.operation, expression: args.expression, variable: "x",
    results: [
      { sample: 2, status: "nonzero", residual: "1/4" },
      { sample: 0, status: "undefined", residual: null },
      { sample: 1, status: "zero", residual: "0" },
      { sample: -1, status: "nonzero", residual: "1" },
      { sample: 2, status: "nonzero", residual: "1/4" },
    ],
    potentialCounterexamples: [2, -1, 2], summary: "potential_counterexample",
    scope: "Samples of residual = 0 only; not proof. Check the original domain for each candidate.",
  };
  const validReport = (result, request = args) => validSampleOutput({ ok: true, result }, request);
  assert.ok(validReport(report));
  for (const patch of [
    { operation: "solve" }, { expression: "x" }, { variable: "y" }, { scope: " " },
    { results: report.results.slice(1) }, { results: [...report.results].reverse() },
    { summary: "all_zero" }, { potentialCounterexamples: [2, -1] },
    { potentialCounterexamples: [2, 2, -1] }, { potentialCounterexamples: [2, 0, 2] },
  ]) assert.equal(validReport({ ...report, ...patch }), false, JSON.stringify(patch));
  const { scope, ...unscoped } = report;
  assert.equal(validReport(unscoped), false);
  for (const [index, row] of [
    [0, null], [0, { status: "nonzero", residual: "1/4" }],
    [1, { sample: 0, status: "undefined" }], [1, { ...report.results[1], residual: "0" }],
    [1, { ...report.results[1], status: "unknown" }], [2, { ...report.results[2], residual: "1" }],
    [4, { ...report.results[4], residual: "1/3" }],
    ...[null, 1, "0", "-0", "0/2", "1/0", "2/4", "1.5", "1e5", `${1n << 3300n}`]
      .map(residual => [3, { ...report.results[3], residual }]),
  ]) {
    const results = [...report.results];
    results[index] = row;
    assert.equal(validReport({ ...report, results }), false, JSON.stringify(row));
  }
  const unsupported = { sample: 3, status: "unsupported", residual: null };
  const big = (1n << 3300n) - 1n;
  for (const [results, summary, potentialCounterexamples] of [
    [[report.results[2]], "all_zero", []],
    [[report.results[2], unsupported], "partial", []],
    [[report.results[1], unsupported], "inconclusive", []],
    [[{ sample: 3, status: "nonzero", residual: `-${big}/${big - 1n}` }], "potential_counterexample", [3]],
  ]) {
    const request = { ...args, variable: "theta", expression: "theta", samples: results.map(row => row.sample) };
    const result = { ...report, variable: "theta", expression: "theta", results, summary, potentialCounterexamples };
    assert.ok(validReport(result, request), summary);
    assert.equal(validReport({ ...result, summary: summary === "partial" ? "all_zero" : "partial" }, request), false);
  }
}

// Exercise the registered executor, including its actual worker thread, not a direct helper.
let worker;
process.once("worker", thread => { worker = thread; });
const valid = { operation: "choose", values: [5, 2] };
for (const args of [
  { ...valid, unknown: true }, { ...valid, expression: "x" }, { ...valid, matrix: [] },
  { ...valid, candidateDenominator: undefined },
  { operation: "check_candidate", values: [1, 1, 0, 1], candidateDenominator: 2 },
  ...[null, undefined, 999, 120001, 1000.5, "3000"].map(timeoutMs => ({ ...valid, timeoutMs })),
  ...[null, [1], [5, , 2], [5, ,], [5, true], [5, "2"], [5, 1.5], [5, NaN], [5, 6], [1001, 1]]
    .map(values => ({ operation: "choose", values })),
  { operation: "mod_pow", values: [1000001, 1, 3] },
  { operation: "mod_pow", values: [2, -1, 3] },
  { operation: "mod_pow", values: [2, 1, 0] },
  { operation: "integer_search", values: [0, 10001, 0, 1] },
  { operation: "integer_search", values: [2, 1, 0, 1] },
  { operation: "check_candidate", values: [0, 1, 0, 1] },
  { operation: "check_candidate", values: [1, 1, 6, 1] },
  { operation: "check_candidate", values: [1, 1, 0, ...Array(14).fill(1)] },
  { operation: "check_rational", values: [1, 2, 1, -1] },
  { operation: "check_rational", values: [1, 13, ...Array(27).fill(1)] },
]) assert.match(await execute(args), /^Discrete error: Expected|^Discrete error: timeoutMs/);
assert.ok(worker?.threadId > 0, "Expected math_compute to start an offload worker");
assert.match(await execute({ ...valid, report: "bundle" }), /^Report error:/);
const chain = { operation: "audit", steps: ["2*x=1", "x=1"], points: [[1, 2]], report: "bundle" };
const audit = JSON.parse(await execute(chain));
assert.equal(audit.operation, "audit");
assert.equal(audit.evidence.kind, "samples");
assert.equal(audit.bundle.established.status, "refuted");
assert.match(await execute({ ...chain, samples: [1] }), /^Reasoning error:/);
{
  const repair = { operation: "repair", steps: ["(x-37)*(x+2)=0", "x+2=0"] };
  for (const request of [repair, { ...repair, exact: true }]) {
    const reply = JSON.parse(await execute(request));
    assert.equal(reply.evidence.coverage, "real_cells");
    assert.equal(reply.result.original.status, "refuted");
  }
  const probes = JSON.parse(await execute({ ...repair, exact: false }));
  assert.equal(probes.evidence.kind, "samples");
  assert.equal(probes.result.original.status, "sampled_agreement");
}
{
  const problem = { variables: ["x"], domain: "real", quantifier: "forall", claim: "x^2>=0" };
  const request = { operation: "problem", problem, compare: problem };
  const { result } = JSON.parse(await execute(request));
  assert.equal(result.status, "unchanged");
  assert.match(result.problemId, /^sha256:[0-9a-f]{64}$/);
  for (const args of [
    { ...request, problemId: "sha256:" + "0".repeat(64) },
    { ...request, problem: { ...problem, extra: true } },
    { ...request, compare: { ...problem, quantifier: "none" } },
    { ...request, budget: 1 },
    { operation: "cases", problem, compare: problem },
    { operation: "proof", problem, exact: true },
    { operation: "strategy", problem, budget: 5 },
    { ...chain, exact: "false" },
    { ...chain, operation: "repair", exact: true },
    { ...chain, operation: "repair", exact: "false" },
    { operation: "system", variables: ["x"], constraints: ["x=1"], domain: "integer" },
    { operation: "argument", problem, nodes: [{ id: "goal", claim: problem.claim }] },
    { operation: "domain_check", kind: "divisibility", dividend: 6, divisor: 3 },
    { operation: "resolve", problem, expression: problem.claim },
    { operation: "construct", expression: "a*x=1", parameter: "a" },
  ]) assert.match(await execute(args), /^Reasoning error:/);
  assert.match(await execute({ operation: "solve", expression: "a*x-1", parameter: "a" }), /^SymPy error: parameter/);
  const resolved = JSON.parse(await execute({ operation: "resolve", expression: "x=1", report: "bundle" }));
  assert.equal(resolved.bundle.established.status, "established");
  assert.equal(resolved.evidence.kind, "resolve");
}
for (const candidateDenominator of [undefined, null, false, true, "2", 0, -1, 1.5, NaN, Infinity, 1000001]) {
  assert.match(await execute({ operation: "check_rational", values: [1, 2, 2, -1, 1], candidateDenominator }),
    /^Discrete error: candidateDenominator/);
}
for (const args of [
  { operation: "check_samples", expression: "x", samples: [1], candidateDenominator: 2 },
  { operation: "simplify", expression: "x", candidateDenominator: undefined },
  { operation: "det", matrix: [[1]], candidateDenominator: null },
]) assert.match(await execute(args), /^SymPy error: candidateDenominator/);

{
  const verification = {
    mode: "candidates", constraints: [{ numerator: [2, -1], relation: "=" }], candidates: [[1, 2]],
  };
  const request = { operation: "verify", verification };
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = "";
    const result = JSON.parse(await execute(request));
    assert.equal(result.status, "accepted");
    assert.equal(result.completeness, "not_established");
    for (const args of [
      { operation: "verify" }, { ...request, verification: {} },
      { ...request, timeoutMs: 10000 }, { ...request, values: [5, 2] },
      { ...request, expression: "x" }, { ...request, candidateDenominator: 2 },
      { ...request, unknown: true },
    ]) assert.match(await execute(args), /^Verification error: [^\r\n]{1,240}$/);
    assert.match(await execute({ ...valid, verification }), /^Discrete error: Expected/);
    assert.match(await execute({ operation: "simplify", expression: "x", verification }), /^SymPy error: verification/);
    assert.match(runCompute(null, request, { benchmark: true }), /^Verification error: .*benchmark/);
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  }
}

const python = findExecutable("python") || findExecutable("python3");
if (!python || spawnSync(python, ["-B", "-I", "-c", "import math; math.comb(1, 1)"], {
  windowsHide: true, timeout: 5000,
}).status !== 0) {
  console.log("SKIP: Python 3 with math.comb unavailable; live computations not run.");
} else {
  async function check(operation, values, expected, options = {}) {
    const content = await execute({ operation, values, timeoutMs: 10000, ...options });
    const reply = JSON.parse(content);
    assert.equal(content, JSON.stringify(reply));
    assert.deepEqual(Object.keys(reply).sort(), ["operation", "result", "scope"]);
    assert.equal(reply.operation, operation);
    assert.deepEqual(reply.result, expected);
    assert.match(reply.scope, /\S/);
  }
  await check("mod_pow", [2, 10, 17], "4");
  await check("choose", [100, 50], "100891344545564193334812497256");
  await check("integer_search", [-5000, 5000, 0, 1, 0, -4], { count: 2, values: [-2, 2] });
  await check("integer_search", [1, 3, 4, 1, -1], { count: 0, values: [] });
  assert.match(await execute({ operation: "integer_search", values: [0, 128, 0, 0] }), /^Discrete error:/);
  await check("check_candidate", [2, 2, 0, 1, 0, -4], true);
  await check("check_candidate", [-2, -2, 2, 1, 0], false);
  for (const options of [{}, { candidateDenominator: 1 }]) {
    await check("check_rational", [1, 3, 1, 0, -1, 1, -1], "undefined", options);
    await check("check_rational", [-1, 3, 1, 0, -1, 1, -1], "satisfied", options);
    await check("check_rational", [2, 3, 1, 0, -1, 1, -1], "violated", options);
  }
  await check("check_rational", [-500000, 2, 2, 1, 1], "satisfied", { candidateDenominator: 1000000 });
  const half = { candidateDenominator: 2 };
  await check("check_rational", [1, 2, 1, -1, 1], "violated", half);
  await check("check_rational", [1, 1, 1, 2, -1], "undefined", half);
  await check("check_rational", [1, 2, 2, -1, 2, -1], "undefined", half);
  // Legacy request validation happens before the SymPy import.
  assert.match(await execute({ operation: "simplify", expression: "" }), /^SymPy error: expression/);
}
console.log("PASS: math v2 registration, offload and request checks.");
