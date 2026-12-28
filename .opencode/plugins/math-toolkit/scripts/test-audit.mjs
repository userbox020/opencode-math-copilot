import assert from "node:assert/strict";
import test from "node:test";
import { audit, repair } from "../lib/audit.js";

const steps = ["x(x-2)=0", "x-2=0", "x=2"];
const range = [-3, 3];
const squared = ["x=2", "x^2=4"];

test("audit locates the lost zero branch and continues past the failure", () => {
  const result = audit({ steps, range });
  assert.equal(result.status, "refuted");
  assert.deepEqual(result.firstFailure, { from: 1, to: 2 });
  const [first, second] = result.transitions;
  assert.equal(first.checkedCount, 7);
  assert.equal(first.lostCount, 1);
  assert.deepEqual(first.examples, [{ kind: "lost", point: [0, 1], before: true, after: false }]);
  assert.match(first.heuristicHints.join(" "), /x=0/);
  assert.equal(second.status, "exact_equivalence");
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  const guarded = audit({ steps, range, assumptions: ["x!=0"] });
  assert.equal(guarded.status, "bounded_agreement");
  assert.equal(guarded.firstIssue, null);
  assert.ok(guarded.transitions.every(t => t.excludedCount === 1 && t.eligibleCount === 6));
});

test("probes are exact rationals, not a proof; implication tolerates gains", () => {
  const chain = ["3t=17", "9t^2=289"];
  const result = audit({ variable: "t", steps: chain });
  assert.equal(result.evidence, "rational_probes");
  assert.match(result.scope, /not proof/);
  assert.deepEqual(result.transitions[0].examples[0].point, [-17, 3]);
  assert.match(result.transitions[0].heuristicHints.join(" "), /squaring/);
  const forward = audit({ variable: "t", steps: chain, direction: "implies" });
  assert.equal(forward.status, "sampled_agreement");
  assert.equal(forward.firstFailure, null);
  assert.equal(forward.firstIssue, null);
  assert.equal(forward.transitions[0].gainedCount, 1);
  assert.equal(audit({ steps: squared, samples: [[4, 2]] }).status, "sampled_agreement");
  assert.equal(audit({ steps: squared.toReversed(), direction: "implies", range }).status, "refuted");
});

test("finite audit and replacement issues follow chain order, not refutation priority", () => {
  const mixed = ["(x^2-1)/(x-1)=0", "x+1=0", "x=1"];
  const issue = { from: 1, to: 2, status: "domain_changed", point: [1, 1] };
  for (const grid of [{ range }, { samples: [[-1, 1], [2, 2]] }, {}]) {
    const result = audit({ steps: mixed, ...grid });
    assert.equal(result.status, "refuted");
    assert.deepEqual(result.firstFailure, { from: 2, to: 3 });
    assert.deepEqual(result.firstIssue, issue);
  }
  const result = repair({ steps: mixed, range,
    replacements: [[...mixed.slice(0, 2), "x=2"], [mixed[0], mixed[0]]] });
  assert.deepEqual(result.original.firstIssue, issue);
  assert.deepEqual(result.attempts.map(t => t.firstIssue), [issue, null]);
  assert.deepEqual(result.attempts[0].firstFailure, { from: 2, to: 3 });
});

test("finite issue points respect implication, including tolerated gains and holes", () => {
  const direction = "implies";
  const lost = audit({ steps: ["x=2", "x^2=4", "x=-1"], direction, range });
  assert.deepEqual(lost.firstIssue, { from: 2, to: 3, status: "refuted", point: [-2, 1] });
  const changed = audit({ steps: ["x/x=2", "x=x"], direction, range });
  assert.deepEqual(changed.firstIssue, { from: 1, to: 2, status: "domain_changed", point: [0, 1] });
  const holes = audit({ steps: ["x/x=2", "1/x=0", "x=0"], range: [0, 0] });
  assert.deepEqual(holes.firstIssue, { from: 1, to: 2, status: "undefined_only", point: [0, 1] });
  assert.deepEqual(holes.firstFailure, { from: 2, to: 3 });
});

test("exact checks require guard-free nonzero scaling, including sign and strictness", () => {
  for (const pair of [["x/3<=1", "-2x>=-6"], ["x=2", "4-2x=0"], ["x!=3", "2x!=6"],
    ["x-x=0", "1=1"], ["0=1", "x-x<0"]]) {
    assert.equal(audit({ steps: pair }).status, "exact_equivalence");
  }
  const wrong = audit({ steps: ["x<3", "-x<-3"] });
  assert.equal(wrong.status, "refuted");
  assert.match(wrong.transitions[0].heuristicHints.join(" "), /reversal/);
  assert.equal(audit({ steps: ["x<=3", "-x>-3"] }).status, "refuted");
  assert.equal(audit({ steps: ["x=0", "0*x=0"], samples: [[0, 1]] }).status, "sampled_agreement");
  assert.equal(audit({ steps: ["(1/x)^0=1", "1=1"], range: [1, 2] }).status, "bounded_agreement");
});

