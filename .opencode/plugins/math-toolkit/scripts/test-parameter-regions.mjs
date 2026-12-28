import assert from "node:assert/strict";
import test from "node:test";
import { parameterRegions } from "../lib/parameter-regions.js";
import { prepareProblem } from "../lib/problem.js";

const problem = (claim, extra) => ({ variables: ["x", "a"], domain: "real", quantifier: "solve", claim, ...extra });

function solve(claim, extra, status = "solved") {
  const result = parameterRegions({ problem: problem(claim, extra), parameter: "a" });
  const json = JSON.stringify(result);
  assert.ok(Buffer.byteLength(json) < 36000);
  assert.deepEqual(JSON.parse(json), result);
  assert.equal(result.status, status, result.reason ?? json);
  assert.equal(result.rechecked, status !== "unsupported");
  if (result.rechecked) {
    assert.ok(result.derivation.every(step => step.checked && step.reason));
    const replay = result.derivation.find(step => step.rule === "original_recheck");
    assert.equal(replay.checkedCells, 2 * result.roots.length + 1);
    assert.equal(replay.included + replay.omitted, result.cellCount);
    assert.equal(replay.included, result.admittedCellCount);
    assert.equal(result.admittedCellCount, result.branches.length);
    assert.equal(replay.eligibleCellCount, result.eligibleCellCount);
    assert.equal(replay.undefinedCellCount, result.branches.filter(b => b.kind === "undefined").length);
    assert.equal(replay.eligibleCellCount + replay.undefinedCellCount, replay.included);
    assert.equal(result.emptyDomain, result.eligibleCellCount === 0);
    assert.equal(new Set(result.branches.map(b => JSON.stringify(b.when))).size, result.branches.length);
    for (const { checked, set, reason, condition, fiber, solutions } of result.branches) {
      assert.ok(checked && set && reason && condition);
      assert.ok(solutions.every(s => typeof s === "string"));
      assert.equal(fiber.endpoints.length, fiber.points.length);
      assert.equal(fiber.intervals.length, fiber.points.length + 1);
    }
  } else {
    assert.deepEqual(result.branches, []);
    assert.ok(result.unresolved.length);
  }
  return result;
}

const sets = result => result.branches.map(b => b.set);
const kinds = result => result.branches.map(b => b.kind);

test("weak and strict inequalities reverse on negative slopes and test the zero slope", () => {
  const weak = solve("(a-1)x<=a^2-1");
  assert.deepEqual(weak.branches.map(b => b.condition), ["a < 1", "a = 1", "1 < a"]);
  assert.deepEqual(sets(weak), ["[a + 1, +infinity)", "all real values", "(-infinity, a + 1]"]);
  assert.deepEqual(weak.branches[0].fiber, {
    endpoints: [{ value: "a + 1", numerator: ["1", "0", "-1"], denominator: ["1", "-1"] }],
    points: [true], intervals: [false, true],
  });
  assert.deepEqual(sets(solve("(a-1)x>a^2-1")), ["(-infinity, a + 1)", "no real solution", "(a + 1, +infinity)"]);
  assert.deepEqual(sets(solve("ax<1")), ["((1)/(a), +infinity)", "all real values", "(-infinity, (1)/(a))"]);
  assert.deepEqual(sets(solve("ax>=1")), ["(-infinity, (1)/(a)]", "no real solution", "[(1)/(a), +infinity)"]);
  assert.deepEqual(kinds(solve("ax!=a")), ["except", "none", "except"]);
});

test("rational equation splits at degree drop and at collision with a pole", () => {
  const result = solve("(a*x-1)/(x-1)=0");
  assert.deepEqual(result.roots.map(r => r.point), [["0", "1"], ["1", "1"]]);
  assert.deepEqual(kinds(result), ["one", "none", "one", "none", "one"]);
  assert.deepEqual(result.branches[2].fiber.points, [null, true]);
  assert.deepEqual(result.branches[3].fiber.points, [null]);
  assert.deepEqual(result.branches[4].fiber.points, [true, null]);
  assert.deepEqual(result.branches[4].solutions, ["(1)/(a)"]);
  assert.ok(result.exclusions.some(t => t.includes("x - 1")));
});

test("identity, false and everywhere undefined remain distinct even after simplification", () => {
  const identity = solve("(x-a)/(x-a)=1");
  assert.deepEqual(sets(identity), ["all real values except a"]);
  assert.deepEqual(identity.branches[0].fiber.points, [null]);
  const falseClaim = solve("(x-a)/(x-a)=0");
  assert.deepEqual(kinds(falseClaim), ["none"]);
  assert.deepEqual(falseClaim.branches[0].fiber.intervals, [false, false]);
  assert.deepEqual(falseClaim.branches[0].fiber.points, [null]);
  const parameterPole = solve("(x-a)/(a-1)=0");
  assert.deepEqual(kinds(parameterPole), ["one", "undefined", "one"]);
  assert.deepEqual(parameterPole.branches[1].fiber.intervals, [null, null]);
  assert.deepEqual(kinds(solve("a/a=1")), ["all", "undefined", "all"]);
  assert.deepEqual(kinds(solve("0=0")), ["all"]);
  assert.deepEqual(kinds(solve("1=0")), ["none"]);
});

