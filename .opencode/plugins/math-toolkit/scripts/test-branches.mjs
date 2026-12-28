import assert from "node:assert/strict";
import { branches } from "../lib/branches.js";
import { strategy } from "../lib/strategy.js";

const problem = { variables: ["x"], domain: "real", quantifier: "solve", claim: "x(x-2)=0" };
const steps = [problem.claim, "x-2=0"];
const zero = { when: "x=0", steps: [problem.claim, "x=0"] };
const other = { when: "x!=0", steps };
const run = args => {
  const result = branches({ problem, ...args });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 18000);
  return result;
};

const plan = run({ steps });
assert.equal(plan.status, "partitioned");
assert.equal(plan.splitSource, "lost_factor");
assert.equal(plan.split, "x");
assert.equal(plan.missingCount, 0);
assert.equal(plan.overlapCount, 0);
assert.deepEqual(plan.branches.map(b => b.status), ["unresolved", "unresolved"]);
assert.deepEqual(plan.branches[0].witness.point, ["0", "1"]);
const checked = run({ problemId: plan.problemId, branches: [zero, other] });
assert.equal(checked.status, "checked");
assert.ok(checked.branches.every(b => b.status === "resolved" && b.transitionCount === 1));
assert.equal(run({ branches: [{ when: "x=0" }, other] }).status, "incomplete");

const hints = [...Array(9).fill(problem.claim), "x-2=0"];
const explicit = { steps: hints, split: "x", branches: [zero, { ...other, steps: hints.slice(2) }] };
assert.equal(run(explicit).status, "checked");
assert.equal(strategy({ problem, ...explicit }).attempts[0].branches, "checked");
const inferred = strategy({ problem, steps: hints }).attempts.find(a => a.method === "branches");
assert.equal(inferred.splitSource, "lost_factor");
assert.equal(inferred.split, "x");
assert.throws(() => run({ steps: hints, branches: [{ ...other, steps: hints.slice(1) }] }), /2\.\.8/);

const gap = run({ branches: [other] });
assert.equal(gap.status, "incomplete");
assert.equal(gap.missingCount, 1);
assert.equal(gap.missedSolutionCount, 1);
assert.deepEqual(gap.missedSolutions[0].point, ["0", "1"]);
const overlap = run({ branches: [{ when: "x<=0", steps: zero.steps }, { when: "x>=0", steps: zero.steps }] });
assert.equal(overlap.overlapCount, 1);
assert.deepEqual(overlap.overlap[0].point, ["0", "1"]);
const duplicate = run({ branches: [zero, other, other] });
assert.equal(duplicate.status, "incomplete");
assert.ok(duplicate.overlapCount > 0);
const empty = run({ branches: [{ when: "x^2<0", steps }] });
assert.equal(empty.splitSource, "lost_factor");
assert.equal(empty.branches[0].reason, "empty_condition");
assert.equal(empty.branches[0].transitionCount, 0);
assert.ok(empty.missingCount > empty.missing.length && empty.omittedCells > 0);
assert.equal(run({ steps: [problem.claim, "x=3"] }).splitSource, "residual");

const failed = run({ branches: [{ when: "x=x", steps: [...steps, problem.claim] }] });
assert.equal(failed.status, "refuted");
assert.deepEqual(failed.branches[0].failedFrom, [1, 2]);
assert.equal(failed.branches[0].firstFailure.kind, "lost");
assert.deepEqual(failed.branches[0].firstFailure.cell.point, ["0", "1"]);
const hole = run({ branches: [{ when: "x=1", steps: [problem.claim, "1/(x-1)=0"] }] });
assert.equal(hole.branches[0].firstFailure.kind, "domain_change");
const gained = run({ branches: [{ when: "x<0", steps: [problem.claim, "x=-1"] }] });
assert.equal(gained.branches[0].firstFailure.kind, "gained");
assert.equal(run({ branches: [{ when: "x<0" }] }).branches[0].reason, "no_original_solutions");

const restricted = run({ problem: { ...problem, assumptions: ["1/x>0"] }, branches: [zero, other] });
assert.equal(restricted.status, "checked");
assert.equal(restricted.branches[0].reason, "assumptions");
assert.equal(restricted.branches[0].status, "discarded");
const guard = run({ problem: { ...problem, claim: "(x-2)/(x-2)=1" } });
assert.equal(guard.splitSource, "guard");
assert.equal(guard.branches[0].reason, "original_domain");
const poles = run({ split: "1/x" });
assert.equal(poles.splitUndefinedCount, 1);
assert.equal(poles.missingCount, 0);
assert.equal(poles.branches.find(b => b.kind === "undefined").status, "unresolved");
const rationalGap = run({ branches: [{ when: "1/x!=0" }] });
assert.equal(rationalGap.missedSolutionCount, 1);
const signs = run({ problem: { ...problem, claim: "x(x-1)>0" }, split: "x" });
assert.deepEqual(signs.branches.map(b => b.kind), ["zero", "negative", "positive"]);
assert.equal(signs.branches[0].reason, "no_original_solutions");

const shifted = { ...problem, variables: ["t"], claim: "(t-37)(t+2)=0" };
const far = run({ problem: shifted, steps: [shifted.claim, "2t+4=0"] });
assert.equal(far.split, "t - 37");
assert.deepEqual(far.branches[0].witness.point, ["37", "1"]);
const irrational = { ...shifted, claim: "(t^2-2)(t+1)=0" };
const roots = run({ problem: irrational, steps: [irrational.claim, "t+1=0"], branches: [{ when: "t^2!=2" }] });
assert.equal(roots.missedSolutionCount, 2);
assert.ok(roots.missedSolutions.every(cell => cell.kind === "root" && !cell.point && cell.polynomial));
const wrong = run({ problem: irrational, branches: [{ when: "t=t", steps: [irrational.claim, "t+1=0"] }] });
assert.equal(wrong.status, "refuted");
assert.equal(wrong.branches[0].firstFailure.cell.kind, "root");
assert.equal(wrong.branches[0].firstFailure.cell.point, undefined);
assert.equal(run({ problem: { ...problem, domain: "integer" } }).status, "unsupported");
assert.equal(run({ problem: { ...problem, variables: ["x", "y"] } }).status, "unsupported");
assert.throws(() => run({ problem: shifted, problemId: plan.problemId }), /problemId/);
assert.throws(() => run({ steps: ["x^2-2x=0", "x=2"] }), /original claim/);
assert.throws(() => run({ branches: [{ when: "x=2", steps: ["x=2", "x-2=0"] }] }), /original claim/);
for (const args of [
  { discarded: true }, { split: "x=0" }, { split: "y" }, { branches: [] },
  { branches: Array(7).fill(zero) }, { branches: [{ when: "x" }] },
  { branches: [{ when: "x=0", resolved: true }] }, { branches: [{ when: "y=1" }] },
  { branches: [{ when: "x=1", steps: [problem.claim] }] }, { steps: Array(11).fill(problem.claim) },
]) assert.throws(() => run(args));
console.log("BRANCHES_OK");
