import { compile } from "./algebra.js";
import { arithmetic, term } from "./polynomial.js";
import { realPartition } from "./real-audit.js";

export function check(ok) {
  if (!ok) throw new Error("Exact rational substitution recheck failed.");
}

export function render(poly) {
  return [...poly].sort(([a], [b]) => b.length - a.length).map(([key, n], i) => {
    const sign = n < 0n ? "-" : i ? "+" : "";
    const value = n < 0n ? -n : n;
    const power = key.length > 1 ? `${key[0]}^${key.length}` : key;
    return sign + (!key ? String(value) : value === 1n ? power : `${value}*${power}`);
  }).join("") || "0";
}

const comparison = /!=|<=|>=|[≤≥≠=<>]/;

// Rebuild L-R from the two input sides, independent of the comparison
// compiler. Constant denominator normalization can negate both maps.
export function original(text, variables) {
  const item = compile(text, true);
  if (!item.relation || item.variables.some(v => !variables.includes(v))) {
    throw new Error("Each constraint must be a comparison using only the declared variables.");
  }
  const [left, right] = text.split(comparison).map(side => compile(side, true));
  const { add, multiply } = arithmetic();
  const n = add(multiply(left.numerator, right.denominator), multiply(right.numerator, left.denominator), -1n);
  const d = multiply(left.denominator, right.denominator);
  const sign = add(d, item.denominator, -1n).size ? 1n : -1n;
  check(!add(d, item.denominator, sign).size && !add(n, item.numerator, sign).size);
  return { ...item, text, replay: [n, d, ...left.guardPolynomials, ...right.guardPolynomials] };
}

// Homogenize F(t,z) at z=B/A by Horner's rule. N and D must use the
// SAME degree, since A can be negative. A guard only needs a zero test.
function projector({ variable, parameter, numerator, denominator }) {
  const { add, multiply } = arithmetic();
  const degree = poly => Math.max(0, ...[...poly.keys()].map(k => k.split(variable).length - 1));
  function project(poly, m = degree(poly)) {
    const coefficients = [];
    for (const [key, n] of poly) {
      const k = key.split(variable).length - 1;
      (coefficients[k] ??= new Map()).set(key.replaceAll(variable, ""), n);
    }
    let result = coefficients[m] ?? term(0n), power = term(1n);
    for (let i = m - 1; i >= 0; i--) {
      power = multiply(power, denominator);
      result = multiply(result, numerator);
      if (coefficients[i]) result = add(result, multiply(coefficients[i], power), 1n);
    }
    return result;
  }
  return item => {
    const m = Math.max(degree(item.numerator), degree(item.denominator));
    return {
      variables: [parameter], relation: item.relation,
      numerator: project(item.numerator, m), denominator: project(item.denominator, m),
      guardPolynomials: [denominator, ...item.guardPolynomials.map(p => project(p))],
    };
  };
}

// Replay each original monomial using the printed graph. Scale each factor
// independently, undoing the sign of the power of A at each chart cell.
function replay(graph, columns) {
  const { variable, parameter, expression } = graph;
  const parsed = compile(expression, true);
  const { add, multiply, power } = arithmetic();
  check(!parsed.relation && parsed.variables.every(v => v === parameter) &&
    !add(parsed.numerator, graph.numerator, -1n).size && !add(parsed.denominator, graph.denominator, -1n).size);
  function column(numerator) {
    return columns.push({ variables: [parameter], numerator, denominator: term(1n),
      guardPolynomials: [], relation: "!=" }) - 1;
  }
  const pivot = column(parsed.denominator);
  function factor(poly) {
    const terms = [...poly].map(([key, coefficient]) => {
      let n = term(coefficient), degree = 0;
      for (const name of key) {
        if (name === variable) degree++;
        n = multiply(n, name === variable ? parsed.numerator : term(1n, name));
      }
      return { n, degree };
    });
    const m = Math.max(0, ...terms.map(t => t.degree));
    let result = term(0n);
    for (const { n, degree } of terms) {
      result = add(result, multiply(n, power(parsed.denominator, m - degree)), 1n);
    }
    const index = column(result);
    return signs => signs[index] * (m % 2 ? signs[pivot] : 1);
  }
  return item => {
    const [numerator, denominator, ...guards] = item.replay.map(factor);
    return signs => {
      if (!signs[pivot] || !denominator(signs) || guards.some(g => !g(signs))) return null;
      const s = numerator(signs) * denominator(signs);
      return { "=": s === 0, "!=": s !== 0, ">": s > 0, ">=": s >= 0, "<": s < 0, "<=": s <= 0 }[item.relation];
    };
  };
}

// One child is the whole conjunction for one graph, not one child per
// equation. Never drop an assumption to make a child fit the parser.
function reduction(graph, items, projected, index, branch) {
  const { parameter, variable, expression } = graph;
  // This includes the graph denominator and the pivot equation's own
  // guards, even though its numerator vanishes identically on the graph.
  const guards = new Set();
  for (const item of projected) {
    for (const poly of item.guardPolynomials) {
      if (!poly.size) return null;
      if (poly.size !== 1 || !poly.has("")) guards.add(`${render(poly)}!=0`);
    }
  }
  const texts = [...guards];
  for (const [i, item] of items.entries()) {
    if (i === index && items.length > 1) continue;
    // Preserve implicit products without generating ambiguous single-letter calls.
    let text = item.text.replace(/([A-Za-z])\s*(?=[A-Za-z(])/g, "$1*").replaceAll(variable, `(${expression})`);
    if (!text.includes(parameter)) text += `+0*${parameter}`;
    texts.push(text);
  }
  const claim = texts.pop();
  if (texts.length > 8) return null;
  try {
    const compiled = [claim, ...texts].map(text => compile(text));
    if (compiled.some(c => !c.relation || c.variables.some(v => v !== parameter))) return null;
    return { compiled, child: { rule: "rational_substitution", variable: parameter, claim, assumptions: texts, branch } };
  } catch {
    // E.g. a divisor can become identically zero. The polynomial replay
    // still checks that entire branch, but it is not a parseable child.
    return null;
  }
}

export function partition(graph, items, index, branch) {
  const columns = items.map(projector(graph));
  check(!columns[index].numerator.size);
  const child = reduction(graph, items, columns, index, branch);
  const checks = items.map(replay(graph, columns));
  if (columns.length > 72) throw new Error("Too many original factors for rational elimination.");
  const offset = columns.length;
  if (child) columns.push(...child.compiled);
  const rows = realPartition(columns);
  check(rows.length % 2 === 1);
  for (const [i, { cell, signs, truth }] of rows.entries()) {
    check(cell.kind === (i % 2 ? "root" : "interval"));
    const replayed = checks.map(test => test(signs));
    check(replayed.every((holds, j) => holds === truth[j]));
    if (child) check(replayed.every(v => v === true) === truth.slice(offset).every(v => v === true));
  }
  return { rows, reduction: child?.child };
}
