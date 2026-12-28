import assert from "node:assert/strict";
import { system } from "../lib/system.js";

const xy = ["x", "y"];
function run(constraints, variables = xy, status = "solved") {
  const result = system({ variables, constraints });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 40000);
  assert.equal(result.status, status, result.reason);
  assert.equal(result.rechecked, status !== "unsupported");
  assert.equal(result.unresolved.length > 0, status === "unsupported");
  return result;
}
const points = result => result.solutionCells.map(cell => {
  assert.equal(cell.kind, "root");
  return result.roots[cell.root].point;
});

assert.deepEqual(run(["x+y=3", "x-y=1"], xy, "unique").solution, [["2", "1"], ["1", "1"]]);
run(["x+y+z=1"], ["x", "y", "z"], "parametric");
run(["x+y<1", "x>0"], xy, "feasible");
run(["x+y<1", "x+y>=1"], xy, "infeasible");

const intersection = run(["y=x^2", "x+y=2"]);
assert.equal(intersection.method, "polynomial_substitution");
assert.deepEqual(intersection.parameters, ["x"]);
assert.deepEqual(intersection.substitution, { y: "x^2" });
assert.deepEqual(points(intersection), [["-2", "1"], ["1", "1"]]);
assert.equal(intersection.checkedCount, 5);
const product = run(["xy=0", "x+y=1"]);
assert.deepEqual(product.substitution, { y: "-x + 1" });
assert.deepEqual(points(product), [["0", "1"], ["1", "1"]]);
assert.deepEqual(points(run(["y=(x+1)^2", "y=0"])), [["-1", "1"]]);
assert.deepEqual(points(run(["2B=A^2", "2A(B-1)=0", "A^2<2"], ["B", "A"])), [["0", "1"]]);
assert.deepEqual(points(run(["2y=x+1", "y^2=1/9"])), [["-5", "3"], ["-1", "3"]]);
assert.deepEqual(points(run(["y=x^2", "y=-1"], xy, "infeasible")), []);
const algebraic = run(["y=x^2", "y=2", "x>0"]);
assert.deepEqual(algebraic.rootPolynomial, ["1", "0", "-2", "0"]);
assert.deepEqual(algebraic.solutionCells, [{ kind: "root", root: 2 }]);
assert.equal(algebraic.roots[2].point, undefined);
assert.ok(algebraic.roots[2].lower && algebraic.roots[2].upper);
assert.deepEqual(run(["y=x^2"]).solutionCells, [{ kind: "interval", left: null, right: null }]);
assert.deepEqual(points(run(["x^2=4", "x!=2"], ["x"])), [["-2", "1"]]);

// Negative pivot; denominator signs matter on either side of each pole.
const signs = run(["x^2+1=2y", "1/(2y-2)>0", "x≤2"]);
assert.deepEqual(signs.substitution, { y: "(x^2 + 1)/2" });
assert.deepEqual(signs.roots.map(root => root.point), [["-1", "1"], ["1", "1"], ["2", "1"]]);
assert.deepEqual(signs.solutionCells, [
  { kind: "interval", left: null, right: 0 }, { kind: "interval", left: 1, right: 2 },
  { kind: "root", root: 2 },
]);
assert.deepEqual(signs.undefinedCells, [{ kind: "root", root: 0 }, { kind: "root", root: 1 }]);
const holes = run(["y=x^2", "1/(1/y)=y", "(x-1)^0=1"]);
assert.equal(holes.undefinedCells.length, 2);
assert.ok(holes.solutionCells.every(cell => cell.kind === "interval"));
assert.ok(holes.exclusions.length >= 2);
assert.deepEqual(points(run(["y=x^2+(x-1)^0", "y=2"])), [["-1", "1"]]);
const none = run(["y=x^2", "1/(y-x^2)>0"], xy, "infeasible");
assert.deepEqual(none.undefinedCells, [{ kind: "interval", left: null, right: null }]);

const axes = run(["-3xy=0"]);
assert.equal(axes.method, "zero_product");
assert.deepEqual(axes.branches.map(b => b.when), ["x = 0", "x != 0"]);
assert.deepEqual(axes.branches.map(b => b.substitution), [{ x: "0" }, { y: "0" }]);
assert.deepEqual(axes.solutionCells, [
  { branch: 0, kind: "interval", left: null, right: null },
  { branch: 1, kind: "interval", left: null, right: 0 },
  { branch: 1, kind: "interval", left: 0, right: null },
]);
const both = run(["xy=0", "x^2+y^2=1"]);
assert.deepEqual(points(both), [["-1", "1"], ["1", "1"], ["-1", "1"], ["1", "1"]]);
assert.deepEqual(both.solutionCells.map(c => both.roots[c.root].branch), [0, 0, 1, 1]);
const restricted = run(["xy=0", "1/y>0"]);
assert.deepEqual(restricted.solutionCells, [{ branch: 0, kind: "interval", left: 0, right: null }]);
run(["xy=0", "x!=0", "y!=0"], xy, "infeasible");

for (const constraints of [
  ["xy=1"], ["(x+1)y=0"], ["x^2+y^2=1"], ["x^2-y^2=0", "xy>0"],
  ["y=x^2", "y^17=1"], ["y=x^25", "x=y"], ["y=x^2", "x/z=1"],
  ["y=x^2", "x"], ["y=x^2", "1/2x=1"], ["y=x^2", "sin(x)=0"], ["y=x^2", "1/0=1"],
]) run(constraints, xy, "unsupported");
run(["y=x^2", "x+y=z"], ["x", "y", "z"], "unsupported");
for (const args of [
  { variables: [] }, { variables: ["x", "x"] }, { variables: ["α"] }, { variables: ["ab"] },
  { variables: ["a", "b", "c", "d", "e"] }, { constraints: [] }, { constraints: Array(9).fill("x=0") },
  { constraints: Array(1) }, { constraints: [null] }, { constraints: ["x".repeat(513)] },
  { range: [0, 1] }, { domain: "integer" },
]) assert.throws(() => system({ variables: xy, constraints: ["x=0"], ...args }));
assert.throws(() => system({}));
let accessed = false;
const hostile = Object.defineProperty([], 0, { enumerable: true, get() { accessed = true; return "x=1"; } });
assert.throws(() => system({ variables: xy, constraints: hostile }));
assert.throws(() => system(new Proxy({}, { ownKeys() { accessed = true; return []; } })));
assert.equal(accessed, false);

console.log("Exact real system checks passed.");
