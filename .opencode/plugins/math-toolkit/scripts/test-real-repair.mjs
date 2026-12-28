import assert from "node:assert/strict";
import { test } from "node:test";
import { createCompiler } from "../lib/algebra.js";
import { bindProblem, publicRepair } from "../lib/reliability.js";

const steps = ["(x^2-2)(x-3)=0", "x-3=0"];
function run(input = {}) {
  const args = { steps, ...input };
  const compile = createCompiler();
  bindProblem("repair", args, compile);
  const result = publicRepair(args, compile);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 58000);
  return result;
}

function corrected(input) {
  const result = run(input);
  assert.equal(result.status, "exact_solution_set");
  assert.equal(result.original.status, "refuted");
  assert.equal(result.original.evidence, "real_cells");
  assert.equal(result.correction.rechecked, true);
  assert.equal(result.correction.mismatches, 0);
  assert.equal(result.correction.checkedCount, result.original.chart.length);
  assert.match(result.unresolved.join(" "), /derivation/);
  return result;
}

test("reconstructs missed irrational and distant rational branches, unlike probes", () => {
  const result = corrected();
  assert.deepEqual(result, run({ exact: true, domain: "real" }));
  const { roots, solutionCells, rootPolynomial } = result.correction;
  assert.deepEqual(rootPolynomial, ["1", "-3", "-2", "6"]);
  assert.deepEqual(solutionCells.map(cell => cell.root), ["r1", "r2", "r3"]);
  assert.ok(roots.slice(0, 2).every(root => !root.point && root.lower && root.upper));
  assert.deepEqual(roots[2].point, ["3", "1"]);
  assert.equal(result.original.transitions[0].lostCount, 2);
  const distant = { steps: ["(x-37)(x+2)=0", "x+2=0"] };
  assert.deepEqual(corrected(distant).correction.roots[1].point, ["37", "1"]);
  assert.equal(run({ ...distant, exact: false }).original.status, "sampled_agreement");
});

test("rechecks algebraic identities on a refined chart with nearby but distinct roots", () => {
  const result = corrected({ steps: ["x^2<2", "1000000x^2<1999999", "x>-10"] });
  const { correction, original, witnesses } = result;
  assert.deepEqual(correction.rootPolynomial, ["1", "0", "-2"]);
  assert.deepEqual(correction.solutionCells, [{ kind: "interval", open: true, lower: "r1", upper: "r2" }]);
  assert.equal(correction.checkedCount, 11);
  assert.notDeepEqual(original.chart[1].cell.polynomial, correction.rootPolynomial);
  assert.deepEqual(witnesses.map(w => w.kind), ["lost", "gained"]);
  const mixed = corrected({ steps: ["x^2=2", "x^2=3"] });
  assert.deepEqual(mixed.witnesses.map(w => w.kind), ["lost", "gained"]);
  assert.deepEqual(mixed.correction.solutionCells.map(s => s.root), ["r1", "r2"]);
  assert.deepEqual(mixed.witnesses.map(w => mixed.original.chart[w.cellIndex].truth), [[true, false], [false, true]]);
});

test("strict inequalities, extra points, empty solutions and original holes", () => {
  const strict = corrected({ steps: ["x>1", "x>=1"] });
  assert.equal(strict.witnesses[0].kind, "gained");
  assert.deepEqual(strict.correction.solutionCells, [{ kind: "interval", open: true, lower: "r1", upper: "+infinity" }]);
  assert.deepEqual(corrected({ steps: ["x^2<0", "x=2"] }).correction.solutionCells, []);
  const hole = corrected({ variable: "t", steps: ["1/(1/t)=t", "t=t"], assumptions: ["t<2"] });
  assert.ok(hole.exclusions.includes("t != 0"));
  assert.equal(hole.correction.roots[0].claim, null);
  assert.deepEqual(hole.correction.solutionCells, [
    { kind: "interval", open: true, lower: "-infinity", upper: "r1" },
    { kind: "interval", open: true, lower: "r1", upper: "r2" },
  ]);
  const restricted = corrected({ steps: ["x^2=2", "0=1"], assumptions: ["1/x>0"] });
  assert.deepEqual(restricted.correction.solutionCells, [{ kind: "root", root: "r3" }]);
  assert.deepEqual(restricted.correction.roots[1].assumptions, [null]);
});

