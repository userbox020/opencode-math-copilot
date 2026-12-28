import assert from "node:assert/strict";
import test from "node:test";
import { obligations } from "../lib/obligations.js";

const base = { variables: ["x"], domain: "real", quantifier: "forall", claim: "x^2>=0" };
const row = (result, id) => result.obligations.find(item => item.id === id);

function check(problem, options = {}) {
  const result = obligations({ problem: { ...base, ...problem }, ...options });
  const json = JSON.stringify(result);
  assert.ok(Buffer.byteLength(json) < 38000);
  assert.deepEqual(JSON.parse(json), result);
  return result;
}

test("proof checks the original guards and assumptions on all real cells", () => {
  const result = check({ claim: "x/x=1", assumptions: ["1/(x-2)>0"] });
  assert.equal(result.status, "established");
  assert.deepEqual(result.exclusions, ["x != 0", "(x - 2) != 0"]);
  assert.deepEqual(row(result, "boundaries").undefinedRoots, ["r1", "r2"]);
  assert.equal(row(result, "domain").eligibleCells, 1);
  assert.equal(row(result, "completeness").cells, 5);
  assert.equal(check({ claim: "x>=0", assumptions: ["x>0"] }).status, "established");
  assert.equal(check({ claim: "x>0", assumptions: ["x>=0"] }).status, "refuted");
});

test("proof distinguishes universal counterexamples, existential witnesses and nonexistence", () => {
  const claim = "x^2=2";
  const universal = check({ claim });
  assert.equal(universal.status, "refuted");
  assert.ok(universal.counterexample.point);
  const exists = check({ claim, quantifier: "exists", assumptions: ["x>0"] });
  assert.equal(exists.status, "established");
  const root = exists.roots.find(item => item.id === exists.witness.root);
  assert.ok(root.lower && root.upper && exists.rootPolynomial);
  assert.equal(root.claim, true);
  assert.deepEqual(root.assumptions, [true]);
  const no = check({ claim: "x^2<0", quantifier: "exists" });
  assert.equal(no.status, "refuted");
  assert.equal(no.witness, undefined);
  assert.equal(check({ claim: "x^2>0" }).counterexample.point[0], "0");
});

test("solve reports complete open cells with defining roots, not interval samples", () => {
  const result = check({ claim: "(x^2-2)/x>=0", quantifier: "solve" });
  assert.equal(result.status, "established");
  assert.deepEqual(result.rootPolynomial, ["1", "0", "-2", "0"]);
  assert.deepEqual(result.roots[1].point, ["0", "1"]);
  assert.equal(result.roots[1].claim, null);
  assert.deepEqual(result.solutionCells, [
    { kind: "root", root: "r1" },
    { kind: "interval", open: true, lower: "r1", upper: "r2" },
    { kind: "root", root: "r3" },
    { kind: "interval", open: true, lower: "r3", upper: "+infinity" },
  ]);
  const empty = check({ claim: "x^2=-1", quantifier: "solve" });
  assert.equal(empty.status, "established");
  assert.deepEqual(empty.solutionCells, []);
  assert.deepEqual(check({ claim: "x/x=1", quantifier: "solve" }).solutionCells, [
    { kind: "interval", open: true, lower: "-infinity", upper: "r1" },
    { kind: "interval", open: true, lower: "r1", upper: "+infinity" },
  ]);
});

test("empty assumptions or an entirely undefined target never give vacuous success", () => {
  for (const quantifier of ["forall", "exists"]) {
    const impossible = check({ quantifier, assumptions: ["x>1", "x<0"] });
    assert.equal(impossible.status, "incomplete");
    assert.equal(row(impossible, "assumptions").satisfyingCells, 0);
    const hole = check({ quantifier, claim: "(1/x)^0=1", assumptions: ["x=0"] });
    assert.equal(hole.status, "incomplete");
    assert.equal(row(hole, "domain").eligibleCells, 0);
    assert.equal(row(hole, "domain").undefinedClaimCellsUnderAssumptions, 1);
  }
});

