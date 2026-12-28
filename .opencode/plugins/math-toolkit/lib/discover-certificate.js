import { compile } from "./algebra.js";
import { arithmetic, term } from "./polynomial.js";
import { decompose } from "./square-decomposition.js";

const terms = p => [...p].map(([monomial, n]) => ({ monomial, coefficient: String(n) }));
const same = (p, q) => p.size === q.size && [...p].every(([key, n]) => q.get(key) === n);

function field(object, key) {
  const entry = Object.getOwnPropertyDescriptor(object, key);
  if (!entry?.enumerable || !Object.hasOwn(entry, "value")) throw new Error("Expected own data fields.");
  return entry.value;
}

function comparison(text) {
  if (typeof text !== "string" || text.length > 512 || !text.trim()) {
    throw new Error("Expected a comparison of 1..512 characters.");
  }
  if (/[A-Za-z]/.test(text)) return compile(text);
  // As in certify, supply a dummy name for the variable-requiring grammar.
  if (!/[\d)]$/.test(text.trimEnd())) throw new Error("Incomplete constant expression.");
  return { ...compile(`${text} + 0*x`), variables: [] };
}

function parse(args, report) {
  if (!args || typeof args !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !["expression", "domain", "assumptions"].includes(key))) {
    throw new Error("Discovery accepts only expression, domain and assumptions.");
  }
  const domain = Object.hasOwn(args, "domain") ? field(args, "domain") : "real";
  if (!["real", "integer"].includes(domain)) throw new Error("Use domain real or integer.");
  const list = Object.hasOwn(args, "assumptions") ? field(args, "assumptions") : [];
  if (!Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype ||
      list.length > 8 || Reflect.ownKeys(list).length !== list.length + 1) {
    throw new Error("Expected a dense array of at most eight assumptions.");
  }
  const expression = field(args, "expression");
  const goal = comparison(expression);
  if (!["=", "<", ">", "<=", ">="].includes(goal.relation)) throw new Error("Use =, <, >, <= or >=.");
  const assumptions = Array.from({ length: list.length }, (_, i) => field(list, i));
  const constraints = assumptions.map(comparison);
  if (constraints.some(c => !c.relation)) throw new Error("Each assumption must be a comparison.");
  const all = [goal, ...constraints];
  if (new Set(all.flatMap(c => c.variables)).size > 4) throw new Error("Use at most four variables in total.");
  const guards = new Map();
  for (const c of all) c.exclusions.forEach((guard, i) => guards.set(guard, c.guardPolynomials[i]));
  Object.assign(report, {
    expression, domain, assumptions, exclusions: [...guards.keys()], relation: goal.relation,
    scope: `Only ${domain} assignments satisfying all assumptions where both original sides and all assumptions are defined. No existence or equal-domain claim.`,
  });
  return { goal, constraints, guards };
}

// One affine equality at a time. Its numerator must vanish on its defined
// domain; a nonzero *constant* pivot makes the replacement necessary.
function solve(constraint, index, math) {
  const p = constraint.numerator;
  if (constraint.relation !== "=" || [...p.keys()].some(key => key.length > 1)) return null;
  const variable = constraint.variables.find(name => p.has(name));
  if (!variable) return null;
  const a = p.get(variable), rest = new Map(p);
  rest.delete(variable);
  return {
    assumption: index + 1, variable, scale: a < 0n ? -a : a,
    numerator: math.multiply(term(a < 0n ? 1n : -1n), rest),
  };
}

// Return scale^degree * P(numerator / scale), without introducing any poles.
function specialize(p, sub, math) {
  if (!sub) return { value: p, multiplier: 1n };
  const { variable, scale, numerator } = sub;
  const count = key => key.split(variable).length - 1;
  const degree = Math.max(0, ...[...p.keys()].map(count));
  if (!degree) return { value: p, multiplier: 1n };
  const multiplier = math.power(term(scale), degree).get("");
  let value = new Map();
  for (const [key, n] of p) {
    const k = count(key);
    const base = term(n, key.replaceAll(variable, ""));
    const factor = math.multiply(term(scale ** BigInt(degree - k)), math.power(numerator, k));
    value = math.add(value, math.multiply(base, factor), 1n);
  }
  return { value, multiplier };
}

function proportional(p, q) {
  if (!p.size || p.size !== q.size) return false;
  const [key, a] = p.entries().next().value, b = q.get(key);
  return !!b && [...p].every(([k, n]) => q.has(k) && n * b === a * q.get(k));
}

function nonzero(root, square, guards) {
  if (root.size === 1 && root.has("")) return { reason: "nonzero constant" };
  for (const [guard, p] of guards) {
    if (proportional(root, p)) return { reason: "root proportional to excluded divisor numerator", guard };
    if (proportional(square, p)) return { reason: "square proportional to excluded divisor numerator", guard };
  }
  return null;
}

