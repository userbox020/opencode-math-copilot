import { isProxy } from "node:util/types";
import { prepareProblem } from "./problem.js";
import { realPartition } from "./real-audit.js";

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) {
    throw new Error("Expected own JSON data fields.");
  }
  return field.value;
}

function list(value, size) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length !== size || Reflect.ownKeys(value).length !== size + 1) {
    throw new Error(`Expected a dense array of ${size} entries.`);
  }
  return Array.from({ length: size }, (_, i) => data(value, i));
}

function request(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(k => !["problem", "problemId", "ranges"].includes(k))) {
    throw new Error("Use only problem, problemId and ranges.");
  }
  const id = Object.hasOwn(args, "problemId") ? data(args, "problemId") : undefined;
  if (id !== undefined && typeof id !== "string") throw new Error("Expected a problemId string.");
  const original = prepareProblem(data(args, "problem"), id);
  const { variables, domain } = original.problem;
  const supplied = Object.hasOwn(args, "ranges");
  if (!supplied && domain === "real" && variables.length === 1) return { original };
  const box = supplied ? list(data(args, "ranges"), variables.length) : variables.map(() => [-3, 3]);
  let size = 1;
  const ranges = box.map(range => {
    const pair = list(range, 2);
    if (pair.some(n => !Number.isInteger(n) || Math.abs(n) > 1_000_000) || pair[0] > pair[1]) {
      throw new Error("Use integer ranges -1000000 <= lo <= hi <= 1000000.");
    }
    size *= pair[1] - pair[0] + 1;
    if (size > 10001) throw new Error("The integer grid may contain at most 10001 points.");
    return pair;
  });
  return { original, ranges, size, probes: !supplied && domain === "real" };
}

function counts() {
  return { checkedCount: 0, eligibleCount: 0, excludedCount: 0, assumptionExcludedCount: 0,
    undefinedCount: 0, counterexampleCount: 0 };
}

function violation(stats, [claim, ...assumptions]) {
  stats.checkedCount++;
  if (!assumptions.every(value => value === true)) stats.assumptionExcludedCount++;
  else if (claim === null) stats.undefinedCount++;
  else {
    stats.eligibleCount++;
    if (claim === false) stats.counterexampleCount++;
    return claim === false;
  }
  stats.excludedCount++;
  return false;
}

const abs = n => n < 0n ? -n : n;
const compare = ([a, b], [c, d]) => BigInt(a) * BigInt(d) - BigInt(c) * BigInt(b);

// Sign of the descending, squarefree isolation polynomial at a rational.
function side(polynomial, [p, q]) {
  const x = BigInt(p), d = BigInt(q);
  let n = 0n, power = 1n;
  for (const coefficient of polynomial) {
    n = n * x + BigInt(coefficient) * power;
    power *= d;
  }
  return n < 0n ? -1 : n > 0n ? 1 : 0;
}

function relativeTo(point, root) {
  if (root.point) return compare(point, root.point);
  if (compare(point, root.lower) <= 0n) return -1n;
  if (compare(point, root.upper) >= 0n) return 1n;
  // There is exactly one simple root strictly inside the box.
  return side(root.polynomial, point) === side(root.polynomial, root.lower) ? -1n : 1n;
}

function intervalCandidates(sample, left, right, add) {
  const lo = left?.point ?? left?.upper, hi = right?.point ?? right?.lower;
  function offer(p, q) {
    const point = [p, q];
    if ((!left || relativeTo(point, left) > 0n) && (!right || relativeTo(point, right) < 0n)) add(point);
  }
  add(sample.map(BigInt));
  offer(0n, 1n);
  if (lo && hi) offer(BigInt(lo[0]) + BigInt(hi[0]), BigInt(lo[1]) + BigInt(hi[1]));
  for (const edge of [lo, hi]) {
    if (!edge) continue;
    const [a, b] = edge.map(BigInt);
    for (let q = 1n; q <= 16n; q++) {
      const floor = (a * q - (a < 0n ? b - 1n : 0n)) / b;
      offer(floor, q);
      offer(floor + 1n, q);
      if (floor * b === a * q) offer(floor - 1n, q);
    }
  }
}

