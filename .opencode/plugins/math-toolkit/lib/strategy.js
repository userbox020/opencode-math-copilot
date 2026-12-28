import { isProxy } from "node:util/types";
import { createCompiler } from "./algebra.js";
import { branches } from "./branches.js";
import { discoverCertificate } from "./discover-certificate.js";
import { grid } from "./grid.js";
import { obligations } from "./obligations.js";
import { prepareProblem } from "./problem.js";
import { system } from "./system.js";
import { findGuides, guideById } from "./theorem-facts.js";

const fields = ["problem", "problemId", "steps", "split", "branches", "application", "budget"];

function request(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args))) {
    throw new Error("Expected a plain strategy request.");
  }
  const proof = {};
  let budget = 3;
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!fields.includes(key) || !field.enumerable || !Object.hasOwn(field, "value")) {
      throw new Error(`Strategy accepts only own data fields: ${fields.join(", ")}.`);
    }
    if (key === "budget") budget = field.value;
    else proof[key] = field.value;
  }
  if (!Number.isInteger(budget) || budget < 1 || budget > 4) throw new Error("Use an integer budget of 1..4.");
  return { proof, budget };
}

// These are cues for manual review, never premises or executable methods.
function suggestions({ problem, claim, assumptions }, guide) {
  const ranked = new Map();
  function add(guide) {
    if (!guide || ranked.has(guide.id)) return;
    const { id, title, hypotheses, caution } = guide;
    ranked.set(id, { id, title, hypotheses, caution });
  }
  add(guideById(guide));
  for (const guide of findGuides(problem.obligations.join(" "), 3)) add(guide);
  if (claim.variables.length === 1) {
    const [x] = claim.variables;
    const bounds = new Set();
    for (const item of assumptions) {
      if (!["<=", ">="].includes(item.relation) || !item.polynomial?.has(x) ||
          [...item.polynomial.keys()].some(key => key && key !== x)) continue;
      bounds.add((item.polynomial.get(x) > 0n) === (item.relation === ">=") ? "lower" : "upper");
    }
    if (bounds.size === 2 && problem.domain === "real") add(guideById("closed-interval-optimization"));
    if (claim.polynomial?.has(x + x) && [...claim.polynomial.keys()].every(key => key.length <= 2)) {
      add(guideById("completing-the-square"));
    }
  }
  if (problem.quantifier === "solve" || assumptions.some(item => item.relation === "=")) {
    add(guideById("substitution"));
  }
  if (claim.variables.length > 1 && ["<=", ">="].includes(claim.relation) && claim.polynomial) {
    const terms = [...claim.polynomial.keys()];
    if (terms.some(key => key.length === 2 && key[0] !== key[1])) add(guideById("cauchy-schwarz"));
  }
  if (!ranked.size) add(guideById("substitution"));
  return [...ranked.values()].slice(0, 3);
}

function conditions({ assumptions }) {
  return assumptions.length ? { assumptions } : {};
}

function sample(problem) {
  const { variables, domain, quantifier, claim } = problem;
  const goal = quantifier === "forall" ? "counterexample" : "solutions";
  const ranges = variables.map(() => [-2, 2]);
  const result = grid({ variables, constraints: [claim], ...conditions(problem), ranges, goal });
  const { status, checkedCount, excludedCount, undefinedCount, solutionCount, counterexampleCount } = result;
  const example = goal === "counterexample" ? result.witnesses[0] : result.solutions[0];
  return {
    method: "grid", status, goal, variables, ranges,
    scope: `Exhaustive only in this integer box; a sample of the ${domain} domain, not a general proof or complete solution set.`,
    checkedCount, excludedCount, undefinedCount, solutionCount, counterexampleCount,
    ...(example && { witness: example }),
  };
}

function discover(problem) {
  const result = discoverCertificate({ expression: problem.claim, domain: problem.domain, ...conditions(problem) });
  const { status, scope, method: rule, reason, rechecked, certificate } = result;
  if (status !== "certified" || !rechecked || !certificate) {
    return { method: "discover", status, scope, reason };
  }
  const evidence = Buffer.byteLength(JSON.stringify(certificate)) < 8000
    ? { certificate } : { certificateRule: certificate.rule, omitted: "Full certificate; use discover." };
  return { method: "discover", status, scope, rule, rechecked, ...evidence };
}

