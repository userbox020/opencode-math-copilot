import { compile } from "./algebra.js";

const zero = [0n, 1n], one = [1n, 1n];
const neg = ([p, q]) => [-p, q];
const same = ([p, q], [r, s]) => p === r && q === s;
const pair = ([p, q]) => [String(p), String(q)];
const unit = (size, i) => Array.from({ length: size }, (_, j) => i === j ? one : zero);
const limit = 1n << 1536n;

function arithmetic() {
  let remaining = 250000;
  function spend() {
    if (--remaining < 0) throw new Error("Linear arithmetic work limit exceeded.");
  }
  // Operands are reduced and bounded, so products before reduction need
  // at most twice the bit budget (plus one carry bit for addition).
  function rational(p, q) {
    spend();
    if (!q) throw new Error("Zero pivot in linear elimination.");
    if (!p) return zero;
    if (q < 0n) [p, q] = [-p, -q];
    let a = p < 0n ? -p : p, b = q;
    while (b) {
      spend();
      [a, b] = [b, a % b];
    }
    p /= a;
    q /= a;
    if (p <= -limit || p >= limit || q >= limit) throw new Error("Linear rational exceeds 1536 bits.");
    return [p, q];
  }
  const add = ([p, q], [r, s]) => rational(p * s + q * r, q * s);
  const mul = ([p, q], [r, s]) => rational(p * r, q * s);
  const div = ([p, q], [r, s]) => rational(p * s, q * r);
  const plus = (row, source, factor) => row.map((x, i) => add(x, mul(source[i], factor)));
  return { add, mul, div, plus };
}

function field(object, key) {
  const entry = Object.getOwnPropertyDescriptor(object, key);
  if (!entry?.enumerable || !Object.hasOwn(entry, "value")) throw new Error("Expected own data fields.");
  return entry.value;
}

function texts(args, key, max) {
  const list = field(args, key);
  if (!Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype ||
      !list.length || list.length > max || Reflect.ownKeys(list).length !== list.length + 1) {
    throw new Error(`${key} must be a dense array of 1..${max} strings.`);
  }
  return Array.from({ length: list.length }, (_, i) => {
    const text = field(list, i);
    if (typeof text !== "string" || text.length > 512 || !text.trim()) {
      throw new Error(`${key} entries must be nonempty strings of at most 512 characters.`);
    }
    return text;
  });
}

function parse(text, variables) {
  const item = compile(text, true);
  if (!["=", "<", "<=", ">", ">="].includes(item.relation)) {
    throw new Error("Use comparisons with =, <, <=, > or >=.");
  }
  if (item.variables.some(v => !variables.includes(v))) throw new Error("Undeclared variable in constraint.");
  if (!item.polynomial || item.guardPolynomials.some(p => p.size !== 1 || !p.has(""))) {
    throw new Error("Variable denominators and domain exclusions are unsupported.");
  }
  if ([...item.polynomial.keys()].some(key => key.length > 1)) {
    throw new Error("Expected affine constraints with constant coefficients.");
  }
  return item;
}

function check(ok) {
  if (!ok) throw new Error("Linear system recheck failed.");
}

// Evaluate the compiler's original sparse numerators, not the reduced rows.
// The shared polynomial evaluator's point API only accepts safe JS integers.
function verifyPoint(items, variables, point, math, homogeneous = false) {
  const bindings = new Map(variables.map((name, i) => [name, point[i]]));
  bindings.set("", homogeneous ? zero : one);
  for (const { numerator, relation } of items) {
    let value = zero;
    for (const [key, n] of numerator) value = math.add(value, math.mul([n, 1n], bindings.get(key)));
    const [p] = value;
    check(({ "=": p === 0n, "<": p < 0n, "<=": p <= 0n, ">": p > 0n, ">=": p >= 0n })[relation]);
  }
}

// Rows carry [A, b, multipliers] for A.x = b or A.x <= b (possibly strict).
// Multipliers refer to the original, unoriented numerator of LHS - RHS.
function verifyCombination(row, items, variables, math) {
  const n = variables.length, weights = row.data.slice(n + 1);
  let strict = false;
  for (const [i, { relation }] of items.entries()) {
    const [p] = weights[i];
    if (!p || relation === "=") continue;
    check(!row.equality && (relation.startsWith("<") ? p > 0n : p < 0n));
    if (relation.length === 1) strict = true;
  }
  check(strict === row.strict);
  for (const [j, key] of [...variables, ""].entries()) {
    let value = zero;
    for (const [i, item] of items.entries()) {
      value = math.add(value, math.mul(weights[i], [item.numerator.get(key) ?? 0n, 1n]));
    }
    check(same(value, j === n ? neg(row.data[j]) : row.data[j]));
  }
}

