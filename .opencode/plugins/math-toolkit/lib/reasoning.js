import { isProxy } from "node:util/types";
import { analyze, createCompiler } from "./algebra.js";
import { applicability } from "./applicability.js";
import { applyTheorem } from "./apply-theorem.js";
import { argument } from "./argument.js";
import { batch } from "./batch.js";
import { branches } from "./branches.js";
import { certify } from "./certificates.js";
import { construct } from "./construct.js";
import { continuousCheck } from "./continuous-check.js";
import { counterexample } from "./counterexample.js";
import { discreteCheck } from "./discrete-check.js";
import { discoverCertificate } from "./discover-certificate.js";
import { grid } from "./grid.js";
import { obligations } from "./obligations.js";
import { problem } from "./problem.js";
import { bindProblem, publicAudit, publicRepair, retainProblem } from "./reliability.js";
import { resolve, resolveWithJSON } from "./resolve.js";
import { strategy } from "./strategy.js";
import { system } from "./system.js";

function domainCheck({ check }) {
  if (!check || typeof check !== "object" || isProxy(check) || Array.isArray(check) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(check))) {
    throw new Error("Expected a plain check object.");
  }
  const field = Object.getOwnPropertyDescriptor(check, "kind");
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error("Expected check.kind as an own data field.");
  const kind = field.value;
  if (["divisibility", "binomial", "sum", "sequence", "probability"].includes(kind)) return discreteCheck(check);
  if (["derivative", "monotonicity", "dot", "matrix_product"].includes(kind)) return continuousCheck(check);
  throw new Error("Unsupported check.kind.");
}

const chainFields = ["steps", "variable", "assumptions", "direction", "range", "points", "domain", "exact"];
const problemFields = ["problem", "problemId"];
const expressionFields = ["expression", "variable", "assumptions"];
const resolveOptions = ["parameter", "steps", "budget"];
const caseFields = [...problemFields, "steps", "split", "branches"];
const proofFields = [...caseFields, "application"];
const bindable = (run, fields, boundOnly = []) => ({ run, fields: [...fields, ...problemFields], boundOnly });
const solving = new Map([
  ["construct", { run: construct, fields: [...problemFields, ...expressionFields] }],
  ["system", { run: system, fields: ["variables", "constraints"] }],
  ["apply", { run: applyTheorem, fields: [...problemFields, "guide", "substitutions"] }],
  ["argument", { run: argument, fields: [...problemFields, "nodes", "conclusion", "corrections"], required: ["problem", "nodes", "conclusion"] }],
  ["counterexample", { run: counterexample, fields: [...problemFields, "ranges"] }],
  ["domain_check", { run: domainCheck, fields: ["check"] }],
  ["resolve", { run: resolve, fields: [...problemFields, ...expressionFields, ...resolveOptions], required: [] }],
]);
const operations = new Map([
  ["problem", { run: problem, fields: [...problemFields, "compare"] }],
  ["cases", { run: branches, fields: caseFields }],
  ["proof", { run: obligations, fields: proofFields }],
  ["strategy", { run: strategy, fields: [...proofFields, "budget"] }],
  ["analyze", bindable(analyze, ["expression", "domain", "assumptions"])],
  ["certify", bindable(certify, ["expression", "domain", "squares", "substitutions"], ["assumptions"])],
  ["discover", bindable(discoverCertificate, ["expression", "domain", "assumptions"])],
  ["audit", bindable(publicAudit, chainFields)],
  ["repair", bindable(publicRepair, [...chainFields, "replacements"])],
  ["grid", bindable(grid, ["variables", "constraints", "assumptions", "ranges", "tuples", "goal", "symmetry"], ["domain"])],
  ["applicability", { run: applicability, fields: ["guide", "points", "weights", "other", "interval", "expression"] }],
  ["batch", { run: batch, fields: ["items", "timeoutMs"] }],
  ...solving,
]);

export const isReasoningOperation = operation => operations.has(operation);
const exclusiveFields = [...new Set([...operations.values()].flatMap(op => op.fields))]
  .filter(key => !["expression", "variable", "timeoutMs"].includes(key));
export const reasoningField = args => exclusiveFields.find(key => Object.hasOwn(args, key));

