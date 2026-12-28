import assert from "node:assert/strict";
import test from "node:test";
import { exactDomain } from "../lib/exact-domain.js";
import { prepareProblem } from "../lib/problem.js";

function check(assumptions, claim, status, extra = {}) {
  const prepared = prepareProblem({
    variables: ["y", "x"], domain: "real", quantifier: "forall", assumptions, claim, ...extra,
  });
  const result = exactDomain(prepared);
  assert.equal(result.status, status, result.reason);
  assert.equal(result.rechecked, status !== "unknown");
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 9000);
  if (result.tuple) {
    assert.equal(status, "feasible");
    assert.ok(result.tuple.flat().every(Number.isSafeInteger));
    const bindings = Object.fromEntries(prepared.problem.variables.map((v, i) => [v, result.tuple[i]]));
    for (const a of prepared.assumptions) assert.equal(a.evaluate(bindings)?.holds, true);
    assert.notEqual(prepared.claim.evaluate(bindings), null);
  } else if (status !== "unknown") assert.ok(result.proof);
  return result;
}

test("strict coupled bounds, declared order, and a false claim with an unrelated label", () => {
  const r = check(["x>99", "2*x-y=101", "x<100"], "x<0", "feasible", { obligations: ["x=0"] });
  assert.deepEqual(r.tuple, [[98, 1], [199, 2]]);
  assert.ok(check(["x>y", "x<=y"], "x=x", "infeasible").proof.contradiction);
});

test("independent isolated roots preserve signs, isolators, and free coordinates", () => {
  const result = check(["x^2=2", "x>0", "y^2=3"], "1/x+1/y=0", "feasible", { variables: ["z", "x", "y"] });
  assert.equal(result.tuple, undefined);
  const { axes } = result.proof;
  assert.deepEqual(axes.map(a => a.variable), ["z", "x", "y"]);
  assert.ok(axes.every(a => a.eligible));
  assert.ok(axes[0].cell.sample);
  for (const { cell, signs } of axes.slice(1)) {
    assert.equal(cell.kind, "root");
    assert.ok(cell.lower && cell.upper && cell.polynomial);
    assert.equal(signs[0], 0);
  }
  check(["x^2=2", "x^2<2"], "x=y", "infeasible");
  check(["x^2=2"], "x+y<x+y", "feasible");
});

test("nested exclusions survive reciprocal, cancellation, and zeroth powers", () => {
  for (const claim of ["1/(x-y)>0", "1/(1/(x-y))=0", "(x-y)^0=1"]) {
    check(["x=y"], claim, "infeasible");
  }
  check(["x^2=2"], "1/(1/(x^2-2))=0", "infeasible");
  check(["x^2=2", "(x^2-2)^0=1"], "x=y", "infeasible");
  check(["x>99", "y>99"], "1/(x-y)=0", "feasible");
  check(["x=y", "x^2=2"], "1/(x-y)=1", "infeasible");
});

test("coupled algebraic proof retains substitution and an eligible isolated cell", () => {
  const { proof } = check(["x=y", "x^2=2"], "1/(x+y)=0", "feasible");
  assert.ok(proof.substitution && proof.rootPolynomial);
  const root = proof.roots[proof.solutionCells[0].root];
  assert.ok(root.lower && root.upper);
});

test("unsupported domains and unsafe point conversions stay inconclusive", () => {
  check(["2*x=1"], "x=y", "unknown", { domain: "integer" });
  check(["x=9007199254740993"], "x=y", "unknown");
  check(["x*y=2"], "x=y", "unknown");
  check(["x^25=1"], "x=y", "unknown");
});