test("implication, pure domain change and vacuity are not repaired equivalences", () => {
  const forward = run({ steps: ["x=1", "x^2=1"], direction: "implies" });
  assert.equal(forward.stopReason, "exact_implication");
  assert.equal(forward.original.firstIssue, null);
  assert.match(forward.unresolved.join(" "), /implication/);
  assert.equal(forward.correction, undefined);
  for (const [input, stop] of [
    [{ direction: "implies" }, "refuted"],
    [{ steps: ["x/x=2", "1=2"] }, "domain_changed"],
    [{ assumptions: ["x<0", "x>=0"] }, "no_eligible_cells"],
    [{ steps: ["x/x=1", "x=0"], assumptions: ["x=0"] }, "undefined_only"],
  ]) {
    const result = run(input);
    assert.equal(result.status, "unresolved");
    assert.equal(result.stopReason, stop);
    assert.equal(result.correction, undefined);
  }
  assert.equal(run({ assumptions: ["x^2!=2"] }).stopReason, "exact_equivalence");
});

test("ordered repair issues reference only retained evidence", () => {
  const mixed = ["(x^2-1)/(x-1)=0", "x+1=0", "x=1"];
  const result = run({ steps: mixed,
    replacements: [[mixed[0], mixed[1], "x=3"], [mixed[0], mixed[0]]] });
  const issue = { from: 1, to: 2, status: "domain_changed" };
  assert.equal(result.status, "replacement_checked");
  assert.deepEqual(result.original.firstIssue, { ...issue, cellIndex: 3 });
  assert.deepEqual(result.original.firstFailure, { from: 2, to: 3 });
  assert.deepEqual(result.attempts.map(a => a.firstIssue), [issue, null]);
  assert.deepEqual(result.attempts[0].firstFailure, { from: 2, to: 3 });
  const empty = run({ assumptions: ["x=0", "x!=0"] });
  assert.deepEqual(empty.original.firstIssue, { from: 1, to: 2, status: "no_eligible_cells" });
});

test("mixed unsupported chains keep exact diagnostics separate from automatic fallback", () => {
  const mixed = ["x=1", "x=2", "x^25=1"];
  const issue = { from: 1, to: 2, status: "refuted", checkedTransitions: 1 };
  const exact = run({ steps: mixed, exact: true });
  assert.equal(exact.status, "unsupported");
  assert.equal(exact.original.firstFailure, null);
  assert.deepEqual(exact.original.firstIssue, issue);
  const fallback = run({ steps: mixed });
  assert.equal(fallback.fallback.to, "rational_probes");
  assert.deepEqual(fallback.original.firstIssue, { from: 1, to: 2, status: "refuted", point: [1, 1] });
  const attempted = run({ steps: ["x=1", "x=0"], replacements: [mixed] });
  assert.equal(attempted.status, "unsupported");
  assert.equal(attempted.attempts[0].rechecked, false);
  assert.deepEqual(attempted.attempts[0].firstIssue, issue);
  const invalid = run({ steps: ["x=1", "x=2", "sin(x)=0"] });
  assert.equal(invalid.firstFailure.step, 3);
  assert.deepEqual(invalid.original.firstIssue, issue);
  assert.equal(invalid.fallback, undefined);
});

