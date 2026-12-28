import { hash } from "node:crypto";
import { isProxy } from "node:util/types";
import { compile, createCompiler } from "./algebra.js";

const fields = ["variables", "domain", "quantifier", "claim", "assumptions", "obligations"];

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) {
    throw new Error(`Expected own data field ${key}.`);
  }
  return field.value;
}

function record(value, keys) {
  if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).some(key => !keys.includes(key))) {
    throw new Error(`Expected a plain object with only ${keys.join(", ")}.`);
  }
}

function list(value, name, min, max) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} must be a dense array of ${min}..${max} items.`);
  }
  const result = [];
  for (let i = 0; i < value.length; i++) result.push(data(value, i));
  return result;
}

function validate(spec) {
  record(spec, fields);
  const variables = list(data(spec, "variables"), "variables", 1, 4);
  if (variables.some(v => typeof v !== "string" || !/^[a-zA-Z]$/.test(v)) ||
      (variables.length > 1 && new Set(variables).size !== variables.length)) {
    throw new Error("Use distinct single ASCII letters for variables.");
  }
  const domain = data(spec, "domain"), quantifier = data(spec, "quantifier");
  if (!["real", "integer"].includes(domain)) throw new Error("Use domain real or integer.");
  if (!["forall", "exists", "solve"].includes(quantifier)) throw new Error("Use quantifier forall, exists or solve.");
  const optional = key => Object.hasOwn(spec, key) ? list(data(spec, key), key, 0, 8) : [];
  const assumptions = optional("assumptions"), obligations = optional("obligations");
  for (const label of obligations) {
    if (typeof label !== "string" || label.length > 120 || !label.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)) {
      throw new Error("Obligations must be nonempty single-line labels of at most 120 characters.");
    }
  }
  return { variables, domain, quantifier, claim: data(spec, "claim"), assumptions, obligations };
}

// Fixed field order; preserve the order of declarations, assumptions and open labels.
function interpretation({ problem, normalized, exclusions }) {
  const { variables, domain, quantifier, obligations } = problem;
  return {
    variables, domain, quantifier, claim: normalized.claim, assumptions: normalized.assumptions,
    obligations: obligations.map(label => label.trim().replace(/\s+/g, " ")), exclusions,
  };
}

export function prepareProblem(spec, expectedId, compileFn = compile) {
  const problem = validate(spec);
  function comparison(text) {
    if (typeof text !== "string") throw new Error("Claim and assumptions must be comparison strings.");
    const item = compileFn(text);
    if (!item.relation) throw new Error("Claim and assumptions must be comparisons.");
    if (item.variables.some(v => !problem.variables.includes(v))) {
      throw new Error("Problem uses an undeclared variable.");
    }
    return item;
  }
  const claim = comparison(problem.claim);
  const assumptions = problem.assumptions.map(comparison);
  const normalized = { claim: claim.normalized, assumptions: assumptions.map(item => item.normalized) };
  // Flatten one level in compiler order, then deduplicate only if necessary.
  const guards = [];
  for (let i = -1; i < assumptions.length; i++) {
    const entries = (i < 0 ? claim : assumptions[i]).exclusions;
    if (Array.isArray(entries)) {
      for (let j = 0, n = entries.length; j < n; j++) if (j in entries) guards.push(entries[j]);
    } else guards.push(entries);
  }
  const exclusions = guards.length > 1 ? [...new Set(guards)] : guards;
  const canonical = interpretation({ problem, normalized, exclusions });
  const problemId = `sha256:${hash("sha256", JSON.stringify(canonical), "hex")}`;
  if (expectedId !== undefined && expectedId !== problemId) {
    throw new Error("problemId does not match the supplied problem.");
  }
  return { problem, problemId, claim, assumptions, normalized, exclusions };
}

export function problem(args) {
  record(args, ["problem", "problemId", "compare"]);
  const expectedId = Object.hasOwn(args, "problemId") ? data(args, "problemId") : undefined;
  if (Object.hasOwn(args, "problemId") && typeof expectedId !== "string") {
    throw new Error("Expected a problemId string.");
  }
  const compileCached = createCompiler();
  const original = prepareProblem(data(args, "problem"), expectedId, compileCached);
  const { problem, problemId, normalized, exclusions } = original;
  const result = {
    status: "interpreted",
    scope: "Normalized interpretation only; no proof or semantic equivalence check. Obligation labels are not evidence.",
    problem, problemId, normalized, exclusions, unresolved: problem.obligations,
  };
  if (Object.hasOwn(args, "compare")) {
    const other = prepareProblem(data(args, "compare"), undefined, compileCached);
    const before = interpretation(original), after = interpretation(other);
    result.compareProblemId = other.problemId;
    result.changedFields = Object.keys(before).filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
    result.status = result.changedFields.length ? "drift" : "unchanged";
  }
  return result;
}
