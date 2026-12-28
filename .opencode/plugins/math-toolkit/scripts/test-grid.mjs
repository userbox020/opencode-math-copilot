import assert from "node:assert/strict";
import test from "node:test";
import { grid } from "../lib/grid.js";

const tuple = (...values) => values.map(n => [n, 1]);
const triples = {
  variables: ["a", "b", "c"], constraints: ["a^2 + b^2 = c^2"],
  ranges: [[1, 10], [1, 10], [1, 10]],
};
const single = { variables: ["x"], constraints: ["x > 0"], ranges: [[-1, 1]] };

function counts(r) {
  assert.equal(r.checkedCount, r.eligibleCount + r.excludedCount);
  assert.equal(r.eligibleCount, r.solutionCount + r.counterexampleCount + r.undefinedCount);
  for (const [key, count] of [["solutions", r.solutionCount], ["witnesses", r.counterexampleCount],
    ["undefinedPoints", r.undefinedCount]]) {
    assert.equal(r[key].length + (r.omitted[key] ?? 0), count);
    assert.ok(r[key].length <= 8);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  return [r.checkedCount, r.excludedCount, r.undefinedCount, r.solutionCount, r.counterexampleCount];
}

test("ordered positive Pythagorean triples, with and without exact swap reduction", () => {
  const full = grid(triples);
  assert.equal(full.status, "solutions_found");
  assert.equal(full.coverage, "integer_grid");
  assert.deepEqual(counts(full), [1000, 0, 0, 4, 996]);
  assert.deepEqual(full.solutions.map(row => row.tuple), [
    tuple(3, 4, 5), tuple(4, 3, 5), tuple(6, 8, 10), tuple(8, 6, 10),
  ]);
  const reduced = grid({ ...triples, symmetry: true });
  assert.deepEqual(reduced.swap, ["a", "b"]);
  assert.equal(reduced.evaluatedCount, 550);
  assert.deepEqual(counts(reduced), counts(full));
  assert.deepEqual(reduced.solutions, full.solutions);
  assert.deepEqual(reduced.witnesses, full.witnesses);
});

test("sample order, variable order, unreduced rationals and repeated samples are preserved", () => {
  const tuples = [
    [[1, 3], [2, 6]], [[-1, 2], [-1, 3]], [[0, 1], [1, 2]], [[1, 3], [2, 6]],
  ];
  const r = grid({ variables: ["y", "x"], constraints: ["x/y >= 1"], tuples,
    goal: "counterexample", symmetry: true });
  assert.deepEqual(counts(r), [4, 0, 1, 2, 1]);
  assert.equal(r.coverage, "samples");
  assert.equal(r.evaluatedCount, 4);
  assert.equal(r.status, "counterexample_found");
  assert.deepEqual(r.solutions.map(row => row.tuple), [tuples[0], tuples[3]]);
  assert.deepEqual(r.witnesses[0].tuple, tuples[1]);
  assert.deepEqual(r.undefinedPoints[0].tuple, tuples[2]);
});

test("all comparisons must be defined, even after an earlier failure", () => {
  for (const constraints of [["x != 0", "x/x = 1"], ["x/x = 1", "x != 0"]]) {
    const r = grid({ ...single, constraints, goal: "counterexample" });
    assert.deepEqual(counts(r), [3, 0, 1, 2, 0]);
    assert.equal(r.status, "partial_domain");
    assert.deepEqual(r.undefinedPoints, [{ tuple: tuple(0) }]);
  }
  const both = grid({ ...single, constraints: ["1/x > 0"] });
  assert.deepEqual(counts(both), [3, 0, 1, 1, 1]);
  assert.equal(both.status, "partial_domain");
  assert.deepEqual(both.witnesses[0].tuple, tuple(-1));
});

test("assumptions must all be defined and true, across all declared variables", () => {
  const args = { variables: ["x", "y"], ranges: [[-1, 1], [-1, 1]],
    assumptions: ["1/x > 0", "y != 0"], constraints: ["x > 0", "y > 0"] };
  assert.deepEqual(counts(grid(args)), [9, 7, 0, 1, 1]);
  const empty = grid({ ...args, assumptions: ["1/x > 1"] });
  assert.deepEqual(counts(empty), [9, 9, 0, 0, 0]);
  assert.equal(empty.status, "no_eligible_points");
  assert.equal(grid({ ...single, constraints: ["x > 1"] }).status, "none_in_grid");
  assert.equal(grid({ variables: ["x"], constraints: ["x = x"], goal: "counterexample",
    tuples: [tuple(0)] }).status, "none_in_samples");
});

test("symmetry weights include excluded orbits, stabilize previews and preserve diagonal counts", () => {
  const args = { variables: ["x", "y"], ranges: [[-6, 6], [-6, 6]],
    assumptions: ["x+y >= 0"], constraints: ["(x-y)^2 > 0"] };
  const full = grid(args);
  const r = grid({ ...args, symmetry: true });
  assert.deepEqual(counts(r), [169, 78, 0, 84, 7]);
  assert.equal(r.evaluatedCount, 91);
  assert.deepEqual(r.solutions, full.solutions);
  assert.deepEqual(r.witnesses, full.witnesses);
  assert.deepEqual(r.omitted, { solutions: 76 });
});

test("unequal ranges, asymmetric predicates or assumptions and original guards block the swap", () => {
  const args = { variables: ["x", "y"], ranges: [[-1, 1], [-1, 1]], constraints: ["x+y>0"] };
  for (const change of [
    { ranges: [[0, 2], [-1, 1]] }, { constraints: ["x-y > 0"] },
    { assumptions: ["x > 0"] }, { constraints: ["(1/x)^0 = 1"] },
    { constraints: ["x+y>0", "x > 0"] },
  ]) {
    const r = grid({ ...args, ...change, symmetry: true });
    assert.equal(r.evaluatedCount, 9);
    assert.equal(r.symmetryApplied, false);
    assert.deepEqual(r, grid({ ...args, ...change }));
  }
});

test("closed endpoint, product, sample, degree and work limits", () => {
  assert.deepEqual(counts(grid({ ...single, ranges: [[990000, 1000000]] })), [10001, 0, 0, 10001, 0]);
  assert.equal(grid({ variables: ["x"], constraints: ["x<0"],
    tuples: Array(64).fill([[-1000000, 1000000]]) }).solutionCount, 64);
  assert.throws(() => grid({ ...triples, ranges: [[1, 10], [1, 100], [1, 11]] }), /10001/);
  assert.throws(() => grid({ ...single, constraints: ["x^13 >= 0"] }), /degree/i);
  assert.throws(() => grid({ ...single, ranges: [[0, 10000]],
    constraints: Array(8).fill("x^12 >= 0") }), /work budget/);
});

test("invalid shapes, undeclared variables, noncomparisons and ambiguous domains fail closed", () => {
  const { ranges, ...base } = single;
  for (const invalid of [
    {}, { ranges, tuples: [tuple(1)] }, { ranges: [] }, { ranges: [[2, 1]] },
    { ranges: [[0, 1.5]] }, { ranges: [[-1000001, 0]] }, { ranges: [[0, 1], [1, 2]] },
    { tuples: [] }, { tuples: Array(65).fill(tuple(1)) }, { tuples: [tuple(1, 2)] },
    { tuples: [[[1, 0]]] }, { tuples: [[[1, -1]]] }, { tuples: [[[1, 1000001]]] },
    { tuples: [[[1.5, 2]]] }, { tuples: [[1]] },
  ]) assert.throws(() => grid({ ...base, ...invalid }));
  for (const invalid of [
    { variables: [] }, { variables: ["x", "x"], ranges: [[1, 2], [1, 2]] },
    { variables: ["x", "a", "b", "c", "d"], ranges: Array(5).fill([0, 1]) },
    { variables: ["xy"] }, { variables: ["α"] }, { constraints: [] }, { assumptions: [] },
    { assumptions: ["y=0"] }, { constraints: ["x=0", "y=y"] }, { constraints: ["x+1"] },
    { assumptions: ["x"] }, { constraints: Array(9).fill("x=0") }, { goal: "all" },
    { symmetry: 1 }, { extra: 1 },
  ]) assert.throws(() => grid({ ...single, ...invalid }));
});
