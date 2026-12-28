import { isProxy } from "node:util/types";
import { compile } from "./algebra.js";
import { discoverCertificate } from "./discover-certificate.js";
import { arithmetic } from "./polynomial.js";
import { prepareProblem } from "./problem.js";
import { guideById } from "./theorem-facts.js";

// Guide prose is evidence of provenance, never an executable rule. Each
// oriented template gap must independently equal the square of its root.
const rules = [
  {
    id: "cauchy-schwarz", names: "abcd", method: "two_coordinate_dot_product",
    comparison: "(a^2+b^2)*(c^2+d^2)>=(a*c+b*d)^2", root: "a*d-b*c",
  },
  {
    id: "am-gm", names: "ab", method: "two_term_squared_am_gm",
    comparison: "(a+b)^2>=4*a*b", root: "a-b",
  },
  {
    id: "jensen", names: "ab", method: "quadratic_midpoint",
    comparison: "2*(a^2+b^2)>=(a+b)^2", root: "a-b",
  },
];

function fields(value, allowed) {
  if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error("Expected a plain object.");
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!allowed.includes(key) || !field.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) {
      throw new Error(`Use only data fields: ${allowed.join(", ")}.`);
    }
    result[key] = field.value;
  }
  return result;
}

function readMap(list) {
  if (isProxy(list) || !Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype ||
      !list.length || list.length > 4 || Reflect.ownKeys(list).length !== list.length + 1) {
    throw new Error("Expected a dense array of 1..4 substitutions.");
  }
  const map = new Map();
  for (let i = 0; i < list.length; i++) {
    const item = Object.getOwnPropertyDescriptor(list, i);
    const { variable, expression } = fields(item?.enumerable && item.value, ["variable", "expression"]);
    if (typeof variable !== "string" || !/^[a-d]$/.test(variable) || map.has(variable) || typeof expression !== "string") {
      throw new Error("Use distinct template variables and polynomial expression strings.");
    }
    map.set(variable, expression);
  }
  return map;
}

function polynomial(value) {
  return value.polynomial && value.guardPolynomials.every(p => p.size === 1 && p.has(""));
}

// Compare sparse oriented residuals with their original positive denominators.
// A zero residual cannot identify a particular instance by proportionality.
function scaleOf(left, right) {
  if (!left.polynomial.size || left.polynomial.size !== right.polynomial.size) return null;
  const [key, a] = left.polynomial.entries().next().value, b = right.polynomial.get(key);
  if (!b) return null;
  for (const [k, n] of left.polynomial) {
    if (!right.polynomial.has(k) || n * b !== a * right.polynomial.get(k)) return null;
  }
  const orientation = item => item.relation?.startsWith("<") ? -1n : 1n;
  let n = orientation(left) * a * right.scale, d = orientation(right) * b * left.scale;
  if (n * d < 0n && left.relation !== "=") return null;
  if (n < 0n) n = -n;
  if (d < 0n) d = -d;
  let x = n, y = d;
  while (y) [x, y] = [y, x % y];
  return { numerator: String(n / x), denominator: String(d / x) };
}

function requirements(rule, entries, prepared) {
  if (rule.id === "cauchy-schwarz") return [{
    requirement: "Two real vectors of equal length", status: "satisfied",
    reason: "Four real polynomial values form (a,b) and (c,d), each of length two.",
  }];
  if (rule.id === "jensen") return [
    { requirement: "Convexity on an interval containing both inputs", status: "satisfied",
      reason: "Both inputs are real; f(t)=t^2 has f''(t)=2 on the real line." },
    { requirement: "Nonnegative weights summing to one", status: "satisfied", reason: "1/2 + 1/2 = 1." },
  ];
  return entries.map(({ variable, expression, value }) => {
    const requirement = `(${expression}) >= 0`;
    const index = prepared.assumptions.findIndex(c => c.relation !== "!=" && scaleOf(c, value));
    if (index !== -1) return {
      variable, requirement, status: "satisfied", assumption: index + 1, reason: prepared.normalized.assumptions[index],
    };
    const check = discoverCertificate({ expression: requirement, domain: prepared.problem.domain });
    if (check.status === "certified" && check.rechecked && check.certificate) {
      return { variable, requirement, status: "satisfied", reason: "Rechecked nonnegative polynomial.", method: check.method };
    }
    return { variable, requirement, status: "open", reason: "No matching sign assumption or exact nonnegativity certificate." };
  });
}

