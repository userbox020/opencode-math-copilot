import { isProxy } from "node:util/types";
import { compile } from "./algebra.js";
import { arithmetic, term } from "./polynomial.js";
import { realPartition } from "./real-audit.js";

const fields = new Map([
  ["derivative", ["expression", "expectedExpression"]],
  ["monotonicity", ["expression", "property", "interval"]],
  ["dot", ["points", "other", "expected"]],
  ["matrix_product", ["leftMatrix", "rightMatrix", "expectedMatrix"]],
]);

function data(value, key) {
  const field = Object.getOwnPropertyDescriptor(value, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error("Expected own data fields.");
  return field.value;
}

function list(value, min, max) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`Expected a dense array of ${min}..${max} items.`);
  }
  return Array.from({ length: value.length }, (_, i) => data(value, i));
}

function gcd(a, b) {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b) [a, b] = [b, a % b];
  return a;
}

function reduce(p, q) {
  const d = gcd(p, q);
  return [p / d, q / d];
}

function rational(value) {
  const pair = list(value, 2, 2);
  if (pair.some(n => !Number.isSafeInteger(n) || Math.abs(n) > 1000000) || pair[1] <= 0) {
    throw new Error("Use integer pairs [p,q] with |p| <= 1000000 and 0 < q <= 1000000.");
  }
  return reduce(BigInt(pair[0]), BigInt(pair[1]));
}

const strings = pair => pair.map(String);
const same = (a, b) => a[0] === b[0] && a[1] === b[1];

function product(left, right) {
  if (left.length !== right.length) throw new Error("Product dimensions do not match.");
  let p = 0n, q = 1n;
  for (const [i, [a, b]] of left.entries()) {
    const [c, d] = right[i];
    [p, q] = reduce(p * b * d + a * c * q, q * b * d);
  }
  return strings([p, q]);
}

function matrix(value) {
  const rows = list(value, 1, 6).map(row => list(row, 1, 6).map(rational));
  if (rows.some(row => row.length !== rows[0].length)) throw new Error("Expected a rectangular matrix.");
  return rows;
}

function linear(check) {
  const base = { method: "Exact rational products and sums", scope: "Supplied entries only." };
  if (check.kind === "dot") {
    const vector = value => list(value, 1, 32).map(rational);
    const result = product(vector(check.points), vector(check.other));
    if (!Object.hasOwn(check, "expected")) return { ...base, status: "computed", result };
    const expected = strings(rational(check.expected));
    return same(result, expected) ? { ...base, status: "verified", result }
      : { ...base, status: "refuted", result, witness: { actual: result, expected } };
  }
  const left = matrix(check.leftMatrix), right = matrix(check.rightMatrix);
  const columns = right[0].map((_, j) => right.map(row => row[j]));
  const result = left.map(row => columns.map(column => product(row, column)));
  if (!Object.hasOwn(check, "expectedMatrix")) return { ...base, status: "computed", result };
  const expected = matrix(check.expectedMatrix);
  if (expected.length !== result.length || expected[0].length !== columns.length) {
    throw new Error("Expected matrix has the wrong dimensions.");
  }
  for (const [i, row] of result.entries()) {
    for (const [j, actual] of row.entries()) {
      const entry = strings(expected[i][j]);
      if (!same(actual, entry)) {
        return { ...base, status: "refuted", result, witness: { row: i + 1, column: j + 1, actual, expected: entry } };
      }
    }
  }
  return { ...base, status: "verified", result };
}

function expression(text) {
  if (typeof text !== "string" || text.length > 512 || text.match(/\d+/g)?.some(n => Number(n) > 1000000)) {
    throw new Error("Use at most 512 characters and integer literals of magnitude at most 1000000.");
  }
  const item = compile(text, true);
  if (item.relation || item.variables.some(name => name !== "x")) {
    throw new Error("Expected a polynomial or rational expression in x only.");
  }
  return item;
}

function differentiate(poly) {
  const result = new Map();
  for (const [key, n] of poly) {
    if (key) result.set(key.slice(1), n * BigInt(key.length));
  }
  return result;
}

function quotientRule({ numerator: n, denominator: d, guardPolynomials }, { add, multiply }) {
  const numerator = add(multiply(differentiate(n), d), multiply(n, differentiate(d)), -1n);
  const denominator = multiply(d, d);
  // Remove only scalar content. The original guards also cover divisions
  // hidden by reciprocals and zeroth powers, even for a zero derivative.
  let factor = 0n;
  for (const value of [...numerator.values(), ...denominator.values()]) factor = gcd(factor, value);
  for (const poly of [numerator, denominator]) {
    for (const [key, value] of poly) poly.set(key, value / factor);
  }
  return { variables: ["x"], numerator, denominator, guardPolynomials };
}

function coefficients(poly) {
  const degree = Math.max(0, ...[...poly.keys()].map(key => key.length));
  return Array.from({ length: degree + 1 }, (_, i) => String(poly.get("x".repeat(degree - i)) ?? 0n));
}

