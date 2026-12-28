import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { calculationReport } from "../lib/calculation-report.js";
import { compute, sympyVersion } from "../lib/compute.js";
import { findExecutable } from "../lib/paths.js";

const run = args => compute({}, args);
const read = (args, report = "evidence") => JSON.parse(run({ ...args, report }));
const verify = verification => ({ operation: "verify", verification });
const zero = { numerator: [1, 0], relation: "=" };
const always = { numerator: [0], relation: "=" };
const points = (...xs) => xs.map(x => [x, 1]);

test("report is an opt-in dispatch field, never a bypass for errors or benchmark restrictions", () => {
  const args = verify({ mode: "candidates", candidates: points(0), constraints: [zero] });
  for (const report of [undefined, null, true, {}, "proof", ""]) {
    assert.match(run({ ...args, report }), /^Report error:/);
  }
  for (const request of [
    { ...args, evidence: { kind: "proof" } }, verify({ ...args.verification, report: "compact" }),
    { operation: "choose", values: [1, 2] }, { operation: "simplify", verification: {} },
  ]) {
    const error = run(request);
    assert.match(error, /^(Verification|Discrete|SymPy) error:/);
    for (const report of ["compact", "evidence"]) assert.equal(run({ ...request, report }), error);
  }
  for (const request of [args, { operation: "choose", values: [5, 2] }, { operation: "evalf", expression: "1" }]) {
    assert.match(compute({}, { ...request, report: "compact" }, { benchmark: true }), /^Report error: .*benchmark/);
  }
});

test("evidence preserves legacy data; compact keeps candidate totals, failures and recheck separate", () => {
  const args = verify({ mode: "candidates", candidates: points(0, 0, 1, 2, 3, 4, 5, 6),
    constraints: [{ ...zero, denominator: [1, -1] }] });
  const full = read(args);
  assert.deepEqual(full.result, JSON.parse(run(args)));
  assert.equal(full.operation, "verify");
  assert.equal(full.evidence.kind, "candidates");
  const { evidence, result } = read(args, "compact");
  assert.equal(result.status, "partially_correct");
  assert.equal(result.completeness, "not_established");
  assert.deepEqual(result.rowCounts, { satisfied: 2, undefined: 1, violated: 5 });
  assert.deepEqual([result.rowCount, result.duplicateCount, result.results.length, evidence.omitted.results], [8, 1, 4, 4]);
  assert.equal(result.results[0].status, "undefined");
  assert.deepEqual(result.accepted, points(0));
  assert.deepEqual(result.correction, full.result.correction);
  assert.equal(result.correction.rechecked, true);
  assert.ok(JSON.stringify(result).length < JSON.stringify(full.result).length);
});

test("exhaustive coverage distinguishes missing totals, omitted previews and unresolved corrections", () => {
  const args = verify({ mode: "solutions", range: [0, 100], candidates: [], constraints: [always] });
  const full = read(args);
  assert.equal(full.evidence.omitted.missing, 93);
  assert.deepEqual(full.result, JSON.parse(run(args)));
  const { evidence, result } = read(args, "compact");
  assert.equal(evidence.kind, "bounded_exhaustive");
  assert.deepEqual([evidence.range, evidence.checkedCount], [[0, 100], 101]);
  assert.deepEqual([result.status, result.completeness, result.missingCount], ["rejected", "incomplete_in_range", 101]);
  assert.deepEqual(result.missing, points(0));
  assert.equal(evidence.omitted.missing, 100);
  assert.equal(result.correction.rechecked, false);
  assert.equal(result.correction.unresolved, "solution_count_exceeds_limit");
});