function request(args, { fields, boundOnly, required }) {
  const { operation } = args;
  if (![Object.prototype, null].includes(Object.getPrototypeOf(args)) || !Object.hasOwn(args, "operation")) {
    throw new Error("Expected a plain request with an operation.");
  }
  if (boundOnly && Object.hasOwn(args, "problem")) fields = [...fields, ...boundOnly];
  if (operation === "construct" || operation === "resolve") {
    fields = Object.hasOwn(args, "problem") ? problemFields : expressionFields;
    if (operation === "resolve") fields = [...fields, ...resolveOptions];
  }
  const input = {};
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!field.enumerable || !Object.hasOwn(field, "value")) throw new Error("Expected own data fields.");
    if (key === "operation" || key === "report") continue;
    if (!fields.includes(key)) {
      const name = typeof key === "string" && /^[a-zA-Z_]\w{0,47}$/.test(key) ? ` ${key}` : "";
      throw new Error(`Unexpected field${name} for ${operation}. Allowed: ${fields.join(", ")}.`);
    }
    const internal = key === "points" && (operation === "audit" || operation === "repair") ? "samples" : key;
    input[internal] = field.value;
  }
  const report = Object.hasOwn(args, "report") ? args.report : "evidence";
  if (!["evidence", "compact", "bundle"].includes(report) && !(operation === "resolve" && report === "brief")) {
    if (operation === "resolve") throw new Error("report must be evidence, compact, bundle or brief.");
    throw new Error("report must be evidence, compact or bundle.");
  }
  if (Object.hasOwn(input, "problemId") && typeof input.problemId !== "string") {
    throw new Error("Expected a problemId string.");
  }
  const compile = createCompiler();
  const binding = boundOnly && bindProblem(operation, input, compile);
  required ??= operation === "grid" || operation === "system" ? ["variables", "constraints"] : [fields[0]];
  for (const key of required) {
    if (!Object.hasOwn(input, key)) throw new Error(`${operation} requires ${key}.`);
  }
  return { input, report, binding, compile };
}

function solvingCounts(operation, result) {
  const resolution = operation === "resolve";
  const { grid, samples, checkedCount, cellCount, eligibleCellCount } = resolution ? result.evidence : result;
  // The multivariable search can combine a finite grid with additional probes.
  const counts = grid ? { gridCount: grid.checkedCount, sampleCount: samples?.checkedCount } : { checkedCount, cellCount };
  if (!resolution) return counts;
  return {
    ...counts, eligibleCellCount, goalCount: result.goals.length, attemptCount: result.attempts.length,
    recheckedCount: result.attempts.filter(attempt => attempt.rechecked === true).length,
  };
}

function sameMetadata(value, other) {
  if (value === other) return true;
  // Array metadata here consists only of strings, in order.
  if (Array.isArray(value) && Array.isArray(other)) {
    return value.length === other.length && value.every((item, i) => item === other[i]);
  }
  return typeof value === "object" && typeof other === "object" && JSON.stringify(value) === JSON.stringify(other);
}

const solverTrace = new Set(["derivation", "attempts", "certificate", "applications", "terms", "decomposition",
  "positiveTerm", "weight", "dependencies", "status", "targetStatus", "rechecked"]);
const sharedMetadata = new Set(["problemId", "domain", "quantifier", "variables", "claim", "assumptions", "exclusions",
  "parameter", "scope", "method", "chain", "unresolved"]);

// Project only after resolutionReport has reconciled the target, dependencies
// and chain, rendered the explanation and enforced the full report limit.
function briefResolution(answerJSON, evidence, result) {
  const { attempts, goals, evidence: selected } = result;
  // A domain feasibility check can itself contain algebraic isolators.
  const kept = goals.filter(goal => goal.status !== "established" || goal.feasibility);
  // Keep answer structures whole, even when the explanation hit its text
  // limit. A budget-only audit is already present in result.chain.
  const details = {};
  if (selected !== result.chain) {
    for (const key of Object.keys(selected)) {
      if (solverTrace.has(key)) continue;
      const value = selected[key];
      if (sharedMetadata.has(key) && sameMetadata(value, result[key])) continue;
      if (key === "expression" && value === result.claim) continue;
      if (key === "variable" && result.variables.length === 1 && value === result.variables[0]) continue;
      if ((key === "cellCount" || key === "eligibleCellCount") && value === evidence[key]) continue;
      details[key] = value;
    }
  }
  const omitted = { attempts: attempts.length, establishedGoals: goals.length - kept.length, solverTrace: true };
  const next = 'report: "evidence"; not a formal proof.';
  const projection = JSON.stringify({ goals: kept, evidence: details });
  return { evidence: { ...evidence, omitted, next }, json: `${answerJSON.slice(0, -1)},${projection.slice(1)}` };
}

