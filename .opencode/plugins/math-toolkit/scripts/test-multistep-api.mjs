import assert from "node:assert/strict";
import test from "node:test";
import { compute } from "../lib/compute.js";

const run = input => compute({}, { operation: "resolve", ...input });

function reports(input) {
  const read = report => JSON.parse(run({ ...input, report }));
  const full = read("evidence");
  const { scope, ...facts } = full.result;
  assert.equal(full.evidence.scope, scope);
  const bundled = read("bundle");
  for (const output of [read("compact"), bundled]) {
    assert.deepEqual(output.evidence, full.evidence);
    assert.deepEqual(output.result, facts);
  }
  const { constraints, established, unresolved } = bundled.bundle;
  assert.equal(constraints.problemId, facts.problemId);
  assert.equal(constraints.budget, facts.budget);
  assert.deepEqual(unresolved, facts.unresolved);
  for (const key of ["status", "targetStatus", "chainStatus", "method", "stopReason"]) {
    assert.equal(established[key], facts[key]);
  }
  return facts;
}

for (const [expression, next, options] of [
  ["sqrt(x+1)+sqrt(x-2)=3", "x=2", {}],
  ["exp(exp(x))=exp(1)", "x=1", {}],
  ["(a-1)x<=a^2-1", "x<=a+1", { parameter: "a" }],
]) {
  test(`resolve binds normalized ${expression} without endorsing supplied steps`, () => {
    const { status, problemId } = reports({ expression, ...options });
    assert.equal(status, "established");
    assert.match(problemId, /^sha256:[0-9a-f]{64}$/);
    const problem = {
      variables: options.parameter ? ["x", "a"] : ["x"], domain: "real", quantifier: "solve",
      claim: expression.replace(/<=|=/, " $& "),
    };
    const audited = reports({ problem, problemId, ...options, steps: [problem.claim, next] });
    assert.equal(audited.problemId, problemId);
    assert.equal(audited.targetStatus, "established");
    assert.equal(audited.status, "incomplete");
    assert.ok(["unsupported", "refuted"].includes(audited.chainStatus));
    assert.ok(audited.unresolved.length);
    const assumptions = [options.parameter ? "a>1" : "x>1"];
    assert.match(run({ problem: { ...problem, assumptions }, problemId, ...options }), /^Reasoning error:.*problemId/i);
  });
}

test("resolve needs a second attempt for exact nonlinear elimination", () => {
  const problem = { variables: ["x", "y"], domain: "real", quantifier: "solve",
    claim: "x^2+y^2=25", assumptions: ["x*y=12"] };
  const limited = reports({ problem, budget: 1 });
  assert.deepEqual(limited.attempts.map(a => [a.method, a.status]), [["system", "unsupported"]]);
  assert.equal(limited.stopReason, "budget");
  assert.ok(["incomplete", "unsupported"].includes(limited.status));
  const solved = reports({ problem });
  assert.equal(solved.problemId, limited.problemId);
  assert.equal(solved.attempts[0].method, "system");
  assert.equal(solved.attempts[0].status, "unsupported");
  assert.equal(solved.attempts[1].method, solved.method);
  assert.match(solved.method, /eliminat/);
  assert.equal(solved.rechecked, true);
  assert.equal(solved.status, "established");
});

test("resolve preserves external obligations after proving a positive rational inequality", () => {
  const problem = { variables: ["x", "y", "z"], domain: "real", quantifier: "forall",
    claim: "x^2/y+y^2/z+z^2/x>=x+y+z", assumptions: ["x>0", "y>0", "z>0"] };
  assert.equal(reports({ problem }).status, "established");
  const label = "Justify the positivity assumptions";
  const open = reports({ problem: { ...problem, obligations: [label] } });
  assert.equal(open.targetStatus, "established");
  assert.equal(open.status, "incomplete");
  assert.ok(open.unresolved.includes(label));
});
