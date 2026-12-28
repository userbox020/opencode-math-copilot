import { compile } from "./algebra.js";
import { arithmetic, term } from "./polynomial.js";

function fields(value, allowed) {
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error("Expected a plain object.");
  }
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!allowed.includes(key) || !field.enumerable || !Object.hasOwn(field, "value")) {
      throw new Error(`Only data fields ${allowed.join(", ")} are allowed.`);
    }
    result[key] = field.value;
  }
  return result;
}

function list(value, max) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      !value.length || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`Expected a dense array of 1..${max} entries.`);
  }
  return Array.from({ length: value.length }, (_, i) => {
    const entry = Object.getOwnPropertyDescriptor(value, i);
    if (!entry?.enumerable || !Object.hasOwn(entry, "value")) throw new Error("Expected dense data entries.");
    return entry.value;
  });
}

function parse(text) {
  if (typeof text !== "string" || text.length > 512 || !text.trim()) {
    throw new Error("Expected an expression of 1..512 characters.");
  }
  if (/[A-Za-z]/.test(text)) return compile(text);
  // The analysis parser requires a variable. Add a zero term for constant
  // comparisons, constant witnesses and guards, without exposing a free name.
  if (!/[\d)]$/.test(text.trimEnd())) throw new Error("Incomplete constant expression.");
  const result = compile(`${text} + 0*x`);
  return { ...result, variables: [] };
}

function polynomial(text) {
  const p = parse(text);
  if (p.relation || !p.polynomial || p.exclusions.some(guard => parse(guard).variables.length)) {
    throw new Error("Each replacement or square root must be a polynomial without domain holes.");
  }
  return p;
}

function terms(p) {
  return [...p].map(([monomial, coefficient]) => ({ monomial, coefficient: String(coefficient) }));
}

// Clear each replacement's positive denominator to the greatest multiplicity
// needed in any term. Expand the original keys only, never a replacement's keys.
function substitute(p, replacements, math) {
  if (!replacements.size) return { value: p, scale: 1n };
  let scale = term(1n);
  for (const [name, replacement] of replacements) {
    const degree = Math.max(0, ...[...p.keys()].map(key => key.split(name).length - 1));
    scale = math.multiply(scale, math.power(term(replacement.scale), degree));
  }
  const common = scale.get("");
  let value = new Map();
  for (const [key, n] of p) {
    let product = term(n), factor = common;
    for (const name of key) {
      const replacement = replacements.get(name);
      product = math.multiply(product, replacement ? replacement.polynomial : term(1n, name));
      if (replacement) factor /= replacement.scale;
    }
    value = math.add(value, math.multiply(product, term(factor)), 1n);
  }
  return { value, scale: common };
}

function half(key) {
  let root = "";
  for (let i = 0; i < key.length; i += 2) {
    if (key[i] !== key[i + 1]) return null;
    root += key[i];
  }
  return root;
}

function positiveTerms(p, strict) {
  if (strict && !p.has("")) return false;
  for (const [key, n] of p) if (n < 0n || half(key) === null) return false;
  return true;
}

function signProof(p, strict, math) {
  if (positiveTerms(p, strict)) return { rule: "nonnegative_linear_combination_of_even_monomials" };
  if (p.size > 12) return null;
  // Complete one binomial square. Recheck the entire remainder, including
  // all other terms, rather than trusting the support or a coefficient pattern.
  for (const [left, a] of p) {
    const u = half(left);
    if (u === null || a <= 0n) continue;
    for (const [right, b] of p) {
      const v = half(right);
      if (v === null || left === right || b <= 0n) continue;
      const c = p.get([...u + v].sort().join(""));
      if (!c || c * c > 4n * a * b) continue;
      const root = new Map([[u, 2n * a], [v, c]]);
      const remainder = math.add(math.multiply(term(4n * a), p), math.multiply(root, root), -1n);
      if (positiveTerms(remainder, strict)) {
        return {
          rule: "multiplier * numerator = root^2 + nonnegative even remainder",
          multiplier: String(4n * a), root: terms(root), remainder: terms(remainder),
        };
      }
    }
  }
  return null;
}

