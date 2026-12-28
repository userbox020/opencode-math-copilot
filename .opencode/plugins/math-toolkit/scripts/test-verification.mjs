import assert from "node:assert/strict";
import test from "node:test";
import { compute } from "../lib/compute.js";
import { verify as verifyDirect } from "../lib/verification.js";

const run = verification => compute({}, { operation: "verify", verification });
const verify = v => JSON.parse(run(v));
const expr = (numerator, relation = "=", denominator) =>
  denominator === undefined ? { numerator, relation } : { numerator, relation, denominator };
const integers = (...xs) => xs.map(x => [x, 1]);
const points = rows => rows.map(row => row.point);
const statuses = report => report.results.map(row => row.status);
const zero = expr([1, 0]);
const always = expr([0]);

test("all six comparisons respect negative denominators, zeros and poles", () => {
  const candidates = [[0, 1], [1, 2], [3, 4], [1, 1], [3, 2]];
  // (2x-1)/(x-1) takes values 1, 0, -2, undefined, 4 respectively.
  for (const [relation, matches] of Object.entries({
    "=": [1], "!=": [0, 2, 4], "<": [2], "<=": [1, 2], ">": [0, 4], ">=": [0, 1, 4],
  })) {
    const r = verify({ mode: "candidates", candidates, constraints: [expr([2, -1], relation, [1, -1])] });
    assert.deepEqual(statuses(r), candidates.map((_, i) =>
      i === 3 ? "undefined" : matches.includes(i) ? "satisfied" : "violated"), relation);
    assert.deepEqual(r.accepted, matches.map(i => candidates[i]), relation);
  }
});

test("normalized duplicates retain their first index and the original denominator hole", () => {
  const v = { mode: "candidates", constraints: [expr([1, 0, -1], "=", [1, -1])],
    candidates: [[-2, 2], [3, 3], [-4, 4], [1, 1], [1, 2], [0, 5]] };
  const r = verify({ ...v, integerOnly: true, assumptions: [expr([1, 0], "!=")] });
  assert.deepEqual(points(r.results), [[-1, 1], [1, 1], [-1, 1], [1, 1], [1, 2], [0, 1]]);
  assert.deepEqual(statuses(r), ["satisfied", "undefined", "satisfied", "undefined", "excluded", "excluded"]);
  assert.deepEqual([r.results[2].duplicateOf, r.results[3].duplicateOf, r.duplicateCount], [0, 1, 2]);
  assert.equal(r.results[4].reason, "non_integer");
  assert.equal(r.results[5].group, "assumptions");
  assert.deepEqual(r.accepted, integers(-1));
  assert.deepEqual([r.status, r.completeness], ["partially_correct", "not_established"]);
  assert.deepEqual(r.correction.proposed, integers(-1));
  assert.equal(r.correction.rechecked, true);
  const valid = verify({ ...v, candidates: [[-2, 2], [-3, 3]] });
  assert.deepEqual([valid.status, valid.completeness, valid.duplicateCount], ["accepted", "not_established", 1]);
  const invalid = verify({ ...v, candidates: integers(1) });
  assert.deepEqual([invalid.status, invalid.correction.rechecked], ["rejected", false]);
});

test("duplicate verdicts and corrected points are independent before serialization", () => {
  const v = { mode: "solutions", constraints: [expr([1, 0], "prime")], range: [2, 4],
    candidates: [[2, 1], [6, 3], [4, 1], [8, 2], [12, 3]] };
  const r = verifyDirect(v);
  assert.equal(r.status, "partially_correct");
  assert.deepEqual(r.results[1], { ...r.results[0], duplicateOf: 0 });
  for (const row of r.results.slice(3)) assert.deepEqual(row, { ...r.results[2], duplicateOf: 2 });
  assert.equal(r.correction.rechecked, true);
  r.results[0].point[0] = 0;
  r.results[3].factor = 0;
  r.correction.proposed[0][0] = 0;
  r.correction.proposed[1][0] = 0;
  assert.deepEqual(r.results[1].point, [2, 1]);
  assert.equal(r.results[2].factor, 2);
  assert.equal(r.results[4].factor, 2);
  assert.deepEqual(r.accepted, integers(2));
  assert.deepEqual(r.missing, integers(3));
  assert.notEqual(r.range, v.range);
  assert.deepEqual(v.candidates[0], [2, 1]);
});