test("validates normalized proposals, checks full chains and stops at duplicates", () => {
  const wrong = [steps[0], "x=0"], fixed = ["(x^2-2)*(x-3)=0", "x^3-3x^2-2x+6=0"];
  const result = run({ replacements: [wrong, fixed, wrong] });
  assert.equal(result.status, "replacement_checked");
  assert.deepEqual(result.attempts.map(a => a.status), ["refuted", "exact_equivalence"]);
  assert.ok(result.attempts.every(a => a.rechecked && !a.chart));
  const duplicate = run({ replacements: [wrong, [steps[0], "x = 0"], fixed] });
  assert.equal(duplicate.stopReason, "duplicate");
  assert.equal(duplicate.attempts.length, 1);
  assert.equal(run({ replacements: [steps] }).attempts.length, 0);
  assert.throws(() => run({ replacements: Array(4).fill(wrong) }), /replacements/);
  assert.throws(() => run({ replacements: [["x=2", "2x=4"]] }), /original claim/);
  assert.throws(() => run({ replacements: [Array(2)] }), /replacement/);
  assert.throws(() => run({ steps: new Proxy(steps, {}) }), /steps/);
  const restricted = run({ assumptions: ["x>0"], replacements: [[steps[0], "x=3"], fixed] });
  assert.deepEqual(restricted.attempts.map(a => a.transitions[0].lostCount), [1, 0]);
  const forward = run({ direction: "implies", replacements: [[steps[0], "x=x"]] });
  assert.equal(forward.stopReason, "exact_implication");
  assert.match(forward.unresolved.join(" "), /implication/);
  for (const text of ["x+y=0", "sin(x)=0", "x^25=1", "x+1"]) {
    const bad = run({ replacements: [[steps[0], text]] });
    assert.equal(bad.status, "unsupported");
    assert.equal(bad.original.status, "refuted");
    assert.equal(bad.fallback, undefined);
    assert.ok(!bad.attempts.some(a => a.rechecked));
  }
});

test("integer domain and finite modes enforce the original bounds", () => {
  assert.equal(run({ range: [-4, 4] }).original.evidence, "integer_range");
  assert.equal(run({ domain: "integer", samples: [[2, 2]] }).original.evidence, "samples");
  assert.equal(run({ exact: false }).original.evidence, "rational_probes");
  for (const input of [
    { exact: 1 }, { exact: true, range: [-4, 4] }, { exact: true, samples: [[0, 1]] },
    { domain: "integer" }, { domain: "integer", samples: [[1, 2]] }, { domain: "complex" },
    { domain: "integer", range: [0, 2], exact: true },
  ]) assert.throws(() => run(input));
  const problem = { variables: ["x"], domain: "real", claim: steps[0], quantifier: "exists", assumptions: ["x>0"] };
  assert.deepEqual(corrected({ problem }).correction.solutionCells.map(s => s.root), ["r3", "r4"]);
  assert.throws(() => run({ problem, steps: ["x=2", "2x=4"] }), /First step/);
});

test("only an original partition limit permits default fallback", () => {
  const large = { steps: ["x^25=1", "x=1"] };
  const fallback = run(large);
  assert.equal(fallback.fallback.from, "real_cells");
  assert.equal(fallback.fallback.to, "rational_probes");
  assert.match(fallback.fallback.reason, /degree/);
  assert.equal(run({ ...large, exact: true }).status, "unsupported");
  for (const text of ["x^33=1", "x=1=2", "1/0=1", "x+y=0"]) {
    const invalid = run({ steps: [text, "x=1"] });
    assert.equal(invalid.status, "unsupported");
    assert.equal(invalid.fallback, undefined);
    assert.equal(invalid.firstFailure.step, 1);
  }
  const scale = 10n ** 22n;
  const comparisons = Array.from({ length: 15 }, (_, i) => `${scale}x<${BigInt(i + 1) * scale + 1n}`);
  const oversized = run({ steps: comparisons.slice(0, 10), assumptions: comparisons.slice(10) });
  assert.equal(oversized.status, "unsupported");
  assert.equal(oversized.fallback, undefined);
  assert.equal(oversized.correction, undefined);
});
