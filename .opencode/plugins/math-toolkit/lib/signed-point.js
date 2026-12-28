import { Unsupported } from "./elementary-reduction.js";

const abs = n => n < 0n ? -n : n;
const sign = n => n < 0n ? -1 : n ? 1 : 0;
const fieldLimit = 1n << 88n;
const half = 1n << 16384n;
const max = (1n << 32768n) - 1n;

function requirePoint(ok) {
  if (!ok) throw new Unsupported("Invalid or unbounded signed-root point comparison.");
}

export function pointOrder(fractions, signs, x, zeroIndex, derivativeSign, reverse, budget) {
  requirePoint(Array.isArray(signs) && signs.length >= 3 && signs.length <= 5 &&
    Array.isArray(fractions) && fractions.length === signs.length + 1 &&
    typeof x === "string" && /^[A-Za-z]$/.test(x) && typeof reverse === "boolean" &&
    Number.isInteger(zeroIndex) && zeroIndex >= 0 && zeroIndex < signs.length &&
    [-1, 0, 1].includes(derivativeSign) && Number.isInteger(budget?.remaining) &&
    budget.remaining > 0 && budget.remaining <= 12000);
  function spend() {
    requirePoint(budget.remaining > 0);
    budget.remaining--;
  }
  function mul(a, b) {
    if (!a || !b) return 0n;
    spend();
    if (abs(a) >= half || abs(b) >= half) {
      spend();
      requirePoint(abs(a) <= max / abs(b));
    }
    return a * b;
  }
  function add(a, b) {
    if (!a || !b) return a || b;
    spend();
    if ((abs(a) >= half || abs(b) >= half) && sign(a) === sign(b)) requirePoint(abs(a) <= max - abs(b));
    return a + b;
  }

  const xx = x + x;
  for (const [i, f] of fractions.entries()) {
    for (const p of [f?.numerator, f?.denominator]) {
      requirePoint(p instanceof Map && p.size <= 3);
      for (const [k, n] of p) requirePoint((k === "" || k === x || k === xx) &&
        typeof n === "bigint" && abs(n) < fieldLimit);
    }
    const { numerator: n, denominator: d } = f;
    requirePoint(!d.get(xx));
    if (i < signs.length) requirePoint(!d.get(x) && d.get("") && (signs[i] === 1 || signs[i] === -1));
    else if (d.get(x)) requirePoint(!n.get(xx) &&
      mul(n.get(x) ?? 0n, d.get("") ?? 0n) !== mul(n.get("") ?? 0n, d.get(x)));
    else requirePoint(d.get(""));
  }

  // x = p/q, q positive. At a quadratic root 2ax+b is the signed
  // square root of the discriminant, even for a negative leading term.
  const anchor = fractions[zeroIndex].numerator;
  const a = anchor.get(xx) ?? 0n, b = anchor.get(x) ?? 0n, c = anchor.get("") ?? 0n;
  const delta = a ? add(mul(b, b), -mul(4n, mul(a, c))) : 0n;
  requirePoint(a ? delta >= 0n && (delta === 0n) === (derivativeSign === 0)
    : b && sign(b) === derivativeSign);
  const q = a ? mul(2n, abs(a)) : abs(b);
  const p = a ? [a < 0n ? b : -b, BigInt(sign(a) * derivativeSign)] : [b < 0n ? c : -c, 0n];

  // Pairs represent u+v sqrt(delta). No field division or independence
  // assumption: a square delta can give zero even for a nonzero pair.
  const scale = ([u, v], k) => [mul(u, k), mul(v, k)];
  const plus = ([u, v], [r, s]) => [add(u, r), add(v, s)];
  const times = ([u, v], [r, s]) =>
    [add(mul(u, r), mul(delta, mul(v, s))), add(mul(u, s), mul(v, r))];
  function order([u, v]) {
    const left = sign(u), right = delta ? sign(v) : 0;
    if (!left || !right || left === right) return left || right;
    return left * sign(add(mul(u, u), -mul(delta, mul(v, v)))) || 0;
  }
  const pp = times(p, p), pq = scale(p, q), qq = mul(q, q);
  // Homogeneous evaluation returns q² P(x) for every polynomial.
  function evaluate(poly) {
    return plus(plus(scale(pp, poly.get(xx) ?? 0n), scale(pq, poly.get(x) ?? 0n)),
      [mul(qq, poly.get("") ?? 0n), 0n]);
  }
  const target = fractions.at(-1);
  const N = evaluate(target.numerator), D = evaluate(target.denominator), dSign = order(D);
  requirePoint(dSign);
  const fields = [], roots = [];
  let common = 1n;
  for (let i = 0; i < signs.length; i++) {
    const { numerator, denominator } = fractions[i], d = denominator.get("");
    // sqrt(P/d) = sqrt(q² P d)/(q |d|).
    const field = scale(evaluate(numerator), d), s = order(field);
    requirePoint(s >= 0 && (i !== zeroIndex || !s));
    if (!s) continue;
    roots.push({ bit: 1 << fields.length, divisor: abs(d), weight: BigInt(signs[i]) });
    fields.push(field);
    common = mul(common, abs(d));
  }
  const polarity = reverse ? -1n : 1n;
  const terms = new Map([[0, scale(N, -polarity * mul(q, common))]]);
  for (const { bit, divisor, weight } of roots) {
    spend();
    terms.set(bit, scale(D, polarity * weight * (common / divisor)));
  }

  function squareInto(result, part, factor, direction) {
    for (const [i, u] of part) for (const [j, v] of part) {
      if (j > i) continue;
      let product = times(u, v);
      if (factor) product = times(product, factor);
      for (let bits = i & j; bits; bits &= bits - 1) {
        product = times(product, fields[31 - Math.clz32(bits & -bits)]);
      }
      const mask = i ^ j;
      const value = plus(result.get(mask) ?? [0n, 0n], scale(product, i === j ? direction : 2n * direction));
      if (value[0] || value[1]) result.set(mask, value);
      else result.delete(mask);
    }
  }
  function compare(expression) {
    let bits = 0;
    for (const mask of expression.keys()) bits |= mask;
    if (!bits) return order(expression.get(0) ?? [0n, 0n]);
    const bit = reverse ? bits & -bits : 1 << (31 - Math.clz32(bits));
    const A = new Map(), B = new Map();
    for (const [mask, value] of expression) {
      if (mask & bit) B.set(mask ^ bit, value);
      else A.set(mask, value);
    }
    const left = compare(A), right = compare(B);
    if (!left || !right || left === right) return left || right;
    const norm = new Map();
    squareInto(norm, A, null, 1n);
    squareInto(norm, B, fields[31 - Math.clz32(bit)], -1n);
    return left * compare(norm) || 0;
  }
  return (reverse ? -dSign : dSign) * compare(terms) || 0;
}
