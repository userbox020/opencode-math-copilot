import { isProxy } from "node:util/types";
import { compile } from "./algebra.js";
import { check, ordered, project, replaySigns } from "./parameter-order.js";
import { prepareProblem } from "./problem.js";

const method = "parameter_regions";
const fits = report => Buffer.byteLength(JSON.stringify(report)) < 36000;

function request(args) {
  const keys = ["problem", "problemId", "parameter"];
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args))) throw new Error("Expected a plain request.");
  const input = Object.create(null);
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!keys.includes(key) || !field.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) {
      throw new Error(`Use only data fields: ${keys.join(", ")}.`);
    }
    input[key] = field.value;
  }
  if ("problemId" in input && typeof input.problemId !== "string") throw new Error("Expected a problemId string.");
  if (typeof input.parameter !== "string" || !/^[A-Za-z]$/.test(input.parameter)) {
    throw new Error("Specify a single ASCII parameter letter.");
  }
  return input;
}

function boundaries(rows) {
  const roots = [];
  let rootPolynomial;
  for (const [i, { cell }] of rows.entries()) {
    check(cell.kind === (i % 2 ? "root" : "interval"));
    if (!i || i % 2 === 0) continue;
    const id = `r${roots.length + 1}`;
    if (cell.point) roots.push({ id, point: cell.point });
    else {
      rootPolynomial = cell.polynomial;
      roots.push({ id, lower: cell.lower, upper: cell.upper });
    }
  }
  check(rows.length === 2 * roots.length + 1);
  return { roots, ...(rootPolynomial && { rootPolynomial }) };
}

function describe(roots, i, parameter) {
  const label = ({ point, id }) => !point ? id : point[1] === "1" ? point[0] : point.join("/");
  if (i % 2) {
    const root = roots[(i - 1) / 2];
    return { when: { kind: "root", root: root.id }, condition: `${parameter} = ${label(root)}` };
  }
  const lower = roots[i / 2 - 1], upper = roots[i / 2];
  const when = { kind: "interval", lower: lower?.id ?? "-infinity", upper: upper?.id ?? "+infinity", open: true };
  const condition = !roots.length ? `${parameter} is real`
    : `${lower ? `${label(lower)} < ` : ""}${parameter}${upper ? ` < ${label(upper)}` : ""}`;
  return { when, condition };
}

function truth([n, d, ...guards], relation) {
  if (!d || guards.includes(0)) return null;
  const s = n * d;
  return { "=": !s, "!=": !!s, "<": s < 0, ">": s > 0, "<=": s <= 0, ">=": s >= 0 }[relation];
}

// Independent truth table for checking both assumptions and fibers.
function replay(values, relation) {
  if (values.slice(1).some(s => s === 0)) return null;
  const allowed = !values[0] ? ["=", "<=", ">="]
    : values[0] === values[1] ? [">", ">=", "!="] : ["<", "<=", "!="];
  return allowed.includes(relation);
}

function solution({ endpoints, intervals, points }) {
  if (intervals.every(t => t === null)) {
    return { kind: "undefined", solutions: [], set: "undefined for every real value" };
  }
  const values = endpoints.map(e => e.value);
  if (intervals.every(t => t === true)) {
    const holes = values.filter((_, i) => !points[i]);
    const set = "all real values" + (holes.length ? ` except ${holes.join(", ")}` : "");
    return { kind: holes.length ? "except" : "all", set, solutions: [set] };
  }
  const pieces = [];
  const included = i => (i % 2 ? points[(i - 1) / 2] : intervals[i / 2]) === true;
  const last = 2 * values.length;
  for (let i = 0; i <= last; i++) {
    if (!included(i)) continue;
    const start = i;
    while (i < last && included(i + 1)) i++;
    if (start === i && i % 2) {
      const point = values[(i - 1) / 2];
      if (!pieces.length && !intervals.includes(true) && points.filter(Boolean).length === 1) {
        return { kind: "one", solutions: [point], set: `{${point}}` };
      }
      pieces.push(`{${point}}`);
    } else {
      const lower = start ? values[Math.floor((start - 1) / 2)] : "-infinity";
      const upper = i === last ? "+infinity" : values[Math.floor(i / 2)];
      pieces.push(`${start % 2 ? "[" : "("}${lower}, ${upper}${i % 2 ? "]" : ")"}`);
    }
  }
  if (!pieces.length) return { kind: "none", solutions: [], set: "no real solution" };
  return { kind: pieces.length === 1 ? "interval" : "union", solutions: pieces, set: pieces.join(" union ") };
}

function solveFiber(forms, signs, relation) {
  const { pivots, at } = ordered(forms, signs);
  const fiber = {
    endpoints: pivots.map(i => forms[i].endpoint),
    intervals: Array.from({ length: pivots.length + 1 }, (_, k) => truth(at(2 * k), relation)),
    points: pivots.map((_, k) => truth(at(2 * k + 1), relation)),
  };
  const result = solution(fiber);
  const direction = ["negative", "zero", "positive"][signs[forms[0].slope] + 1];
  const reason = result.kind === "undefined" ? "A denominator or original guard vanishes for every value."
    : `Numerator slope ${direction}; test ${relation} 0 with the denominator sign on each interval and exclude every guard zero.`;
  return { pivots, branch: { ...result, fiber, reason } };
}

