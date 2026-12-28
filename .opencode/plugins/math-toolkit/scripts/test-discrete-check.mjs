import assert from "node:assert/strict";
import test from "node:test";
import { discreteCheck } from "../lib/discrete-check.js";

const division = { kind: "divisibility", dividend: -42, divisor: 7 };
const binomial = { kind: "binomial", identity: "symmetry", n: 6, k: 2 };
const sum = { kind: "sum", expression: "1/x", range: [1, 3] };
const sequence = { kind: "sequence", expression: "x^2/3", range: [0, 3], property: "increasing" };
const probability = { kind: "probability", weights: [[1, 6], [0, 3], [2, 6], [1, 2]], event: [2, 0] };

function check(input, status = "verified") {
  const result = discreteCheck(input);
  assert.equal(result.status, status, JSON.stringify(result));
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.ok(result.method && result.kind && result.scope);
  if (status === "unsupported") assert.ok(result.unresolved[0]);
  else assert.match(result.scope, /only/);
  return result;
}

function reject(base, ...patches) {
  for (const patch of patches) check({ ...base, ...patch }, "unsupported");
}

test("signed divisibility gives exact quotient and remainder for the supplied pair", () => {
  assert.equal(check(division).quotient, "-6");
  assert.equal(check({ ...division, dividend: 0, divisor: -1_000_000 }).remainder, "0");
  const result = check({ ...division, dividend: -43, divisor: -7 }, "refuted");
  assert.equal(result.quotient, "6");
  assert.equal(result.remainder, "-1");
  reject(division, { divisor: 0 }, { divisor: false }, { dividend: -1_000_001 }, { dividend: 1.5 });
});

test("binomial identities compare both sides only for supplied indices, including end terms", () => {
  for (const [patch, value] of [
    [{}, "15"], [{ n: 0, k: 0 }, "1"],
    [{ identity: "pascal", n: 4, k: 2 }, "10"],
    [{ identity: "pascal", n: 4, k: 0 }, "1"],
    [{ identity: "pascal", n: 4, k: 5 }, "1"],
    [{ identity: "vandermonde", m: 3, k: 7 }, "36"],
    [{ identity: "vandermonde", m: 0, k: 2 }, "15"],
    [{ identity: "vandermonde", m: 256, n: 256, k: 512 }, "1"],
    [{ n: 60, k: 30 }, "118264581564861424"],
  ]) {
    const result = check({ ...binomial, ...patch });
    assert.equal(result.left, value);
    assert.equal(result.right, value);
    assert.match(result.scope, /indices only/);
  }
  reject(binomial, { identity: "other" }, { n: -1 }, { k: 7 }, { k: -1 }, { n: 257 }, { m: 0 },
    { identity: "pascal", m: undefined }, { identity: "vandermonde" },
    { identity: "vandermonde", m: 257 }, { identity: "vandermonde", m: 2, k: 9 });
});

test("finite rational sums distinguish computation from an equality check", () => {
  const result = check(sum, "computed");
  assert.deepEqual(result.value, ["11", "6"]);
  assert.equal(result.checkedCount, 3);
  assert.match(result.scope, /finite closed integer range only/);
  assert.deepEqual(check({ ...sum, expected: [22, 12] }).expected, result.value);
  check({ ...sum, expected: [2, 1] }, "refuted");
  check({ ...sum, range: [-3, -1], expected: [-11, 6] });
  check({ ...sum, expression: "1/2", range: [0, 1000], expected: [1001, 2] });
  assert.deepEqual(check({ ...sum, expression: "x^4", range: [1_000_000, 1_000_000] }, "computed").value,
    ["1000000000000000000000000", "1"]);
});

