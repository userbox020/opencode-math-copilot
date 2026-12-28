import assert from "node:assert/strict";
import { counterexample } from "../lib/counterexample.js";
import { prepareProblem } from "../lib/problem.js";

const base = { variables: ["x"], domain: "real", quantifier: "forall", claim: "x^2>0" };
function run(claim, fields = {}, options = {}) {
  const problem = { ...base, claim, ...fields };
  const result = counterexample({ problem, ...options });
  assert.equal(result.problemId, prepareProblem(problem).problemId);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 18000);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.equal(result.rechecked, result.status === "found");
  assert.equal(!!result.witness, result.rechecked);
  if (result.status !== "unsupported") {
    assert.equal(result.checkedCount, result.eligibleCount + result.excludedCount);
    assert.equal(result.excludedCount, result.assumptionExcludedCount + result.undefinedCount);
    assert.equal(result.minimization.global, false);
    assert.equal(result.counterexampleCount > 0, result.rechecked);
  }
  return result;
}

const zero = run("x^2>0");
assert.equal(zero.status, "found");
assert.equal(zero.exhaustive, true);
assert.deepEqual(zero.witness.point, ["0", "1"]);
assert.equal(zero.checkedCount, 3);
assert.equal(zero.counterexampleCount, 1);
assert.deepEqual(run("x^2>0", {}, { problemId: zero.problemId }), zero);
assert.deepEqual(run("x>=0").witness.point, ["-1", "1"]);
assert.deepEqual(run("x^2=0").witness.point, ["1", "1"]);
assert.deepEqual(run("x<=37").witness.point, ["38", "1"]);
assert.deepEqual(run("x^2<=2").witness.point, ["2", "1"]);
assert.deepEqual(run("3x!=2").witness.point, ["2", "3"]);
assert.deepEqual(run("x>=1", { assumptions: ["x>0"] }).witness.point, ["1", "2"]);
assert.deepEqual(run("x<=0", { assumptions: ["100000x<1"] }).witness.point, ["1", "100001"]);
assert.deepEqual(run("x<=0", { assumptions: ["3x>1", "2x<1"] }).witness.point, ["2", "5"]);
assert.deepEqual(run("x<=0", { assumptions: ["x>100000000000000000000"] }).witness.point,
  ["100000000000000000001", "1"]);
assert.deepEqual(run("x!=999999999999999999999").witness.point, ["999999999999999999999", "1"]);

const isolated = run("x^2!=2");
assert.equal(isolated.status, "found");
assert.equal(isolated.counterexampleCount, 2);
assert.equal(isolated.witness.point, undefined);
assert.deepEqual(isolated.witness.polynomial, ["1", "0", "-2"]);
const squareSign = ([p, q]) => BigInt(p) ** 2n - 2n * BigInt(q) ** 2n;
assert.ok(squareSign(isolated.witness.lower) > 0n && squareSign(isolated.witness.upper) < 0n);
const positive = run("(x^2-2)^2>0", { assumptions: ["1/x>0", "3x>4", "5x<8"] });
assert.equal(positive.counterexampleCount, 1);
assert.ok(squareSign(positive.witness.lower) < 0n && squareSign(positive.witness.upper) > 0n);
const restricted = run("x<1", { assumptions: ["x^2=2", "x>0"] });
assert.equal(restricted.eligibleCount, 1);
assert.ok(restricted.witness.polynomial);
assert.deepEqual(run("(x^2-2)(x-37)!=0").witness.point, ["37", "1"]);

for (const claim of ["x^2>=0", "x/x=1", "(1/(x^2-2))^0=1", "1/(1/x)!=0"]) {
  const result = run(claim);
  assert.equal(result.status, "none");
  assert.equal(result.exhaustive, true);
}
assert.equal(run("(x^2-2)/(x^2-2)=1").undefinedCount, 2);
assert.equal(run("x!=0", { assumptions: ["1/(1/x)=x"] }).status, "none");
assert.equal(run("x^2!=2", { assumptions: ["(x^2-2)^0=1"] }).status, "none");
assert.equal(run("x>=0", { assumptions: ["x>0", "x<0"] }).status, "empty_domain");
const holes = run("1/(x^2-2)>0", { assumptions: ["x^2=2"] });
assert.equal(holes.status, "empty_domain");
assert.equal(holes.undefinedCount, 2);
assert.equal(holes.eligibleCount, 0);
assert.deepEqual(run("x^2>=0", { obligations: ["external lemma"] }).unresolved, ["external lemma"]);