// If the expanded product hides the squares, use (sum a_i²)(sum b_j²)
// = sum (a_i b_j)². Negating both oriented factors leaves N*D unchanged.
function decomposeProduct(goal, sub, math) {
  const n = specialize(goal.numerator, sub, math).value;
  const d = specialize(goal.denominator, sub, math).value;
  const orientation = goal.relation.startsWith("<") ? -1n : 1n;
  for (const sign of [1n, -1n]) {
    const left = decompose(math.multiply(term(sign * orientation), n), math);
    if (!left) continue;
    const right = decompose(math.multiply(term(sign), d), math);
    if (!right) continue;
    if (left.squares.length * right.squares.length > 16) {
      throw new Error("Rational product exceeds 16 squares.");
    }
    const squares = [];
    for (const a of left.squares) {
      for (const b of right.squares) {
        const root = math.multiply(a.root, b.root);
        if (root.size > 16) throw new Error("Rational product root exceeds 16 terms.");
        squares.push({ weight: a.weight * b.weight, root });
      }
    }
    return { method: "sos_product", multiplier: left.multiplier * right.multiplier, squares };
  }
  return null;
}

// Independently reconstruct from the original sides, substituting into N
// and D separately rather than relying on the search's cleared polynomial.
function recheck(input, sub, candidate, strict) {
  const math = arithmetic();
  const { goal, constraints, guards } = input;
  if (sub) {
    const source = constraints[sub.assumption - 1];
    const equation = math.add(term(sub.scale, sub.variable), sub.numerator, -1n);
    if (source.relation !== "=" || sub.scale <= 0n || sub.numerator.has(sub.variable) ||
        !proportional(equation, source.numerator)) return null;
  }
  const n = specialize(goal.numerator, sub, math);
  const d = specialize(goal.denominator, sub, math);
  if (!d.value.size) return null;
  const exclusions = new Map();
  for (const [guard, p] of guards) {
    const { value } = specialize(p, sub, math);
    if (!value.size) return null;
    exclusions.set(guard, value);
  }
  if (goal.relation === "=") return !n.value.size ? { rule: "zero residual numerator", numerator: [] } : null;
  const rational = !goal.polynomial;
  let target = rational ? math.multiply(n.value, d.value) : n.value;
  if (goal.relation === "<" || goal.relation === "<=") target = math.multiply(term(-1n), target);
  if (candidate.multiplier <= 0n) return null;
  let sum = new Map(), positive = null;
  const squares = [];
  for (const { weight, root } of candidate.squares) {
    if (weight <= 0n || !root.size) return null;
    const square = math.multiply(root, root);
    sum = math.add(sum, math.multiply(term(weight), square), 1n);
    squares.push({ weight: String(weight), root: terms(root) });
    if (strict && !positive) {
      const proof = nonzero(root, square, exclusions);
      if (proof) positive = { square: squares.length, ...proof };
    }
  }
  if ((strict && !positive) || !same(sum, math.multiply(term(candidate.multiplier), target))) return null;
  return {
    rule: "multiplier * polynomial = sum(weight * root^2)",
    orientation: goal.relation.startsWith("<") ? "RHS - LHS" : "LHS - RHS",
    clearing: rational ? "multiply by denominator squared on the original defined domain" : "multiply by positive constant denominator",
    denominator: terms(goal.denominator), strict, positive,
    substitutionMultiplier: String(n.multiplier * (rational ? d.multiplier : 1n)),
    polynomial: terms(target), multiplier: String(candidate.multiplier), squares,
  };
}

export function discoverCertificate(args) {
  const report = {
    scope: "No claim.", method: null, certificate: null, exclusions: [], assumptions: [],
    attempts: [], rechecked: false,
    limitations: "Incomplete search under polynomial arithmetic limits: one affine equality at a time, quadratic LDL, even terms, exact squares up to 16 terms, rational products up to 16 squares of 16 terms each, repeated rational roots p/q (degree <= 12, |p| <= 32, q <= 16). Strict signs require a nonzero constant or guard witness. No assumption feasibility check.",
  };
  const failure = (status, reason) => ({ ...report, status, reason, scope: `${report.scope} No certificate; not a disproof.` });
  try {
    const input = parse(args, report);
    const { goal, constraints, guards } = input;
    const math = arithmetic();
    const substitutions = constraints.map((c, i) => solve(c, i, math)).filter(Boolean);
    for (const sub of substitutions) {
      for (const p of guards.values()) {
        if (!specialize(p, sub, math).value.size) {
          return failure("not_certified", "An affine assumption forces an original divisor to vanish.");
        }
      }
    }
    const identity = goal.relation === "=", rational = !identity && !goal.polynomial;
    const strict = goal.relation === ">" || goal.relation === "<";
    let target = rational ? math.multiply(goal.numerator, goal.denominator) : goal.numerator;
    if (goal.relation.startsWith("<")) target = math.multiply(term(-1n), target);
    for (const sub of [null, ...substitutions]) {
      const attempt = { assumption: sub?.assumption ?? null, method: identity ? "identity" : "weighted_squares" };
      report.attempts.push(attempt);
      const { value } = specialize(target, sub, math);
      let candidate = identity ? (!value.size && { method: "identity" }) : decompose(value, math);
      if (!candidate && rational) candidate = decomposeProduct(goal, sub, math);
      if (!candidate) continue;
      attempt.method = [sub && "affine_substitution", rational && "denominator_square", candidate.method].filter(Boolean).join("+");
      const certificate = recheck(input, sub, candidate, strict);
      if (!certificate) continue;
      if (sub) {
        certificate.substitution = {
          assumption: sub.assumption, variable: sub.variable, numerator: terms(sub.numerator), scale: String(sub.scale),
        };
      }
      return { ...report, status: "certified", method: attempt.method, certificate, rechecked: true };
    }
    return failure("not_certified", "No supported witness passed exact reconstruction and sign checks.");
  } catch (error) {
    return failure("unsupported", error.message);
  }
}