// Only mine fully grouped compiler output for candidate operands. Matching
// the surface form alone is never sufficient to accept a substitution.
function parts(text, op) {
  if (!text?.startsWith("(") || !text.endsWith(")")) return null;
  let depth = 0;
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")") depth--;
    if (!depth && text.startsWith(` ${op} `, i)) return [text.slice(1, i), text.slice(i + 3, -1)];
  }
  return null;
}

function unscale(text) {
  const quotient = parts(text, "/");
  if (quotient && /^\d+$/.test(quotient[1])) return unscale(quotient[0]);
  const product = parts(text, "*");
  if (product && /^\d+$/.test(product[0])) return unscale(product[1]);
  if (product && /^\d+$/.test(product[1])) return unscale(product[0]);
  return text;
}

function squareBase(text) {
  const pair = parts(text, "^");
  return pair?.[1] === "2" ? pair[0] : null;
}

function structured(rule, larger, smaller) {
  if (rule.id === "cauchy-schwarz") {
    const factors = parts(unscale(larger), "*");
    const values = factors?.flatMap(f => parts(f, "+")?.map(squareBase) ?? []);
    return values?.length === 4 && values.every(Boolean) ? values : null;
  }
  const square = rule.id === "am-gm" ? larger : smaller;
  const base = squareBase(unscale(square));
  return base && parts(unscale(base), "+");
}

function* permutations(names, count) {
  if (!count) yield [];
  else for (const name of names) {
    for (const tail of permutations(names.filter(x => x !== name), count - 1)) yield [name, ...tail];
  }
}

function* candidates(rule, variables, explicit, inferred) {
  if (explicit) {
    yield [...rule.names].map(name => explicit.get(name));
    return;
  }
  if (inferred) yield inferred;
  yield* permutations(variables, rule.names.length);
}

function match(rule, values, prepared, report) {
  const entries = values.map((expression, i) => {
    if (expression.length > 128) throw new Error("Each substitution is limited to 128 characters.");
    const value = compile(expression, true);
    if (value.relation || !polynomial(value) || value.variables.some(v => !prepared.problem.variables.includes(v))) {
      throw new Error("Substitutions must be polynomials in declared variables without domain holes.");
    }
    return { variable: rule.names[i], expression, value };
  });
  const instantiate = text => text.replace(/[abcd]/g, v => `(${values[rule.names.indexOf(v)]})`);
  const comparison = instantiate(rule.comparison);
  const template = compile(comparison, true);
  if (template.relation !== ">=" || !polynomial(template)) throw new Error("Invalid template domain.");
  const substitutions = entries.map(({ variable, expression }) => ({ variable, expression }));
  if (report.guide && report.attempts === 1) {
    report.substitutions = substitutions;
    report.conclusion.comparison = comparison;
  }
  const scale = scaleOf(prepared.claim, template);
  if (!scale) return null;

  const root = instantiate(rule.root), parsed = compile(root, true);
  if (parsed.relation || !polynomial(parsed)) throw new Error("Invalid square witness.");
  const square = arithmetic().power(parsed.polynomial, 2);
  const divisor = parsed.scale ** 2n;
  if (square.size !== template.polynomial.size || ![...square].every(([k, n]) =>
    template.polynomial.has(k) && n * template.scale === template.polynomial.get(k) * divisor)) {
    throw new Error("Independent square reconstruction failed.");
  }
  const checks = requirements(rule, entries, prepared);
  return {
    substitutions, requirements: checks, conclusion: { matched: true, comparison, claim: prepared.claim.normalized, scale },
    witness: {
      identity: "oriented claim gap = scale * root^2", root, scale,
      orientation: prepared.claim.relation === "<=" ? "RHS - LHS" : "LHS - RHS",
    },
  };
}

