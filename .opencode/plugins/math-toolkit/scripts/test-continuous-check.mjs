import assert from "node:assert/strict";
import test from "node:test";
import { continuousCheck } from "../lib/continuous-check.js";

function check(input, status) {
  const result = continuousCheck(input);
  assert.equal(result.status, status, JSON.stringify(result));
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.ok(result.method && result.scope && Array.isArray(result.exclusions));
  if (status === "unsupported") assert.ok(result.unresolved.length);
  return result;
}

const derivative = expression => ({ kind: "derivative", expression });
const monotone = (expression, property) => ({ kind: "monotonicity", expression, property });
const zero = [0, 1], one = [1, 1], two = [2, 1], half = [1, 2];

test("quotient rule computes exact polynomial, rational and constant derivatives", () => {
  assert.deepEqual(check(derivative("x^3/2 - x"), "computed").result,
    { numerator: ["3", "0", "-2"], denominator: ["2"] });
  assert.deepEqual(check(derivative("(2*x+1)/(x-1)"), "computed").result,
    { numerator: ["-3"], denominator: ["1", "-2", "1"] });
  for (const expression of ["0", "2/3", "x-x", "x/x", "x^0"]) {
    const result = check({ ...derivative(expression), expectedExpression: "0" }, "verified");
    assert.deepEqual(result.result.numerator, ["0"]);
  }
  check({ ...derivative("x^-2"), expectedExpression: "-2/x^3" }, "verified");
  check({ ...derivative("(x+1)/(x-1)"), expectedExpression: "-2/(x-1)^2" }, "verified");
  const wrong = check({ ...derivative("x^3"), expectedExpression: "3*x" }, "refuted");
  assert.deepEqual(wrong.witness.coefficients, ["3", "-3", "0"]);
});

test("identity holds only if the candidate covers the entire original domain", () => {
  for (const expression of ["1/(1/x)", "(x*x)/x", "x*x^0"]) {
    const report = check({ ...derivative(expression), expectedExpression: "1" }, "verified");
    assert.deepEqual(report.exclusions.includes("x != 0"), true);
    check({ ...derivative(expression), expectedExpression: "x/x" }, "verified");
  }
  const lost = check({ ...derivative("x"), expectedExpression: "x/x" }, "refuted");
  assert.equal(lost.witness.kind, "lost_domain_point");
  assert.deepEqual(lost.witness.cell.point, ["0", "1"]);
  const irrational = check({ ...derivative("x"), expectedExpression: "(x^2-2)^0" }, "refuted");
  assert.equal(irrational.witness.cell.kind, "root");
  assert.equal(irrational.witness.cell.point, undefined);
  check({ ...derivative("x"), expectedExpression: "(x^2+1)/(x^2+1)" }, "verified");
});

test("strict monotonicity allows isolated zero derivatives but not constant intervals", () => {
  const report = check(monotone("x^3", "increasing"), "verified");
  assert.deepEqual(report.evidence.derivativeSigns, [1, 0]);
  check(monotone("-x^3", "decreasing"), "verified");
  check(monotone("x^2", "nondecreasing"), "refuted");
  check(monotone("x", "nonincreasing"), "refuted");
  for (const property of ["nondecreasing", "nonincreasing"]) check(monotone("7", property), "verified");
  for (const property of ["increasing", "decreasing"]) {
    const report = check(monotone("7", property), "refuted");
    assert.equal(report.witness.derivativeSign, 0);
    assert.equal(report.witness.cell.kind, "interval");
  }
});

test("exact closed intervals include rational endpoints and exclude outside cells", () => {
  const parabola = monotone("(2*x-1)^2", "increasing");
  const report = check({ ...parabola, interval: [[2, 4], two] }, "verified");
  assert.deepEqual(report.interval, [["1", "2"], ["2", "1"]]);
  check({ ...parabola, interval: [[499999, 1000000], two] }, "refuted");
  check({ ...parabola, property: "decreasing", interval: [[-5, 3], half] }, "verified");
  for (const interval of [[one, half], [half, [2, 4]], [one], [one, [1, 0]]]) {
    check({ ...parabola, interval }, "unsupported");
  }
});

test("no derivative-sign inference across poles, removable holes or undefined endpoints", () => {
  for (const expression of ["1/x", "1/(1/x)", "x^0", "1/(x^2-2)"]) {
    const report = check(monotone(expression, "decreasing"), "unsupported");
    assert.equal(report.witness.kind, "undefined");
    assert.ok(report.exclusions.length);
  }
  const reciprocal = monotone("1/(2*x-1)", "decreasing");
  for (const interval of [[half, one], [zero, half], [zero, one]]) {
    const report = check({ ...reciprocal, interval }, "unsupported");
    assert.deepEqual(report.witness.cell.point, ["1", "2"]);
  }
  check({ ...reciprocal, interval: [one, two] }, "verified");
});