test("successive rational differences distinguish strict and weak monotonicity", () => {
  assert.equal(check(sequence).differenceCount, 3);
  const result = check({ ...sequence, range: [-1, 1] }, "refuted");
  assert.deepEqual(result.witness, { indices: [-1, 0], values: [["1", "3"], ["0", "1"]], difference: ["-1", "3"] });
  check({ ...sequence, expression: "1/(x+1)", property: "decreasing" });
  for (const property of ["nonincreasing", "nondecreasing"]) check({ ...sequence, expression: "2", property });
  for (const property of ["increasing", "decreasing"]) check({ ...sequence, expression: "2", property }, "refuted");
  reject(sequence, { property: "strict" }, { property: "constructor" }, { range: [1, 1] });
});

test("original domain holes cannot disappear, even after an earlier failing difference", () => {
  for (const expression of ["(x-2)/(x-2)", "1/(1/(x-2))", "(x-2)^0", "0/(x-2)"]) {
    const result = check({ ...sum, expression, expected: [3, 1] }, "unsupported");
    assert.deepEqual(result.witness, { x: 2 });
  }
  const later = check({ ...sequence, expression: "-x + 0/(x-3)" }, "unsupported");
  assert.deepEqual(later.witness, { x: 3 });
  check({ ...sum, expression: "x/x", expected: [3, 1] });
});

test("expression, rational, range, work and bit limits fail closed", () => {
  reject(sum, { expression: "x=1" }, { expression: "x+y" }, { expression: "1/0" },
    { expression: "process.exit()" }, { expression: "1000001*x" }, { expression: "x^33" },
    { range: [1, 1002] }, { range: [2, 1] }, { range: [0, 1_000_001] }, { range: [0, 1.5] },
    { expected: [1, 0] }, { expected: [1, -2] }, { expected: [1_000_001, 3] }, { expected: undefined });
  const work = check({ ...sum, expression: "(x+2)^32/(x+1)^32", range: [0, 1000] }, "unsupported");
  assert.match(work.unresolved[0], /work budget/);
  const bits = check({ ...sum, expression: "1/x^32", range: [1, 200] }, "unsupported");
  assert.match(bits.unresolved[0], /4096 bits/);
});

test("probability uses normalized exact weights and distinct zero-based indices", () => {
  const result = check(probability, "computed");
  assert.equal(result.outcomeCount, 4);
  assert.equal(result.eventCount, 2);
  assert.deepEqual(result.value, ["1", "2"]);
  assert.deepEqual(result.totalWeight, ["1", "1"]);
  check({ ...probability, expected: [2, 4] });
  check({ ...probability, expected: [1, 3] }, "refuted");
  check({ ...probability, event: [], expected: [0, 1] });
  check({ ...probability, weights: Array(64).fill([1, 64]), event: [63], expected: [1, 64] });
  reject(probability, { weights: [] }, { weights: Array(65).fill([1, 65]) },
    { weights: [[-1, 2], [1, 2], [1, 1]] }, { weights: [[1, 3], [1, 3], [1, 3_000]] },
    { weights: [[1, 3], [1, 3], [1, 0]] }, { event: [-1] }, { event: [4] }, { event: [1, 1] },
    { event: [0.5] }, { event: ["1"] }, { expected: [1, 1, 2] });
});

test("reject missing, surplus, mixed variants and non-data input without invoking it", () => {
  for (const input of [null, [], {}, { kind: "toString" }, { kind: "sum", range: [1, 2] },
    Object.create(division), { ...division, [Symbol()]: 0 }]) check(input, "unsupported");
  reject(division, { expected: [1, 1] }, { n: 4 });
  reject(binomial, { range: [1, 2] });
  reject(sum, { property: "increasing" }, { extra: true }, { range: [, 2] }, { expected: Object.assign([1, 2], { x: 0 }) });
  reject(sequence, { expected: [1, 1] });
  reject(probability, { normalize: true }, { event: Array(1) });
  let invoked = false;
  const getter = { enumerable: true, get() { invoked = true; return 1; } };
  check(Object.defineProperty({ ...division }, "divisor", getter), "unsupported");
  reject(sum, { range: Object.defineProperty([0, 2], 0, getter) });
  check(new Proxy(division, { getPrototypeOf() { invoked = true; return Object.prototype; } }), "unsupported");
  assert.equal(invoked, false);
});
