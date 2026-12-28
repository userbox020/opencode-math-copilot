import { isProxy } from "node:util/types";
import { compile, createCompiler } from "./algebra.js";
import { arithmetic, term } from "./polynomial.js";
import { prepareProblem } from "./problem.js";
import { realPartition } from "./real-audit.js";
import { createChartMemo } from "./real-roots.js";

const comparison = /!=|<=|>=|[≤≥≠=<>]/;
export const cellScope = "Exact on restricted real cells. Not a formal proof.";
export const chartOrder = "Sturm intervals/cuts; claim then assumptions; null = undefined.";
export function rootInterpretation(rootPolynomial) {
  return "Cuts may be holes; [p,q] = p/q." +
    (rootPolynomial ? " One root per open isolator; rootPolynomial in descending powers." : "");
}
const rootId = i => `r${(i + 1) / 2}`;

function request(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args))) throw new Error("Expected a plain construct request.");
  const reusable = Object.hasOwn(args, "problem");
  const keys = reusable ? ["problem", "problemId"] : ["expression", "variable", "assumptions"];
  const input = Object.create(null);
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!keys.includes(key) || !field.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) {
      throw new Error(`Use only construct data fields: ${keys.join(", ")}.`);
    }
    input[key] = field.value;
  }
  if ("problemId" in input && typeof input.problemId !== "string") throw new Error("Expected a problemId string.");
  if (reusable) return input;
  return {
    problem: {
      variables: ["variable" in input ? input.variable : "x"], domain: "real", quantifier: "solve",
      claim: input.expression, assumptions: "assumptions" in input ? input.assumptions : [],
    },
  };
}

class Unsupported extends Error {}

// Only a whole left side may be absolute. Compile both signed comparisons
// directly from the input for replay, not from the derived polynomials.
function original(text, compiler) {
  if (!text.trim() || text.length > 512) throw new Error("Expected a comparison of 1..512 characters.");
  const op = comparison.exec(text);
  if (!op) throw new Error("Expected a comparison.");
  const lhs = text.slice(0, op.index), rhs = text.slice(op.index + op[0].length);
  const absolute = /^\s*abs\s*\(([\s\S]*)\)\s*$/.exec(lhs);
  try {
    if (!absolute) return { ...compiler(text, true), lhs, rhs };
    const inner = absolute[1];
    // Reject an early closing parenthesis such as abs(x)+(1).
    compile(inner, true);
    const positive = compile(`(${inner})${op[0]}${rhs}`, true);
    const negative = compile(`-(${inner})${op[0]}${rhs}`, true);
    const right = compile(rhs, true);
    const [a, b] = positive.normalized.split(` ${positive.relation} `);
    return {
      lhs: inner, rhs, positive, negative, right, relation: positive.relation,
      normalized: `abs(${a}) ${positive.relation} ${b}`,
      variables: positive.variables, exclusions: positive.exclusions,
    };
  } catch (error) {
    throw new Unsupported(error.message);
  }
}

function render(poly) {
  if (!poly.size) return "0";
  if (poly.size === 1 && poly.has("")) return String(poly.get(""));
  let text = "";
  for (const [key, n] of [...poly].sort((a, b) => b[0].length - a[0].length)) {
    const sign = n < 0n ? (text ? " - " : "-") : (text ? " + " : "");
    const value = n < 0n ? -n : n;
    const power = key.length > 1 ? `${key[0]}^${key.length}` : key;
    text += sign + (!key ? String(value) : value === 1n ? power : `${value}*${power}`);
  }
  return text;
}

function holds(sign, op) {
  if (sign === null) return null;
  switch (op) {
    case "=": return sign === 0;
    case "!=": return sign !== 0;
    case ">": return sign > 0;
    case "<": return sign < 0;
    case ">=": return sign >= 0;
    case "<=": return sign <= 0;
    default: throw new Error("Unknown comparison.");
  }
}

function ensure(value) {
  if (!value) throw new Error("Exact construction and original-input replay disagree.");
}