function derivative(check, actual, { add, multiply }) {
  const base = {
    method: "Quotient rule; numerator and denominator coefficients in descending powers of x.",
    scope: "Every real point of the original domain, retaining all exclusions.",
    result: { numerator: coefficients(actual.numerator), denominator: coefficients(actual.denominator) },
  };
  if (!Object.hasOwn(check, "expectedExpression")) return { ...base, status: "computed" };
  const expected = expression(check.expectedExpression);
  const difference = add(multiply(actual.numerator, expected.denominator),
    multiply(expected.numerator, actual.denominator), -1n);
  // Both domains omit only finitely many points. A nonzero polynomial
  // cannot vanish everywhere on their intersection.
  if (difference.size) {
    return { ...base, status: "refuted", witness: { kind: "nonzero_cross_difference", coefficients: coefficients(difference) } };
  }
  if (expected.guardPolynomials.length) {
    // Only definedness matters here; avoid isolating unrelated numerator roots.
    const domain = item => ({ ...item, numerator: term(1n) });
    const lost = realPartition([domain(actual), domain(expected)])
      .find(({ signs }) => signs[0] !== null && signs[1] === null);
    if (lost) return { ...base, status: "refuted", witness: { kind: "lost_domain_point", cell: lost.cell } };
  }
  return { ...base, status: "verified" };
}

function monotonicity(check, actual) {
  const { property } = check;
  if (!["increasing", "nondecreasing", "decreasing", "nonincreasing"].includes(property)) {
    throw new Error("Expected increasing, nondecreasing, decreasing or nonincreasing.");
  }
  const strict = property === "increasing" || property === "decreasing";
  const direction = property === "increasing" || property === "nondecreasing" ? 1 : -1;
  const constraints = [];
  let interval = null;
  if (Object.hasOwn(check, "interval")) {
    const [a, b] = list(check.interval, 2, 2).map(rational);
    if (a[0] * b[1] >= b[0] * a[1]) throw new Error("The interval must have positive length.");
    interval = [strings(a), strings(b)];
    constraints.push(compile(`x >= ${a[0]}/${a[1]}`), compile(`x <= ${b[0]}/${b[1]}`));
  }
  const rows = realPartition([actual, ...constraints]).filter(row => row.truth.slice(1).every(Boolean));
  if (!rows.some(row => row.cell.kind === "interval")) throw new Error("No open interval to check.");
  const base = {
    method: "Quotient rule and exact real derivative sign partition; mean value theorem on a connected interval.",
    scope: interval ? "Supplied closed interval, including endpoints." : "Entire real line.",
    property, interval,
  };
  const hole = rows.find(row => row.signs[0] === null);
  if (hole) {
    return {
      ...base, status: "unsupported", result: null, witness: { kind: "undefined", cell: hole.cell },
      unresolved: ["The expression is undefined in the requested domain; no inference across holes or poles."],
    };
  }
  // Isolated zeros do not defeat strict monotonicity. A zero derivative
  // throughout an open cell, however, gives a constant subinterval.
  const failure = rows.find(({ signs, cell }) =>
    direction * signs[0] < 0 || (strict && signs[0] === 0 && cell.kind === "interval"));
  const evidence = {
    cellCount: rows.length, derivativeSigns: [...new Set(rows.map(row => row.signs[0]))],
    criterion: strict ? "Strict sign on open cells; isolated derivative zeros allowed." : "Weak sign on every cell.",
  };
  if (!failure) return { ...base, status: "verified", result: true, evidence };
  return {
    ...base, status: "refuted", result: false, evidence,
    witness: { cell: failure.cell, derivativeSign: failure.signs[0] },
  };
}

export function continuousCheck(check) {
  const base = { kind: null, exclusions: [] };
  try {
    if (!check || typeof check !== "object" || isProxy(check) || Array.isArray(check) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(check))) throw new Error("Expected a plain check object.");
    const kind = data(check, "kind"), allowed = fields.get(kind);
    if (!allowed) throw new Error("Unsupported continuous check kind.");
    base.kind = kind;
    const input = Object.create(null);
    for (const key of Reflect.ownKeys(check)) {
      if (key !== "kind" && !allowed.includes(key)) throw new Error(`Use only kind, ${allowed.join(", ")}.`);
      input[key] = data(check, key);
    }
    if (kind === "dot" || kind === "matrix_product") return { ...base, ...linear(input) };
    const original = expression(input.expression);
    base.exclusions = original.exclusions;
    const math = arithmetic(), actual = quotientRule(original, math);
    return { ...base, ...(kind === "derivative" ? derivative(input, actual, math) : monotonicity(input, actual)) };
  } catch (error) {
    return {
      ...base, status: "unsupported", method: "Bounded exact check", scope: "Not established.",
      result: null, unresolved: [error.message],
    };
  }
}
