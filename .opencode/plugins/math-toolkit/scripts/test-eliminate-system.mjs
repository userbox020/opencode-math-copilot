import assert from "node:assert/strict";
import test from "node:test";
import { compile } from "../lib/algebra.js";
import { construct } from "../lib/construct.js";
import { eliminateSystem } from "../lib/eliminate-system.js";
import { system } from "../lib/system.js";

const xy = ["x", "y"];
function run(constraints, status = "solved", variables = xy) {
  const e = eliminateSystem({ variables, constraints });
  assert.equal(e.status, status, e.reason);
  assert.deepEqual(e.variables, variables);
  assert.deepEqual(e.constraints, constraints);
  assert.equal(e.rechecked, status !== "unsupported");
  assert.equal(e.unresolved.length > 0, status === "unsupported");
  assert.ok(Buffer.byteLength(JSON.stringify(e)) < 36000);
  if (e.rechecked) {
    assert.equal(e.checkedCount, 2 * e.roots.length + (e.branches?.length ?? 1));
    for (const c of e.solutionCells) {
      for (const i of c.kind === "root" ? [c.root] : [c.left, c.right]) {
        if (i !== null) assert.equal(e.roots[i].branch, c.branch);
      }
    }
    for (const tuple of e.tuples ?? []) {
      const bindings = Object.fromEntries(variables.map((v, i) => [v, tuple[i].map(Number)]));
      for (const text of constraints) assert.equal(compile(text, true).evaluate(bindings)?.holds, true);
    }
  }
  return e;
}

const integers = pairs => pairs.map(pair => pair.map(n => [String(n), "1"]));
const circle = "x^2+y^2=25";
test("circle and product: complete ordered tuples and a replayable one-variable reduction", () => {
  const expected = integers([[-4, -3], [-3, -4], [3, 4], [4, 3]]);
  for (const constraints of [[circle, "x*y=12"], ["12=xy", circle]]) {
    assert.equal(system({ variables: xy, constraints }).status, "unsupported");
    for (const variables of [xy, ["y", "x"]]) {
      const [t, z] = variables;
      const e = run(constraints, "solved", variables);
      assert.deepEqual(e.parameters, [t]);
      assert.deepEqual(e.substitution, { [z]: `12/${t}` });
      assert.deepEqual(e.tuples, expected);
      assert.equal(e.reductions.length, 1);
      const [{ variable, claim, assumptions }] = e.reductions;
      assert.equal(variable, t);
      assert.equal(claim, circle.replace(z, `(12/${t})`));
      assert.deepEqual(assumptions, [`${t}!=0`]);
      const child = construct({ variable, expression: claim, assumptions });
      assert.equal(child.rechecked, true);
      assert.equal(child.solutionCells.length, 4);
      assert.deepEqual(e.undefinedCells, [{ kind: "root", root: 2 }]);
    }
  }
});

test("empty, repeated and irrational intersections; asymmetric variable order", () => {
  assert.deepEqual(run([circle, "xy=13"], "infeasible").tuples, []);
  assert.deepEqual(run(["xy=4", "x^2+y^2=8"]).tuples, integers([[-2, -2], [2, 2]]));
  const e = run(["xy=1", "x^2+y^2=3", "x>0"]);
  assert.equal(Object.hasOwn(e, "tuples"), false);
  assert.equal(e.solutionCells.length, 2);
  assert.ok(e.rootPolynomial.length > 1);
  for (const cell of e.solutionCells) {
    const root = e.roots[cell.root];
    assert.ok(root.lower && root.upper && !root.point);
  }
  assert.deepEqual(run(["uv=6", "u^2=4", "v>0"], "solved", ["v", "u"]).tuples, integers([[3, 2]]));
  assert.deepEqual(run(["(x^2+1)*y=1", "x^2=1", "x<0"]).tuples, [[["-1", "1"], ["1", "2"]]]);
  const shifted = run(["1-x^2=(2*x-1)*y", "x^2=4", "y>0"]);
  assert.deepEqual(shifted.tuples, [[["-2", "1"], ["3", "5"]]]);
  assert.deepEqual(shifted.reductions[0].assumptions, ["2*x-1!=0", "x^2=4"]);
});