function run(args, report) {
  const input = fields(args, ["problem", "problemId", "guide", "substitutions"]);
  const prepared = prepareProblem(input.problem, input.problemId);
  const { problem, problemId, exclusions, claim, assumptions } = prepared;
  Object.assign(report, { problemId, domain: problem.domain, exclusions, unresolved: [...problem.obligations] });
  if (problem.quantifier !== "forall") throw new Error("Only universal implications are supported.");
  let choices = rules;
  if ("guide" in input) {
    const evidence = typeof input.guide === "string" && input.guide.length <= 80 && guideById(input.guide);
    if (!evidence) {
      throw new Error("Expected a canonical local guide ID; retrieved text is not a rule.");
    }
    report.guide = input.guide;
    report.evidence = evidence;
    choices = rules.filter(rule => rule.id === input.guide);
    if (!choices.length) throw new Error("No checked symbolic variant for this guide.");
    report.method = choices[0].method;
    report.template = choices[0].comparison;
  }
  const explicit = "substitutions" in input ? readMap(input.substitutions) : null;
  if (explicit) {
    choices = choices.filter(rule => rule.names.length === explicit.size && [...rule.names].every(v => explicit.has(v)));
    if (!choices.length) throw new Error("Supply all and only the template variables: a,b or a,b,c,d.");
  }
  report.conclusion = { matched: false, claim: claim.normalized };
  if (![claim, ...assumptions].every(polynomial)) throw new Error("Only polynomial comparisons without variable guards are supported.");
  if (![">=", "<="].includes(claim.relation)) {
    report.status = "not_matched";
    report.unresolved.push("The checked conclusions are weak inequalities, not strict inequalities or equalities.");
    return;
  }
  const sides = claim.normalized.split(` ${claim.relation} `);
  if (claim.relation === "<=") sides.reverse();
  // AM–GM and quadratic Jensen can have the same residual. Prefer the
  // displayed midpoint form for Jensen; don't bypass a missing AM–GM sign.
  const inferred = new Map(choices.map(rule => [rule.id, structured(rule, ...sides)]));
  if (!input.guide && inferred.get("jensen") && !inferred.get("am-gm")) {
    choices = [...choices].sort((a, b) => Number(b.id === "jensen") - Number(a.id === "jensen"));
  }
  for (const rule of choices) {
    const evidence = report.evidence ?? guideById(rule.id);
    if (!evidence) continue;
    const suggested = inferred.get(rule.id);
    for (const values of candidates(rule, claim.variables, explicit, suggested)) {
      if (++report.attempts > 52) throw new Error("Template attempt limit exceeded.");
      let result;
      try {
        result = match(rule, values, prepared, report);
      } catch (error) {
        if (explicit || values !== suggested) throw error;
        continue; // A mined fragment can exceed the smaller substitution budget.
      }
      if (!result) continue;
      const missing = result.requirements.filter(row => row.status !== "satisfied");
      Object.assign(report, result, {
        guide: rule.id, evidence, method: rule.method, template: rule.comparison,
        status: missing.length ? "incomplete" : "applied", rechecked: !missing.length,
      });
      report.unresolved.push(...missing.map(row => row.requirement));
      return;
    }
  }
  report.status = "not_matched";
  report.unresolved.push("No checked instance matched the oriented claim up to a positive constant factor.");
}

export function applyTheorem(args) {
  const report = {
    status: "unsupported", guide: null, problemId: null, method: null,
    scope: "Conditional implication only, where all original expressions are defined and assumptions hold. No feasibility, existence or formal proof claim. Labels remain open.",
    feasibility: "not_checked", substitutions: [], requirements: [], conclusion: { matched: false },
    rechecked: false, attempts: 0, unresolved: [],
  };
  try {
    run(args, report);
  } catch (error) {
    report.unresolved.push(error.message);
  }
  if (Buffer.byteLength(JSON.stringify(report)) < 32000) return report;
  return {
    status: "unsupported", guide: report.guide, problemId: report.problemId, method: null, scope: report.scope,
    substitutions: [], requirements: [], conclusion: { matched: false }, rechecked: false,
    unresolved: ["Evidence exceeds the report limit. Simplify comparisons without dropping original guards."],
  };
}