function proposeCorrection({ solutionCells, roots, rootPolynomial }, { from, to }) {
  // The original target was solved independently of the steps. Reusing that
  // partition neither rechecks a repair nor validates the failed transition.
  const correction = { solutionCells, roots, ...(rootPolynomial && { rootPolynomial }) };
  return {
    method: "repair", status: "proposed", reused: "obligations", rechecked: false, from, to,
    scope: "Exact original solution set, not a corrected chain. Root bounds isolate roots of rootPolynomial (descending coefficients).",
    ...(Buffer.byteLength(JSON.stringify(correction)) < 10000 ? { correction } : {
      solutionCellCount: solutionCells.length, rootCount: roots.length,
      omitted: "Full correction including root data; use proof or exact repair.",
    }),
  };
}

function trySystem({ variables, assumptions, claim }) {
  const { method: rule, status, scope, rechecked, derivation, ...details } =
    system({ variables, constraints: [...assumptions, claim] });
  const attempt = { method: "system", rule, status, scope, rechecked };
  if (Buffer.byteLength(JSON.stringify(details)) >= 10000) {
    return { ...attempt, omitted: "Full system evidence and derivation; use system." };
  }
  return { ...attempt, ...details, ...(derivation.length && { omitted: "Derivation; use system." }) };
}

function initialAttempt(report) {
  const { status, targetStatus, witness, counterexample, obligations: rows } = report;
  const attempt = { method: "obligations", status, targetStatus };
  for (const row of rows) {
    if (row.id === "chain") {
      attempt.audit = row.audit ?? row.status;
      const failure = row.transitions?.find(t => t.status === "refuted") ?? row.firstFailure ??
        row.transitions?.find(t => t.status !== "exact_equivalence");
      if (failure) attempt.firstFailure = failure;
    }
    if (row.id === "branches") {
      attempt.branches = row.check;
      if (row.cases) {
        attempt.cases = row.cases;
        attempt.missingCount = row.missingCount;
        attempt.overlapCount = row.overlapCount;
        attempt.missedSolutionCount = row.missedSolutionCount;
      }
    }
    if (row.id === "certificate") {
      attempt.discovery = row.discovery;
      if (row.rechecked) attempt.certificate = { rule: row.method, rechecked: row.rechecked };
    }
    if (row.id === "prerequisites") {
      attempt.application = { guide: row.guide, status: row.application, nextChecks: row.nextChecks };
    }
    if (row.id === "completeness" && row.cells) {
      attempt.cells = row.cells;
      attempt.solutionCells = row.solutionCells;
    }
  }
  // A root index alone is not a usable witness without its isolating data.
  const example = witness ?? counterexample;
  if (example) {
    const root = example.root && report.roots.find(r => r.id === example.root);
    attempt[witness ? "witness" : "counterexample"] = !root ? example : root.point
      ? { point: root.point } : { lower: root.lower, upper: root.upper, polynomial: report.rootPolynomial };
  }
  return attempt;
}

