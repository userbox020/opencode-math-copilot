import { Unsupported } from "./elementary-reduction.js";
import { signedInput } from "./four-crossing.js";
import { arithmetic, term } from "./polynomial.js";
import { realPartition, realPartitionWithAuxiliary } from "./real-audit.js";
import { reduceFraction } from "./real-roots.js";
import { affineOrder } from "./signed-affine.js";
import { pointOrder } from "./signed-point.js";

const abs = n => n < 0n ? -n : n;
const fieldLimit = 1n << 88n;

function requireSigned(ok) {
  if (!ok) throw new Unsupported("No complete signed-root crossing certificate or bounded signed residual.");
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function same(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, n] of a) if (b.get(k) !== n) return false;
  return true;
}

function polynomialContent(poly) {
  let content = 0n;
  for (const n of poly.values()) {
    content = gcd(content, abs(n));
    if (content === 1n) break;
  }
  return content;
}

// Only after elimination has passed the arithmetic bounds. The sign of the
// leading term matters to the order test, so divide by a positive gcd only.
export function primitiveSignedNorm(poly) {
  const content = polynomialContent(poly);
  requireSigned(content);
  if (content === 1n) return poly;
  const primitive = new Map();
  for (const [key, n] of poly) primitive.set(key, n / content);
  return primitive;
}

function validateReducedShape(fractions, x) {
  let lower, upper, nonlinear = false;
  const xx = x + x;
  for (let i = 0; i < fractions.length; i++) {
    const { numerator, denominator } = fractions[i];
    requireSigned(!denominator.has(xx));
    for (const poly of [numerator, denominator]) {
      for (const [key, n] of poly) requireSigned((key === "" || key === x || key === xx) &&
        typeof n === "bigint" && abs(n) < fieldLimit);
    }
    const quadratic = numerator.get(xx);
    const a = numerator.get(x) ?? 0n, b = numerator.get("") ?? 0n;
    const c = denominator.get(x) ?? 0n, d = denominator.get("") ?? 0n;
    if (i === fractions.length - 1) {
      requireSigned(c ? !quadratic && a * d !== b * c : d);
      break;
    }
    requireSigned(!c && d && (quadratic || a || b * d >= 0n));
    if (quadratic) {
      nonlinear = true;
      continue;
    }
    // Compare affine domain endpoints by cross products of two 88-bit fields.
    if (!a) continue;
    const p = a < 0n ? b : -b, q = abs(a);
    if (a * d > 0n) {
      if (!lower || p * lower[1] > lower[0] * q) lower = [p, q];
    } else if (!upper || p * upper[1] < upper[0] * q) upper = [p, q];
  }
  requireSigned(nonlinear || lower || upper);
  requireSigned(!lower || !upper || lower[0] * upper[1] <= upper[0] * lower[1]);
  return { nonlinear, lower, upper };
}

// Raw holes and assumptions belong to the full chart, not this feasibility test.
function reducedColumns(fractions, x) {
  return fractions.map(({ numerator, denominator }) =>
    ({ variables: [x], numerator, denominator, guardPolynomials: [] }));
}

function feasible(signs, target) {
  if (signs[target] === null) return false;
  for (let i = 0; i < target; i++) if (signs[i] !== 0 && signs[i] !== 1) return false;
  return true;
}

function exactRoot(n) {
  if (n === 1n) return 1n;
  let r = 1n << ((BigInt(n.toString(2).length) + 1n) / 2n);
  for (;;) {
    const next = (r + n / r) / 2n;
    if (next >= r) return r * r === n ? r : null;
    r = next;
  }
}

// sqrt(n/d) = sqrt(n*d)/|d|. Pull out square content, including
// perfect-square constants, and collect equal roots before elimination.
function collect(fractions, signs, { multiply, add }, reverse) {
  const { numerator: N, denominator: D } = fractions.at(-1);
  const fields = [], roots = [];
  let scale = 1n;
  for (let i = 0; i < signs.length; i++) {
    const sign = signs[i];
    const { numerator, denominator } = fractions[i];
    if (!numerator.size) continue;
    const d = denominator.get("");
    const field = multiply(numerator, denominator);
    const content = polynomialContent(field);
    const root = exactRoot(content) ?? 1n;
    if (root > 1n) for (const [key, n] of field) field.set(key, n / content);
    let mask = 0;
    if (field.size !== 1 || field.get("") !== 1n) {
      let index = 0;
      while (index < fields.length && !same(fields[index], field)) index++;
      if (index === fields.length) fields.push(field);
      mask = 1 << index;
    }
    const g = gcd(root, abs(d)), divisor = abs(d) / g;
    scale = multiply(term(scale / gcd(scale, divisor)), term(divisor)).get("");
    roots.push({ mask, divisor, weight: BigInt(sign) * (root / g) });
  }
  // Forward compares D*S-N with zero. Replay builds the opposite difference.
  const polarity = reverse ? -1n : 1n;
  const expression = new Map().set(0, multiply(N, term(-polarity * scale)));
  for (const { mask, divisor, weight } of roots) {
    const coefficient = multiply(multiply(D, term(weight)), term(scale / divisor));
    expression.set(mask, add(expression.get(mask) ?? new Map(), coefficient, polarity));
  }
  for (const [mask, p] of expression) if (!p.size) expression.delete(mask);
  return { expression, fields, D };
}

