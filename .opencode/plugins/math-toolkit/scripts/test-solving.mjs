import assert from "node:assert/strict";
import test from "node:test";
import { compute } from "../lib/compute.js";

const solve = { variables: ["x"], domain: "real", quantifier: "solve", claim: "x^2=2" };
const universal = { ...solve, quantifier: "forall", claim: "x^2!=2" };
const amgm = {
  ...universal, variables: ["x", "y"], claim: "(x+y)^2>=4*x*y", assumptions: ["x>=0", "y>=0"],
};
const argument = {
  problem: { ...universal, claim: "x^2>=1", assumptions: ["x>=2"] },
  nodes: [{ id: "lower", claim: "x>=1" }, { id: "square", claim: "x^2>=1", dependsOn: ["lower"] }],
  conclusion: "square",
};
const checks = [
  { kind: "divisibility", dividend: 42, divisor: 7 },
  { kind: "binomial", identity: "pascal", n: 6, k: 2 },
  { kind: "sum", expression: "x^2", range: [1, 3], expected: [14, 1] },
  { kind: "sequence", expression: "x^2", range: [0, 4], property: "increasing" },
  { kind: "probability", weights: [[1, 4], [1, 2], [1, 4]], event: [0, 2], expected: [1, 2] },
  { kind: "derivative", expression: "x^3", expectedExpression: "3*x^2" },
  { kind: "monotonicity", expression: "x^2", property: "nondecreasing", interval: [[0, 1], [3, 1]] },
  { kind: "dot", points: [[1, 1], [2, 1]], other: [[3, 1], [4, 1]], expected: [11, 1] },
  { kind: "matrix_product", leftMatrix: [[[1, 1], [2, 1]]], rightMatrix: [[[3, 1]], [[4, 1]]],
    expectedMatrix: [[[11, 1]]] },
];
const inputs = {
  construct: { problem: solve },
  system: { variables: ["x", "y"], constraints: ["x+y=5", "x-y=1"] },
  apply: { problem: amgm, guide: "am-gm" },
  argument,
  counterexample: { problem: universal },
  domain_check: { check: checks[0] },
};

function read(operation, input, report) {
  const raw = compute({}, { operation, ...input, ...(report && { report }) });
  assert.ok(Buffer.byteLength(raw) < 74000 && raw.startsWith("{"), raw.slice(0, 240));
  const output = JSON.parse(raw);
  const { evidence, result, bundle } = output;
  assert.equal(output.operation, operation);
  assert.ok(evidence.scope && evidence.kind && result.status);
  assert.notEqual(evidence.kind, "proof");
  if (report === "bundle") {
    assert.deepEqual(Object.keys(bundle), ["constraints", "established", "unresolved", "next"]);
    assert.equal(bundle.established.status, result.status);
    assert.equal(bundle.established.rechecked, result.rechecked);
    assert.equal(bundle.constraints.problemId, result.problemId);
    assert.deepEqual(bundle.established.witness, result.witness);
    assert.deepEqual(bundle.established.counterexample, result.counterexample);
    assert.deepEqual(bundle.unresolved, result.unresolved ?? []);
    assert.ok(bundle.next.length);
  } else assert.equal(bundle, undefined);
  return output;
}

function reports(operation, input) {
  const full = read(operation, input, "evidence");
  assert.deepEqual(read(operation, input), full);
  const { scope, ...facts } = full.result;
  assert.equal(full.evidence.scope, scope);
  const compact = read(operation, input, "compact"), bundle = read(operation, input, "bundle");
  for (const output of [compact, bundle]) {
    assert.deepEqual(output.evidence, full.evidence);
    assert.deepEqual(output.result, facts);
  }
  return bundle;
}

const reject = args => assert.match(compute({}, args), /^Reasoning error:/);

test("solving requests reject extra fields and benchmarks; reports retain computed facts and scope", () => {
  for (const [operation, input] of Object.entries(inputs)) {
    const args = { operation, ...input };
    reports(operation, input);
    reject({ operation });
    for (const extra of [{ status: "verified" }, { rechecked: true }, { exact: true }, { report: "other" },
      { verification: {} }, { result: {} }, { steps: [] }, { scope: "all" }]) {
      reject({ ...args, ...extra });
    }
    assert.match(compute({}, { ...args, report: "bundle" }, { benchmark: true }), /^Reasoning error:.*benchmark/);
    if (!input.problem) continue;
    const { problemId } = read("problem", { problem: input.problem }).result;
    assert.equal(read(operation, { ...input, problemId }).result.problemId, problemId);
    const changed = { ...input, problemId, problem: { ...input.problem, obligations: ["Review endpoints"] } };
    const drift = compute({}, { operation, ...changed });
    if (drift.startsWith("{")) assert.equal(JSON.parse(drift).result.status, "unsupported");
    else assert.match(drift, /^Reasoning error:.*problemId/);
    const open = reports(operation, { ...input, problem: changed.problem });
    assert.ok(open.bundle.unresolved.includes("Review endpoints"));
  }
  reject({ operation: "argument", problem: argument.problem, nodes: argument.nodes });
  reject({ operation: "system", variables: ["x"] });
  reject({ operation: "construct", problem: solve, expression: solve.claim });
  reject({ operation: "construct", expression: solve.claim, problemId: "bogus" });
  reject({ operation: "counterexample", problem: universal, witness: { point: [1, 1] } });
});

