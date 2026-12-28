import { isProxy } from "node:util/types";
import { compile } from "./algebra.js";
import { searchCone } from "./cone-search.js";
import { arithmetic, term } from "./polynomial.js";
import { prepareProblem } from "./problem.js";

function prepare(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args))) throw new Error("Expected a plain object.");
  const fields = Object.create(null);
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!["problem", "problemId"].includes(key) || !field.enumerable || !Object.hasOwn(field, "value")) {
      throw new Error("Use only own problem and optional problemId data fields.");
    }
    fields[key] = field.value;
  }
  if ("problemId" in fields && (typeof fields.problemId !== "string" || fields.problemId.length > 71)) {
    throw new Error("Expected a problemId string.");
  }
  return prepareProblem(fields.problem, fields.problemId);
}

function supported({ problem, claim, assumptions, exclusions }) {
  if (problem.domain !== "real" || problem.quantifier !== "forall") {
    throw new Error("Only universal implications over the reals are supported.");
  }
  if (exclusions.length || [claim, ...assumptions].some(c => !c.polynomial || c.guardPolynomials.length)) {
    throw new Error("Only polynomial comparisons without guards are supported.");
  }
  if ([claim, ...assumptions].some(c => !["<", "<=", ">", ">="].includes(c.relation))) {
    throw new Error("Claim and premises must be inequalities (<, <=, > or >=).");
  }
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function positiveInteger(s) {
  if (typeof s !== "string" || s.length > 155 || !/^[1-9]\d*$/.test(s) || BigInt(s) >= 1n << 512n) {
    throw new Error("Invalid positive rational weight.");
  }
  return BigInt(s);
}

// Recompile the original comparisons, not discovery's columns or residuals.
// Rebuild every factor and clear one common denominator for the whole sum.
function recheck({ problem, problemId }, terms) {
  const fresh = prepareProblem(problem, problemId);
  supported(fresh);
  const math = arithmetic(), derivation = [], rows = [], used = new Set();
  const step = (rule, reason) => derivation.push({ rule, reason, checked: true });
  function gap(c) {
    const reverse = c.relation === "<" || c.relation === "<=";
    const sides = c.normalized.split(` ${c.relation} `);
    if (reverse) sides.reverse();
    return {
      value: reverse ? math.add(term(0n), c.numerator, -1n) : c.numerator,
      denominator: c.denominator.get(""), positive: c.relation === "<" || c.relation === ">",
      text: sides[1] === "0" ? sides[0] : `(${sides[0]} - ${sides[1]})`,
    };
  }
  const target = gap(fresh.claim);
  let common = target.denominator, positiveTerm = null;
  for (const { weight, factors } of terms) {
    if (weight.length !== 2 || factors.length > 4) throw new Error("Invalid cone term.");
    let [n, d] = weight.map(positiveInteger);
    let product = term(1n), positive = true;
    const parts = [];
    if (n !== d || !factors.length) parts.push(d === 1n ? String(n) : `${n}/${d}`);
    for (const factor of factors) {
      if (factor.kind === "premise") {
        const i = factor.assumption;
        if (!Number.isInteger(i) || i < 1 || i > fresh.assumptions.length) throw new Error("Invalid premise reference.");
        const source = gap(fresh.assumptions[i - 1]);
        product = math.multiply(product, source.value);
        d *= source.denominator;
        positive &&= source.positive;
        parts.push(source.text);
        if (!used.has(i)) {
          used.add(i);
          step("premise_gap", `Premise ${i}: ${fresh.normalized.assumptions[i - 1]} gives ${source.text} ${source.positive ? ">" : ">="} 0.`);
        }
      } else if (factor.kind === "square") {
        const root = compile(factor.root, true);
        if (root.relation || !root.polynomial || root.exclusions.length ||
            root.variables.some(x => !problem.variables.includes(x))) throw new Error("Invalid square root expression.");
        product = math.multiply(product, math.multiply(root.numerator, root.numerator));
        d *= root.denominator.get("") ** 2n;
        positive = false;
        parts.push(`(${factor.root})^2`);
      } else throw new Error("Unknown cone factor.");
    }
    const divisor = gcd(n, d);
    n /= divisor;
    d /= divisor;
    common = common / gcd(common, d) * d;
    if (common >= 1n << 256n) throw new Error("Reconstruction denominator exceeds 256 bits.");
    if (positive && !positiveTerm) positiveTerm = rows.length + 1;
    rows.push({ n, d, product, text: parts.join(" * ") });
  }
  let sum = term(0n);
  for (const { n, d, product } of rows) {
    sum = math.add(sum, math.multiply(term(n * (common / d)), product), 1n);
  }
  const expected = math.multiply(term(common / target.denominator), target.value);
  if (sum.size !== expected.size || [...expected].some(([k, v]) => sum.get(k) !== v)) {
    throw new Error("Exact coefficient reconstruction failed.");
  }
  if (target.positive && !positiveTerm) throw new Error("No strictly positive summand.");
  const decomposition = `${target.text} = ${rows.map(row => row.text).join(" + ") || "0"}`;
  step("polynomial_identity", `Exact expansion after clearing positive denominators: ${decomposition}.`);
  step("nonnegative_sum", "Each weight is positive; real squares and oriented premise gaps are nonnegative. The empty sum is zero.");
  if (target.positive) step("strict_sum", `Term ${positiveTerm} is a positive constant or a positive weight times only strict premise gaps.`);
  step("implication", `Under the given premises the oriented gap is ${target.positive ? "positive" : "nonnegative"}, hence ${fresh.normalized.claim}.`);
  return { derivation, decomposition, positiveTerm, premises: [...used] };
}

export function coneCertificate(args) {
  const report = {
    status: "unsupported", problemId: null, method: "polynomial_cone",
    scope: "Conditional implication only for real assignments satisfying all premises. No feasibility, existence or formal proof claim. Obligation labels remain open.",
    feasibility: "not_checked", attempts: 0, terms: [], derivation: [], rechecked: false, unresolved: [],
  };
  try {
    const input = prepare(args);
    report.problemId = input.problemId;
    report.unresolved.push(...input.problem.obligations);
    supported(input);
    report.status = "incomplete";
    const terms = searchCone(input, report);
    if (!terms) throw new Error("No certificate found within the bounded cone search; this is not a disproof.");
    const result = { ...report, ...recheck(input, terms), terms, status: "certified", rechecked: true };
    if (Buffer.byteLength(JSON.stringify(result)) >= 30000) throw new Error("Certificate exceeds the report limit.");
    return result;
  } catch (error) {
    report.unresolved.push(error.message);
    return report;
  }
}