test("removable holes, undefined assumptions and no defined comparisons stay visible", () => {
  const poles = ["(x^2-1)/(x-1)=2", "x+1=2"];
  const [t] = audit({ steps: poles, range }).transitions;
  assert.deepEqual([t.undefinedCount, t.domainChangeCount, t.gainedCount], [1, 1, 1]);
  assert.deepEqual(t.examples[0], { kind: "gained", point: [1, 1], before: null, after: true });
  assert.match(t.heuristicHints.join(" "), /cancellation/);
  const changed = audit({ steps: ["x/x=2", "1=2"], range });
  assert.equal(changed.status, "domain_changed");
  assert.equal(audit({ steps: ["x/x=1", "2/x=1"], range: [0, 0] }).status, "undefined_only");
  const empty = { steps, assumptions: ["1/x>0"], range: [-1, 0] };
  assert.equal(audit(empty).status, "no_eligible_points");
  assert.equal(repair(empty).stopReason, "no_eligible_points");
  assert.deepEqual(repair(empty).original.firstIssue, { from: 1, to: 2, status: "no_eligible_points" });
  assert.equal(repair({ steps: poles, range: [1, 1] }).status, "unresolved");
});

test("unsupported comparisons identify the offending step, assumption or attempt", () => {
  const invalid = audit({ steps: ["x=1", "2x=2", "sin(x)=0"] });
  assert.equal(invalid.status, "unsupported");
  assert.equal(invalid.firstFailure.step, 3);
  assert.deepEqual(invalid.firstIssue, { from: 2, to: 3, step: 3, status: "unsupported", checkedTransitions: 0 });
  assert.deepEqual([invalid.firstFailure.from, invalid.firstFailure.to], [2, 3]);
  for (const bad of ["x+y=0", "x+1", "x=1=1", "1=", "1/2x=2"]) {
    assert.equal(audit({ steps: [bad, "x=1"] }).status, "unsupported");
  }
  assert.equal(audit({ steps, assumptions: ["y=0"] }).firstFailure.assumption, 1);
  assert.deepEqual(audit({ steps, assumptions: ["y=0"] }).firstIssue,
    { assumption: 1, status: "unsupported", checkedTransitions: 0 });
  assert.equal(repair({ steps, replacements: [[steps[0], "f(x)=1"]] }).firstFailure.attempt, 1);
});

test("limits apply to keys, dense inputs, exact points and aggregate work", () => {
  for (const fields of [
    { steps: ["x=1"] }, { steps: Array(11).fill("x=1") }, { steps: Array(2) }, { steps: [1, "x=0"] },
    { direction: "iff" }, { variable: "xy" }, { range, samples: [[1, 1]] }, { samples: [[1, 0]] },
    { range: [1, 0] }, { range: [0, 10001] }, { range: [0, 1.5] }, { samples: [[1e20, 1]] },
    { samples: [] }, { samples: Array(33).fill([1, 1]) }, { assumptions: Array(9).fill("x>1") },
    { replacements: [] }, { ignored: true },
  ]) assert.throws(() => audit({ steps, ...fields }));
  assert.throws(() => repair({ steps, replacements: Array(4).fill(steps) }));
  assert.throws(() => audit({ steps: ["(x+1)^32=0", "x=-1"], range: [0, 10000] }), /work limit/);
  assert.equal(audit({ steps, range: [-5000, 5000] }).checkedCount, 10001);
  const max = audit({ steps: Array(10).fill("x=1"), samples: Array(32).fill([2, 2]) });
  assert.deepEqual([max.transitions.length, max.checkedCount], [9, 32]);
});

test("repair checks whole chains from the original, stops at success or duplicate", () => {
  const wrong = [steps[0], "x=0"], fixed = [steps[0], "x^2=2x"];
  const result = repair({ steps, range, replacements: [wrong, fixed, wrong] });
  assert.equal(result.status, "replacement_checked");
  assert.deepEqual(result.attempts.map(t => t.status), ["refuted", "exact_equivalence"]);
  assert.deepEqual(result.attempts[0].transitions[0].examples[0].point, [2, 1]);
  assert.ok(result.attempts.every(t => t.rechecked));
  const duplicate = repair({ steps, range, replacements: [wrong, [steps[0], "x = 0"], fixed] });
  assert.equal(duplicate.stopReason, "duplicate");
  assert.equal(duplicate.attempts.length, 1);
  assert.equal(repair({ steps, replacements: [steps] }).attempts.length, 0);
  assert.throws(() => repair({ steps, replacements: [["x=2", "2x=4"]] }), /original claim/);
});

test("repair preserves the grid and assumptions and cannot promote a sample miss", () => {
  const replacements = [[steps[0], "x^2*(x-2)=0"]];
  const bounded = repair({ steps, replacements, range, assumptions: ["x<2"] });
  assert.equal(bounded.stopReason, "bounded_agreement");
  assert.equal(bounded.attempts[0].transitions[0].eligibleCount, 5);
  const sampled = repair({ steps, replacements });
  assert.equal(sampled.stopReason, "exhausted");
  assert.equal(sampled.attempts[0].status, "sampled_agreement");
  assert.equal(sampled.attempts[0].transitions[0].checkedCount, sampled.original.checkedCount);
});

test("automatic correction rechecks complete finite membership, not a repaired proof", () => {
  const result = repair({ steps, range });
  assert.equal(result.status, "bounded_solution_set");
  assert.deepEqual(result.correction, { rechecked: true, solutions: [0, 2], checkedCount: 7, mismatches: 0 });
  assert.match(result.unresolved.join(" "), /derivation/);
  const poles = ["x*(x-1)/(x-1)=0", "x*(x-1)=0"];
  assert.deepEqual(repair({ steps: poles, range }).correction.solutions, [0]);
  assert.deepEqual(repair({ steps, range, assumptions: ["x<=1"] }).correction.solutions, [0]);
  const large = repair({ steps: ["x=x", "x=1"], range: [0, 32] });
  assert.equal(large.status, "unresolved");
  assert.equal(large.correction.rechecked, false);
  assert.equal(repair({ steps, samples: [[0, 1]] }).status, "unresolved");
});
