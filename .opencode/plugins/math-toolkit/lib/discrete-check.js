import { isProxy } from "node:util/types";
import { compile } from "./algebra.js";

const variants = {
  divisibility: ["dividend", "divisor"],
  binomial: ["identity", "n", "k", "m"],
  sum: ["expression", "range", "expected"],
  sequence: ["expression", "range", "property"],
  probability: ["weights", "event", "expected"],
};

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error(`Expected own data field ${key}.`);
  return field.value;
}

function list(value, name, min, max = min) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} requires a dense array of ${min}..${max} entries.`);
  }
  return Array.from({ length: value.length }, (_, i) => data(value, i));
}

function integer(value, name, min = -1_000_000, max = 1_000_000) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer in ${min}..${max}.`);
  }
  return value === 0 ? 0 : value;
}

const limit = 1n << 4096n;
const zero = { n: 0n, d: 1n };
const pair = value => [String(value.n), String(value.d)];

function reduce(n, d) {
  let a = n < 0n ? -n : n, b = d;
  while (b) [a, b] = [b, a % b];
  n /= a;
  d /= a;
  if (n <= -limit || n >= limit || d >= limit) throw new Error("Rational result exceeds 4096 bits.");
  return { n, d };
}

function rational(value, name) {
  const [p, q] = list(value, name, 2);
  return reduce(BigInt(integer(p, `${name} numerator`)), BigInt(integer(q, `${name} denominator`, 1)));
}

// Each operand is reduced and bounded, so even the unreduced sum fits in 8193 bits.
function add(a, b, sign = 1n) {
  return reduce(a.n * b.d + sign * b.n * a.d, a.d * b.d);
}

function answer(value, expected) {
  if (!expected) return { status: "computed", value: pair(value) };
  const equal = value.n === expected.n && value.d === expected.d;
  return { status: equal ? "verified" : "refuted", value: pair(value), expected: pair(expected) };
}

function divisibility(args) {
  const dividend = integer(args.dividend, "dividend"), divisor = integer(args.divisor, "divisor");
  if (!divisor) throw new Error("Divisor must be nonzero.");
  const a = BigInt(dividend), b = BigInt(divisor);
  return {
    status: a % b === 0n ? "verified" : "refuted", method: "Exact integer division toward zero",
    scope: "Supplied integer pair only.", dividend, divisor, quotient: String(a / b), remainder: String(a % b),
  };
}

// Left side by multiplicative formula, right side by adding adjacent entries.
// At most two 256-step rows and a 512-step product; C(512,k) < 2^512.
function choose(n, k) {
  let value = 1n;
  for (let i = 1; i <= k; i++) value = value * BigInt(n - i + 1) / BigInt(i);
  return value;
}

function row(n) {
  const result = Array(n + 1).fill(0n);
  result[0] = 1n;
  for (let i = 1; i <= n; i++) {
    for (let j = i; j > 0; j--) result[j] += result[j - 1];
  }
  return result;
}

function binomial(args) {
  const { identity } = args;
  if (!["pascal", "symmetry", "vandermonde"].includes(identity)) throw new Error("Unknown binomial identity.");
  const convolution = identity === "vandermonde";
  if (Object.hasOwn(args, "m") !== convolution) throw new Error("m is required only for Vandermonde.");
  const n = integer(args.n, "n", 0, 256);
  const m = convolution ? integer(args.m, "m", 0, 256) : 0;
  const top = identity === "pascal" ? n + 1 : n + m;
  const k = integer(args.k, "k", 0, top);
  const left = choose(top, k), a = row(n);
  let right, formula;
  if (convolution) {
    formula = "C(n+m,k) = sum C(n,i) C(m,k-i)";
    const b = row(m);
    right = 0n;
    for (let i = Math.max(0, k - m); i <= Math.min(n, k); i++) right += a[i] * b[k - i];
  } else if (identity === "pascal") {
    formula = "C(n+1,k) = C(n,k-1) + C(n,k)";
    right = (a[k - 1] ?? 0n) + (a[k] ?? 0n);
  } else {
    formula = "C(n,k) = C(n,n-k)";
    right = a[n - k];
  }
  return {
    status: left === right ? "verified" : "refuted", method: "Multiplicative coefficient vs Pascal rows",
    scope: "Supplied indices only; not a general identity proof.", identity, formula, n, k, ...(convolution && { m }),
    left: String(left), right: String(right),
  };
}

const signs = {
  increasing: n => n > 0n, nondecreasing: n => n >= 0n,
  decreasing: n => n < 0n, nonincreasing: n => n <= 0n,
};