test("construct retains exact irrational roots, original exclusions and the alternative expression form", () => {
  const { result, bundle } = reports("construct", inputs.construct);
  assert.equal(result.status, "solved");
  assert.equal(result.rechecked, true);
  assert.equal(bundle.established.solutionCellCount, 2);
  assert.equal(result.roots.length, 2);
  assert.ok(result.rootPolynomial);
  const guarded = reports("construct", { expression: "(t^2-1)/(t-1)=0", variable: "t", assumptions: ["t<2"] });
  assert.equal(guarded.result.solutionCells.length, 1);
  assert.ok(guarded.result.exclusions.length);
});

test("systems distinguish a unique point, a feasible witness and guarded polynomial substitution", () => {
  const { variables } = inputs.system;
  const unique = reports("system", inputs.system);
  assert.equal(unique.result.status, "unique");
  assert.equal(unique.result.rechecked, true);
  const feasible = reports("system", { variables, constraints: ["x+y<=1", "x>0", "y>0"] });
  assert.equal(feasible.result.status, "feasible");
  assert.ok(feasible.bundle.established.witness);
  assert.match(feasible.evidence.scope, /witness/i);
  const nonlinear = reports("system", { variables, constraints: ["y=x^2", "y=4", "1/(x-2)!=0"] });
  assert.equal(nonlinear.result.status, "solved");
  assert.equal(nonlinear.result.solutionCells.length, 1);
  assert.equal(nonlinear.result.rechecked, true);
});

test("template hypotheses and failed dependencies stay open separately from the target", () => {
  assert.equal(reports("apply", inputs.apply).result.status, "applied");
  const substitutions = [{ variable: "a", expression: "x" }, { variable: "b", expression: "y" }];
  assert.equal(reports("apply", { ...inputs.apply, substitutions }).result.status, "applied");
  const missing = reports("apply", { guide: "am-gm", problem: { ...amgm, assumptions: [] } });
  assert.equal(missing.result.status, "incomplete");
  assert.equal(missing.result.rechecked, false);
  assert.ok(missing.bundle.unresolved.length);
  assert.equal(reports("argument", argument).result.status, "established");
  const failed = reports("argument", { ...argument, nodes: [{ id: "lower", claim: "x<0" }, argument.nodes[1]] });
  assert.equal(failed.bundle.established.targetStatus, "established");
  assert.equal(failed.bundle.established.chainStatus, "refuted");
  assert.ok(failed.bundle.unresolved.length);
  assert.ok(failed.result.nodes[0].counterexample);
});

test("counterexample distinguishes exact cells, an integer box and mixed probes", () => {
  const exact = reports("counterexample", inputs.counterexample);
  assert.equal(exact.result.status, "found");
  assert.equal(exact.evidence.exhaustive, true);
  assert.equal(exact.bundle.established.rechecked, true);
  assert.ok(exact.bundle.established.witness.polynomial);
  const bounded = reports("counterexample", { problem: universal, ranges: [[-2, 2]] });
  assert.equal(bounded.result.status, "not_found_in_bounds");
  assert.equal(bounded.evidence.exhaustive, false);
  assert.equal(bounded.bundle.established.gridCount, 5);
  assert.ok(bounded.bundle.unresolved.length);
  const mixed = reports("counterexample", { problem: amgm });
  assert.equal(mixed.evidence.gridCount, mixed.result.grid.checkedCount);
  assert.equal(mixed.evidence.sampleCount, mixed.result.samples.checkedCount);
  assert.equal(mixed.evidence.checkedCount, undefined);
});

test("domain_check dispatches all nine kinds and never treats expected values as verified results", () => {
  for (const check of checks) {
    const { result, bundle } = reports("domain_check", { check });
    assert.equal(result.status, "verified", check.kind);
    assert.equal(bundle.constraints.kind, check.kind);
    assert.equal(read("domain_check", { check: { ...check, status: "verified" } }).result.status, "unsupported");
  }
  const wrong = reports("domain_check", { check: { ...checks[7], expected: [12, 1] } });
  assert.equal(wrong.result.status, "refuted");
  assert.ok(wrong.bundle.established.witness);
  const hole = reports("domain_check", { check: { ...checks[2], expression: "1/(x-2)" } });
  assert.equal(hole.result.status, "unsupported");
  assert.ok(hole.bundle.unresolved.length);
  for (const check of [null, [], {}, { kind: "unknown" }, { kind: "constructor" }, Object.create(checks[0])]) {
    reject({ operation: "domain_check", check });
  }
  reject({ operation: "domain_check", check: checks[0], kind: "divisibility" });
});