function reduce(items, variables, math, record) {
  const n = variables.length;
  const rows = items.map(({ polynomial, relation }, i) => {
    const data = variables.map(v => [polynomial.get(v) ?? 0n, 1n]);
    data.push([-(polynomial.get("") ?? 0n), 1n], ...unit(items.length, i));
    const flip = relation.startsWith(">");
    if (flip) record({ op: "reverse", row: i + 1, factor: pair(neg(one)) });
    return {
      equality: relation === "=", strict: relation === "<" || relation === ">",
      data: flip ? data.map(neg) : data,
    };
  });

  // Leave row IDs stable. Only equations may pivot, but eliminate their
  // columns from inequalities too, without changing inequality direction.
  const pivots = new Map(), used = new Set(), free = [];
  for (let j = 0; j < n; j++) {
    const i = rows.findIndex((r, k) => r.equality && !used.has(k) && r.data[j][0]);
    if (i < 0) {
      free.push(j);
      continue;
    }
    used.add(i);
    const pivot = rows[i], factor = math.div(one, pivot.data[j]);
    pivot.data = pivot.data.map(x => math.mul(x, factor));
    pivots.set(j, pivot);
    record({ op: "pivot", row: i + 1, variable: variables[j], scale: pair(factor) });
    for (const [k, row] of rows.entries()) {
      if (k === i || !row.data[j][0]) continue;
      const f = neg(row.data[j]);
      row.data = math.plus(row.data, pivot.data, f);
      record({ op: "add", row: k + 1, source: i + 1, factor: pair(f) });
    }
  }

  // Rank lower bound: original equation combinations with an identity minor.
  // Upper bound: n-r independent vectors in the original homogeneous kernel.
  for (const [j, row] of pivots) {
    verifyCombination(row, items, variables, math);
    for (const k of pivots.keys()) check(same(row.data[k], j === k ? one : zero));
  }
  const equations = items.filter(item => item.relation === "=");
  const basis = free.map(j => {
    const direction = unit(n, j);
    for (const [k, row] of pivots) direction[k] = neg(row.data[j]);
    verifyPoint(equations, variables, direction, math, true);
    for (const k of free) check(same(direction[k], j === k ? one : zero));
    return direction;
  });
  const contradiction = rows.find((r, i) => r.equality && !used.has(i) && r.data[n][0]);
  return { pivots, free, basis, contradiction, inequalities: rows.filter(r => !r.equality) };
}

function bound(row, j, point, math) {
  let rhs = row.data[point.length];
  for (const [k, x] of point.entries()) {
    if (k !== j) rhs = math.add(rhs, neg(math.mul(row.data[k], x)));
  }
  return math.div(rhs, row.data[j]);
}

function project(rows, free, variables, math, record) {
  const n = variables.length, remaining = [...free], levels = [];
  let generated = 0;
  while (true) {
    const active = [];
    for (const row of rows) {
      if (row.data.slice(0, n).some(([p]) => p)) active.push(row);
      else if (row.data[n][0] < 0n || (row.strict && !row.data[n][0])) return { contradiction: row };
    }
    if (!remaining.length) {
      check(!active.length);
      break;
    }
    // Eliminate the column producing the fewest pairs plus unchanged rows.
    const choices = remaining.map(j => {
      const lower = [], upper = [], rest = [];
      for (const row of active) {
        const [p] = row.data[j];
        (p < 0n ? lower : p > 0n ? upper : rest).push(row);
      }
      return { j, lower, upper, rest, size: lower.length * upper.length + rest.length };
    });
    const { j, lower, upper, rest, size } = choices.sort((a, b) => a.size - b.size)[0];
    generated += lower.length * upper.length;
    if (size > 128 || generated > 256) throw new Error("Fourier-Motzkin row limit exceeded.");
    record({ op: "project", variable: variables[j], lower: lower.length, upper: upper.length, rows: size });
    levels.push({ j, lower, upper });
    remaining.splice(remaining.indexOf(j), 1);
    rows = rest;
    for (const lo of lower) {
      for (const hi of upper) {
        const factor = math.div(neg(hi.data[j]), lo.data[j]);
        rows.push({ data: math.plus(hi.data, lo.data, factor), strict: lo.strict || hi.strict, equality: false });
      }
    }
  }

  // A midpoint also handles a closed singleton. With one finite endpoint
  // take a unit step into the interval, so strict bounds are respected.
  const point = Array(n).fill(zero);
  for (const { j, lower, upper } of levels.reverse()) {
    let lo, hi;
    for (const row of lower) {
      const x = bound(row, j, point, math);
      if (!lo || math.add(x, neg(lo))[0] > 0n) lo = x;
    }
    for (const row of upper) {
      const x = bound(row, j, point, math);
      if (!hi || math.add(x, neg(hi))[0] < 0n) hi = x;
    }
    if (lo && hi) point[j] = math.div(math.add(lo, hi), [2n, 1n]);
    else if (lo) point[j] = math.add(lo, one);
    else if (hi) point[j] = math.add(hi, neg(one));
    record({ op: "back_substitute", variable: variables[j], value: pair(point[j]) });
  }
  return { point };
}

