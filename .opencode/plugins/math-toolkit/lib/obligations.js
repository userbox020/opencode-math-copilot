import { isProxy } from "node:util/types";
import { createCompiler } from "./algebra.js";
import { applicability } from "./applicability.js";
import { branches } from "./branches.js";
import { discoverCertificate } from "./discover-certificate.js";
import { prepareProblem } from "./problem.js";
import { realAudit, realPartition } from "./real-audit.js";

function fields(args, allowed) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args))) {
    throw new Error("Expected a plain proof request.");
  }
  const input = Object.create(null);
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!allowed.includes(key) || !field.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) {
      throw new Error(`Use only proof data fields: ${allowed.join(", ")}.`);
    }
    input[key] = field.value;
  }
  return input;
}

function list(value, min, max) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`Expected a dense array of ${min}..${max} items.`);
  }
  return Array.from({ length: value.length }, (_, i) => {
    const item = Object.getOwnPropertyDescriptor(value, i);
    if (!item?.enumerable || !Object.hasOwn(item, "value")) throw new Error("Expected dense data entries.");
    return item.value;
  });
}

// Validate before delegating: cases may return early for unsupported domains.
function validateSteps(input, prepared, compileFn) {
  function text(value) {
    if (typeof value !== "string" || !value.trim() || value.length > 512) {
      throw new Error("Expected an expression of 1..512 characters.");
    }
  }
  function chain(value, max) {
    const steps = list(value, 2, max);
    steps.forEach(text);
    if (compileFn(steps[0]).normalized !== prepared.claim.normalized) {
      throw new Error("The first step must match the original normalized claim.");
    }
  }
  if ("steps" in input) chain(input.steps, 10);
  if ("split" in input) text(input.split);
  if ("branches" in input) {
    for (const branch of list(input.branches, 1, 6)) {
      const spec = fields(branch, ["when", "steps"]);
      text(spec.when);
      if ("steps" in spec) chain(spec.steps, 8);
    }
  }
}

function add(report, id, status, reason, details) {
  report.obligations.push({ id, status, reason, ...details });
}

// Refer to the ordered roots by ID. Every irrational root is isolated for
// the same squarefree union polynomial; never repeat it for each endpoint.
function describePartition(report, rows) {
  const roots = [];
  const rootId = i => `r${(i + 1) / 2}`;
  for (let i = 1; i < rows.length; i += 2) {
    const { cell, truth } = rows[i];
    const root = { id: rootId(i), claim: truth[0], assumptions: truth.slice(1) };
    if (cell.point) root.point = cell.point;
    else {
      report.rootPolynomial = cell.polynomial;
      root.lower = cell.lower;
      root.upper = cell.upper;
    }
    roots.push(root);
  }
  report.roots = roots;
  add(report, "boundaries", "established",
    "All roots, poles and original holes checked separately. Root bounds isolate one root of rootPolynomial (descending coefficients).",
    { rootCount: roots.length, undefinedRoots: roots.filter(r => r.claim === null || r.assumptions.includes(null)).map(r => r.id) });
  return i => i % 2 ? { kind: "root", root: rootId(i) } : {
    kind: "interval", open: true,
    lower: i ? rootId(i - 1) : "-infinity",
    upper: i + 1 < rows.length ? rootId(i + 1) : "+infinity",
  };
}

function realTarget(prepared, report) {
  let rows;
  try {
    rows = realPartition([prepared.claim, ...prepared.assumptions]);
  } catch (error) {
    add(report, "completeness", "unsupported", `Cannot partition the full real line: ${error.message}`);
    return "unsupported";
  }
  const describe = describePartition(report, rows);
  const solutions = [];
  let satisfying = 0, eligible = 0, counterexample;
  for (const [i, { truth }] of rows.entries()) {
    if (!truth.slice(1).every(value => value === true)) continue;
    satisfying++;
    if (truth[0] === null) continue;
    eligible++;
    if (truth[0]) solutions.push(i);
    else counterexample ??= i;
  }
  const example = i => {
    const { cell } = rows[i];
    return cell.sample || cell.point ? { point: cell.sample ?? cell.point } : { root: describe(i).root };
  };
  add(report, "assumptions", satisfying ? "established" : "open",
    satisfying ? "The assumptions hold together on these cells." : "No cell satisfies every assumption. Review the assumptions.",
    { satisfyingCells: satisfying });
  add(report, "domain", eligible ? "established" : "open",
    eligible ? "The original claim is defined on a nonempty eligible domain."
      : "Empty eligible domain. Check assumptions and original divisor exclusions.",
    { eligibleCells: eligible, undefinedClaimCellsUnderAssumptions: satisfying - eligible });
  add(report, "completeness", "established", "Exact signs on every open interval and boundary of the real line.",
    { cells: rows.length, solutionCells: solutions.length });
  if (report.quantifier === "solve") {
    report.solutionCells = solutions.map(describe);
    return "established";
  }
  if (!eligible) return "incomplete";
  if (report.quantifier === "exists") {
    if (!solutions.length) return "refuted";
    report.witness = example(solutions[0]);
  } else if (counterexample !== undefined) {
    report.counterexample = example(counterexample);
    return "refuted";
  }
  return "established";
}