test("dot products are reduced decimal pairs even beyond safe integer arithmetic", () => {
  const dot = { kind: "dot", points: [half, [-2, 3]], other: [[3, 5], [3, 4]] };
  assert.deepEqual(check(dot, "computed").result, ["-1", "5"]);
  check({ ...dot, expected: [-2, 10] }, "verified");
  check({ ...dot, expected: zero }, "refuted");
  const large = Array(32).fill([1000000, 999999]);
  assert.deepEqual(check({ kind: "dot", points: large, other: large }, "computed").result,
    ["32000000000000", "999998000001"]);
  const fractions = [[1, 999983], [1, 999979], [1, 999961]];
  const [a, b, c] = fractions.map(pair => BigInt(pair[1]));
  assert.deepEqual(check({ kind: "dot", points: fractions, other: [one, one, one] }, "computed").result,
    [String(a*b + a*c + b*c), String(a*b*c)]);
});

test("rectangular matrix products verify every entry and identify mismatches", () => {
  const product = {
    kind: "matrix_product", leftMatrix: [[half, one, zero], [one, zero, two]],
    rightMatrix: [[two, half], [one, [-1, 4]], [zero, [1, 3]]],
  };
  assert.deepEqual(check(product, "computed").result, [
    [["2", "1"], ["0", "1"]], [["2", "1"], ["7", "6"]],
  ]);
  check({ ...product, expectedMatrix: [[two, zero], [two, [14, 12]]] }, "verified");
  const wrong = check({ ...product, expectedMatrix: [[two, zero], [one, [7, 6]]] }, "refuted");
  assert.deepEqual(wrong.witness, { row: 2, column: 1, actual: ["2", "1"], expected: ["1", "1"] });
  const six = Array(6).fill(Array(6).fill(one));
  check({ kind: "matrix_product", leftMatrix: six, rightMatrix: six }, "computed");
});

test("shape, field, grammar and arithmetic limits fail closed", () => {
  const dot = { kind: "dot", points: [one], other: [one] };
  const matrix = { kind: "matrix_product", leftMatrix: [[one]], rightMatrix: [[one]] };
  for (const input of [
    null, {}, { kind: "constructor" }, { kind: "derivative" }, { ...derivative("x"), other: [] },
    { ...derivative("x"), expectedExpression: undefined }, { ...derivative("x"), expectedExpression: "y" },
    monotone("x", "strict"), { ...monotone("x", "increasing"), interval: undefined },
    { ...dot, points: [] }, { ...dot, other: [one, one] }, { ...dot, expected: undefined },
    { ...dot, points: Array(33).fill(one), other: Array(33).fill(one) },
    { ...matrix, leftMatrix: [] }, { ...matrix, leftMatrix: [[]] }, { ...matrix, leftMatrix: [[one], [one, one]] },
    { ...matrix, rightMatrix: [[one], [one]] }, { ...matrix, expectedMatrix: [[one, one]] },
    { ...matrix, leftMatrix: Array(7).fill([one]) }, { ...matrix, rightMatrix: [Array(7).fill(one)] },
  ]) check(input, "unsupported");
  for (const pair of [[1, 0], [0, -1], [1, 1000001], [-1000001, 1], [1.5, 2], ["1", 1], [1n, 1],
    [1], [1, 1, 1], new Array(2), Object.assign([1, 1], { extra: true })]) {
    check({ ...dot, expected: pair }, "unsupported");
  }
  check(derivative("1000000*x".padEnd(512)), "computed");
  for (const text of ["", "x=1", "y", "x+y", "sin(x)", "1/0", "x^33", "x".padEnd(513), "-1000001*x"]) {
    check(derivative(text), "unsupported");
  }
});

test("reject inherited, surplus, proxy and accessor fields without invoking them", () => {
  let called = false;
  const getter = { enumerable: true, get() { called = true; return "x"; } };
  const dot = { kind: "dot", points: [one], other: [one] };
  for (const input of [
    Object.create(derivative("x")), { ...derivative("x"), [Symbol()]: 1 },
    Object.defineProperty(derivative("x"), "extra", { value: 1 }),
    Object.defineProperty(derivative("x"), "expression", getter),
    new Proxy(derivative("x"), { get: getter.get }),
    { ...dot, points: Object.defineProperty([one], 0, getter) },
    { ...dot, other: [Object.defineProperty([1, 1], 1, getter)] },
    { ...dot, other: new Proxy([one], { get: getter.get }) },
  ]) check(input, "unsupported");
  assert.equal(called, false);
});