function evidenceFor(operation, result) {
  const { scope, status } = result;
  if (solving.has(operation)) {
    const { method, coverage, exhaustive } = result;
    // Resolve keeps result.method in every projection. This is the outer
    // planner method, not the possibly different result.evidence.method.
    return { kind: operation, scope, ...(operation !== "resolve" && { method }),
      coverage, exhaustive, ...solvingCounts(operation, result) };
  }
  switch (operation) {
    case "problem":
    case "analyze": return { kind: "interpretation", scope };
    case "cases": return { kind: "case_check", scope, cellCount: result.checkedCount, eligibleCellCount: result.eligibleCount };
    case "proof": return { kind: "obligation_check", scope };
    case "strategy": return { kind: "strategy", scope };
    case "discover": return { kind: result.rechecked && status === "certified" ? "exact_certificate" : status, scope };
    case "certify": return status === "certified"
      ? { kind: "exact_certificate", scope }
      : { kind: status, scope: `${scope} No certificate established; not a disproof.` };
    case "applicability": return { kind: "hypothesis_check", scope };
    case "batch": return {
      kind: "batch", scope: "Independent calculations only; use each item's evidence and errors. Not a proof.",
    };
    default: {
      const scan = result.original ?? result;
      const coverage = scan.coverage ?? scan.evidence;
      if (coverage === "real_cells") {
        const kind = ["exact_equivalence", "exact_implication", "unsupported"].includes(status) ? status : "real_cells";
        return { kind, coverage, cellCount: scan.cellCount, eligibleCellCount: scan.eligibleCellCount, scope };
      }
      const exact = scan.status === "exact_equivalence";
      const kind = !coverage ? "unsupported" : exact ? "exact_equivalence"
        : coverage === "integer_grid" || coverage === "integer_range" ? "bounded_exhaustive" : "samples";
      return {
        kind, coverage, checkedCount: scan.checkedCount,
        scope: exact ? `Exact only for transitions marked exact_equivalence. Scan: ${scope}` : scope,
      };
    }
  }
}

// Keep one example of each grid disposition. Transition examples already
// distinguish different failures, and a corrected solution list is not a preview.
function compactExamples(operation, result, evidence) {
  // Never trim the chart (solution sets index it), exact certificates, branch
  // failures or proof obligations. Scope is already present in the envelope.
  if (solving.has(operation) || evidence.coverage === "real_cells" ||
      ["problem", "cases", "proof", "strategy", "discover"].includes(operation)) {
    delete result.scope;
  }
  if (operation === "grid") {
    for (const [key, count] of [["solutions", "solutionCount"], ["witnesses", "counterexampleCount"],
      ["undefinedPoints", "undefinedCount"]]) {
      result[key] = result[key].slice(0, 1);
      if (result[count] > 1) result.omitted[key] = result[count] - 1;
    }
  } else if (operation === "audit" || operation === "repair") {
    const scan = result.original ?? result;
    if (scan.evidence !== "real_cells" && scan.samples?.length > 4) {
      evidence.omitted = { samples: scan.samples.length - 4 };
      scan.samples = scan.samples.slice(0, 4);
    }
  } else if (operation === "batch") {
    // The batch worker shares a row only for identical normalized jobs.
    const seen = new Map();
    result.results = result.results.map((row, index) => {
      if (!row.ok) return row;
      if (!seen.has(row)) {
        seen.set(row, index);
        return row;
      }
      evidence.omitted = { duplicateResults: (evidence.omitted?.duplicateResults ?? 0) + 1 };
      return { operation: row.operation, ok: true, duplicateOf: seen.get(row) };
    });
  }
}