function requireFeasible(fractions, x) {
  requireSigned(realPartition(reducedColumns(fractions, x)).some(row => feasible(row.signs, fractions.length - 1)));
}

function residual(fractions, signs, x, ops, column, reverse) {
  if (validateReducedShape(fractions, x).nonlinear) {
    requireFeasible(fractions, x);
  }
  return comparison(fractions, signs, ops, column, reverse);
}

// A mask represents a product of principal roots. In a product the common
// bits occur twice, so they contribute their radicands, not new radicals.
function comparison(fractions, signs, ops, column, reverse, onZeroNorm) {
  const { expression, fields, D } = collect(fractions, signs, ops, reverse);
  const { multiply, add } = ops;
  const leaves = [];
  function squareInto(result, terms, factor, sign) {
    for (const [i, p] of terms) {
      for (const [j, q] of terms) {
        if (j > i) continue;
        let product = multiply(p, q);
        if (factor) product = multiply(product, factor);
        for (let bits = i & j; bits; bits &= bits - 1) {
          product = multiply(product, fields[31 - Math.clz32(bits & -bits)]);
        }
        const mask = i ^ j;
        const value = add(result.get(mask) ?? new Map(), product, i === j ? sign : 2n * sign);
        if (value.size) result.set(mask, value);
        else result.delete(mask);
      }
    }
  }
  function build(terms, primary) {
    let bits = 0;
    for (const mask of terms.keys()) bits |= mask;
    if (!bits) {
      const p = terms.get(0);
      if (!p?.size) {
        if (primary) {
          requireSigned(onZeroNorm);
          onZeroNorm();
        }
        return () => 0;
      }
      if (!primary && p.size === 1 && p.has("")) return () => p.get("") < 0n ? -1 : 1;
      const index = leaves.push([p, primary ? "norm" : "auxiliary"]) - 1;
      return row => row[leafIndices[index]];
    }
    const bit = reverse ? bits & -bits : 1 << (31 - Math.clz32(bits));
    const k = 31 - Math.clz32(bit), A = new Map(), B = new Map();
    for (const [mask, p] of terms) {
      if (mask & bit) B.set(mask ^ bit, p);
      else A.set(mask, p);
    }
    const left = build(A, false), right = build(B, false);
    if (!primary && !A.size) return row => row[indices[k]] ? right(row) : 0;
    const norm = new Map();
    squareInto(norm, A, null, 1n);
    squareInto(norm, B, fields[k], -1n);
    const magnitude = build(norm, primary);
    return row => {
      const a = left(row), b = row[indices[k]] ? right(row) : 0;
      if (!a || !b || a === b) return a || b;
      return a * magnitude(row);
    };
  }
  // Do not publish partial columns if elimination exhausts its budget.
  const read = build(expression, true);
  const denominator = column(D, "domain");
  const indices = fields.map(f => column(f, "domain"));
  const leafIndices = leaves.map(([p, role]) => column(p, role));
  return row => {
    const d = row[denominator];
    requireSigned(d === -1 || d === 1);
    for (const i of indices) requireSigned(row[i] === 0 || row[i] === 1);
    return (reverse ? -d : d) * read(row);
  };
}

export function signedResidual(working, signs, x, ops, column) {
  requireSigned(signedInput(working, signs));
  return residual(working.map(o => o.value), signs, x, ops, column, false);
}

// Reconstruct every extension from raw operands, checking the exact factor
// witness in both maps. The caller reads all raw denominators and guards.
function replayFractions(operands, ops) {
  return operands.map(({ value }) => {
    const reduced = reduceFraction(value.numerator, value.denominator);
    requireSigned(reduced.factor.size && same(value.numerator, ops.multiply(reduced.factor, reduced.numerator)) &&
      same(value.denominator, ops.multiply(reduced.factor, reduced.denominator)));
    return reduced;
  });
}

export function signedResidualReplay(operands, signs, x, ops, column) {
  requireSigned(signedInput(operands, signs));
  return residual(replayFractions(operands, ops), signs, x, ops, column, true);
}

const isSign = n => n === -1 || n === 0 || n === 1;

