import { term } from "./polynomial.js";

const abs = n => n < 0n ? -n : n;
function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return abs(a);
}

function primitive(p) {
  const content = [...p.values()].reduce(gcd, 0n);
  return { content, value: new Map([...p].map(([key, n]) => [key, n / content])) };
}

function half(key) {
  let root = "";
  for (let i = 0; i < key.length; i += 2) {
    if (key[i] !== key[i + 1]) return null;
    root += key[i];
  }
  return root;
}

const degree = p => Math.max(0, ...[...p.keys()].map(key => key.length));

// Fraction-free LDL, including the affine coordinate. With P = ax² + bx + c,
// 4aP = (2ax + b)² + 4ac - b². Reduce the root before scaling the residual.
function quadratic(p, math) {
  if (!p.size) return { multiplier: 1n, squares: [] };
  if (p.size === 1 && p.has("")) {
    const weight = p.get("");
    return weight > 0n ? { multiplier: 1n, squares: [{ weight, root: term(1n) }] } : null;
  }
  const pivot = [...p.keys()].find(key => key.length === 2 && key[0] === key[1]);
  if (!pivot || p.get(pivot) < 0n) return null;
  const x = pivot[0], a = p.get(pivot);
  const linear = term(2n * a, x);
  for (const [key, n] of p) {
    if (key !== pivot && key.includes(x)) linear.set(key.replace(x, ""), n);
  }
  const { content, value: root } = primitive(linear);
  const common = gcd(4n * a, content ** 2n);
  const m = 4n * a / common, w = content ** 2n / common;
  const rest = math.add(math.multiply(term(m), p), math.multiply(term(w), math.power(root, 2)), -1n);
  const tail = quadratic(rest, math);
  if (!tail) return null;
  return {
    multiplier: m * tail.multiplier,
    squares: [{ weight: w * tail.multiplier, root }, ...tail.squares],
  };
}

// Graded lex order makes the leading term of P - root² determine the next
// missing term of an exact square. Strip content to keep every step integral.
function leading(p) {
  let best = "";
  for (const key of p.keys()) {
    if (key.length > best.length || (key.length === best.length && key > best)) best = key;
  }
  return best;
}

function exactSquare(p, math) {
  const { content, value } = primitive(p);
  const first = leading(value), key = half(first), a = value.get(first);
  if (key === null || a <= 0n) return null;
  let b = a;
  while (b * b > a) b = (b + a / b) / 2n;
  if (b * b !== a) return null;
  const root = term(b, key);
  while (root.size <= 16) {
    const rest = math.add(value, math.power(root, 2), -1n);
    if (!rest.size) return { multiplier: 1n, squares: [{ weight: content, root }] };
    const top = leading(rest), n = rest.get(top);
    if (n % (2n * b)) return null;
    let next = top;
    for (const x of key) {
      if (!next.includes(x)) return null;
      next = next.replace(x, "");
    }
    if (root.has(next)) return null;
    root.set(next, n / (2n * b));
  }
  return null;
}

// Synthetic division by q*x - p. Only retain exact integral quotients.
function divide(coefficients, p, q) {
  const quotient = [];
  let carry = 0n;
  for (let i = coefficients.length - 1; i > 0; i--) {
    const n = coefficients[i] + carry;
    if (n % q) return null;
    quotient[i - 1] = n / q;
    carry = p * quotient[i - 1];
  }
  return coefficients[0] + carry === 0n ? quotient : null;
}

function repeatedRoot(poly, x) {
  const c = Array.from({ length: degree(poly) + 1 }, (_, i) => poly.get(x.repeat(i)) ?? 0n);
  for (let q = 1n; q <= 16n; q++) {
    if (c.at(-1) % q) continue;
    for (let p = -32n; p <= 32n; p++) {
      if (gcd(p, q) !== 1n || (p ? c[0] % p : c[0])) continue;
      const once = divide(c, p, q);
      const twice = once && divide(once, p, q);
      if (!twice) continue;
      const quotient = new Map();
      twice.forEach((n, i) => { if (n) quotient.set(x.repeat(i), n); });
      const factor = term(q, x);
      if (p) factor.set("", -p);
      return { factor, quotient };
    }
  }
  return null;
}

// Candidates only. The caller independently expands every weighted square.
export function decompose(p, math) {
  const d = degree(p);
  if (d <= 2) {
    const proof = quadratic(p, math);
    return proof && { method: "quadratic_ldl", ...proof };
  }
  if (d % 2) return null;
  if (p.size <= 16 && [...p].every(([key, n]) => n > 0n && half(key) !== null)) {
    const squares = [...p].map(([key, weight]) => ({ weight, root: term(1n, half(key)) }));
    return { method: "even_monomials", multiplier: 1n, squares };
  }
  const square = exactSquare(p, math);
  if (square) return { method: "exact_square", ...square };
  const names = new Set([...p.keys()].join(""));
  if (d > 12 || names.size !== 1) return null;
  const split = repeatedRoot(p, [...names][0]);
  if (!split) return null;
  const tail = decompose(split.quotient, math);
  if (!tail) return null;
  return {
    method: "repeated_rational_root", multiplier: tail.multiplier,
    squares: tail.squares.map(({ weight, root }) => ({ weight, root: math.multiply(split.factor, root) })),
  };
}