function squaresProof(squares, names, p, scale, strict, math) {
  let sum = new Map(), denominator = term(1n), positive = false;
  const roots = [];
  for (const text of squares) {
    const root = polynomial(text);
    if (root.variables.some(name => !names.has(name))) throw new Error("Unexpected variable in square witness.");
    const q = root.polynomial, d = math.power(term(root.scale), 2);
    sum = math.add(math.multiply(sum, d), math.multiply(math.multiply(q, q), denominator), 1n);
    denominator = math.multiply(denominator, d);
    if (q.size === 1 && q.has("")) positive = true;
    roots.push({ numerator: terms(q), scale: String(root.scale) });
  }
  const difference = math.add(math.multiply(p, denominator), math.multiply(sum, term(scale)), -1n);
  if (difference.size || (strict && !positive && !positiveTerms(p, true))) return null;
  return { rule: "numerator / scale = sum((root.numerator / root.scale)^2)", roots };
}

export function certify(args) {
  const report = { kind: "unknown", scope: "No claim.", exclusions: [], certificate: null };
  const failure = reason => ({ ...report, status: "not_certified", reason });
  try {
    const input = fields(args, ["expression", "domain", "squares", "substitutions"]);
    const domain = "domain" in input ? input.domain : "real";
    if (!["real", "integer"].includes(domain)) throw new Error("Use domain real or integer.");
    const squares = "squares" in input ? list(input.squares, 8) : null;
    const substitutions = "substitutions" in input ? list(input.substitutions, 4) : [];
    const goal = parse(input.expression);
    const { relation, exclusions } = goal;
    if (!["=", "<=", ">=", "<", ">"].includes(relation)) throw new Error("Expected =, <=, >=, < or >.");
    if (squares && relation === "=") throw new Error("Square witnesses require an inequality.");
    Object.assign(report, {
      domain, expression: input.expression, relation, exclusions,
      kind: relation === "=" ? "identity" : squares ? "sum_of_squares" : "sign",
      scope: `Only ${domain} assignments where both original sides are defined; no claim of identical domains.`,
    });
    const math = arithmetic();
    const replacements = new Map(), names = new Set(goal.variables);
    if (substitutions.length) {
      report.substitutions = substitutions.map(item => {
        const { variable, expression } = fields(item, ["variable", "expression"]);
        if (!goal.variables.includes(variable) || replacements.has(variable)) {
          throw new Error("Use distinct single-letter substitution targets from the goal.");
        }
        const value = polynomial(expression);
        replacements.set(variable, value);
        for (const name of value.variables) names.add(name);
        if (names.size > 4) throw new Error("Use at most four variables including replacements.");
        return { variable, expression };
      });
      report.scope += " Conditional on the listed substitutions applied simultaneously once; original guards and domain must hold after substitution. No existence claim.";
      for (const name of replacements.keys()) names.delete(name);
      for (const value of replacements.values()) for (const name of value.variables) names.add(name);
    }
    // compile rejects zero divisors. Recheck every original guard after
    // substitution, even if a nested reciprocal hid it in the final denominator.
    if (!goal.denominator.size || (replacements.size && exclusions.some(guard =>
      !substitute(parse(guard).numerator, replacements, math).value.size))) {
      return failure("An original divisor is identically zero on the requested domain.");
    }
    const residual = substitute(goal.numerator, replacements, math);
    if (relation === "=") {
      if (residual.value.size) return failure("The exact residual numerator is nonzero.");
      return { ...report, status: "certified", certificate: {
        rule: "zero numerator of LHS - RHS on the original defined domain", numerator: terms(residual.value),
      } };
    }
    if (!goal.polynomial) throw new Error("Sign checks require a polynomial with constant denominator.");
    const reverse = relation.startsWith("<"), strict = relation.length === 1;
    const p = reverse ? math.multiply(term(-1n), residual.value) : residual.value;
    const scale = math.multiply(term(goal.scale), term(residual.scale)).get("");
    const proof = squares ? squaresProof(squares, names, p, scale, strict, math) : signProof(p, strict, math);
    if (!proof) return failure(squares ? "The supplied squares do not establish this inequality." : "No supported sign certificate found.");
    if (proof.root) report.kind = "sum_of_squares";
    return { ...report, status: "certified", certificate: {
      orientation: reverse ? "RHS - LHS" : "LHS - RHS", strict,
      numerator: terms(p), scale: String(scale), ...proof,
    } };
  } catch (error) {
    return { ...report, status: "unsupported", reason: error.message };
  }
}
