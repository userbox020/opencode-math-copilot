import { isDeepStrictEqual as same } from "node:util";
import { isProxy } from "node:util/types";
import { compoundSolve } from "./compound-solve.js";
import { construct } from "./construct.js";
import { childSteps, prepareDependent, replayDependent } from "./dependent-plan.js";
import { Unsupported } from "./elementary-reduction.js";
import { elementarySolve } from "./elementary-solve.js";
import { prepareProblem } from "./problem.js";

const fits = report => Buffer.byteLength(JSON.stringify(report)) < 36000;
const solvers = { construct, elementary_solve: elementarySolve, compound_solve: compoundSolve };

function request(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) || !Object.hasOwn(args, "problem")) {
    throw new Error("Expected a plain dependent solve request with a problem.");
  }
  const input = Object.create(null);
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!["problem", "problemId"].includes(key) || !field.enumerable || !Object.hasOwn(field, "value")) {
      throw new Error("Use only problem and optional problemId data fields.");
    }
    input[key] = field.value;
  }
  if ("problemId" in input && typeof input.problemId !== "string") throw new Error("Expected a problemId string.");
  return input;
}

export function eligibleDependent(problem) {
  try {
    prepareDependent(problem);
    return true;
  } catch {
    return false;
  }
}

function solve(prepared) {
  const { problem, problemId, claim, assumptions, exclusions } = prepared;
  const dependencies = [], derivation = [];
  // Follow only the deterministic child. No new strategy attempt or budget
  // is created here. The plan bounds depth and checks for repeated claims.
  function descend(part) {
    const { rule, text, child } = part;
    let result, reason;
    if (child) {
      reason = `${part.reason} Compare ${child.text}.`;
      derivation.push({ rule, reason, comparison: text, result: child.text });
      result = descend(child);
    } else {
      const leaf = { ...problem, claim: text };
      const items = [part.item, ...assumptions];
      const expected = prepareProblem(leaf, undefined, () => items.shift());
      result = solvers[rule]({ problem: leaf, problemId: expected.problemId });
      if (result.status === "unsupported") throw new Unsupported(result.reason);
      if (result.problemId !== expected.problemId || !same(result.exclusions, expected.exclusions) ||
          result.expression !== text || !same(result.assumptions, problem.assumptions)) {
        throw new Unsupported("Child problem or guards changed.");
      }
      reason = `Solve ${text} by ${result.method} on ${result.cellCount} exact cells under the original restrictions.`;
      derivation.push({ rule, reason }, ...childSteps(result));
    }
    const status = result.eligibleCellCount ? "established" : "open";
    dependencies.push({
      id: `dep:${dependencies.length + 1}`, dependsOn: child ? [dependencies.at(-1).id] : [],
      rule, claim: text, status, reason: status === "open" ? result.unresolved.at(-1) : reason,
    });
    return result;
  }
  const leaf = descend(claim);
  const { solutionCells, roots, rootPolynomial, cellCount, eligibleCellCount, unresolved } = leaf;
  const report = {
    status: unresolved.length ? "incomplete" : "solved", method: "dependent_solve", scope: leaf.scope,
    problemId, variable: problem.variables[0], expression: problem.claim, relation: claim.relation,
    assumptions: problem.assumptions, exclusions, interpretation: leaf.interpretation,
    solutionCells, roots, ...(rootPolynomial && { rootPolynomial }),
    cellCount, eligibleCellCount, emptyDomain: !eligibleCellCount, dependencies, unresolved, derivation,
  };
  derivation.push({
    rule: "original_recheck", checkedCells: cellCount, included: solutionCells.length, omitted: cellCount - solutionCells.length,
    reason: "Replay each comparison and guard back to the original claim. Check every cell, including exclusions and omissions.",
  });
  replayDependent(prepared, report);
  for (const step of derivation.slice(0, dependencies.length)) step.checked = true;
  derivation.at(-1).checked = true;
  return { ...report, rechecked: true };
}

export function dependentSolve(args) {
  const input = request(args);
  let prepared;
  function unsupported(reason) {
    const spec = prepared?.problem ?? input.problem;
    const labels = Object.hasOwn(spec, "obligations") ? spec.obligations : [];
    const report = {
      status: "unsupported", reason, method: null, scope: "No solution set established. No sampling fallback.",
      solutionCells: [], roots: [], cellCount: 0, eligibleCellCount: 0, derivation: [], rechecked: false,
      exclusions: prepared?.exclusions ?? [], unresolved: [...labels, reason], dependencies: [],
    };
    if (prepared) {
      report.problemId = prepared.problemId;
      report.variable = prepared.problem.variables[0];
      report.dependencies.push({ id: "dep:1", dependsOn: [], rule: prepared.claim.rule, claim: spec.claim, status: "open", reason });
    }
    if (!fits(report)) {
      report.exclusions = [];
      report.unresolved.push("Guard list exceeds the output limit; refer to the original input.");
    }
    return report;
  }
  try {
    prepared = prepareDependent(input.problem, input.problemId);
  } catch (error) {
    if (error instanceof Unsupported || error.message === "Problem uses an undeclared variable.") return unsupported(error.message);
    throw error;
  }
  try {
    const report = solve(prepared);
    return fits(report) ? report : unsupported("Exact derivation exceeds the report limit. Simplify without dropping guards.");
  } catch (error) {
    return unsupported(error.message);
  }
}
