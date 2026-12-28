import { isProxy } from "node:util/types";
import { compile } from "./algebra.js";
import { arithmetic } from "./polynomial.js";
import { prepareProblem } from "./problem.js";

function prepare(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !["problem", "problemId"].includes(key))) {
    throw new Error("Supply only problem and optional problemId; lemmas are inferred.");
  }
  const problem = Object.getOwnPropertyDescriptor(args, "problem");
  const id = Object.getOwnPropertyDescriptor(args, "problemId");
  if (!problem?.enumerable || !Object.hasOwn(problem, "value") ||
      (id && (!id.enumerable || typeof id.value !== "string"))) {
    throw new Error("Expected own data fields problem and optional problemId string.");
  }
  return prepareProblem(problem.value, id?.value);
}

// A simple coordinate pole d exposes its numerator: in N/D, restrict
// N and D/d to d=0. Their ratio should be a scaled square a^2 (or 1).
// Support alone proposes the letters; only replay can establish a bound.
function infer({ numerator, denominator, variables }) {
  const top = [...numerator.keys()], bottom = [...denominator.keys()];
  const divisors = variables.filter(d => bottom.every(k => k.includes(d)) &&
    bottom.some(k => k.indexOf(d) === k.lastIndexOf(d)) && top.some(k => !k.includes(d)));
  if (divisors.length < 2) return null;
  const degree = top[0].length - bottom[0].length;
  if (!top.every(k => k.length === top[0].length) || !bottom.every(k => k.length === bottom[0].length)) return null;
  if (degree === 0 && divisors.length === 2) {
    const [x, y] = divisors;
    return top.some(k => k.includes(x) && k.includes(y)) ? { reciprocal: true, divisors } : null;
  }
  if (degree !== 1 && degree !== -1) return null;
  const roots = [];
  for (const d of divisors) {
    const base = bottom.filter(k => k.indexOf(d) === k.lastIndexOf(d)).map(k => k.replace(d, ""));
    const root = degree === -1 ? "1" : variables.find(a => a !== d &&
      base.every(k => numerator.has([...k + a + a].sort().join(""))));
    if (!root) return null;
    roots.push(root);
  }
  return { divisors, roots };
}

function candidate({ problem, claim, assumptions }) {
  if (problem.quantifier !== "forall" || ![">=", "<="].includes(claim.relation) ||
      claim.polynomial || !claim.numerator.size || claim.variables.length < 2 ||
      !assumptions.every(a => a.polynomial && a.guardPolynomials.every(p => p.size === 1 && p.has("")))) return null;
  return infer(claim);
}

export function eligibleInequalityChain(prepared) {
  return candidate(prepared) !== null;
}

function equal(a, b) {
  return a.size === b.size && [...a].every(([key, n]) => b.get(key) === n);
}

// Compare the full rational functions, not just their numerators. Infer a
// positive rational multiplier from one coefficient and replay it on all.
function reconstruct(target, sum) {
  const { multiply } = arithmetic();
  const left = multiply(target.numerator, sum.denominator);
  const right = multiply(sum.numerator, target.denominator);
  if (!left.size || left.size !== right.size) return null;
  const orientation = target.relation === ">=" ? 1n : -1n;
  const [key, first] = left.entries().next().value;
  let n = first * orientation, d = right.get(key);
  if (!d || (n > 0n) !== (d > 0n)) return null;
  if (d < 0n) [n, d] = [-n, -d];
  let a = n, b = d;
  while (b) [a, b] = [b, a % b];
  n /= a;
  d /= a;
  for (const [k, value] of left) {
    if (orientation * value * d !== (right.get(k) ?? 0n) * n) return null;
  }
  return { numerator: String(n), denominator: String(d) };
}

