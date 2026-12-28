import { compile } from "./algebra.js";
import { arithmetic, term } from "./polynomial.js";

const abs = n => n < 0n ? -n : n;
const degree = p => Math.max(0, ...[...p.keys()].map(k => k.length));
const limit = 1n << 512n;

function ratio(n, d) {
  let a = n, b = d;
  while (b) [a, b] = [b, a % b];
  return [n / a, d / a];
}

// The compiler groups every binary operation. Mine explicit bases as hints
// only; every emitted square is parsed and expanded again by the checker.
function roots({ problem, claim }) {
  const names = problem.variables, result = new Set(names);
  for (let i = 0; i < names.length; i++) {
    for (const y of [...names.slice(i + 1), "1"]) {
      result.add(`${names[i]}-${y}`);
      result.add(`${names[i]}+${y}`);
    }
  }
  const text = claim.normalized;
  for (const { index } of text.matchAll(/\) \^ 2\)/g)) {
    let start = index, depth = 1;
    while (start && depth) {
      const c = text[--start];
      if (c === ")") depth++;
      if (c === "(") depth--;
    }
    if (!depth && index - start < 128) result.add(text.slice(start, index + 1));
  }
  // Taking the even part also suggests multipliers of odd monomials,
  // e.g. y^2*z in x*y^4*z^2.
  for (const key of claim.polynomial.keys()) {
    if (result.size >= 64) break;
    const factors = [];
    for (let i = 1; i < key.length; i++) {
      if (key[i] === key[i - 1]) {
        factors.push(key[i]);
        i++;
      }
    }
    if (factors.length) result.add(factors.join("*"));
  }
  return result;
}

// Each column is an integer polynomial divided by a positive constant.
// Discovery works with the integers; export weights for the actual gaps.
function columns(input, target) {
  const math = arithmetic(), maxDegree = degree(target), list = [];
  const one = { p: term(1n), scale: 1n, factors: [], positive: true };
  function product(a, b) {
    if (degree(a.p) + degree(b.p) > maxDegree || a.scale * b.scale >= limit) return null;
    return {
      p: math.multiply(a.p, b.p), scale: a.scale * b.scale,
      factors: [...a.factors, ...b.factors], positive: a.positive && b.positive,
    };
  }
  const gaps = input.assumptions.map(({ polynomial, scale, relation }, i) => ({
    p: relation.startsWith("<") ? math.multiply(term(-1n), polynomial) : polynomial,
    scale, factors: [{ kind: "premise", assumption: i + 1 }], positive: relation.length === 1,
  })).filter(g => g.p.size && degree(g.p) <= maxDegree);
  // Nondecreasing indices avoid permuting the same product.
  const multipliers = [...gaps];
  function extend(base, start) {
    for (let i = start; i < gaps.length; i++) {
      const next = product(base, gaps[i]);
      if (!next) continue;
      list.push(next);
      if (next.factors.length === 2) multipliers.push(next);
      if (next.factors.length < 4) extend(next, i);
    }
  }
  list.push(one, ...gaps);
  gaps.forEach(extend);
  if (maxDegree >= 2) {
    for (const root of roots(input)) {
      const c = compile(root, true);
      if (!c.polynomial?.size || c.relation || c.exclusions.length || 2 * degree(c.polynomial) > maxDegree) continue;
      const square = {
        p: math.power(c.polynomial, 2), scale: c.scale ** 2n,
        factors: [{ kind: "square", root }], positive: false,
      };
      list.push(square);
      for (const gap of multipliers) {
        const multiple = product(gap, square);
        if (multiple) list.push(multiple);
      }
    }
  }
  return list;
}

export function searchCone(input, report) {
  const { claim } = input, strict = claim.relation.length === 1;
  const target = claim.relation.startsWith("<")
    ? arithmetic().multiply(term(-1n), claim.polynomial) : claim.polynomial;
  if (!target.size) return strict ? null : [];
  const candidates = columns(input, target);
  let work = 60000;
  // Invariant: residual / denominator is the unaccounted part of the
  // oriented claim numerator. Cancel a leading coefficient exactly and
  // prefer short residuals. Allow cancellation of newly introduced terms.
  function visit(residual, denominator, terms, positive) {
    if (!residual.size) return !strict || positive ? terms : null;
    if (terms.length >= 12) return null;
    let key = "";
    for (const k of residual.keys()) {
      if (k.length > key.length || (k.length === key.length && k < key)) key = k;
    }
    const a = residual.get(key), options = [];
    for (const column of candidates) {
      if (--work < 0) throw new Error("Cone search work limit reached.");
      const b = column.p.get(key);
      if (!b || (a < 0n) !== (b < 0n)) continue;
      if (report.attempts >= 1200 || (work -= residual.size + column.p.size) < 0) {
        throw new Error("Cone search attempt or work limit reached.");
      }
      report.attempts++;
      const [n, d] = ratio(abs(a), abs(b)), nextDen = denominator * d;
      if (nextDen >= limit) continue;
      const next = new Map();
      for (const [k, v] of residual) next.set(k, v * d);
      for (const [k, v] of column.p) {
        const value = (next.get(k) ?? 0n) - n * v;
        if (value) next.set(k, value);
        else next.delete(k);
      }
      if (next.size > 128 || [...next.values()].some(v => abs(v) >= limit)) continue;
      const weight = ratio(n * column.scale, nextDen * claim.scale);
      if (weight.some(v => v >= limit)) continue;
      const term = { weight: weight.map(String), factors: column.factors };
      const witness = positive || column.positive;
      if (!next.size && (!strict || witness)) return [...terms, term];
      if (next.size) options.push({ next, nextDen, term, witness });
    }
    options.sort((a, b) => a.next.size - b.next.size || Number(b.witness) - Number(a.witness));
    for (const { next, nextDen, term, witness } of options.slice(0, 8)) {
      const found = visit(next, nextDen, [...terms, term], witness);
      if (found) return found;
    }
    return null;
  }
  return visit(target, 1n, [], false);
}
