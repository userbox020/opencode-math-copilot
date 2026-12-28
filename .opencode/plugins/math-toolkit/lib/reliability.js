import { isProxy } from "node:util/types";
import { audit, repair } from "./audit.js";
import { prepareProblem } from "./problem.js";
import { realAudit } from "./real-audit.js";
import { realRepair } from "./real-repair.js";

// Read duplicate fields as data, not via iterators, getters or serialization.
function entries(array, name, min, max = min) {
  if (isProxy(array) || !Array.isArray(array) || Object.getPrototypeOf(array) !== Array.prototype ||
      array.length < min || array.length > max || Reflect.ownKeys(array).length !== array.length + 1) {
    throw new Error(`Invalid ${name} for the supplied problem or domain.`);
  }
  return Array.from({ length: array.length }, (_, i) => {
    const field = Object.getOwnPropertyDescriptor(array, i);
    if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error(`Expected dense ${name} data.`);
    return field.value;
  });
}

function integerPoint(value) {
  const [p, q] = entries(value, "integer point", 2);
  if (!Number.isSafeInteger(p) || !Number.isSafeInteger(q) || q <= 0 || p % q !== 0) {
    throw new Error("Use only integer points in the integer domain.");
  }
}

function checkDomain(operation, input, domain) {
  if (!["real", "integer"].includes(domain)) throw new Error("Use domain real or integer.");
  if (operation === "grid") {
    if (domain === "integer" && Object.hasOwn(input, "tuples")) {
      for (const tuple of entries(input.tuples, "tuples", 1, 64)) {
        entries(tuple, "tuple", input.variables.length).forEach(integerPoint);
      }
    }
    delete input.domain;
  } else if (operation === "audit" || operation === "repair") {
    if (domain === "integer") {
      if (input.exact === true) throw new Error(`Exact ${operation} requires the real domain.`);
      if (Object.hasOwn(input, "samples")) entries(input.samples, "points", 1, 32).forEach(integerPoint);
      else if (!Object.hasOwn(input, "range")) throw new Error("Supply an integer range or integer points.");
    }
    delete input.domain;
  }
}

// Only pass the worker its own fields. Never infer a new problem from a
// simplification: normalized syntax (including original divisors) must match.
export function bindProblem(operation, input, compile) {
  if (!Object.hasOwn(input, "problem")) {
    if (Object.hasOwn(input, "problemId")) throw new Error("problemId requires a problem.");
    if ((operation === "audit" || operation === "repair") && Object.hasOwn(input, "domain")) {
      checkDomain(operation, input, input.domain);
    }
    return;
  }
  const { problem, problemId, normalized, exclusions } = prepareProblem(input.problem, input.problemId, compile);
  delete input.problem;
  delete input.problemId;
  const { variables, domain, claim, assumptions, quantifier } = problem;
  function match(key, ok) {
    if (!ok) throw new Error(`${key} does not match the supplied problem.`);
  }
  if (Object.hasOwn(input, "domain")) match("domain", input.domain === domain);
  if (Object.hasOwn(input, "assumptions")) {
    const supplied = entries(input.assumptions, "assumptions", assumptions.length);
    match("assumptions", supplied.every((text, i) => compile(text).normalized === normalized.assumptions[i]));
  }
  input.domain = domain;
  input.assumptions = assumptions;
  if (operation === "grid") {
    if (Object.hasOwn(input, "variables")) {
      const names = entries(input.variables, "variables", variables.length);
      match("variables", names.every((v, i) => v === variables[i]));
    }
    if (Object.hasOwn(input, "constraints")) {
      const [text] = entries(input.constraints, "constraints", 1);
      match("constraints", compile(text).normalized === normalized.claim);
    }
    input.variables = variables;
    input.constraints = [claim];
    if (!Object.hasOwn(input, "goal")) input.goal = quantifier === "forall" ? "counterexample" : "solutions";
    if (!assumptions.length) delete input.assumptions; // grid requires a nonempty list when present
  } else if (operation === "audit" || operation === "repair") {
    if (variables.length !== 1) throw new Error("A chain requires a single-variable problem.");
    if (Object.hasOwn(input, "variable")) match("variable", input.variable === variables[0]);
    input.variable = variables[0];
    const [first] = entries(input.steps, "steps", 2, 10);
    match("First step", compile(first).normalized === normalized.claim);
  } else {
    if (Object.hasOwn(input, "expression")) match("expression", compile(input.expression).normalized === normalized.claim);
    input.expression = claim;
    if (operation === "certify") {
      if (Object.hasOwn(input, "substitutions")) throw new Error("Cannot use substitutions with a bound problem.");
      delete input.assumptions; // check the stronger statement without using premises
    }
  }
  checkDomain(operation, input, domain);
  return { problem, problemId, problemExclusions: exclusions };
}

