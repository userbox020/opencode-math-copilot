import { isProxy } from "node:util/types";
import { compile } from "./algebra.js";
import { applyTheorem } from "./apply-theorem.js";
import { prepareProblem } from "./problem.js";

function prepare(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !["problem", "problemId"].includes(key))) {
    throw new Error("Supply only problem and optional problemId; applications are inferred.");
  }
  const problem = Object.getOwnPropertyDescriptor(args, "problem");
  const id = Object.getOwnPropertyDescriptor(args, "problemId");
  if (!problem?.enumerable || !Object.hasOwn(problem, "value") ||
      (id && (!id.enumerable || typeof id.value !== "string"))) {
    throw new Error("Expected own data fields problem and optional problemId string.");
  }
  return prepareProblem(problem.value, id?.value);
}

function polynomial(item) {
  return item.polynomial && item.guardPolynomials.every(p => p.size === 1 && p.has(""));
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function weight(n, d) {
  const divisor = gcd(n, d);
  return { numerator: String(n / divisor), denominator: String(d / divisor) };
}

// Monomial keys are sorted letters. A negative cross term -2uv suggests
// (u-v)^2, either a midpoint gap or a two-coordinate determinant gap.
function splits(key) {
  if (key.length === 2) return [[key[0], key[1]]];
  if (key.length !== 4) return [];
  const pairs = [];
  for (let i = 1; i < 4; i++) {
    if (i > 1 && key[i] === key[i - 1]) continue;
    const u = key[0] + key[i], v = key.slice(1, i) + key.slice(i + 1);
    if (u !== v) pairs.push([u, v]);
  }
  return pairs;
}

function squareKey(monomial) {
  return [...monomial + monomial].sort().join("");
}

// Work in units of 1/(2*scale) so even odd cross coefficients split
// exactly. Only use available positive diagonals. This bounded search is
// deliberately incomplete; a miss is not a counterexample.
function infer(claim) {
  const factor = claim.relation === "<=" ? -2n : 2n;
  const target = new Map([...claim.polynomial].map(([key, n]) => [key, n * factor]));
  const crosses = [];
  for (const [key, n] of target) {
    if (n >= 0n) continue;
    const pairs = splits(key).filter(([u, v]) => target.get(squareKey(u)) > 0n && target.get(squareKey(v)) > 0n);
    if (!pairs.length) return null;
    crosses.push({ key, pairs });
  }
  if (!crosses.length || crosses.length > 12) return null;
  crosses.sort((a, b) => a.pairs.length - b.pairs.length);
  let remaining = 512;
  function search(index, residual, leaves) {
    if (--remaining < 0) return null;
    if (index === crosses.length) return [...residual.values()].every(n => n === 0n) ? leaves : null;
    if (leaves.length >= 12) return null;
    const { key, pairs } = crosses[index];
    for (const [u, v] of pairs) {
      const a = squareKey(u), b = squareKey(v);
      const amount = [-residual.get(key) / 2n, residual.get(a), residual.get(b)].reduce((x, y) => x < y ? x : y);
      if (amount <= 0n) continue;
      const next = new Map(residual);
      next.set(a, next.get(a) - amount);
      next.set(b, next.get(b) - amount);
      next.set(key, next.get(key) + 2n * amount);
      const leaf = { u, v, weight: weight(amount, 2n * claim.scale) };
      const result = search(next.get(key) ? index : index + 1, next, [...leaves, leaf]);
      if (result) return result;
    }
    return null;
  }
  return search(0, target, []);
}

function instantiate(problem, { u, v, weight }) {
  const midpoint = u.length === 1;
  const guide = midpoint ? "jensen" : "cauchy-schwarz";
  // For Cauchy choose a*d = u and b*c = v.
  const values = midpoint ? [u, v] : [u[0], v[0], v[1], u[1]];
  const substitutions = values.map((expression, i) => ({ variable: "abcd"[i], expression }));
  const claim = `(${[...u].join("*")}-${[...v].join("*")})^2>=0`;
  return checkLeaf({ ...problem, claim }, guide, substitutions, weight);
}

function checkLeaf(problem, guide, substitutions, multiplier) {
  const result = applyTheorem({ problem, guide, substitutions });
  if (result.status !== "applied" || !result.rechecked || !result.conclusion.matched ||
      result.guide !== guide || result.evidence?.id !== guide || result.evidence.provenance !== "local_guide" ||
      !result.requirements.length || !result.requirements.every(row => row.status === "satisfied")) {
    throw new Error(`Could not recheck ${guide} with the inferred substitutions and original assumptions.`);
  }
  const { comparison, scale } = result.conclusion;
  // The direct rule may match only up to scale. Inferred square subgoals
  // already have their own multiplier and must match their template exactly.
  if (multiplier && (scale.numerator !== "1" || scale.denominator !== "1")) {
    throw new Error("Unexpected scaling of an inferred square gap.");
  }
  return {
    guide, method: result.method, provenance: result.evidence.provenance,
    substitutions: result.substitutions, comparison, weight: multiplier ?? scale,
    requirements: result.requirements, rechecked: true,
  };
}

// Independent of the search and square witnesses: reparse the actual
// instantiated comparisons, clear all denominators and compare every term.
function recomposes(claim, applications) {
  const sum = new Map();
  let common = 1n;
  for (const { comparison, weight } of applications) {
    const gap = compile(comparison, true);
    const n = BigInt(weight.numerator), d = BigInt(weight.denominator) * gap.scale;
    if (!polynomial(gap) || gap.relation !== ">=" || n <= 0n || d <= 0n) return false;
    const divisor = gcd(common, d);
    for (const [key, value] of sum) sum.set(key, value * (d / divisor));
    for (const [key, value] of gap.polynomial) {
      sum.set(key, (sum.get(key) ?? 0n) + value * n * (common / divisor));
    }
    common *= d / divisor;
  }
  const orientation = claim.relation === "<=" ? -1n : 1n;
  for (const key of new Set([...sum.keys(), ...claim.polynomial.keys()])) {
    if ((sum.get(key) ?? 0n) * claim.scale !== orientation * (claim.polynomial.get(key) ?? 0n) * common) return false;
  }
  return applications.length > 0;
}

function derive(args, report) {
  const { problem, problemId, claim, assumptions } = prepare(args);
  Object.assign(report, { problemId, target: claim.normalized });
  if (problem.quantifier !== "forall" || ![">=", "<="].includes(claim.relation)) {
    throw new Error("Only universal weak inequalities are supported.");
  }
  if (![claim, ...assumptions].every(polynomial)) {
    throw new Error("Only polynomial claims and assumptions without variable guards are supported.");
  }

  const direct = applyTheorem({ problem, problemId });
  let applications;
  if (direct.status === "applied") {
    applications = [checkLeaf(problem, direct.guide, direct.substitutions)];
  } else if (direct.status === "not_matched") {
    const proposal = infer(claim);
    if (!proposal) {
      report.status = "incomplete";
      report.unresolved.push("No exact positive combination of checked gaps found within the search limits.");
      return;
    }
    applications = proposal.map(leaf => instantiate(problem, leaf));
  } else {
    // In particular, do not bypass missing AM–GM signs by switching rules.
    report.status = direct.status === "incomplete" ? "incomplete" : "unsupported";
    report.unresolved.push(...direct.unresolved.slice(problem.obligations.length));
    if (!report.unresolved.length) report.unresolved.push("The direct application could not be checked.");
    return;
  }
  if (!recomposes(claim, applications)) throw new Error("The checked gaps do not exactly reconstruct the target.");

  const derivation = applications.map(({ guide, comparison }, i) => ({
    rule: "apply", application: i + 1, checked: true,
    reason: `${guide} with the checked substitutions and hypotheses gives ${comparison}. Let G${i + 1} be its nonnegative left-minus-right gap.`,
  }));
  const sum = applications.map(({ weight: { numerator, denominator } }, i) =>
    `${denominator === "1" ? numerator : `${numerator}/${denominator}`} * G${i + 1}`).join(" + ");
  const orientation = claim.relation === "<=" ? "RHS - LHS" : "LHS - RHS";
  derivation.push({
    rule: "positive_combination", checked: true,
    reason: `Scale the gaps by positive rational weights: ${sum} >= 0. Exact coefficient comparison identifies this sum with ${orientation} of ${claim.normalized}.`,
  });
  Object.assign(report, {
    status: "applied", method: applications.length === 1 ? "direct_application" : "positive_combination",
    applications, derivation, rechecked: true,
  });
}

export function theoremChain(args) {
  const report = {
    status: "unsupported", method: null, problemId: null,
    scope: "Conditional implication only under the original assumptions. Domain existence and obligation labels are not checked.",
    applications: [], derivation: [], rechecked: false, unresolved: [],
  };
  try {
    derive(args, report);
  } catch (error) {
    report.unresolved.push(error.message);
  }
  if (Buffer.byteLength(JSON.stringify(report)) < 34000) return report;
  return {
    status: "unsupported", method: null, problemId: report.problemId, scope: report.scope,
    applications: [], derivation: [], rechecked: false, unresolved: ["The theorem chain exceeds the report limit."],
  };
}