test("changing pivot and denominator signs, inequalities and original holes", () => {
  const e = run(["1=(x-1)*y", "1/(y-1)>0"]);
  assert.deepEqual(e.roots.map(r => r.point), [["1", "1"], ["2", "1"]]);
  assert.deepEqual(e.solutionCells, [{ kind: "interval", left: 0, right: 1 }]);
  assert.equal(e.undefinedCells.length, 2);
  assert.equal(Object.hasOwn(e, "tuples"), false);
  assert.deepEqual(run(["xy=1", "y<0", "x>=-1"]).solutionCells, [
    { kind: "root", root: 0 }, { kind: "interval", left: 0, right: 1 },
  ]);
  const holes = run(["(xy-12)/(x-3)=0", circle, "1/(1/(y+4))=y+4", "(x+4)^0=1"]);
  assert.equal(holes.exclusions.length, 4);
  assert.deepEqual(holes.tuples, integers([[4, 3]]));
  assert.equal(holes.reductions.length, 1);
  const [{ variable, claim, assumptions }] = holes.reductions;
  assert.equal(variable, "x");
  assert.deepEqual(assumptions.slice(0, 4), ["x!=0", "x-3!=0", "4*x+12!=0", "x+4!=0"]);
  assert.equal(construct({ variable, expression: claim, assumptions }).solutionCells.length, 1);
  run(["xy=1", "1/(xy-1)>0"], "infeasible");
  run(["xy=1", "y!=1/x"], "infeasible");
});

test("exceptional lines retained disjointly, even when the pivot cancels", () => {
  const e = run(["x*y=x", "x^2+y^2=1"]);
  assert.deepEqual(e.branches.map(b => b.when), ["x!=0", "x=0"]);
  assert.deepEqual(e.tuples, integers([[0, -1], [0, 1]]));
  assert.deepEqual(e.solutionCells.map(c => c.branch), [1, 1]);
  assert.deepEqual(e.reductions.map(r => [r.variable, r.branch]), [["x", 0], ["y", 1]]);
  const lines = run(["(x^2-1)*(y-2)=0", "y^2=4", "x^2>=1"]);
  assert.equal(lines.branches.length, 3);
  assert.equal(Object.hasOwn(lines, "tuples"), false);
  assert.deepEqual(lines.solutionCells.map(c => c.branch), [0, 0, 1, 1, 2, 2]);
  assert.deepEqual(lines.solutionCells.slice(0, 2).map(c => c.kind), ["interval", "interval"]);
  const half = run(["(2*x-1)*y=0", "y^2=1", "y>0"]);
  assert.deepEqual(half.tuples, [[["1", "2"], ["1", "1"]]]);
  const excluded = run(["(x*y-x)/x=0", "y^2=4"], "infeasible");
  assert.equal(excluded.branches.length, 2);
  assert.ok(excluded.undefinedCells.some(c => c.branch === 1));
});

test("fail closed without a suitable pivot or a complete exceptional-line check", () => {
  for (const constraints of [
    ["x^2+y^2=1"], ["xy>0", "y!=1"], ["xy=1", "x=z"], ["x+y=1"],
    ["(x^2-2)*y=0", "y^2=1"], ["(x^2+1)*y=1", "y^17=1"], ["xy=1", "1/0=1"],
  ]) {
    const e = run(constraints, "unsupported");
    assert.deepEqual(e.solutionCells, []);
    assert.equal(Object.hasOwn(e, "tuples"), false);
    assert.deepEqual(e.reductions, []);
  }
  run(["xy=z"], "unsupported", ["x", "y", "z"]);
  const nested = Array.from({ length: 7 }, (_, i) =>
    "1/(".repeat(22) + "x+".repeat(40) + (i + 1) + ")".repeat(22) + ">0");
  assert.equal(run(["xy=1", ...nested], "unsupported").exclusionsOmitted, true);
  assert.throws(() => eliminateSystem({ variables: xy, constraints: ["xy=1"], domain: "integer" }));
  let accessed = false;
  const hostile = Object.defineProperty([], 0, { enumerable: true, get() { accessed = true; return "xy=1"; } });
  assert.throws(() => eliminateSystem({ variables: xy, constraints: hostile }));
  assert.equal(accessed, false);
});
