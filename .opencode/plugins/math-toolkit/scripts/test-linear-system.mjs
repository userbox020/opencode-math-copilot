import assert from "node:assert/strict";
import test from "node:test";
import { linearSystem } from "../lib/linear-system.js";

const q = (p, d = 1) => [String(p), String(d)];

function solve(names, constraints, status) {
  const variables = [...names];
  const result = linearSystem({ variables, constraints });
  assert.equal(result.status, status, result.reason);
  assert.deepEqual(result.variables, variables);
  assert.equal(result.rechecked, status !== "unsupported");
  assert.equal(result.unresolved.length === 0, result.rechecked);
  assert.ok(result.derivation.length <= 64);
  const json = JSON.stringify(result);
  assert.ok(Buffer.byteLength(json) < 36000);
  assert.deepEqual(JSON.parse(json), result);
  return result;
}

test("Gaussian elimination preserves variable order and exact rational coordinates", () => {
  const result = solve("yx", ["x/2+y/3=1", "x-y=1/2", "4y+6x=12"], "unique");
  assert.equal(result.rank, 2);
  assert.deepEqual(result.solution, [q(9, 10), q(7, 5)]);
  assert.ok(result.derivation.some(step => step.op === "add"));
  assert.deepEqual(solve("X", ["X/(-2) = 1/(2+1)"], "unique").solution, [q(-2, 3)]);
  assert.deepEqual(solve("x", ["9007199254740993x=9007199254740995"], "unique").solution,
    [q("9007199254740995", "9007199254740993")]);
});

test("redundant and zero equations give a particular point and independent free directions", () => {
  const result = solve("zxyw", ["x+2y=3", "2x+4y=6", "w=1", "1=1"], "parametric");
  assert.equal(result.rank, 2);
  assert.deepEqual(result.solution, [q(0), q(3), q(0), q(1)]);
  assert.deepEqual(result.parameters, [
    { name: "t1", variable: "z", direction: [q(1), q(0), q(0), q(0)] },
    { name: "t2", variable: "y", direction: [q(0), q(-2), q(1), q(0)] },
  ]);
  const all = solve("ab", ["a=a", "0=0"], "parametric");
  assert.equal(all.rank, 0);
  assert.equal(all.parameters.length, 2);
});

test("contradiction rows carry signed combinations of original numerators", () => {
  const result = solve("xy", ["x/2+y=1", "2x+4y=5"], "infeasible");
  assert.equal(result.rank, 1);
  assert.deepEqual(result.contradiction, {
    coefficients: [q(0), q(0)], relation: "=", rhs: q(1), multipliers: [q(-2), q(1)],
  });
  assert.equal(solve("x", ["0=1"], "infeasible").rank, 0);
  solve("xy", ["x=y", "x-y=1", "x<=9"], "infeasible");
});

test("mixed constraints handle strict and closed equality boundaries without claiming uniqueness", () => {
  const closed = solve("xy", ["x+y=1", "x≥1/3", "y≥2/3"], "feasible");
  assert.deepEqual(closed.witness, [q(1, 3), q(2, 3)]);
  assert.equal(closed.equalityRank, 1);
  assert.match(closed.scope, /witness only/);
  assert.equal(closed.solution, undefined);
  const open = solve("xy", ["x+y=1", "x>1/3", "y≥2/3"], "infeasible");
  assert.equal(open.contradiction.relation, "<");
  assert.deepEqual(open.contradiction.rhs, q(0));
  assert.deepEqual(open.contradiction.multipliers, [q(3), q(-1), q(-1)]);
  solve("x", ["2x=1", "x≤1/2"], "feasible");
  solve("x", ["2x=1", "x<1/2"], "infeasible");
  solve("x", ["x/(-2)<-1", "x<=2"], "infeasible");
  solve("x", ["0>0"], "infeasible");
});

test("Fourier-Motzkin back substitution handles narrow intervals, unbounded coordinates and strict chains", () => {
  const narrow = solve("x", ["x>0", "x<1/9007199254740993"], "feasible");
  assert.deepEqual(narrow.witness, [q(1, "18014398509481986")]);
  const unbounded = solve("wxyz", ["x>y", "y>=z", "z>2"], "feasible");
  assert.deepEqual(unbounded.witness, [q(0), q(5), q(4), q(3)]);
  const chain = solve("xyz", ["x<y", "y<=z", "z<=x"], "infeasible");
  assert.deepEqual(chain.contradiction.multipliers, [q(1), q(1), q(1)]);
  const gap = solve("xy", ["x+y>=5", "x<=2", "y<=2"], "infeasible");
  assert.equal(gap.contradiction.relation, "<=");
  assert.deepEqual(gap.contradiction.rhs, q(-1));
});

test("no silent dropping of holes, unsupported comparisons, nonlinearities or undeclared variables", () => {
  for (const constraint of ["x!=1", "x≠1", "x/x=1", "1/(1/x)=x", "x^0=1", "x/0=2",
    "x/(x+1)<0", "x^2=1", "xy=0", "z-z=0", "x+1", "x<1<2", "1=1+"]) {
    const result = solve("xy", ["x=0", "x=1", constraint], "unsupported");
    assert.equal(result.contradiction, undefined);
    assert.ok(result.reason);
  }
});

test("bounded inputs are dense own data fields, never getters or inherited values", () => {
  const args = { variables: ["x"], constraints: ["x=1"] };
  for (const bad of [null, {}, Object.create(args), { ...args, extra: true }, { ...args, [Symbol()]: 1 },
    { ...args, get constraints() { assert.fail("read getter"); } },
    ...[[], ["x", "x"], ["α"], ["xx"], [..."abcde"], new Array(1)].map(variables => ({ ...args, variables })),
    ...[[], [1], [" "], [" ".repeat(511) + "x=0"], Array(9).fill("x=1"),
      Object.assign(["x=0"], { extra: 1 }), Object.defineProperty([], "0", { enumerable: true,
        get() { assert.fail("read getter"); } })].map(constraints => ({ ...args, constraints })),
  ]) {
    assert.throws(() => linearSystem(bad), /only|own data|dense|ASCII|nonempty/);
  }
  solve("abcd", Array(8).fill("a=0".padEnd(512)), "parametric");
});

test("coefficient and projection caps return no conclusion, even for a feasible input", () => {
  assert.match(solve("x", ["(99999999999999999999)^6*x=0"], "unsupported").reason, /bits/);
  const rows = [1, 2, 4, 8].flatMap(t => {
    const lhs = `x+${t}y+${t ** 2}z+${t ** 3}w`;
    return [`${lhs}<=1`, `${lhs}>=-1`];
  });
  assert.match(solve("xyzw", rows, "unsupported").reason, /row limit/);
});