test("degree-12 integer evaluation preserves signs and exact prime bounds", () => {
  const polynomial = [1, -999999, ...Array(10).fill(0), -1];
  const v = { mode: "candidates", candidates: integers(-1000000, 999999, 1000000) };
  assert.deepEqual(statuses(verify({ ...v, constraints: [expr([1], ">", polynomial)] })),
    ["satisfied", "violated", "satisfied"]);
  assert.throws(() => verifyDirect({ ...v, constraints: [expr(polynomial, "prime")] }), RangeError);
});

test("1000(x-1)^12 distinguishes a tiny positive rational from exact zero", () => {
  const polynomial = [1, -12, 66, -220, 495, -792, 924, -792, 495, -220, 66, -12, 1].map(n => n * 1000);
  const v = { mode: "candidates", candidates: [[999999, 1000000], [1000000, 1000000]] };
  assert.deepEqual(statuses(verify({ ...v, constraints: [expr(polynomial, ">")] })), ["satisfied", "violated"]);
  assert.deepEqual(statuses(verify({ ...v, constraints: [expr(polynomial)] })), ["violated", "satisfied"]);
});

test("solution coverage is independent of extraneous answers and rechecks the corrected set", () => {
  const v = { mode: "solutions", constraints: [expr([1, 0, -4, 0], "=", [1, -2])], range: [-2, 2] };
  const r = verify({ ...v, candidates: integers(0, 1, 2) });
  assert.deepEqual(statuses(r), ["satisfied", "violated", "undefined"]);
  assert.deepEqual([r.status, r.completeness], ["partially_correct", "incomplete_in_range"]);
  assert.deepEqual([r.solutionCount, r.undefinedCount, r.missingCount], [2, 1, 1]);
  assert.deepEqual(r.missing, integers(-2));
  assert.deepEqual(r.accepted, integers(0));
  assert.equal(r.correction.rechecked, true);
  const corrected = verify({ ...v, candidates: r.correction.proposed });
  assert.deepEqual([corrected.status, corrected.completeness, corrected.missingCount], ["accepted", "complete_in_range", 0]);
  assert.deepEqual(corrected.accepted.toSorted(([a], [b]) => a - b), integers(-2, 0));
  const extra = verify({ ...v, candidates: [...integers(-2, 0, 3), [1, 2]] });
  assert.deepEqual([extra.status, extra.completeness], ["partially_correct", "complete_in_range"]);
  assert.deepEqual(statuses(extra).slice(2), ["excluded", "excluded"]);
});

test("empty solution sets and correction limits use true totals, not the eight displayed examples", () => {
  const v = { mode: "solutions", constraints: [zero], range: [1, 3], candidates: [] };
  const empty = verify(v);
  assert.deepEqual([empty.status, empty.completeness, empty.solutionCount], ["accepted", "complete_in_range", 0]);
  const wrong = verify({ ...v, candidates: integers(1) });
  assert.deepEqual([wrong.status, wrong.completeness], ["rejected", "complete_in_range"]);
  assert.deepEqual(wrong.correction.proposed, []);
  assert.equal(wrong.correction.rechecked, true);
  const all = { ...v, constraints: [always], range: [1, 32] };
  const limit = verify(all);
  assert.deepEqual([limit.missingCount, limit.correction.proposed.length, limit.correction.rechecked], [32, 32, true]);
  assert.deepEqual(limit.missing, integers(1, 2, 3, 4, 5, 6, 7, 8));
  assert.equal(verify({ ...all, candidates: limit.correction.proposed }).status, "accepted");
  const over = verify({ ...all, range: [1, 33], candidates: limit.correction.proposed });
  assert.deepEqual([over.solutionCount, over.missingCount, over.correction.rechecked], [33, 1, false]);
  assert.equal(over.correction.unresolved, "solution_count_exceeds_limit");
});

test("counterexamples must satisfy all assumptions and have a defined conclusion", () => {
  const v = { mode: "counterexample", range: [-3, 3], constraints: [expr([1, 0, -5], ">=")],
    assumptions: [expr([1, 0], ">="), expr([1], ">", [1, -1])] };
  const r = verify(v);
  assert.deepEqual([r.checkedCount, r.eligibleCount, r.excludedCount, r.counterexampleCount], [7, 2, 5, 1]);
  assert.equal(r.status, "counterexample_found");
  assert.deepEqual(points(r.witnesses), integers(2));
  assert.equal(r.correction.rechecked, false);
  const none = verify({ ...v, range: [-3, 1] });
  assert.deepEqual([none.status, none.eligibleCount, none.witnesses], ["no_eligible_points", 0, []]);
  const pole = verify({ ...v, range: [2, 2], constraints: [zero, expr([1], ">", [1, -2])] });
  assert.deepEqual([pole.status, pole.undefinedCount, pole.counterexampleCount], ["partial_domain", 1, 0]);
  assert.deepEqual(points(pole.undefinedPoints), integers(2));
  assert.deepEqual(pole.witnesses, []);
});