// A finite agreement can still have holes, gained solutions (implication),
// or a sign warning. Only elide uneventful interior links, indexed by "from".
function selectTransitions(scan, omitted) {
  // Real-cell witnesses and solution sets refer to the complete chart. This
  // applies independently to the original chain and every replacement.
  if (scan.evidence === "real_cells" || scan.coverage === "real_cells" || scan.chart) return;
  const count = scan.transitions.length;
  if (count < 4) return;
  scan.transitions = scan.transitions.filter((t, index) => {
    if (!index || index === count - 1 || t.from === scan.firstFailure?.from ||
        !["exact_equivalence", "bounded_agreement", "sampled_agreement"].includes(t.status) ||
        t.lostCount || t.gainedCount || t.undefinedCount || t.domainChangeCount ||
        !Array.isArray(t.examples) || t.examples.length || t.heuristicHints || t.note) return true;
    scan.transitionCount = count;
    ((scan.omittedFromByStatus ??= {})[t.status] ??= []).push(t.from);
    omitted.transitions = (omitted.transitions ?? 0) + 1;
    return false;
  });
}

function selectBundle({ operation, result, evidence, bundle }, input) {
  // Scope is already in evidence. Compute the summary before reducing previews.
  delete result.scope;
  const omitted = evidence.omitted ?? {};
  function preview(object, key, name = key) {
    if (object[key]?.length > 8) {
      omitted[name] = object[key].length - 3;
      object[key] = object[key].slice(0, 3);
    }
  }
  if (operation === "analyze") {
    preview(result, "numerator");
    preview(result, "denominator");
    if (omitted.numerator || omitted.denominator) {
      result.interpretation += " Arrays with omitted terms are previews, not complete polynomials.";
    }
  } else if (operation === "audit" || operation === "repair") {
    const scan = result.original ?? result;
    if (scan.evidence !== "real_cells") delete scan.scope;
    // An unsupported chain may have failed before parsing even the first step.
    if (scan.status !== "unsupported") {
      bundle.constraints.goal = input.steps[0].trim();
      bundle.constraints.lastStep = input.steps.at(-1).trim();
    } else if (scan.firstFailure?.assumption) {
      const validated = scan.firstFailure.assumption - 1;
      omitted.unvalidatedAssumptions = result.assumptions.length - validated;
      result.assumptions = result.assumptions.slice(0, validated);
    }
    // Replacement summaries inherit coverage from the original scan.
    if (evidence.coverage !== "real_cells") {
      selectTransitions(scan, omitted);
      for (const attempt of result.attempts ?? []) selectTransitions(attempt, omitted);
    }
  } else if (operation === "grid") {
    // grid has already parsed every bounded comparison and checked its variables.
    result.constraints = input.constraints.map(text => text.trim());
    delete result.omitted;
  } else if (operation === "applicability") {
    delete result.variant; // retained in bundle.constraints
    delete result.nextChecks; // retained in bundle.next
    for (const key of ["points", "weights", "other"]) preview(result.inputs, key, `inputs.${key}`);
    for (const row of result.requirements) {
      if (row.status !== "satisfied") continue;
      delete row.reason;
      omitted.satisfiedReasons = (omitted.satisfiedReasons ?? 0) + 1;
    }
  }
  if (Object.keys(omitted).length) {
    evidence.omitted = omitted;
    bundle.next.push('Use report: "evidence" for full detail within the operation limits.');
  }
}