test("chain failures, domain changes and unsupported steps are distinct from the target", () => {
  const good = check({}, { steps: ["x^2 ≥ 0", "x*x>=0"] });
  assert.equal(good.status, "established");
  const bad = check({}, { steps: [base.claim, "x>0"] });
  assert.equal(bad.targetStatus, "established");
  assert.equal(bad.status, "incomplete");
  assert.equal(row(bad, "chain").status, "refuted");
  assert.deepEqual(row(bad, "chain").firstFailure, { from: 1, to: 2 });
  const changed = check({ claim: "x/x=2", quantifier: "solve" }, { steps: ["x/x=2", "1=2"] });
  assert.equal(row(changed, "chain").audit, "domain_changed");
  assert.equal(changed.status, "incomplete");
  const unsupported = check({}, { steps: [base.claim, "sin(x)=0"] });
  assert.equal(unsupported.status, "unsupported");
  assert.equal(unsupported.targetStatus, "established");
  const integer = check({ domain: "integer" }, { steps: [base.claim, "x*x>=0"] });
  assert.equal(row(integer, "chain").audit, "unsupported");
  assert.deepEqual(row(integer, "chain").transitions, []);
  assert.equal(check({ claim: "x^25=1" }).status, "unsupported");
});

test("case checking distinguishes proposed splits, missed solutions and complete cases", () => {
  const problem = { quantifier: "solve", claim: "x*(x-2)=0" };
  const branch = { when: "x!=0", steps: [problem.claim, "x=2"] };
  assert.equal(check(problem, { split: "x" }).status, "incomplete");
  const missing = check(problem, { branches: [branch] });
  assert.equal(missing.status, "incomplete");
  assert.equal(row(missing, "branches").missedSolutionCount, 1);
  const covered = check(problem, { branches: [branch, { when: "x=0", steps: [problem.claim, "x=0"] }] });
  assert.equal(covered.status, "established");
});

test("applicability checks do not discharge the connection or open labels", () => {
  const missing = check({}, { application: { guide: "am-gm" } });
  assert.equal(missing.status, "incomplete");
  assert.equal(row(missing, "prerequisites").application, "unknown");
  const valid = check({}, { application: { guide: "am-gm", points: [[1, 1]] } });
  assert.equal(row(valid, "prerequisites").status, "established");
  assert.equal(row(valid, "application").status, "open");
  assert.equal(valid.status, "incomplete");
  const labeled = check({ obligations: ["already established"] });
  assert.equal(labeled.targetStatus, "established");
  assert.equal(labeled.status, "incomplete");
  assert.equal(row(labeled, "label:1").status, "open");
});

test("only rechecked universal certificates count outside the univariate real domain", () => {
  const problem = { variables: ["x", "y"], claim: "x=y", assumptions: ["x-y=0"] };
  const valid = check(problem);
  assert.equal(valid.status, "established");
  assert.equal(row(valid, "certificate").rechecked, true);
  assert.equal(check({ ...problem, quantifier: "exists" }).status, "unsupported");
  assert.equal(check({ domain: "integer", quantifier: "solve" }).status, "unsupported");
  assert.equal(check({ domain: "integer" }).status, "established");
  assert.equal(check({ domain: "integer", claim: "x>0" }).status, "incomplete");
  assert.equal(check({ domain: "integer", assumptions: ["x>0", "x<0"] }).status, "incomplete");
});

test("reject drift, supplied verdicts and surplus fields instead of trusting evidence", () => {
  const { problemId } = check({});
  assert.equal(check({}, { problemId }).status, "established");
  assert.throws(() => check({ claim: "x>0" }, { problemId }), /problemId/);
  assert.throws(() => check({}, { steps: ["x*x>=0", base.claim] }), /original/);
  assert.throws(() => check({}, { branches: [{ when: "x>0", steps: ["x>0", base.claim] }] }), /original/);
  for (const options of [
    { status: "established" }, { claim: "x>0" }, { evidence: {} }, { application: { guide: "am-gm", status: "applicable" } },
    { branches: [{ when: "x=0", status: "checked" }] }, { steps: Object.assign([base.claim, base.claim], { status: "ok" }) },
  ]) assert.throws(() => check({}, options));
  assert.throws(() => check({ obligations: [{ status: "established" }] }));
});