function exact({ claim, assumptions }) {
  const rows = realPartition([claim, ...assumptions]);
  const stats = counts(), points = new Set();
  let best, height, algebraic, algebraicCount = 0;
  function add([p, q]) {
    let a = abs(p), b = q;
    while (b) [a, b] = [b, a % b];
    p /= a;
    q /= a;
    points.add(`${p}/${q}`);
    const cost = abs(p) + q;
    if (!best || cost < height || (cost === height && (q < best[1] || (q === best[1] && p > best[0])))) {
      best = [p, q];
      height = cost;
    }
  }
  for (const [i, { cell, truth }] of rows.entries()) {
    if (!violation(stats, truth)) continue;
    if (cell.sample) intervalCandidates(cell.sample, rows[i - 1]?.cell, rows[i + 1]?.cell, add);
    else if (cell.point) add(cell.point.map(BigInt));
    else {
      algebraicCount++;
      algebraic ??= { polynomial: cell.polynomial, lower: cell.lower, upper: cell.upper };
    }
  }
  const witness = best ? { point: best.map(String) } : algebraic;
  return {
    status: witness ? "found" : stats.eligibleCount ? "none" : "empty_domain",
    method: "real_sign_chart", exhaustive: true,
    scope: "All real cells where every assumption holds and the original claim is defined. Counts are cells, not points.",
    ...stats, ...(witness && { witness }),
    ...(witness?.polynomial && { isolation: "Unique root of descending coefficients strictly between lower and upper." }),
    minimization: {
      candidateCount: points.size + algebraicCount, global: false,
      pool: "Violating roots, interval samples, zero, mediants and boundary neighbors with denominators 1..16.",
      metric: "Reduced rationals first: minimize |p|+q, then q, then prefer positive. Other roots in increasing order.",
    },
  };
}

function* tuples(axes, prefix = []) {
  if (prefix.length === axes.length) yield prefix;
  else for (const pair of axes[prefix.length]) yield* tuples(axes, [...prefix, pair]);
}

function simpler(rank, best) {
  if (!best) return true;
  for (let i = 0; i < rank.length; i++) if (rank[i] !== best[i]) return rank[i] < best[i];
  return false;
}

function bounded({ original: { problem, claim, assumptions }, ranges, size, probes }) {
  const { variables } = problem, n = variables.length;
  const probeCount = probes ? 5 ** n - 3 ** n : 0;
  const items = [claim, ...assumptions];
  let work = 0;
  for (const item of items) {
    work += item.normalized.length;
    for (const poly of [item.numerator, item.denominator, ...item.guardPolynomials]) {
      for (const key of poly.keys()) work += key.length + 1;
    }
  }
  if (work * (size + probeCount) > 1_000_000) throw new Error("Grid work limit exceeded. Reduce ranges or predicates.");
  const grid = counts(), samples = counts();
  let best, rank;
  function visit(tuple, stats) {
    const values = Object.fromEntries(variables.map((v, i) => [v, tuple[i]]));
    if (!violation(stats, items.map(item => item.evaluate(values)?.holds ?? null))) return;
    const score = [
      tuple.reduce((sum, [p, q]) => sum + Math.abs(p) + q - 1, 0),
      tuple.filter(([p]) => p !== 0).length, new Set(tuple.map(pair => pair.join("/"))).size,
      -tuple.filter(([p, q], i) => q === 1 && ranges[i].includes(p)).length,
      tuple.filter(([p]) => p < 0).length,
    ];
    if (simpler(score, rank)) {
      best = tuple;
      rank = score;
    }
  }
  const axes = ranges.map(([lo, hi]) => Array.from({ length: hi - lo + 1 }, (_, i) => [lo + i, 1]));
  for (const tuple of tuples(axes)) visit(tuple, grid);
  if (probes) {
    const axis = [[-1, 1], [-1, 2], [0, 1], [1, 2], [1, 1]];
    for (const tuple of tuples(variables.map(() => axis))) {
      if (tuple.some(([, q]) => q === 2)) visit(tuple, samples);
    }
  }
  const totals = counts();
  for (const key of Object.keys(totals)) totals[key] = grid[key] + samples[key];
  return {
    status: best ? "found" : "not_found_in_bounds", method: probes ? "integer_grid_and_probes" : "integer_grid",
    exhaustive: false, ranges, ...totals, grid, ...(probes && { samples }),
    scope: "Every tuple in the inclusive integer grid" + (probes ? " and additional half-integer samples" : "") +
      "; counts are tuples. No unrestricted conclusion from absence of a witness.",
    ...(best && { witness: n === 1 ? { point: best[0].map(String) } : { tuple: best } }),
    minimization: {
      candidateCount: totals.counterexampleCount, global: false,
      pool: probes ? "Grid and {-1,-1/2,0,1/2,1} tuples, without repeats." : "Supplied or default integer grid only.",
      metric: "Minimize sum(|p|+q-1), nonzeros, distinct values, then maximize box endpoints; prefer fewer negatives, then enumeration order.",
    },
  };
}