function chainBundle(result) {
  const scan = result.original ?? result;
  const { variable, direction, range, evidence: coverage, checkedCount, excludedCount, firstIssue, firstFailure } = scan;
  const cells = coverage === "real_cells";
  const fallback = result.fallback ?? scan.fallback;
  const prefixIssue = firstIssue?.evidence === "real_cells" && !cells;
  const failed = firstFailure ? scan.transitions.find(t => t.from === firstFailure.from)
    : prefixIssue ? scan.transitions.find(t => t.from === fallback.probeFirstIssue?.from)
    : scan.transitions.find(t => t.status === scan.status && t.witness)
      ?? scan.transitions.find(t => t.domainChangeCount || t.undefinedCount);
  const witness = failed?.witness
    ?? (prefixIssue && failed?.status === "domain_changed"
      ? failed.examples.find(e => (e.before === null) !== (e.after === null)) : undefined)
    ?? failed?.examples?.find(e => e.kind === "lost" || (direction === "equivalent" && e.kind === "gained"))
    ?? failed?.examples?.find(e => e.before === null || e.after === null);
  const unresolved = [...(result.unresolved ?? [])];
  if (scan.status === "unsupported") unresolved.push("The chain could not be evaluated.");
  if (scan.status === "refuted") unresolved.push("The original transition fails at the witness.");
  if (scan.status === "no_eligible_points") unresolved.push("No checked point satisfied the assumptions.");
  if (scan.status === "no_eligible_cells") unresolved.push("No real cell satisfied the assumptions.");
  if (scan.transitions.some(t => t.undefinedCount)) {
    unresolved.push(cells ? "Check undefined cells and domain changes." : "Check undefined points and domain changes.");
  }
  if (scan.status === "exact_implication") unresolved.push("Forward implication alone does not establish equivalence.");
  if (fallback) unresolved.push(`Exact real ${result.original ? "repair" : "audit"} unavailable: ${fallback.reason}`);
  if (["bounded_agreement", "sampled_agreement"].includes(scan.status)) {
    unresolved.push("Agreement does not extend beyond the checked domain.");
  }
  const correction = result.correction;
  return {
    constraints: { variable, direction, coverage, range, assumptionCount: result.assumptions?.length ?? 0, excludedCount },
    established: {
      status: result.status, checkedCount, cellCount: scan.cellCount, eligibleCellCount: scan.eligibleCellCount,
      originalStatus: result.original?.status, firstIssue, firstFailure, witness,
      replacementFailure: result.firstFailure?.attempt ? result.firstFailure : undefined,
      witnessStep: (!firstFailure || prefixIssue) && witness ? { from: failed.from, to: failed.to } : undefined,
      witnessEvidence: prefixIssue && witness ? coverage : undefined,
      stopReason: result.stopReason, attempts: result.attempts?.map(a => ({ status: a.status, firstFailure: a.firstFailure })),
      rechecked: correction?.rechecked ?? result.rechecked, mismatches: correction?.mismatches,
      solutionCellCount: correction?.solutionCells?.length,
    },
    unresolved: [...new Set(unresolved)],
    next: [result.status === "exact_solution_set" ? "Use the corrected real solution set; repair the derivation separately."
      : result.status === "bounded_solution_set" ? "Use the corrected finite list only; repair the derivation separately."
      : result.status === "replacement_checked" ? "Review the replacement and its exact or bounded scope."
      : prefixIssue ? "Inspect the exact prefix issue separately from the rational probe results."
      : firstFailure ? "Inspect the first failing step and recheck a replacement under the original assumptions."
      : unresolved.length ? "Check domain restrictions and justify every non-exact step."
      : "Check that the encoded steps match the intended argument."],
  };
}