const integer = { domain: "integer" };
const missed = run("x!=37", integer);
assert.equal(missed.status, "not_found_in_bounds");
assert.equal(missed.exhaustive, false);
assert.equal(missed.checkedCount, 7);
assert.ok(missed.unresolved.length);
assert.deepEqual(run("x!=37", integer, { ranges: [[37, 40]] }).witness.point, ["37", "1"]);
assert.equal(run("x>=0", { ...integer, assumptions: ["x<-10"] }).status, "not_found_in_bounds");
assert.equal(run("x^2!=2", {}, { ranges: [[-2, 2]] }).status, "not_found_in_bounds");
assert.equal(run("x>=1", { assumptions: ["x>0"] }, { ranges: [[0, 2]] }).checkedCount, 3);
const two = { variables: ["x", "y"] };
const box = run("x!=y", { ...integer, ...two }, { ranges: [[-3, 3], [-1, 2]] });
assert.equal(box.checkedCount, 28);
assert.equal(box.counterexampleCount, 4);
assert.deepEqual(box.witness.tuple, [[0, 1], [0, 1]]);
const edge = run("x+y<5", { ...integer, ...two }, { ranges: [[1, 2], [-2, 3]] });
assert.deepEqual(edge.witness.tuple, [[2, 1], [3, 1]]);
const guarded = run("1/(1/(x-y))!=0", { ...integer, ...two });
assert.equal(guarded.undefinedCount, 7);
assert.equal(guarded.status, "not_found_in_bounds");
const half = run("x+y!=1", { ...two, assumptions: ["x=y"] });
assert.equal(half.grid.checkedCount, 49);
assert.equal(half.samples.checkedCount, 16);
assert.equal(half.checkedCount, 65);
assert.equal(half.grid.counterexampleCount, 0);
assert.equal(half.samples.counterexampleCount, 1);
assert.deepEqual(half.witness.tuple, [[1, 2], [1, 2]]);
assert.equal(run("x+y!=1", { ...two, assumptions: ["x=y"] }, { ranges: [[0, 1], [0, 1]] }).status,
  "not_found_in_bounds");
assert.equal(run("a+b+c+d>=0", { variables: ["a", "b", "c", "d"] }).checkedCount, 7 ** 4 + 5 ** 4 - 3 ** 4);

for (const quantifier of ["exists", "solve"]) assert.equal(run("x=1", { quantifier }).status, "unsupported");
assert.equal(run("x^25+x=0").status, "unsupported");
assert.equal(run("x=x", integer, { ranges: [[0, 10000]] }).checkedCount, 10001);
assert.equal(run("(x+1)^16>0", integer, { ranges: [[0, 10000]] }).status, "unsupported");
assert.throws(() => counterexample({ problem: base, problemId: "wrong" }), /problemId/);
assert.throws(() => counterexample({ problem: { ...base, ...two }, ranges: [[0, 100], [0, 100]] }), /10001/);
for (const ranges of [undefined, null, [], [[0]], [[0, 1], [1, 2]], [[1, 0]], [[0, 1.5]], [[0, Infinity]],
  [[0, 10001]], [[-1000001, -1000000]], [[0, "1"]], [Array(2)], Object.assign([[0, 1]], { extra: 0 })]) {
  assert.throws(() => counterexample({ problem: base, ranges }));
}
let touched = false;
const accessor = { enumerable: true, get() { touched = true; return base; } };
for (const input of [
  Object.create({ problem: base }), { problem: base, unknown: 1 }, { problem: base, problemId: undefined },
  Object.defineProperty({}, "problem", accessor), Object.defineProperty({ problem: base }, "ranges", accessor),
  { problem: base, ranges: [Object.defineProperty([0, 1], 0, accessor)] },
  { problem: Object.defineProperty({ ...base }, "claim", accessor) },
  { problem: base, ranges: new Proxy([[0, 1]], { get() { touched = true; } }) },
  new Proxy({ problem: base }, { ownKeys() { touched = true; } }),
]) assert.throws(() => counterexample(input));
assert.equal(touched, false);
console.log("Counterexample tests passed.");