test("witnesses preserve coverage; undefined conclusions are not counterexamples", () => {
  const scan = { mode: "counterexample", constraints: [zero] };
  for (const [coverage, domain] of [["samples", { samples: points(1, 2) }], ["integer_range", { range: [1, 2] }]]) {
    const { evidence, result } = read(verify({ ...scan, ...domain }), "compact");
    assert.deepEqual([evidence.kind, evidence.coverage], ["counterexample", coverage]);
    assert.deepEqual([result.counterexampleCount, result.witnesses.length, evidence.omitted.witnesses], [2, 1, 1]);
    assert.deepEqual(result.witnesses[0].point, [1, 1]);
  }
  const pole = read(verify({ ...scan, samples: points(0), constraints: [{ ...zero, denominator: [1, 0] }] }), "compact");
  assert.equal(pole.evidence.kind, "samples");
  assert.deepEqual([pole.result.status, pole.result.undefinedCount, pole.result.counterexampleCount], ["partial_domain", 1, 0]);
  assert.equal(pole.result.correction.rechecked, false);
});

test("compact step retains direction, first losses and gains, and actual counts", () => {
  const args = verify({ mode: "step", direction: "equivalent", range: [-10, 10],
    before: [{ ...zero, relation: "<" }], after: [{ ...zero, relation: ">" }] });
  const { evidence, result } = read(args, "compact");
  assert.deepEqual([result.status, result.direction, result.lostCount, result.gainedCount], ["step_refuted", "equivalent", 10, 10]);
  assert.deepEqual([result.lost[0].point, result.gained[0].point], points(-10, 1));
  assert.deepEqual(evidence.omitted, { lost: 9, gained: 9 });
});

test("serialize whole displays or fail, accounting for JSON escaping", () => {
  const args = { operation: "expand", expression: "x" };
  for (const report of ["evidence", "compact"]) {
    const display = "x".repeat(73000);
    assert.equal(JSON.parse(calculationReport(args, display, report)).result, display);
    assert.match(calculationReport(args, "\"".repeat(37000), report), /^Report error: .*too large/);
  }
});

const python = findExecutable("python") || findExecutable("python3");
const discrete = python && spawnSync(python, ["-B", "-I", "-c", "from math import comb"], { timeout: 5000 }).status === 0;
test("discrete operations keep exact, exhaustive and single-point evidence distinct", { skip: !discrete }, () => {
  for (const [operation, values, kind] of [
    ["choose", [20, 3], "exact_arithmetic"], ["mod_pow", [2, 3, 5], "exact_arithmetic"],
    ["integer_search", [-1, 1, 0, 1, 0], "bounded_exhaustive"], ["check_candidate", [1, 1, 0, 1, 0], "candidates"],
  ]) {
    const args = { operation, values };
    const { evidence, result } = read(args);
    assert.equal(evidence.kind, kind);
    assert.deepEqual(result, JSON.parse(run(args)));
  }
  const pole = read({ operation: "check_rational", values: [1, 2, 2, -1, 2, -1], candidateDenominator: 2 }, "compact");
  assert.equal(pole.result.result, "undefined");
});

const skip = !sympyVersion();
test("SymPy uses the actual display, not Markdown, receipt claims or inferred exactness", { skip }, () => {
  const exact = read({ operation: "simplify", expression: "x+x", proof: { status: "verified" } });
  assert.deepEqual([exact.evidence.kind, exact.result], ["symbolic", "2*x"]);
  assert.match(exact.evidence.scope, /not a proof/);
  for (const request of [
    { operation: "evalf", expression: "pi" }, { operation: "simplify", expression: "2e-1*x" },
    { operation: "limit", expression: "x", point: ".5" }, { operation: "det", matrix: [[1.5]] },
  ]) assert.equal(read(request, "compact").evidence.kind, "approximate");
  assert.match(run({ operation: "simplify", expression: "x+", report: "evidence" }), /^SymPy error:/);
});

test("sampled residuals retain potential counterexamples, holes and repeat counts", { skip }, () => {
  const args = { operation: "check_samples", expression: "1/x - 1", samples: [0, 1, 2, 2] };
  const { evidence, result } = read(args, "compact");
  assert.equal(evidence.kind, "samples");
  assert.equal(result.summary, "potential_counterexample");
  assert.deepEqual(result.rowCounts, { undefined: 1, zero: 1, nonzero: 2 });
  assert.deepEqual(result.potentialCounterexamples, [2, 2]);
  assert.deepEqual([result.duplicateCount, evidence.omitted.results], [1, 2]);
  assert.deepEqual(result.results.map(row => row.status), ["undefined", "nonzero"]);
});