// Select computed facts, not user-supplied claims, expressions or worker text.
function bundleFor(operation, result) {
  const { domain, status, exclusions, assumptions, excludedCount, checkedCount, problemId } = result;
  if (solving.has(operation)) return {
    constraints: {
      problemId, domain, quantifier: result.quantifier, variable: result.variable, variables: result.variables,
      coverage: result.coverage, ranges: result.ranges, range: result.range, interval: result.interval,
      assumptionCount: assumptions?.length, exclusionCount: exclusions?.length, guide: result.guide, kind: result.kind,
      ...(operation === "resolve" && { parameter: result.parameter, budget: result.budget }),
    },
    established: {
      status, method: result.method, rechecked: result.rechecked, exhaustive: result.exhaustive,
      targetStatus: result.targetStatus, chainStatus: result.chainStatus,
      ...solvingCounts(operation, result), solutionCellCount: result.solutionCells?.length,
      ...(operation === "resolve" && {
        stopReason: result.stopReason, goals: result.goals.map(({ id, status }) => ({ id, status })),
      }),
      witness: result.witness, counterexample: result.counterexample, firstFailure: result.firstFailure,
    },
    unresolved: [...(result.unresolved ?? [])],
    next: [result.unresolved?.length ? "Resolve the remaining conditions within the stated scope."
      : "Review the checked inputs and scope. This is not a formal proof receipt."],
  };
  switch (operation) {
    case "problem": return {
      constraints: {
        problemId, domain: result.problem.domain, quantifier: result.problem.quantifier,
        assumptionCount: result.problem.assumptions.length, exclusionCount: exclusions.length,
      },
      established: { status, changedFields: result.changedFields, compareProblemId: result.compareProblemId },
      unresolved: ["Interpretation is not proof.", ...result.unresolved],
      next: [status === "drift" ? "Review changed fields before reusing any evidence."
        : "Confirm the interpretation and retain the full problem with its ID."],
    };
    case "cases": {
      const failure = result.branches.find(b => b.firstFailure)?.firstFailure;
      return {
        constraints: { problemId, variable: result.variable, splitSource: result.splitSource },
        established: {
          status, cellCount: checkedCount, eligibleCellCount: result.eligibleCount,
          missingCount: result.missingCount, overlapCount: result.overlapCount, missedSolutionCount: result.missedSolutionCount,
          branchStatuses: result.branches.map(b => b.status), firstFailure: failure,
          witness: failure?.cell ?? result.missedSolutions?.[0] ?? result.missing?.[0] ?? result.overlap?.[0],
        },
        unresolved: [...result.unresolved],
        next: [result.unresolved.length ? "Resolve coverage gaps and check each live branch under its condition."
          : "Check the original target and remaining obligations independently."],
      };
    }
    case "proof": return {
      constraints: { problemId, domain, quantifier: result.quantifier, exclusionCount: exclusions?.length },
      established: {
        status, targetStatus: result.targetStatus, witness: result.witness, counterexample: result.counterexample,
        solutionCellCount: result.solutionCells?.length, firstFailure: result.obligations.find(o => o.firstFailure)?.firstFailure,
      },
      unresolved: result.obligations.filter(row => row.status !== "established").map(row => `${row.id}: ${row.status}`),
      next: [status === "established" ? "Confirm the encoded problem matches the intended claim. This is not a formal receipt."
        : status === "refuted" ? "Review the counterexample or the absence of eligible solutions."
        : "Inspect each unresolved obligation and justify it independently."],
    };
    case "strategy": {
      const initial = result.attempts[0];
      const grid = result.attempts.find(attempt => attempt.method === "grid" && attempt.witness);
      return {
        constraints: { problemId, budget: result.budget },
        established: {
          status, targetStatus: result.targetStatus, stopReason: result.stopReason,
          attempts: result.attempts.map(({ method, status }) => ({ method, status })),
          firstFailure: initial.firstFailure,
          witness: initial.witness ?? (grid?.goal === "solutions" ? grid.witness : undefined),
          counterexample: initial.counterexample ?? (grid?.goal === "counterexample" ? grid.witness : undefined),
        },
        unresolved: [...result.unresolved],
        next: [...result.next],
      };
    }
    case "discover": return {
      constraints: { domain, assumptionCount: assumptions.length, exclusionCount: exclusions.length },
      established: { status, method: result.method, rechecked: result.rechecked },
      unresolved: status === "certified"
        ? (assumptions.length || exclusions.length ? ["Check feasibility under the original assumptions and exclusions."] : [])
        : ["No certificate established; this is not a disproof."],
      next: [result.rechecked ? "Check the reconstructed certificate and original restrictions."
        : "Inspect search limits or supply an independent certificate."],
    };
    case "analyze": return {
      constraints: { domain, assumptionCount: assumptions.length, exclusionCount: exclusions.length },
      established: { status: "interpreted", variables: result.variables, relation: result.relation },
      unresolved: ["Parsing does not check assumptions or prove a claim."],
      next: [exclusions.length ? "Review the original divisor exclusions before simplifying." : "Confirm the interpretation and domain."],
    };
    case "certify": return {
      constraints: { domain, exclusionCount: exclusions.length, substitutionCount: result.substitutions?.length ?? 0 },
      established: { status, kind: result.kind },
      unresolved: status !== "certified" ? ["No certificate established; this is not a disproof."]
        : [
          ...(exclusions.length ? ["Excluded points are outside the certificate."] : []),
          ...(result.substitutions?.length ? ["The substitutions are conditions, not existence claims."] : []),
        ],
      next: [status === "certified" ? "Check the original domain, exclusions and substitution conditions."
        : status === "unsupported" ? "Check the supported grammar and certificate limits."
        : "Inspect the residual or supply a different certificate."],
    };
    case "audit":
    case "repair": return chainBundle(result);
    case "grid": {
      const { goal, coverage, ranges, solutionCount, counterexampleCount, undefinedCount } = result;
      const unresolved = [ranges ? "No conclusion outside the integer grid." : "Samples do not establish completeness."];
      if (!result.eligibleCount) unresolved.push("No eligible points.");
      if (undefinedCount) unresolved.push("Constraints were undefined on some eligible points.");
      return {
        constraints: { goal, coverage, ranges, variables: result.variables, assumptionCount: assumptions?.length ?? 0, excludedCount },
        established: {
          status, checkedCount, solutionCount, counterexampleCount, undefinedCount,
          witness: result.witnesses[0], solution: result.solutions[0], undefinedPoint: result.undefinedPoints[0],
        },
        unresolved,
        next: [!result.eligibleCount ? "Review the assumptions and checked domain."
          : undefinedCount ? "Inspect the first undefined tuple against the original constraints."
          : status === "counterexample_found" ? "Recheck the witness against the intended claim."
          : "Justify any extension beyond the checked tuples independently."],
      };
    }
    case "applicability": return {
      constraints: { guide: result.guide, variant: result.variant },
      established: { status, satisfiedCount: result.requirements.filter(r => r.status === "satisfied").length },
      unresolved: result.requirements.filter(r => r.status !== "satisfied").map(r => `${r.requirement}: ${r.status}`),
      next: result.nextChecks,
    };
    case "batch": {
      const failed = result.results.flatMap((row, index) => row.ok ? [] : [index]);
      return {
        constraints: { itemCount: result.results.length, uniqueCount: result.uniqueCount },
        established: {
          status: result.ok ? "completed" : failed.length === result.results.length ? "failed" : "mixed",
          completedCount: result.results.length - failed.length, failedIndices: failed,
        },
        unresolved: failed.length ? ["Failed items have no result."] : [],
        next: [failed.length ? "Inspect individual errors before retrying failed items." : "Check each item's scope and precision."],
      };
    }
  }
}