test("prime witnesses include an exact factor; fractional and negative values are not prime", () => {
  const r = verify({ mode: "counterexample", range: [0, 40], constraints: [expr([1, 1, 41], "prime")] });
  assert.deepEqual([r.checkedCount, r.counterexampleCount, r.witnesses[0].factor], [41, 1, 41]);
  assert.deepEqual(points(r.witnesses), integers(40));
  const controls = verify({ mode: "candidates", constraints: [expr([1, 0], "prime")],
    candidates: [...integers(-3, 0, 1), [5, 2], [6, 3], [1000000, 1]] });
  assert.deepEqual(statuses(controls), ["violated", "violated", "violated", "violated", "satisfied", "violated"]);
});

test("prime checks report the least divisor through the upper bound and require exact integrality", () => {
  const v = { mode: "candidates", constraints: [expr([1, 0], "prime")] };
  const r = verify({ ...v, candidates: integers(2, 3, 4, 45, 77, 997 ** 2, 999983, 1000000) });
  assert.deepEqual(r.accepted, integers(2, 3, 999983));
  assert.deepEqual(r.results.map(row => row.factor), [undefined, undefined, 2, 3, 7, 997, undefined, 2]);
  const scaled = verify({ ...v, constraints: [expr([2, 0], "prime")], candidates: [[3, 2], [9, 2]] });
  assert.deepEqual(scaled.accepted, [[3, 2]]);
  assert.equal(scaled.results[1].factor, 3);
  const fractional = verify({ ...v, constraints: [expr([1, 1000000], "prime")], candidates: [[1, 2]] });
  assert.equal(fractional.results[0].reason, "not_prime");
});

test("poles precede prime errors but earlier failures and duplicates never hide them", () => {
  const v = { mode: "candidates", candidates: [[1, 1], [2, 2]],
    constraints: [zero, expr([1, 1000000], "prime")] };
  const pole = verifyDirect({ ...v, constraints: [...v.constraints, expr([1], "=", [1, -1])] });
  assert.deepEqual(pole.results[1], { point: [1, 1], status: "undefined", index: 2,
    reason: "denominator_zero", group: "constraints", duplicateOf: 0 });
  assert.throws(() => verifyDirect(v), /Prime check requires integer values <= 1000000/);
  assert.throws(() => verifyDirect({ ...v, candidates: [[0, 1], [0, 2], [1, 1]] }), RangeError);
});

test("integer scans and rational samples have separate evidence and bounded witness lists", () => {
  const v = { mode: "counterexample", constraints: [expr([1, -1, 0], ">=")] };
  const range = verify({ ...v, range: [0, 1] });
  assert.deepEqual([range.evidence, range.status, range.checkedCount], ["integer_range", "none_in_range", 2]);
  const sample = verify({ ...v, samples: [[2, 4], [1, 2]] });
  assert.deepEqual([sample.evidence, sample.status, sample.counterexampleCount], ["samples", "counterexample_found", 2]);
  assert.deepEqual(points(sample.witnesses), [[1, 2], [1, 2]]);
  const many = verify({ ...v, constraints: [zero], range: [0, 10000] });
  assert.deepEqual([many.checkedCount, many.counterexampleCount], [10001, 10000]);
  assert.deepEqual(points(many.witnesses), integers(1, 2, 3, 4, 5, 6, 7, 8));
});

test("step direction distinguishes loss, weakening, and equal-sized but different sets", () => {
  const v = { mode: "step", direction: "implies", range: [-2, 2],
    before: [expr([1, -1, 0])], after: [expr([1, -1])] };
  const division = verify(v);
  assert.deepEqual([division.status, division.lostCount, division.gainedCount], ["step_refuted", 1, 0]);
  assert.deepEqual(points(division.lost), integers(0));
  assert.equal(division.correction.rechecked, false);
  const square = { ...v, before: [expr([1, -2])], after: [expr([1, 0, -4])] };
  const forward = verify(square);
  assert.deepEqual([forward.status, forward.lostCount, forward.gainedCount], ["none_in_range", 0, 1]);
  assert.deepEqual(points(forward.gained), integers(-2));
  const equivalent = verify({ ...square, direction: "equivalent" });
  assert.equal(equivalent.status, "step_refuted");
  assert.ok(equivalent.correction.actions.includes("filter_extraneous_roots"));
  const swap = verify({ ...v, before: [zero] });
  assert.deepEqual([swap.status, swap.lostCount, swap.gainedCount], ["step_refuted", 1, 1]);
  assert.deepEqual(points(swap.lost), integers(0));
  assert.deepEqual(points(swap.gained), integers(1));
  assert.ok(swap.correction.actions.includes("restore_lost_branch"));
  assert.ok(!swap.correction.actions.includes("filter_extraneous_roots"));
});