function solve(items, variables, math) {
  const n = variables.length, derivation = [];
  function record(step) {
    if (derivation.length >= 64) throw new Error("Linear derivation step limit exceeded.");
    derivation.push(step);
  }
  const reduced = reduce(items, variables, math, record);
  const { pivots, free, basis, inequalities } = reduced;
  const mixed = inequalities.length > 0;
  const common = {
    variables, method: mixed ? "fourier_motzkin" : "gaussian_elimination",
    ...(mixed ? { equalityRank: pivots.size } : { rank: pivots.size }),
    rows: "One-based input order; use the numerator of LHS - RHS with positive denominator.",
    derivation, rechecked: true, unresolved: [],
  };
  let { contradiction } = reduced, point = Array(n).fill(zero);
  if (!contradiction && mixed) ({ contradiction, point } = project(inequalities, free, variables, math, record));
  if (contradiction) {
    verifyCombination(contradiction, items, variables, math);
    const { data, equality, strict } = contradiction;
    check(data.slice(0, n).every(([p]) => !p));
    const [rhs] = data[n];
    check(equality ? rhs !== 0n : strict ? rhs <= 0n : rhs < 0n);
    const certificate = {
      coefficients: data.slice(0, n).map(pair), relation: equality ? "=" : strict ? "<" : "<=",
      rhs: pair(data[n]), multipliers: data.slice(n + 1).map(pair),
    };
    record({ op: "contradiction", ...certificate });
    return { ...common, status: "infeasible", scope: "No real solution; rechecked contradiction.", contradiction: certificate };
  }
  for (const [j, row] of pivots) point[j] = bound(row, j, point, math);
  verifyPoint(items, variables, point, math);
  if (mixed) {
    return {
      ...common, status: "feasible", witness: point.map(pair),
      scope: "One exact real witness only; no uniqueness or completeness claim.",
    };
  }
  const parameters = free.map((j, i) => ({
    name: `t${i + 1}`, variable: variables[j], direction: basis[i].map(pair),
  }));
  return {
    ...common, status: free.length ? "parametric" : "unique", solution: point.map(pair), parameters,
    scope: free.length ? "All real solutions: solution + sum(parameter * direction), with independent real parameters."
      : "The unique real solution of the supplied equations.",
  };
}

export function linearSystem(args) {
  if (!args || typeof args !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !["variables", "constraints"].includes(key))) {
    throw new Error("Linear systems accept only variables and constraints.");
  }
  const variables = texts(args, "variables", 4), constraints = texts(args, "constraints", 8);
  if (variables.some(v => !/^[A-Za-z]$/.test(v)) || new Set(variables).size !== variables.length) {
    throw new Error("Use distinct single ASCII letters for variables.");
  }
  try {
    const items = constraints.map(text => parse(text, variables));
    const result = solve(items, variables, arithmetic());
    if (JSON.stringify(result).length >= 36000) throw new Error("Linear report size limit exceeded.");
    return result;
  } catch (error) {
    return {
      variables, status: "unsupported", method: "linear_system", scope: "No conclusion about real solutions.",
      reason: error.message, unresolved: [error.message], derivation: [], rechecked: false,
    };
  }
}