export function strategy(args) {
  const { proof, budget } = request(args);
  const compileFn = createCompiler();
  const report = obligations(proof, compileFn);
  const prepared = prepareProblem(proof.problem, report.problemId, compileFn);
  const { problem, problemId, exclusions, claim } = prepared;
  const { quantifier } = problem;
  const initial = initialAttempt(report);
  const attempts = [initial];
  const open = new Map(report.obligations.filter(row => row.status !== "established" && row.id !== "target")
    .map(row => [row.id, `${row.id}: ${row.label ? `${row.label} — ` : ""}${row.reason}`]));
  let { status, targetStatus } = report;

  function finish(stopReason, next) {
    const result = {
      status, targetStatus, problemId, budget, attempts, stopReason,
      scope: `${report.scope} Step and case failures concern the argument. Guide suggestions are advice, not evidence.`,
      unresolved: [...new Set(open.values())], next: [next],
      suggestions: open.size && targetStatus !== "refuted" ? suggestions(prepared, initial.application?.guide) : [],
    };
    if (Buffer.byteLength(JSON.stringify(result)) >= 35000) {
      throw new Error("Strategy result exceeds the output limit; simplify the problem without removing guards.");
    }
    return result;
  }
  const exhausted = () => finish("budget", "Increase the attempt budget to try a distinct check.");
  if (status === "established" || targetStatus === "refuted") {
    return finish("evidence", "Review the exact result against the intended claim and domain.");
  }
  if (open.has("report")) return finish("uncertainty", "Reduce the problem size without dropping conditions.");

  // Explicit cases and certificates have already been attempted by obligations.
  if (open.has("chain") && !initial.branches &&
      problem.variables.length === 1 && problem.domain === "real") {
    if (attempts.length >= budget) return exhausted();
    const { application, ...data } = proof;
    const result = branches(data, compileFn);
    const { status, scope, split, splitSource, branches: cases, unresolved, omittedCells } = result;
    attempts.push({ method: "branches", status, scope, split, splitSource, branches: cases,
      ...(omittedCells && { omittedCells }) });
    unresolved.forEach((reason, i) => open.set(`case:${i}`, reason));
    if (quantifier === "solve" && targetStatus === "established" && initial.audit === "refuted" &&
        initial.firstFailure && report.solutionCells && report.roots) {
      if (attempts.length >= budget) {
        return finish("budget", "Increase the budget to propose a correction from the existing exact solution set.");
      }
      attempts.push(proposeCorrection(report, initial.firstFailure));
      return finish("uncertainty", "Run repair with exact: true on the original steps and assumptions to recheck the correction. Justify the failed transition separately.");
    }
    if (status === "partitioned") {
      return finish("uncertainty", "Repair the failed transition and check each retained case with its own steps.");
    }
  }
  if (targetStatus === "established" || open.has("domain")) {
    return finish("uncertainty", "Resolve the outstanding conditions independently; do not infer them from the claim.");
  }
  if (targetStatus === "unsupported" && problem.domain === "real" && problem.variables.length > 1 &&
      problem.assumptions.length < 8 && (quantifier === "solve" || quantifier === "exists")) {
    if (attempts.length >= budget) return exhausted();
    const check = trySystem(problem);
    attempts.push(check);
    if (check.rechecked === true) {
      if (check.status === "feasible" && quantifier === "solve") {
        open.set("completeness", "A feasible witness does not describe all real solutions.");
        status = targetStatus = "incomplete";
        return finish("uncertainty", "Describe the complete solution set under the original inequalities.");
      }
      if (["unique", "parametric", "infeasible", "solved", "feasible"].includes(check.status)) {
        open.delete("completeness");
        targetStatus = quantifier === "exists" && check.status === "infeasible" ? "refuted" : "established";
        status = targetStatus === "established" && open.size ? "incomplete" : targetStatus;
        return finish("evidence", "Review the rechecked system result in declared variable order and address any remaining obligations.");
      }
    }
  }
  if (quantifier === "forall" && claim.relation !== "!=" && !initial.discovery) {
    if (attempts.length >= budget) return exhausted();
    const check = discover(problem);
    attempts.push(check);
    if (check.status === "certified" && check.rechecked) {
      open.delete("completeness");
      open.delete("target");
      if (exclusions.length || problem.assumptions.length) {
        open.set("domain", "Establish nonemptiness under the original assumptions and exclusions.");
        targetStatus = "incomplete";
      } else targetStatus = "established";
      status = open.size ? "incomplete" : "established";
      return finish("evidence", "Review the rechecked certificate on its defined domain and address any remaining obligations.");
    }
  }
  if (attempts.length >= budget) return exhausted();
  let scan;
  try {
    scan = sample(problem);
  } catch (error) {
    attempts.push({ method: "grid", status: "unsupported", reason: error.message.slice(0, 240) });
    return finish("uncertainty", "The grid exceeded its supported limits. Supply an independent exact argument.");
  }
  attempts.push(scan);
  if (scan.witness && quantifier !== "solve") {
    // A single defined tuple is decisive only for these two polarities.
    open.delete("target");
    open.delete("completeness");
    open.delete("certificate");
    targetStatus = quantifier === "forall" ? "refuted" : "established";
    status = targetStatus === "established" && open.size ? "incomplete" : targetStatus;
    return finish("evidence", "Check the witness in the declared variable order against the original conditions.");
  }
  open.set("sample", "This integer box does not cover the full domain.");
  return finish("uncertainty", "Use an independent exact argument outside the sampled box.");
}