test("a restriction to a pole retains its explanation but leaves the domain empty", () => {
  const restricted = solve("x/(a-1)=2", { assumptions: ["a=1"] }, "incomplete");
  assert.deepEqual(kinds(restricted), ["undefined"]);
  assert.equal(restricted.admittedCellCount, 1);
  assert.equal(restricted.eligibleCellCount, 0);
  assert.equal(restricted.emptyDomain, true);
  assert.match(restricted.unresolved[0], /undefined for every real x/);
  assert.deepEqual(restricted.roots, [{ id: "r1", point: ["1", "1"] }]);
  assert.deepEqual(restricted.branches[0].when, { kind: "root", root: "r1" });
  assert.equal(restricted.branches[0].condition, "a = 1");
  assert.equal(restricted.derivation.at(-1).omitted, 2);
  const hidden = solve("(a*x)^0=1", { assumptions: ["a=0"] }, "incomplete");
  assert.equal(hidden.eligibleCellCount, 0);
  assert.deepEqual(kinds(hidden), ["undefined"]);
});

test("mixed domains count only defined fibers, including defined but false claims", () => {
  const mixed = solve("x/(a-1)=2");
  assert.deepEqual(kinds(mixed), ["one", "undefined", "one"]);
  assert.deepEqual(mixed.branches.map(b => b.condition), ["a < 1", "a = 1", "1 < a"]);
  assert.equal(mixed.admittedCellCount, 3);
  assert.equal(mixed.eligibleCellCount, 2);
  assert.equal(mixed.emptyDomain, false);
  const defined = solve("(a*x-1)/(x-1)=0", { assumptions: ["a=1"] });
  assert.deepEqual(kinds(defined), ["none"]);
  assert.deepEqual(defined.branches[0].fiber.points, [null]);
  assert.deepEqual(defined.branches[0].fiber.intervals, [false, false]);
  assert.equal(defined.admittedCellCount, 1);
  assert.equal(defined.eligibleCellCount, 1);
  assert.equal(defined.emptyDomain, false);
});

test("reciprocals and zeroth powers preserve hidden holes and their collisions", () => {
  assert.deepEqual(kinds(solve("1/(1/(x-a))=0")), ["none"]);
  assert.deepEqual(sets(solve("(x-a)^0*(x-1)^0=1")), [
    "all real values except a, 1", "all real values except a", "all real values except 1, a",
  ]);
  assert.deepEqual(kinds(solve("(a*x)^0=1")), ["except", "undefined", "except"]);
  const hidden = solve("1/(1/a)*x>=0");
  assert.deepEqual(kinds(hidden), ["interval", "undefined", "interval"]);
  assert.ok(hidden.exclusions.length >= 2);
});

test("rational inequalities order both cuts, handle equality and exclude poles", () => {
  assert.deepEqual(sets(solve("(x-a)/(x-1)<=0")), ["[a, 1)", "no real solution", "(1, a]"]);
  assert.deepEqual(sets(solve("(x-a)/(x-1)>0")), [
    "(-infinity, a) union (1, +infinity)", "all real values except a", "(-infinity, 1) union (a, +infinity)",
  ]);
  assert.deepEqual(sets(solve("x/a<0")), ["(0, +infinity)", "undefined for every real value", "(-infinity, 0)"]);
  assert.deepEqual(sets(solve("1/(a*x-1)>0")), ["(-infinity, (1)/(a))", "no real solution", "((1)/(a), +infinity)"]);
});

test("irrational degeneracies and collisions use isolators, not approximate coordinates", () => {
  const degenerate = solve("(a^2-2)x>=1");
  assert.deepEqual(degenerate.rootPolynomial, ["1", "0", "-2"]);
  assert.ok(degenerate.roots.every(r => r.lower && r.upper && !r.point));
  assert.deepEqual(kinds(degenerate), ["interval", "none", "interval", "none", "interval"]);
  const collide = solve("(x-a^2)/(x-2)=0", { assumptions: ["a^2=2"] });
  assert.deepEqual(kinds(collide), ["none", "none"]);
  assert.deepEqual(collide.branches.map(b => b.condition), ["a = r1", "a = r2"]);
});

test("parameter assumptions omit false and undefined cells, including contradictory domains", () => {
  const restricted = solve("x>=a", { assumptions: ["1/(1/a)>=0", "2a<=1"] });
  assert.deepEqual(restricted.branches.map(b => b.condition), ["0 < a < 1/2", "a = 1/2"]);
  assert.ok(restricted.exclusions.length);
  const empty = solve("x<a", { assumptions: ["a<0", "a>=0"] }, "incomplete");
  assert.equal(empty.emptyDomain, true);
  assert.deepEqual(empty.branches, []);
  assert.ok(empty.unresolved.length);
  assert.deepEqual(sets(solve("x<a", { assumptions: ["1=1"] })), ["(-infinity, a)"]);
});

test("declared roles, problem identity, open labels and unsupported shapes fail closed", () => {
  const spec = problem("Y/t>1", { variables: ["t", "Y"], obligations: ["Review the model"] });
  const { problemId } = prepareProblem(spec);
  const result = parameterRegions({ parameter: "t", problem: spec, problemId });
  assert.equal(result.problemId, problemId);
  assert.equal(result.variable, "Y");
  assert.equal(result.status, "incomplete");
  assert.deepEqual(result.labels, spec.obligations);
  assert.deepEqual(result.unresolved, spec.obligations);
  assert.throws(() => parameterRegions({ parameter: "t", problem: spec, problemId: "wrong" }), /problemId/);
  assert.throws(() => parameterRegions({ parameter: "t", problem: spec, steps: [] }), /data fields/);
  for (const claim of ["(x^2-a)^0=1", "1/(x^2-a)=0", "x^2<a", "x=a/0", "x=sqrt(a)", "a^25=1", "x=b"]) {
    const failure = solve(claim, { obligations: spec.obligations }, "unsupported");
    assert.deepEqual(failure.labels, spec.obligations);
  }
  for (const extra of [{ assumptions: ["x>0"] }, { domain: "integer" }, { quantifier: "forall" }]) {
    solve("x<a", extra, "unsupported");
  }
});