function replay({ claim, assumptions, exclusions }, proposal) {
  const derivation = [], applications = [];
  function step(rule, comparison, dependsOn, reason, lemma = false) {
    const id = `L${derivation.length + 1}`;
    const row = { id, rule, claim: comparison, dependsOn, reason, checked: true };
    if (lemma) {
      row.application = applications.push({ id, method: rule, comparison, dependsOn, rechecked: true });
    }
    derivation.push(row);
    return id;
  }

  // Only explicit strict signs count. Neither an exclusion nor a weak
  // inequality is a sign premise. Check hidden guards before cancellation.
  const signs = new Map();
  function positive(p) {
    if (!p.size || [...p.values()].some(n => n <= 0n)) {
      throw new Error("Cannot establish positivity of every original or intermediate denominator.");
    }
    const ids = [];
    for (const v of new Set([...p.keys()].join(""))) {
      if (!signs.has(v)) {
        const i = assumptions.findIndex(a => a.polynomial.size === 1 &&
          ((a.relation === ">" && a.polynomial.get(v) > 0n) ||
           (a.relation === "<" && a.polynomial.get(v) < 0n)));
        if (i < 0) throw new Error(`Missing strict denominator premise: ${v} > 0.`);
        signs.set(v, step("strict_sign", `${v} > 0`, [],
          `Assumption ${i + 1} (${assumptions[i].normalized}) gives ${v} > 0.`));
      }
      ids.push(signs.get(v));
    }
    return ids;
  }
  const guards = [...new Set([...claim.guardPolynomials, claim.denominator].flatMap(positive))];
  const defined = step("original_guards", exclusions.join("; "), guards,
    `The claim's divisor numerators and common denominator are positive sums of positive terms. Keep ${exclusions.join("; ")}.`);

  // Add the actual checked gaps, cancelling only identical opposite terms.
  const terms = new Map(), bounds = [];
  function accumulate(text, sign) {
    terms.set(text, (terms.get(text) ?? 0) + sign);
  }
  function quotient(rule, left, right, root, product, factors) {
    const denominator = compile(product);
    positive(denominator.polynomial);
    const productId = step("positive_product", `${product} > 0`, factors,
      `Multiplying the positive factors gives ${product} > 0.`);
    const square = `(${root})^2 >= 0`;
    const squareId = step("square", square, [], `A real square is nonnegative: ${square}.`, true);
    const comparison = `${left.join(" + ")} >= ${right}`;
    const gap = compile(comparison);
    const witness = compile(square, true);
    if (gap.relation !== ">=" || !equal(gap.numerator, witness.polynomial) ||
        !equal(gap.denominator, denominator.polynomial)) {
      throw new Error("The component gap is not the claimed square over the positive product.");
    }
    gap.guardPolynomials.forEach(positive);
    bounds.push(step(rule, comparison, [squareId, productId],
      `${comparison}: the gap is exactly (${root})^2 / (${product}).`, true));
    left.forEach(text => accumulate(text, 1));
    accumulate(right, -1);
  }

  const { divisors, roots, reciprocal } = proposal;
  const [x, y] = divisors;
  const premises = divisors.map(d => positive(compile(d).polynomial)[0]);
  if (reciprocal) {
    quotient("reciprocal_bound", [`${x}/${y}`, `${y}/${x}`], "2", `${x}-${y}`, `${x}*${y}`, premises);
  } else {
    // Merge two weighted squares at a time. The new lower bound is
    // exactly the first summand in the next merge.
    const fraction = (a, u) => `(${a})^2/(${u})`;
    let a = roots[0], u = x, sign = premises[0];
    for (let i = 1; i < divisors.length; i++) {
      const b = roots[i], v = divisors[i], total = `${u}+${v}`;
      const totalId = step("positive_sum", `${total} > 0`, [sign, premises[i]],
        `Adding the two positive weights gives ${total} > 0.`);
      quotient("weighted_cauchy", [fraction(a, u), fraction(b, v)], fraction(`${a}+${b}`, total),
        `(${a})*${v}-${b}*(${u})`, `(${u})*${v}*(${total})`, [sign, premises[i], totalId]);
      a += `+${b}`;
      u = total;
      sign = totalId;
    }
  }
  const remaining = [...terms].filter(([, count]) => count);
  const sum = compile(remaining.map(([term, count]) => `(${count})*(${term})`).join("+"));
  sum.guardPolynomials.forEach(positive);
  const weight = reconstruct(claim, sum);
  if (!weight) throw new Error("The checked gaps do not exactly reconstruct the original oriented comparison.");
  const scale = weight.denominator === "1" ? weight.numerator : `${weight.numerator}/${weight.denominator}`;
  const orientation = claim.relation === ">=" ? "LHS - RHS" : "RHS - LHS";
  step("telescope", claim.normalized, [defined, ...bounds],
    `Add the bounds and cancel identical intermediate terms. By exact coefficient comparison, ${scale} times the sum of their gaps equals ${orientation} of ${claim.normalized}.`);
  return { applications, derivation, weight };
}

export function inequalityChain(args) {
  const report = {
    status: "unsupported", method: null, problemId: null, applications: [], derivation: [],
    scope: "Conditional implication only under the original assumptions and exclusions. Domain existence and obligation labels are not checked.",
    unresolved: [], rechecked: false,
  };
  try {
    const prepared = prepare(args);
    const { problem, problemId, claim, exclusions } = prepared;
    Object.assign(report, { problemId, target: claim.normalized, exclusions });
    const proposal = candidate(prepared);
    if (!proposal) throw new Error("No supported universal weak weighted-square or reciprocal comparison found.");
    report.status = "incomplete";
    const checked = replay(prepareProblem(problem, problemId), proposal);
    Object.assign(report, checked, {
      method: proposal.reciprocal ? "reciprocal_bound" : "weighted_cauchy_chain", status: "applied", rechecked: true,
    });
  } catch (error) {
    report.unresolved.push(error.message);
  }
  if (Buffer.byteLength(JSON.stringify(report)) < 28000) return report;
  return {
    status: "unsupported", method: null, problemId: report.problemId, scope: report.scope,
    applications: [], derivation: [], rechecked: false, unresolved: ["The inequality chain exceeds the report limit."],
  };
}