export function retainProblem(operation, result, binding, bundle) {
  const { domain, quantifier, assumptions, obligations } = binding.problem;
  Object.assign(result, binding);
  const open = [...obligations];
  if (operation === "certify") {
    result.assumptions = assumptions;
    result.scope += " Certificate check on the claim alone, without relying on the problem assumptions.";
  }
  if (operation === "certify" || operation === "discover") {
    result.scope += " No existence or solution-set claim.";
    if (quantifier !== "forall") open.push("The requested existence or solution set is not established by a certificate.");
  }
  if (obligations.length) result.scope += " Problem obligations remain unchecked.";
  if (open.length) result.unresolved = [...(result.unresolved ?? []), ...open];
  if (bundle) {
    Object.assign(bundle.constraints, {
      problemId: binding.problemId, domain, quantifier, assumptionCount: assumptions.length,
      obligationCount: obligations.length, problemExclusionCount: binding.problemExclusions.length,
    });
    bundle.unresolved.push(...open);
  }
}

function probeFallback(result, exactScan) {
  const scan = result.original ?? result;
  const { reason, firstIssue: issue } = exactScan;
  const fallback = result.fallback = scan.fallback = {
    from: "real_cells", status: "unsupported", to: scan.evidence, reason,
  };
  // Preserve a matching point witness. Only a checked real transition can
  // supersede the probe diagnostic, never the limit that stopped the audit.
  const probe = scan.firstIssue;
  if (issue?.checkedTransitions && issue.status !== "unsupported" &&
      (!probe || issue.from < probe.from || (issue.from === probe.from && issue.status !== probe.status))) {
    if (probe) fallback.probeFirstIssue = probe;
    const { from, to, status, checkedTransitions } = issue;
    scan.firstIssue = { from, to, status, checkedTransitions, evidence: "real_cells" };
    result.scope = scan.scope = "Scan status, transitions and firstFailure describe automatic rational probes; " +
      `agreement is not proof. Exact real cells for the checked prefix give firstIssue: ${from}→${to} ${status}.`;
  }
  const unavailable = `Exact real ${result.original ? "repair" : "audit"} unavailable: ${reason}`;
  result.scope += ` ${unavailable}`;
  if (result.original) result.unresolved.push(unavailable);
  return result;
}

export function publicAudit(input, compile) {
  const { exact, ...args } = input;
  if (Object.hasOwn(input, "exact") && typeof exact !== "boolean") throw new Error("exact must be a boolean.");
  const finite = Object.hasOwn(args, "samples") || Object.hasOwn(args, "range");
  if (finite && exact) throw new Error("Do not combine exact audit with points or range.");
  if (finite || exact === false) return audit(args);
  const result = realAudit(args, compile);
  // Located failures are invalid or unsupported comparisons, not bounds on
  // a successfully parsed partition. Do not retry those with another worker.
  if (exact || result.status !== "unsupported" || result.firstFailure) return result;
  const { reason } = result;
  if (!/exceed|limit|at most|budget/i.test(reason)) return result;
  const scan = audit(args);
  return scan.status === "unsupported" ? result : probeFallback(scan, result);
}

// Only failures of the original sign partition can trigger automatic probes.
// In particular, never retry a failed recheck, replacement or report limit.
const partitionLimits = new Set([
  "Expected an array of at most 64 polynomials.",
  "Input polynomial degree exceeds 32.",
  "Input polynomial coefficient exceeds 256 bits.",
  "Squarefree union degree exceeds 24.",
  "Real sign chart intermediate exceeds 32768 bits.",
  "Real sign chart arithmetic and evaluation operation limit exceeded.",
  "Real root isolation depth limit exceeded.",
]);

export function publicRepair(input, compileFn) {
  const { exact, ...args } = input;
  if (Object.hasOwn(input, "exact") && typeof exact !== "boolean") throw new Error("exact must be a boolean.");
  const finite = Object.hasOwn(args, "samples") || Object.hasOwn(args, "range");
  if (finite && exact) throw new Error("Do not combine exact repair with points or range.");
  if (finite || exact === false) return repair(args);
  // The audit, normalization and independent construction must see identical data.
  args.steps = entries(args.steps, "steps", 2, 10);
  if (Object.hasOwn(args, "assumptions")) args.assumptions = entries(args.assumptions, "assumptions", 0, 8);
  if (Object.hasOwn(args, "replacements")) {
    args.replacements = entries(args.replacements, "replacements", 0, 3)
      .map((chain, i) => entries(chain, `replacement ${i + 1}`, 2, 10));
  }
  const result = realRepair(args, compileFn);
  const { status, firstFailure, reason } = result.original;
  if (exact || status !== "unsupported" || firstFailure || !partitionLimits.has(reason)) return result;
  const scan = repair(args);
  return scan.status === "unsupported" ? result : probeFallback(scan, result.original);
}
