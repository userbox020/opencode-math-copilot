import { arithmetic, term } from "./polynomial.js";
import { realPartition } from "./real-audit.js";

export function check(ok) {
  if (!ok) throw new Error("Exact parameter region replay failed.");
}

const equal = (p, q) => p.size === q.size && [...p].every(([k, n]) => q.get(k) === n);
const degree = p => Math.max(-1, ...[...p.keys()].map(k => k.length));

function dense(poly, parameter) {
  return Array.from({ length: Math.max(1, degree(poly) + 1) },
    (_, i) => String(poly.get(parameter.repeat(i)) ?? 0n)).reverse();
}

function render(poly) {
  return [...poly].sort(([a], [b]) => b.length - a.length).map(([key, n], i) => {
    const sign = n < 0n ? (i ? " - " : "-") : (i ? " + " : "");
    const value = n < 0n ? -n : n;
    const power = key.length > 1 ? `${key[0]}^${key.length}` : key;
    return sign + (!key ? String(value) : value === 1n ? power : `${value}*${power}`);
  }).join("") || "0";
}

// Optional display shortcut only. Keep the original denominator in both
// the projection and the endpoint, even when it divides the numerator.
function quotient(n, d, parameter, { add, multiply }) {
  const k = degree(d), lead = d.get(parameter.repeat(k)), q = new Map();
  let r = n;
  while (r.size) {
    const j = degree(r), top = r.get(parameter.repeat(j));
    if (j < k || top % lead) return null;
    const key = parameter.repeat(j - k);
    q.set(key, top / lead);
    r = add(r, multiply(term(top / lead, key), d), -1n);
  }
  check(equal(multiply(q, d), n));
  return q;
}

function affine(poly, variable, parameter, math, column) {
  const { add, multiply } = math;
  const m = new Map(), b = new Map();
  for (const [key, coefficient] of poly) {
    const power = key.split(variable).length - 1;
    if (power > 1) throw new Error(`Numerator, denominator and every guard must be affine in ${variable}.`);
    (power ? m : b).set(parameter.repeat(key.length - power), coefficient);
  }
  check(equal(poly, add(multiply(m, term(1n, variable)), b, 1n)));
  const slope = column(m);
  if (!m.size) return { m, b, slope, constant: column(b) };
  const n = multiply(term(-1n), b);
  const q = quotient(n, m, parameter, math);
  const value = q ? render(q) : `(${render(n)})/(${render(m)})`;
  const endpoint = { value, numerator: dense(n, parameter), denominator: dense(m, parameter) };
  // b matters only on m=0. If -b=m*q, it vanishes there too.
  const constant = q || degree(m) === 0 ? column(term(0n)) : column(b);
  return { m, b, slope, constant, n, endpoint };
}

export function project({ assumptions, claim }, variable, parameter) {
  const columns = [...assumptions];
  const column = numerator => columns.push({
    variables: [parameter], numerator, denominator: term(1n), guardPolynomials: [],
  }) - 1;
  const restrictions = assumptions.map(item => ({
    n: column(item.numerator), d: column(item.denominator), guards: item.guardPolynomials.map(column),
  }));
  const originals = [claim.numerator, claim.denominator, ...claim.guardPolynomials];
  if (originals.length > 12) throw new Error("Parameter chart supports at most ten claim guards.");
  const math = arithmetic(), { add, multiply } = math;
  const forms = originals.map(poly => affine(poly, variable, parameter, math, column));
  for (const f of forms) {
    if (!f.endpoint) continue;
    // r_f - r_g = (m_f*b_g - m_g*b_f)/(m_f*m_g).
    f.order = forms.map(g => g.endpoint && column(add(multiply(f.m, g.b), multiply(g.m, f.b), -1n)));
    // Independently substitute the emitted fraction into every original
    // affine polynomial. These signs also cover collisions at isolated cuts.
    f.at = forms.map(g => column(add(multiply(g.m, f.n), multiply(g.b, f.m), 1n)));
  }
  return { rows: realPartition(columns), restrictions, forms };
}

export function ordered(forms, signs) {
  const indices = forms.map((_, i) => i).filter(i => signs[forms[i].slope]);
  const compare = (i, j) => signs[forms[i].order[j]] * signs[forms[i].slope] * signs[forms[j].slope];
  indices.sort(compare);
  const pivots = [], ranks = [];
  for (const i of indices) {
    if (!pivots.length || compare(pivots.at(-1), i)) pivots.push(i);
    ranks[i] = pivots.length - 1;
  }
  function at(position) {
    return forms.map(({ slope, constant }, i) => signs[slope]
      ? Math.sign(position - (2 * ranks[i] + 1)) * signs[slope] : signs[constant]);
  }
  return { pivots, at };
}

// Replay without using sort, ranks or the construction's direction rule.
// Every active line has exactly one zero. Verify the endpoints in order
// by substitution, then use continuity between consecutive zeros.
export function replaySigns(forms, signs, pivots, endpoints, parameter) {
  check(pivots.length === endpoints.length);
  const slopes = forms.map(f => signs[f.slope]);
  const points = pivots.map((i, k) => {
    const f = forms[i], e = endpoints[k];
    check(slopes[i] && e.numerator.join() === dense(f.n, parameter).join() &&
      e.denominator.join() === dense(f.m, parameter).join());
    const values = f.at.map(index => signs[index] * slopes[i]);
    check(!values[i]);
    if (k) check(values[pivots[k - 1]] === slopes[pivots[k - 1]]);
    return values;
  });
  for (const [i, slope] of slopes.entries()) {
    if (slope) check(points.filter(p => !p[i]).length === 1);
    else check(points.every(p => p[i] === signs[forms[i].constant]));
  }
  const intervals = Array.from({ length: points.length + 1 }, (_, k) => slopes.map((s, i) => {
    const left = k ? points[k - 1][i] : -s || signs[forms[i].constant];
    const right = k < points.length ? points[k][i] : s || signs[forms[i].constant];
    check(!left || !right || left === right);
    check(!s || left || right);
    return left || right;
  }));
  return { points, intervals };
}