function certificateTarget({ problem, claim, assumptions }, report) {
  if (problem.quantifier !== "forall") {
    add(report, "completeness", "unsupported",
      "Existence and solution sets require a univariate real problem. A universal certificate cannot supply them.");
    return "unsupported";
  }
  const result = discoverCertificate({ expression: problem.claim, domain: problem.domain, assumptions: problem.assumptions });
  const checked = result.status === "certified" && result.rechecked === true && !!result.certificate;
  add(report, "certificate", checked ? "established" : result.status === "unsupported" ? "unsupported" : "open",
    checked ? "Rechecked on the original defined domain, conditional on the stated assumptions. No existence conclusion."
      : `${result.reason ?? "No rechecked certificate."} Supply a separate exact argument.`,
    { discovery: result.status, rechecked: checked, method: result.method });
  if (!checked) return result.status === "unsupported" ? "unsupported" : "incomplete";

  // A concrete tuple can establish nonemptiness only, never universality.
  const tuple = [0, 1, -1].map(n => Object.fromEntries(problem.variables.map(v => [v, [n, 1]])))
    .find(values => assumptions.every(a => a.evaluate(values)?.holds === true) && claim.evaluate(values) !== null);
  add(report, "domain", tuple ? "established" : "open",
    tuple ? "Exact tuple satisfies the assumptions and original guards; used only for nonemptiness."
      : "Establish that the assumptions and original domain admit an assignment.",
    tuple && { tuple });
  return tuple ? "established" : "incomplete";
}

function checkChain(steps, prepared, report, compileFn) {
  const { variables, domain, assumptions } = prepared.problem;
  if (variables.length !== 1 || domain !== "real") {
    add(report, "chain", "unsupported", "Real equivalence checks require one real variable.",
      { audit: "unsupported", firstFailure: null, transitions: [] });
    return;
  }
  const audit = realAudit({ steps, variable: variables[0], assumptions, direction: "equivalent" }, compileFn);
  const status = audit.status === "exact_equivalence" ? "established"
    : ["unsupported", "refuted"].includes(audit.status) ? audit.status : "open";
  add(report, "chain", status, audit.reason ?? (status === "established" ? "Every transition is exactly equivalent."
    : "Inspect the failing transitions and their domains. This checks steps, not the original target."), {
    audit: audit.status, firstFailure: audit.firstFailure,
    transitions: audit.transitions.map(({ from, to, status, lostCount, gainedCount, domainChangeCount }) =>
      ({ from, to, status, lostCount, gainedCount, domainChangeCount })),
  });
}

function checkBranches(input, report, compileFn) {
  const data = { problem: input.problem, problemId: report.problemId };
  for (const key of ["steps", "split", "branches"]) if (key in input) data[key] = input[key];
  const result = branches(data, compileFn);
  const status = result.status === "checked" ? "established"
    : ["refuted", "unsupported"].includes(result.status) ? result.status : "open";
  const details = { check: result.status, unresolved: result.unresolved };
  if (result.status !== "unsupported") {
    details.missingCount = result.missingCount;
    details.overlapCount = result.overlapCount;
    details.missedSolutionCount = result.missedSolutionCount;
    details.cases = result.branches.map(({ when, status }) => ({ when, status }));
  }
  add(report, "branches", status, result.reason ?? (status === "established" ? "Case coverage and branch steps checked."
    : "Cover all cases and verify each branch transition on the original domain."), details);
}

function checkApplication(data, report) {
  const input = fields(data, ["guide", "points", "weights", "other", "interval", "expression"]);
  const { guide, status, requirements, nextChecks } = applicability(input);
  add(report, "prerequisites", status === "applicable" ? "established" : "open",
    "Only the listed theorem prerequisites were checked for the supplied data.", { guide, application: status, requirements, nextChecks });
  add(report, "application", "open", "Justify that this theorem variant and its inputs imply the original target.");
}

export function obligations(args, compileFn = createCompiler()) {
  const input = fields(args, ["problem", "problemId", "steps", "split", "branches", "application"]);
  const prepared = prepareProblem(input.problem, input.problemId, compileFn);
  validateSteps(input, prepared, compileFn);
  const { problem, problemId, exclusions } = prepared;
  const report = {
    scope: "Only the encoded claim where all assumptions hold and all original expressions are defined. Not a formal proof.",
    problemId, domain: problem.domain, variables: problem.variables, quantifier: problem.quantifier,
    claim: problem.claim, assumptions: problem.assumptions, exclusions, obligations: [],
  };
  if ("steps" in input) checkChain(input.steps, prepared, report, compileFn);
  if ("branches" in input || "split" in input) checkBranches(input, report, compileFn);
  if ("application" in input) checkApplication(input.application, report);
  for (const [i, label] of problem.obligations.entries()) {
    add(report, `label:${i + 1}`, "open", "Supply an independent justification; a label is not evidence.", { label });
  }
  const target = problem.domain === "real" && problem.variables.length === 1
    ? realTarget(prepared, report) : certificateTarget(prepared, report);
  report.targetStatus = target;
  add(report, "target", target, {
    established: { solve: "Complete solution cells returned.", forall: "All eligible assignments satisfy the claim.",
      exists: "An eligible witness satisfies the claim." }[problem.quantifier],
    refuted: problem.quantifier === "exists" ? "No eligible cell satisfies the claim." : "An eligible counterexample violates the claim.",
    incomplete: "Resolve the open domain or certificate obligation before concluding.",
    unsupported: "The original target needs a different exact method.",
  }[target]);
  report.status = target === "refuted" ? "refuted"
    : report.obligations.some(row => row.status === "unsupported") ? "unsupported"
    : report.obligations.every(row => row.status === "established") ? "established" : "incomplete";
  if (Buffer.byteLength(JSON.stringify(report)) < 38000) return report;
  return {
    status: "unsupported", targetStatus: "unsupported", scope: report.scope, problemId,
    obligations: [{ id: "report", status: "unsupported", reason: "Exact evidence exceeds the report limit. Simplify the problem without dropping domain guards." }],
  };
}