// Build L-R from separately parsed sides. With L=A/B and R=C/E,
// N=AE-BC and D=BE. For |L| use (AE-BC)(AE+BC) only when R>=0.
function transform(item, columns, steps, source) {
  const { multiply, add } = arithmetic();
  const left = compile(item.lhs, true), right = compile(item.rhs, true);
  const a = multiply(left.numerator, right.denominator);
  const b = multiply(right.numerator, left.denominator);
  const d = multiply(left.denominator, right.denominator);
  const n = add(a, b, -1n);
  const guards = [...left.guardPolynomials, ...right.guardPolynomials, d];
  function column(numerator, guardPolynomials = []) {
    return columns.push({ variables: item.variables, numerator, denominator: term(1n), guardPolynomials }) - 1;
  }
  const numerator = render(n);
  const factors = [{ poly: n, index: column(n), name: numerator }];
  const op = item.relation;
  let rhs, polynomial;
  if (item.positive) {
    const sum = add(a, b, 1n);
    factors.push({ poly: sum, index: column(sum), name: render(sum) });
    rhs = columns.push(right) - 1;
    polynomial = multiply(n, sum);
    steps.push({
      rule: "abs_sign_split", source, comparison: item.normalized, right: right.normalized,
      negativeRight: holds(1, op), nonnegativeRight: `Compare L^2 - R^2 ${op} 0 where the input is abs(L) ${op} R.`,
    });
    steps.push({
      rule: "difference_of_squares", source, denominator: render(d), factors: [numerator, factors[1].name],
      reason: "For R >= 0 factor after scaling by D^2 > 0 on domain.",
      result: `${render(polynomial)} ${op} 0`,
    });
  } else {
    const unit = d.size === 1 && d.get("") === 1n;
    polynomial = unit ? n : multiply(n, d);
    steps.push({
      rule: unit ? "collect_terms" : "clear_denominator_square", source, comparison: item.normalized,
      numerator, denominator: render(d),
      reason: unit ? "LHS-RHS on domain." : "Scale by D^2 > 0; retain all holes.",
      result: `${unit ? numerator : render(polynomial)} ${op} 0`,
    });
  }
  // With D = 1 and no input guards the numerator column is already the result.
  const index = polynomial === n && guards.length === 1 ? factors[0].index : column(polynomial, guards);
  return {
    factors,
    sign(signs) {
      if (signs[index] === null) return null;
      if (item.positive && signs[rhs] < 0) return 1;
      return signs[index];
    },
  };
}

// Divide by q*x-p over Z. A successful extraction is checked again by
// multiplying the quotient back, including its constant term.
function divide(coefficients, p, q) {
  const quotient = [];
  let previous = 0n;
  for (const n of coefficients.slice(0, -1)) {
    const value = n + p * previous;
    if (value % q) return null;
    previous = value / q;
    quotient.push(previous);
  }
  if (-p * previous !== coefficients.at(-1)) return null;
  ensure(coefficients.every((n, i) => n === q * (quotient[i] ?? 0n) - p * (quotient[i - 1] ?? 0n)));
  return quotient;
}