function probeDomain(fractions, signs, x, { nonlinear, lower, upper }) {
  // Removing a target pole cannot turn a nontrivial affine interval into points.
  if (!nonlinear && (!lower || !upper || lower[0] * upper[1] !== upper[0] * lower[1])) return null;

  const columns = reducedColumns(fractions, x), auxiliary = new Set(), candidates = [];
  for (let i = 0; i < signs.length; i++) {
    const { numerator } = fractions[i];
    const derivative = term(numerator.get(x) ?? 0n);
    const a = numerator.get(x + x);
    if (a) derivative.set(x, 2n * a);
    if (!derivative.size) continue;
    const item = { variables: [x], numerator: derivative, denominator: term(1n), guardPolynomials: [] };
    auxiliary.add(item);
    candidates.push({ i, numerator, derivative, index: columns.push(item) - 1, orders: new Map() });
  }
  // Only the fractions cut the line. Derivative signs are read at roots only.
  const points = realPartitionWithAuxiliary(columns, auxiliary).filter(({ cell, signs: row }) => {
    requireSigned(cell.kind === "interval" || cell.kind === "root");
    requireSigned(row.length === columns.length);
    for (let i = 0; i <= signs.length; i++) requireSigned(isSign(row[i]) || (i === signs.length && row[i] === null));
    return feasible(row, signs.length);
  });
  if (points.some(({ cell }) => cell.kind !== "root")) return null;
  return { points, candidates };
}

function finitePlans({ points, candidates }, fractions, signs, x, reverse) {
  const budget = { remaining: 12000 };
  for (const { signs: row } of points) {
    // An isolated feasible point must annul a nonconstant radicand. At its
    // zeros, the numerator derivative uniquely identifies either quadratic root.
    const plan = candidates.find(({ i }) => row[i] === 0);
    requireSigned(plan);
    const side = row[plan.index];
    requireSigned(isSign(side) && !plan.orders.has(side));
    const order = pointOrder(fractions, signs, x, plan.i, side, reverse, budget);
    requireSigned(isSign(order));
    plan.orders.set(side, order);
  }
  return candidates.filter(plan => plan.orders.size);
}

function finite(operands, signs, x, ops, column, reverse) {
  let plans;
  try {
    if (!signedInput(operands, signs)) return null;
    const fractions = reverse ? replayFractions(operands, ops) : operands.map(o => o.value);
    const domain = probeDomain(fractions, signs, x, validateReducedShape(fractions, x));
    if (!domain?.points.length) return null;
    plans = finitePlans(domain, fractions, signs, x, reverse);
  } catch {
    return null;
  }
  return finiteOrder(plans, column);
}

function finiteOrder(plans, column) {
  // Commit columns only after every point has a certified order.
  const tests = plans.map(({ numerator, derivative, orders }) => ({
    zero: column(numerator, "domain"), side: column(derivative, "auxiliary"), orders,
  }));
  return row => {
    let result;
    for (const { zero, side, orders } of tests) {
      requireSigned(isSign(row[zero]) && isSign(row[side]));
      if (row[zero] !== 0 || !orders.has(row[side])) continue;
      requireSigned(result === undefined);
      result = orders.get(row[side]);
    }
    requireSigned(isSign(result));
    return result;
  };
}

export function signedFinite(working, signs, x, ops, column) {
  return finite(working, signs, x, ops, column, false);
}

export function signedFiniteReplay(operands, signs, x, ops, column) {
  return finite(operands, signs, x, ops, column, true);
}

// After shape validation, strict positivity at zero certifies a whole interval.
function interiorAtZero(fractions) {
  if (!fractions.at(-1).denominator.get("")) return false;
  for (let i = 0; i < fractions.length - 1; i++) {
    const { numerator, denominator } = fractions[i];
    if (numerator.size && (numerator.get("") ?? 0n) * denominator.get("") <= 0n) return false;
  }
  return true;
}

// Called only after crossing fails. Replay independently reconstructs the
// fractions and charges the factor witnesses to the same budget as elimination.
export function signedPlan(operands, signs, x, column, reverse = false) {
  requireSigned(signedInput(operands, signs));
  const ops = arithmetic();
  const fractions = reverse ? replayFractions(operands, ops) : operands.map(o => o.value);
  const shape = validateReducedShape(fractions, x);
  // A chart-count fallback gets fresh columns, not fresh arithmetic or
  // another direction's fraction witnesses.
  const legacy = nextColumn => legacyPlan(fractions, signs, x, ops, nextColumn, reverse, shape);
  if (shape.nonlinear) {
    const order = affineOrder(fractions, signs, x, column, reverse, ops, exactRoot);
    if (order) return { order, kind: "affine", legacy };
  }
  return legacy(column);
}

function legacyPlan(fractions, signs, x, ops, column, reverse, shape) {
  if (!shape.nonlinear || !interiorAtZero(fractions)) {
    let domain;
    try {
      domain = probeDomain(fractions, signs, x, shape);
    } catch {
      // A failed derivative probe says nothing about common feasibility.
      if (shape.nonlinear) requireFeasible(fractions, x);
    }
    if (domain) {
      if (shape.nonlinear) requireSigned(domain.points.length);
      if (domain.points.length) {
        let plans;
        try {
          plans = finitePlans(domain, fractions, signs, x, reverse);
        } catch {
          // Point arithmetic is optional; elimination must succeed on its own.
        }
        if (plans) return { order: finiteOrder(plans, column), kind: "finite" };
      }
    }
  }
  let kind = "residual";
  // A vanished primary norm requires the caller to promote every auxiliary cut.
  const order = comparison(fractions, signs, ops, column, reverse, () => { kind = "complete"; });
  return { order, kind };
}