function finiteRange(args, expected) {
  const sum = args.kind === "sum";
  const [lo, hi] = list(args.range, "range", 2).map(x => integer(x, "range endpoint"));
  const count = hi - lo + 1;
  if (count < (sum ? 1 : 2) || count > 1001) {
    throw new Error(`Use a closed integer range of ${sum ? 1 : 2}..1001 terms.`);
  }
  const { expression, property } = args;
  if (!sum && (typeof property !== "string" || !Object.hasOwn(signs, property))) {
    throw new Error("Unknown sequence property.");
  }
  const f = compile(expression, true);
  if (f.relation || f.variables.some(v => v !== "x")) throw new Error("Use a rational expression in x only.");
  if (expression.match(/\d+/g)?.some(s => Number(s) > 1_000_000)) throw new Error("Integer literal exceeds 1000000.");
  // The compiler also caps polynomial degree and coefficient bits. Charge every
  // expanded monomial, including guards hidden by cancellation or a zero power.
  let work = expression.length;
  for (const polynomial of [f.numerator, f.denominator, ...f.guardPolynomials]) {
    for (const key of polynomial.keys()) work += key.length + 1;
  }
  if (count * work > 1_000_000) throw new Error("Finite evaluation work budget exceeded.");
  const result = {
    method: sum ? "Exact rational summation" : "Exact successive differences",
    scope: "Supplied finite closed integer range only; no claim outside it.",
    range: [lo, hi], expression: f.normalized, ...(!sum && { property }),
  };
  let total = zero, previous, witness;
  for (let x = lo; x <= hi; x++) {
    const current = f.evaluate({ x: [x, 1] });
    if (!current) {
      return { ...result, status: "unsupported", checkedCount: x - lo, witness: { x },
        unresolved: [`Original expression undefined at x = ${x}.`] };
    }
    if (sum) total = add(total, current);
    else if (previous) {
      const difference = add(current, previous, -1n);
      // Continue after a counterexample: a later undefined term invalidates the sequence.
      if (!witness && !signs[property](difference.n)) {
        witness = { indices: [x - 1, x], values: [pair(previous), pair(current)], difference: pair(difference) };
      }
    }
    previous = current;
  }
  result.checkedCount = count;
  if (sum) return { ...result, ...answer(total, expected) };
  return { ...result, differenceCount: count - 1, status: witness ? "refuted" : "verified", ...(witness && { witness }) };
}

function probability(args, expected) {
  const weights = list(args.weights, "weights", 1, 64).map(w => rational(w, "weight"));
  const event = list(args.event, "event", 0, weights.length).map(i => integer(i, "event index", 0, weights.length - 1));
  if (new Set(event).size !== event.length) throw new Error("Event indices must be distinct.");
  let total = zero, value = zero;
  for (const weight of weights) {
    if (weight.n < 0n) throw new Error("Weights must be nonnegative.");
    total = add(total, weight);
  }
  if (total.n !== total.d) throw new Error("Weights must sum to exactly one; no automatic normalization.");
  for (const i of event) value = add(value, weights[i]);
  return {
    ...answer(value, expected), method: "Exact sum of normalized event weights",
    scope: "Supplied finite distribution and zero-based event only.",
    outcomeCount: weights.length, eventCount: event.length, event, totalWeight: pair(total),
  };
}

export function discreteCheck(check) {
  let kind = "unknown";
  try {
    if (!check || typeof check !== "object" || isProxy(check) || Array.isArray(check) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(check))) throw new Error("Expected a plain check object.");
    const name = data(check, "kind");
    if (typeof name !== "string" || !Object.hasOwn(variants, name)) throw new Error("Unknown discrete check kind.");
    kind = name;
    const args = Object.create(null);
    for (const key of Reflect.ownKeys(check)) {
      if (key !== "kind" && !variants[kind].includes(key)) throw new Error(`Unexpected field for ${kind}.`);
      args[key] = data(check, key);
    }
    const expected = Object.hasOwn(args, "expected") ? rational(args.expected, "expected") : null;
    if (kind === "divisibility") return { kind, ...divisibility(args) };
    if (kind === "binomial") return { kind, ...binomial(args) };
    if (kind === "probability") return { kind, ...probability(args, expected) };
    return { kind, ...finiteRange(args, expected) };
  } catch (error) {
    return { status: "unsupported", kind, method: "Bounded exact check", scope: "No result established.",
      unresolved: [error.message] };
  }
}