function explainZeros({ poly, index, name }, rows, variable, steps) {
  let degree = 0;
  for (const key of poly.keys()) degree = Math.max(degree, key.length);
  if (!degree) {
    steps.push({ rule: "constant", polynomial: name, identicallyZero: !poly.size });
    return;
  }
  let coefficients = new Array(degree + 1);
  for (let i = 0; i <= degree; i++) coefficients[i] = poly.get(variable.repeat(degree - i)) ?? 0n;
  const zeros = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].cell.kind === "root" && !rows[i].signs[index]) zeros.push(i);
  }
  if (degree === 2) {
    const [a, b, c] = coefficients, delta = b * b - 4n * a * c;
    ensure(zeros.length === (delta < 0n ? 0 : delta === 0n ? 1 : 2));
    steps.push({
      rule: "quadratic", polynomial: name, discriminant: String(delta), roots: zeros.map(rootId),
      identity: `4*(${a})*P = (${2n * a}*${variable} + (${b}))^2 - (${delta})`,
      reason: "Discriminant checks root count.",
    });
  }
  const factors = [];
  for (const i of zeros) {
    const point = rows[i].cell.point;
    if (!point) continue;
    const [p, q] = point.map(BigInt);
    let multiplicity = 0;
    while (coefficients.length > 1) {
      const quotient = divide(coefficients, p, q);
      if (!quotient) break;
      coefficients = quotient;
      multiplicity++;
    }
    ensure(multiplicity);
    factors.push({ factor: render(new Map([[variable, q], ...(p ? [["", -p]] : [])])), root: rootId(i), multiplicity });
  }
  if (degree === 1) ensure(factors.length === 1);
  if (factors.length) {
    steps.push({
      rule: degree === 1 ? "linear" : "factor_split", polynomial: name, factors,
      remainingCoefficients: coefficients.map(String),
      reason: "Multiplied back; zeros still subject to guards.",
    });
  }
}

function describe(i, count) {
  return i % 2 ? { kind: "root", root: rootId(i) } : {
    kind: "interval", open: true,
    lower: i ? rootId(i - 1) : "-infinity",
    upper: i + 1 < count ? rootId(i + 1) : "+infinity",
  };
}

function sameCoefficients(a, b) {
  return a === b || (a && b && a.length === b.length && a.every((n, i) => n === b[i]));
}

// Replay ordinary comparisons as original rational functions. For abs,
// max(L-R,-L-R) has the maximum of the two signs, including at equality.
// Include R in the chart to align the construction's sign-split boundaries.
function replay(items, rows, solutions, memo) {
  const originals = [];
  for (const item of items) {
    if (item.positive) originals.push(item.positive, item.negative, item.right);
    else originals.push(item);
  }
  const chart = realPartition(originals, memo);
  ensure(chart.length === rows.length);
  let found = 0, boundaries = 0;
  for (let i = 0; i < chart.length; i++) {
    const row = chart[i], candidate = rows[i];
    ensure(candidate.cell.kind === row.cell.kind);
    if (row.cell.kind === "root") {
      // The isolators can differ. The same squarefree polynomial and
      // increasing root index identify the same algebraic number.
      ensure(sameCoefficients(candidate.cell.polynomial, row.cell.polynomial));
      ensure(sameCoefficients(candidate.cell.point, row.cell.point));
      boundaries++;
    }
    let included = true, start = 0;
    for (let j = 0; j < items.length; j++) {
      let sign = row.signs[start], truth = row.truth[start];
      if (items[j].positive) {
        const second = row.signs[start + 1];
        if (sign === null || second === null) sign = truth = null;
        else if (second > sign) {
          sign = second;
          truth = row.truth[start + 1];
        }
        start += 3;
      } else start++;
      ensure(sign === candidate.signs[j] && truth === candidate.truth[j]);
      if (truth !== true) included = false;
    }
    if (included) {
      const solution = solutions[found++];
      ensure(solution?.kind === row.cell.kind);
      if (solution.kind === "root") ensure(solution.root === `r${boundaries}`);
      else {
        ensure(solution.open === true);
        ensure(solution.lower === (boundaries ? `r${boundaries}` : "-infinity"));
        ensure(solution.upper === (i === chart.length - 1 ? "+infinity" : `r${boundaries + 1}`));
      }
    }
  }
  ensure(found === solutions.length);
}