test("forward gains require filtering only when they admit an original pole, even beyond eight examples", () => {
  const v = { mode: "step", direction: "implies", range: [-1, 1],
    before: [expr([1], ">", [1, 0])], after: [expr([1], "!=", [1, 0])] };
  const shared = verify(v);
  assert.deepEqual([shared.status, shared.undefinedCount, shared.domainChangeCount], ["partial_domain", 1, 0]);
  assert.deepEqual(points(shared.gained), integers(-1));
  assert.ok(shared.correction.actions.includes("retain_original_denominator_restrictions"));
  assert.ok(!shared.correction.actions.includes("filter_extraneous_roots"));

  const late = verify({ ...v, range: [-8, 1], after: [always] });
  assert.deepEqual([late.status, late.gainedCount, late.domainChangeCount], ["partial_domain", 9, 1]);
  assert.deepEqual(points(late.gained), integers(-8, -7, -6, -5, -4, -3, -2, -1));
  assert.deepEqual(points(late.domainChanges), integers(0));
  assert.ok(late.correction.actions.includes("filter_extraneous_roots"));
});

test("a removable hole admits a new root unless the shared domain excludes it", () => {
  const v = { mode: "step", direction: "equivalent", samples: [[2, 2], [0, 1]],
    before: [expr([1, -2, 1], "=", [1, -1])], after: [expr([1, -1])] };
  const r = verify(v);
  assert.deepEqual([r.status, r.undefinedCount, r.domainChangeCount, r.gainedCount], ["step_refuted", 1, 1, 1]);
  assert.deepEqual(points(r.domainChanges), integers(1));
  assert.deepEqual(points(r.gained), integers(1));
  const shared = verify({ ...v, assumptions: [expr([1, -1], "!=")] });
  assert.deepEqual([shared.status, shared.excludedCount, shared.domainChangeCount, shared.gainedCount],
    ["none_in_samples", 1, 0, 0]);
});

test("reject malformed, unsupported and cross-mode requests rather than silently passing", () => {
  const v = { mode: "candidates", candidates: integers(0), constraints: [zero] };
  const scan = { mode: "counterexample", constraints: [zero] };
  const step = { mode: "step", before: [zero], after: [always], direction: "implies" };
  const range = [0, 1], samples = integers(0);
  const invalid = [
    null, {}, { ...v, mode: "unknown" }, { ...v, extra: true }, { ...v, integerOnly: 1 },
    { ...v, range }, { ...v, samples }, { ...v, mode: "solutions" }, { ...v, mode: "solutions", range, integerOnly: false },
    scan, { ...scan, samples, range }, { ...scan, range, candidates: [] }, { ...scan, samples: [] },
    step, { ...step, samples, range }, { ...step, range, direction: "both" }, { ...step, range, constraints: [zero] },
    { ...step, range, before: [] }, { ...step, range, after: [null] }, { ...v, assumptions: [] },
    ...[[1, 0], [0, 10001], [-1000001, -1000000], [0, 0.5], [0], Array(2)].map(range => ({ ...scan, range })),
    ...[[], Array(1), Array(33).fill([0, 1]), [[0]], [[0, 0]], [[1, -1]], [[1, 1000001]],
      [[-1000001, 1]], [[0.5, 1]], [["0", 1]], [[, 1]], [null]].map(candidates => ({ ...v, candidates })),
    ...[[], Array(1), Array(9).fill(zero), [zero, null], [{ ...zero, typo: 1 }], [expr([0], "==")],
      [expr([])], [expr(Array(14).fill(0))], [expr([1, , 0])], [expr([true])], [expr([1000001])],
      [expr([0], "=", null)], [expr([0], "=", [])], [expr([2], "prime", [1])]].map(constraints => ({ ...v, constraints })),
    { ...v, candidates: integers(1000000), constraints: [expr([1, 1], "prime")] },
  ];
  for (const request of invalid) assert.match(run(request), /^Verification error: .+/, JSON.stringify(request));
});