function boundedReport(json) {
  return Buffer.byteLength(json) < 74000 ? json : "Reasoning error: Result too large to report without truncation.";
}

export function reasoning(roots, args, benchmark) {
  if (benchmark) return "Reasoning error: Reasoning operations are not available in benchmark mode.";
  if (isProxy(args)) return "Reasoning error: Expected a plain request with an operation.";
  const { operation } = args;
  try {
    const op = operations.get(operation);
    const { input, report, binding, compile } = request(args, op);
    if (operation === "resolve" && (report === "evidence" || report === "brief")) {
      const { result, json } = resolveWithJSON(input, compile, report);
      const evidence = evidenceFor(operation, result);
      const output = report === "brief" ? briefResolution(json, evidence, result) : { evidence, json };
      return boundedReport(`{"operation":"resolve","evidence":${JSON.stringify(output.evidence)},"result":${output.json}}`);
    }
    const result = operation === "resolve" ? resolveWithJSON(input, compile, report).result
      : operation === "batch" ? op.run(roots, input) : op.run(input, compile);
    if (["audit", "repair", "grid"].includes(operation) && input.assumptions) result.assumptions = input.assumptions;
    if (operation === "cases" && Object.hasOwn(input.problem, "obligations")) {
      result.unresolved.push(...input.problem.obligations);
    }
    const bundle = report === "bundle" ? bundleFor(operation, result) : undefined;
    if (binding) retainProblem(operation, result, binding, bundle);
    const evidence = evidenceFor(operation, result);
    const output = { operation, evidence, result, bundle };
    if (report === "compact" || report === "bundle") compactExamples(operation, result, evidence);
    if (result.omitted && Object.keys(result.omitted).length) evidence.omitted = result.omitted;
    if (report === "bundle") selectBundle(output, input);
    return boundedReport(JSON.stringify(output));
  } catch (error) {
    let message = error.message?.slice(0, 240).split(/[\r\n]/, 1)[0] || "Invalid request.";
    if ((operation === "audit" || operation === "repair") && !message.startsWith("Unexpected field")) {
      message = message.replace(/\bsample(s?)\b/gi, "point$1");
    }
    return `Reasoning error: ${message}`;
  }
}