function solve(prepared, base) {
  const { problem, claim, assumptions } = prepared;
  const variable = problem.variables[0];
  const items = [claim, ...assumptions];
  const columns = [], steps = [];
  const transforms = items.map((item, i) => transform(item, columns, steps, i ? `assumption:${i}` : "claim"));
  const memo = createChartMemo();
  const chart = realPartition(columns, memo);
  for (const factor of transforms[0].factors) explainZeros(factor, chart, variable, steps);
  const rows = [], chartSigns = [];
  const roots = [], solutionCells = [];
  let eligible = 0, satisfying = 0, rootPolynomial;
  for (let i = 0; i < chart.length; i++) {
    const { cell, signs: raw } = chart[i];
    const signs = new Array(items.length), truth = new Array(items.length);
    let allowed = true;
    for (let j = 0; j < items.length; j++) {
      signs[j] = transforms[j].sign(raw);
      truth[j] = holds(signs[j], items[j].relation);
      if (j && truth[j] !== true) allowed = false;
    }
    rows.push({ cell, signs, truth });
    chartSigns.push(signs);
    if (cell.kind === "root") {
      const root = { id: rootId(i), claim: truth[0], assumptions: truth.slice(1) };
      if (cell.point) root.point = cell.point;
      else {
        rootPolynomial = cell.polynomial;
        root.lower = cell.lower;
        root.upper = cell.upper;
      }
      roots.push(root);
    }
    if (!allowed) continue;
    satisfying++;
    if (truth[0] === null) continue;
    eligible++;
    if (truth[0]) solutionCells.push(describe(i, chart.length));
  }
  replay(items, rows, solutionCells, memo);
  steps.push({
    rule: "sign_chart", cells: rows.length, signs: chartSigns,
    reason: chartOrder,
  }, {
    rule: "original_recheck", checkedCells: rows.length, included: solutionCells.length, omitted: rows.length - solutionCells.length,
    reason: "Repartition original fractions and guards, including omissions." +
      (items.some(item => item.positive) ? " Use max(L-R,-L-R) for abs." : ""),
  });
  for (const step of steps) step.checked = true;
  const unresolved = [...problem.obligations];
  if (!eligible) unresolved.push(satisfying ? "Claim undefined everywhere under the assumptions." : "No cell satisfies every assumption.");
  return {
    ...base, status: unresolved.length ? "incomplete" : "solved", scope: cellScope,
    method: claim.positive ? "abs_sign_split" : claim.polynomial ? "polynomial_sign_chart" : "rational_sign_chart",
    variable, expression: problem.claim, assumptions: problem.assumptions, relation: claim.relation,
    interpretation: rootInterpretation(rootPolynomial),
    solutionCells, roots, ...(rootPolynomial && { rootPolynomial }),
    cellCount: rows.length, eligibleCellCount: eligible, emptyDomain: !eligible,
    derivation: steps, rechecked: true, unresolved,
  };
}

export function construct(args, compiler = createCompiler()) {
  const input = request(args);
  let prepared;
  function unsupported(reason) {
    const report = {
      status: "unsupported", scope: "No solution set established. No sampling fallback.", reason, method: null,
      solutionCells: [], roots: [], derivation: [], rechecked: false,
      exclusions: prepared?.exclusions ?? [], unresolved: [...(prepared?.problem.obligations ?? []), reason],
    };
    if (prepared) report.problemId = prepared.problemId;
    if (Buffer.byteLength(JSON.stringify(report)) >= 42000) {
      report.exclusions = [];
      report.unresolved.push("Guard list exceeds the output limit; refer to the original input.");
    }
    return report;
  }
  try {
    prepared = prepareProblem(input.problem, input.problemId, text => original(text, compiler));
  } catch (error) {
    if (error instanceof Unsupported || error.message === "Problem uses an undeclared variable.") return unsupported(error.message);
    throw error;
  }
  const { problem, problemId, exclusions } = prepared;
  if (problem.variables.length !== 1 || problem.domain !== "real" || problem.quantifier !== "solve") {
    return unsupported("Construction requires one real variable and quantifier solve.");
  }
  try {
    const result = solve(prepared, { problemId, exclusions });
    if (Buffer.byteLength(JSON.stringify(result)) < 42000) return result;
    return unsupported("Exact derivation exceeds the report limit. Simplify without dropping guards.");
  } catch (error) {
    return unsupported(error.message);
  }
}