// Independently locate the isolated root in each original comparison's
// own chart. No boundary of a component can equal either strict endpoint.
function atRoot(item, { lower, upper }) {
  const rows = realPartition([item]);
  let i = 0;
  while (i + 1 < rows.length && relativeTo(lower, rows[i + 1].cell) > 0n) i += 2;
  if (i + 1 < rows.length && relativeTo(upper, rows[i + 1].cell) > 0n) i++;
  return rows[i].truth[0];
}

// Use exact homogeneous evaluation, also for chart samples too large for
// the safe-integer binding API. Check every original guard before division.
function atTuple(item, bindings) {
  function value(poly) {
    let total = 0n;
    for (const [key, coefficient] of poly) {
      let term = coefficient;
      for (const [v, [p, q]] of bindings) {
        const degree = BigInt(key.split(v).length - 1);
        term *= p ** degree * q ** (32n - degree);
      }
      total += term;
    }
    return total;
  }
  if (item.guardPolynomials.some(poly => !value(poly))) return null;
  const d = value(item.denominator);
  if (!d) return null;
  const n = value(item.numerator) * (d < 0n ? -1n : 1n);
  return { "=": n === 0n, "!=": n !== 0n, "<": n < 0n, ">": n > 0n, "<=": n <= 0n, ">=": n >= 0n }[item.relation];
}

function recheck({ problem, problemId }, witness) {
  const { claim, assumptions } = prepareProblem(problem, problemId);
  const items = [claim, ...assumptions];
  let truth;
  if (witness.polynomial) {
    const { polynomial, lower, upper } = witness;
    if (compare(lower, upper) >= 0n || side(polynomial, lower) * side(polynomial, upper) !== -1) return false;
    truth = items.map(item => atRoot(item, witness));
  } else {
    const tuple = witness.tuple ?? [witness.point];
    const bindings = problem.variables.map((v, i) => [v, tuple[i].map(BigInt)]);
    truth = items.map(item => atTuple(item, bindings));
  }
  return truth[0] === false && truth.slice(1).every(value => value === true);
}

export function counterexample(args) {
  const input = request(args);
  const { problem, problemId } = input.original;
  const base = { problemId, variables: problem.variables, domain: problem.domain, rechecked: false };
  const unresolved = [...problem.obligations];
  const unsupported = reason => ({ ...base, status: "unsupported", method: "none", scope: "No conclusion.",
    reason, unresolved: [...unresolved, reason] });
  if (problem.quantifier !== "forall") return unsupported("Counterexample search requires quantifier forall.");
  try {
    const result = input.ranges ? bounded(input) : exact(input.original);
    if (result.witness) {
      if (!recheck(input.original, result.witness)) return unsupported("Original-domain witness recheck failed.");
      base.rechecked = true;
    }
    if (result.status === "empty_domain") unresolved.push("Check inconsistent assumptions and original exclusions.");
    if (result.status === "not_found_in_bounds") unresolved.push("Assignments outside the finite search remain unchecked.");
    const report = { ...base, ...result, unresolved };
    return Buffer.byteLength(JSON.stringify(report)) < 18000 ? report : unsupported("Witness exceeds the report limit.");
  } catch (error) {
    return unsupported(error.message.slice(0, 240));
  }
}
