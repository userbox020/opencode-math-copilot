import { Unsupported } from "./elementary-reduction.js";
import { term } from "./polynomial.js";

const abs = n => n < 0n ? -n : n;
const sign = n => n < 0n ? -1 : n ? 1 : 0;
const max = (1n << 256n) - 1n;

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function line(a, b, x) {
  const p = term(b);
  if (a) p.set(x, a);
  return p;
}

// The caller has checked the 88-bit fields. Recover dP=(ax+b)^2 with
// a >= 0, and b >= 0 for a constant. Only the middle term fixes their relative sign.
function witness({ numerator: p, denominator }, x, exactRoot) {
  const d = denominator.get("");
  if (!d || denominator.size !== 1) return null;
  const u = d * (p.get(x + x) ?? 0n), v = d * (p.get(x) ?? 0n), w = d * (p.get("") ?? 0n);
  if (u < 0n || w < 0n) return null;
  const a = u ? exactRoot(u) : 0n, c = w ? exactRoot(w) : 0n;
  if (a === null || c === null) return null;
  const b = v < 0n ? -c : c;
  if (2n * a * b !== v) return null;
  const g = gcd(abs(d), gcd(a, abs(b)));
  return { a: a / g, b: b / g, divisor: abs(d) / g };
}

// Positive slopes: compare -b/a using only products of two field values.
const compare = (r, s) => sign(s.b * r.a - r.b * s.a);

// Bound every partial sum in either direction and both products plus their
// sum at any kink. Do not spend the caller's fallback budget on a failed bound.
function scaling(roots, N, d) {
  let scale = 1n, width = 1n;
  const factors = [];
  for (const { a, b, divisor } of roots) {
    const factor = divisor / gcd(scale, divisor);
    if (scale > max / factor) return null;
    scale *= factor;
    factors.push(factor);
    if (a && a + abs(b) > width) width = a + abs(b);
  }
  const limit = max / width / BigInt(roots.length + 1);
  for (const n of N.values()) if (abs(n) > limit / scale) return null;
  for (const { a, b, divisor } of roots) {
    const bound = limit / (scale / divisor) / abs(d);
    if (a > bound || abs(b) > bound) return null;
  }
  return factors;
}

function cut({ a, b }, x) {
  const g = BigInt(sign(a)) * gcd(abs(a), abs(b));
  return line(a / g, b / g, x);
}

export function affineOrder(fractions, signs, x, column, reverse, { add, multiply }, exactRoot) {
  const { numerator: N, denominator: D } = fractions.at(-1), d = D.get("");
  if (!d || D.size !== 1 || N.get(x + x)) return null;
  const direction = reverse ? -1 : 1, polarity = BigInt(direction);
  const roots = [];
  for (let k = 0; k < signs.length; k++) {
    const i = reverse ? signs.length - 1 - k : k;
    const root = witness(fractions[i], x, exactRoot);
    if (!root) return null;
    roots.push({ ...root, weight: BigInt(signs[i]) });
  }
  const factors = scaling(roots, N, d);
  if (!factors) return null;
  let scale = term(1n);
  for (const factor of factors) scale = multiply(scale, term(factor));
  const base = multiply(N, term(-polarity * scale.get("")));
  const kinks = roots.filter(r => r.a).sort((r, s) => direction * compare(r, s))
    .filter((r, i, sorted) => !i || compare(r, sorted[i - 1]));
  for (const r of roots) {
    r.kink = r.a ? kinks.findIndex(k => !compare(r, k)) : -1;
    r.scaled = multiply(multiply(line(r.a, r.b, x), D), term(scale.get("") / r.divisor));
  }

  // Homogeneous endpoint evaluation at -k.b/k.a, with k.a positive.
  function at(a, b, k) {
    const value = add(multiply(term(b), term(k.a)), multiply(term(a), term(k.b)), -1n);
    return sign(value.get("") ?? 0n);
  }

  // Alternate open-interval and point orders. Replay travels right to left
  // and accumulates N-D*S instead of D*S-N, including at coincident kinks.
  const cuts = [], orders = [];
  for (let i = 0; i <= kinks.length; i++) {
    let branch = base;
    for (const r of roots) {
      const side = !r.a ? 1n : i > r.kink ? polarity : -polarity;
      branch = add(branch, r.scaled, polarity * side * r.weight);
    }
    const a = branch.get(x) ?? 0n, b = branch.get("") ?? 0n;
    const from = kinks[i - 1], to = kinks[i];
    const start = from ? at(a, b, from) : -direction * sign(a) || sign(b);
    const end = to ? at(a, b, to) : direction * sign(a) || sign(b);
    if (from && start !== orders.at(-1)) throw new Unsupported("Inconsistent signed-root kink.");
    orders.push(start || end);
    // Only strictly opposite endpoint signs put a zero inside this branch.
    // Two zero endpoints mean the entire affine piece vanishes.
    if (start * end < 0) {
      cuts.push(cut({ a, b }, x));
      orders.push(0, end);
    }
    if (to) {
      cuts.push(cut(to, x));
      orders.push(end);
    }
  }
  if (reverse) {
    cuts.reverse();
    orders.reverse();
  }
  const indices = cuts.map(p => column(p, "domain"));
  const restore = direction * sign(d);
  return row => {
    if (!Array.isArray(row)) throw new Unsupported("Invalid signed-root sign row.");
    // Increasing distinct cuts with positive slopes require +* 0? -*.
    let position = 0, previous = 1;
    for (const index of indices) {
      const s = row[index];
      if ((s !== 1 && s !== 0 && s !== -1) || (previous !== 1 && s !== -1)) {
        throw new Unsupported("Invalid signed-root cut signs.");
      }
      position += s + 1;
      previous = s;
    }
    return restore * orders[position] || 0;
  };
}