function solve(prepared, base) {
  const { problem, claim, assumptions } = prepared;
  const { variable, parameter } = base;
  const { rows, restrictions, forms } = project(prepared, variable, parameter);
  const cuts = boundaries(rows);
  const branches = [], sources = [];
  for (const [i, { signs, truth }] of rows.entries()) {
    if (!truth.slice(0, assumptions.length).every(t => t === true)) continue;
    const { pivots, branch } = solveFiber(forms, signs, claim.relation);
    sources.push(pivots);
    branches.push({ ...describe(cuts.roots, i, parameter), ...branch });
  }

  let admittedCellCount = 0, eligibleCellCount = 0, seen = 0;
  for (const { cell, signs } of rows) {
    if (cell.kind === "root") seen++;
    const admitted = restrictions.every(({ n, d, guards }, i) =>
      replay([n, d, ...guards].map(j => signs[j]), assumptions[i].relation) === true);
    if (!admitted) continue;
    const branch = branches[admittedCellCount], pivots = sources[admittedCellCount++];
    const { when, fiber } = branch;
    check(when.kind === cell.kind);
    if (cell.kind === "root") check(when.root === `r${seen}`);
    else {
      check(when.open && when.lower === (seen ? `r${seen}` : "-infinity"));
      check(when.upper === (seen === cuts.roots.length ? "+infinity" : `r${seen + 1}`));
    }
    const verified = replaySigns(forms, signs, pivots, fiber.endpoints, parameter);
    let defined = false;
    for (const key of ["points", "intervals"]) {
      check(fiber[key].length === verified[key].length);
      verified[key].forEach((values, k) => {
        const value = replay(values, claim.relation);
        check(fiber[key][k] === value);
        if (value !== null) defined = true;
      });
    }
    check(defined === (branch.kind !== "undefined"));
    if (defined) eligibleCellCount++;
    branch.checked = true;
  }
  check(admittedCellCount === branches.length);
  const unresolved = [...base.labels];
  if (!admittedCellCount) unresolved.push("No parameter cell satisfies all assumptions.");
  else if (!eligibleCellCount) unresolved.push(`The claim is undefined for every real ${variable} on all admitted parameter cells.`);
  return {
    ...base, status: unresolved.length ? "incomplete" : "solved",
    scope: "Exact real affine rational fibers on admissible parameter cells. No step audit or formal proof.",
    expression: problem.claim, assumptions: problem.assumptions,
    interpretation: "Root IDs order parameter cuts. Pairs are fractions; open isolators refer to rootPolynomial. Endpoint numerator and denominator and rootPolynomial use descending coefficients. Fiber intervals run from -infinity through ordered endpoints to +infinity; points test the endpoints. True means solution, false defined but not a solution, null undefined.",
    ...cuts, branches, cellCount: rows.length, admittedCellCount, eligibleCellCount, emptyDomain: !eligibleCellCount,
    derivation: [
      { rule: "collect_coefficients", checked: true,
        reason: `Reconstruct the numerator, denominator and every original guard as m*${variable} + b before dividing.` },
      { rule: "sign_chart", cells: rows.length, checked: true,
        reason: "Split at slope degeneracies, constant zeros, endpoint collisions and assumption boundaries by exact Sturm signs." },
      { rule: "original_recheck", checkedCells: rows.length, included: admittedCellCount, omitted: rows.length - admittedCellCount,
        eligibleCellCount, undefinedCellCount: admittedCellCount - eligibleCellCount, checked: true,
        reason: "Replay omissions, guards, ordered endpoints and interval signs. Include every admitted branch; only cells with a defined value are eligible, even if the claim is false there." },
    ],
    rechecked: true, unresolved,
  };
}

class Unsupported extends Error {}

export function parameterRegions(args) {
  const { problem, problemId, parameter } = request(args);
  const base = { method, parameter };
  function unsupported(reason) {
    const labels = base.labels ?? Object.getOwnPropertyDescriptor(problem, "obligations")?.value ?? [];
    const result = {
      ...base, status: "unsupported", scope: "No solution set established. No sampling fallback.",
      reason, roots: [], branches: [], cellCount: 0, admittedCellCount: 0, eligibleCellCount: 0, derivation: [], rechecked: false,
      labels, exclusions: base.exclusions ?? [], unresolved: [...labels, reason],
    };
    if (!fits(result)) {
      result.exclusions = [];
      result.exclusionsOmitted = true;
    }
    return result;
  }
  let prepared;
  try {
    prepared = prepareProblem(problem, problemId, text => {
      try { return compile(text, true); } catch (error) { throw new Unsupported(error.message); }
    });
  } catch (error) {
    if (error instanceof Unsupported || error.message === "Problem uses an undeclared variable.") return unsupported(error.message);
    throw error;
  }
  const { variables, domain, quantifier, obligations } = prepared.problem;
  Object.assign(base, { problemId: prepared.problemId, exclusions: prepared.exclusions, labels: obligations });
  if (variables.length !== 2 || !variables.includes(parameter) || domain !== "real" || quantifier !== "solve") {
    return unsupported("Use two declared real variables, quantifier solve and one declared parameter.");
  }
  base.variable = variables.find(v => v !== parameter);
  if (prepared.assumptions.some(item => item.variables.includes(base.variable))) {
    return unsupported("Assumptions must involve only the parameter.");
  }
  try {
    const result = solve(prepared, base);
    return fits(result) ? result : unsupported("Parameter regions exceed the report limit.");
  } catch (error) {
    return unsupported(error.message);
  }
}
