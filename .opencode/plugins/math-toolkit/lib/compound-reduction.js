import { compile } from "./algebra.js";
import { Unsupported } from "./elementary-reduction.js";
import { fourCrossing, signedCrossing } from "./four-crossing.js";
import { arithmetic, term } from "./polynomial.js";
import { realPartition } from "./real-audit.js";
import { reduceFraction } from "./real-roots.js";
import { primitiveSignedNorm, signedPlan } from "./signed-residual.js";

const comparison = /!=|<=|>=|[≤≥≠=<>]/;
const reverse = { "=": "=", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };

function rational(text) {
  if (/[A-Za-z]\s*[A-Za-z(]/.test(text)) throw new Error("Use single letters and explicit products.");
  return compile(text, true);
}

// The only non-rational argument allowed here is one whole inner sqrt.
function call(text, allowNested = true) {
  const prefix = /^(sqrt|log|ln|exp)\s*\(/.exec(text);
  if (!prefix) throw new Error("Expected a whole sqrt, log, ln or exp call.");
  const start = prefix[0].length;
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] !== ")" || --depth) continue;
    const source = text.slice(start, i).trim();
    const kind = prefix[1] === "ln" ? "log" : prefix[1];
    const rest = text.slice(i + 1).trim();
    if (allowNested && kind === "sqrt" && /^sqrt\s*\(/.test(source)) {
      const inner = call(source, false);
      if (inner.rest) throw new Error("Expected a single inner square root.");
      return { ...inner, nested: true, normalized: `sqrt(${inner.normalized})`, rest };
    }
    const value = rational(source);
    return {
      kind, source, value, normalized: `${prefix[1]}(${value.normalized})`,
      rest,
    };
  }
  throw new Error("Unclosed function call.");
}

function side(text) {
  const grouped = /^-\s*\(\s*sqrt\s*\(/.test(text);
  const leading = /^-\s*sqrt\s*\(/.test(text);
  if (grouped) {
    // The closing parenthesis must enclose the entire chain, not a prefix.
    const start = text.indexOf("(");
    let depth = 1, i = start + 1;
    for (; i < text.length && depth; i++) {
      if (text[i] === "(") depth++;
      if (text[i] === ")") depth--;
    }
    if (depth || i !== text.length) throw new Error("Expected a whole negated sum.");
    text = text.slice(start + 1, -1).trim();
  } else if (leading) text = text.slice(1).trim();
  if (!/^(sqrt|log|ln|exp)\s*\(/.test(text)) {
    const value = rational(text);
    return { kind: "plain", source: text, value, normalized: value.normalized };
  }
  const first = call(text);
  if (!first.rest && !leading && !grouped) return first;
  const op = first.rest[0];
  if (!(first.kind === "exp" ? ["*", "/"] : ["+", "-"]).includes(op)) {
    throw new Error("Unsupported operator between calls.");
  }
  const second = call(first.rest.slice(1).trim());
  if (first.kind === "sqrt" && (leading || grouped || second.rest)) {
    const roots = [first, second], signs = [leading ? -1 : 1, op === "-" ? -1 : 1];
    while (roots.length < 5 && /^[+-]/.test(roots.at(-1).rest)) {
      const rest = roots.at(-1).rest;
      signs.push(rest[0] === "-" ? -1 : 1);
      roots.push(call(rest.slice(1).trim(), false));
    }
    if (roots.length < 3 || roots.at(-1).rest || roots.some(o => o.kind !== "sqrt" || o.nested) ||
        (grouped && signs.includes(-1))) throw new Error("Expected three to five unnested signed square roots.");
    const [, , third, fourth, fifth] = roots;
    let chain = (leading ? "-" : "") + first.normalized;
    for (let i = 1; i < roots.length; i++) chain += (signs[i] < 0 ? " - " : " + ") + roots[i].normalized;
    const normalized = grouped ? `-(${chain})` : chain;
    const rootSigns = grouped ? signs.map(() => -1) : signs;
    return { first, second, third, fourth, fifth, op: "+", kind: "sqrt", normalized,
      ...(rootSigns.includes(-1) && { rootSigns }) };
  }
  if (second.rest || second.kind !== first.kind) throw new Error("Expected exactly two matching calls.");
  return { first, second, op, kind: first.kind, normalized: `${first.normalized} ${op} ${second.normalized}` };
}

function parseClaim(text, match) {
  const token = match[0], rest = text.slice(match.index + token.length);
  if (comparison.test(rest)) throw new Error("Use a single comparison.");
  const relation = ({ "≤": "<=", "≥": ">=", "≠": "!=" })[token] ?? token;
  const left = side(text.slice(0, match.index).trim()), right = side(rest.trim());
  const pair = left.op ? left : right, other = left.op ? right : left;
  const { kind, op, first, second, third, fourth, fifth, rootSigns } = pair;
  if (!op || other.op) throw new Error("Expected a combination of calls on exactly one side.");
  const sum = kind === "sqrt" && op === "+";
  if (kind !== "sqrt" && relation !== "=") throw new Error("Only radicals support comparisons other than equality.");
  const nested = Boolean(first.nested || second.nested);
  if (other.nested || (nested && (!sum || first.nested === second.nested || other.kind !== "plain" ||
      first.value.normalized !== second.value.normalized))) {
    throw new Error("Use sqrt(sqrt(F)) + sqrt(F) with the same rational F and a rational target.");
  }
  let target = other;
  if (kind === "sqrt") {
    if (rootSigns && other.kind !== "plain") throw new Error("Signed root chains require a rational target.");
    if (other.kind !== "plain" && !(sum && other.kind === "sqrt")) throw new Error("Unsupported radical target.");
  } else if (other.kind !== kind) {
    if (other.kind !== "plain" || other.normalized !== (kind === "log" ? "0" : "1")) {
      throw new Error("Expected a matching log or exp, zero for log or one for exp.");
    }
    const source = kind === "log" ? "1" : "0";
    target = { source, value: rational(source) };
  }
  const operands = [first, second];
  if (third) operands.push(third);
  if (fourth) operands.push(fourth);
  if (fifth) operands.push(fifth);
  operands.push(target);
  const variables = [], exclusions = [];
  for (const { value } of operands) {
    for (const name of value.variables) if (!variables.includes(name)) variables.push(name);
    if (value.exclusions.length) exclusions.push(...value.exclusions);
  }
  if (kind !== "exp") for (const operand of operands) {
    if (operand.kind === kind) exclusions.push(`${operand.value.normalized} ${kind === "sqrt" ? ">=" : ">"} 0`);
  }
  if (nested) exclusions.push(`sqrt(${first.value.normalized}) >= 0`);
  return {
    kind, op, operands, nested, ...(fifth ? { five: true } : fourth ? { four: true } : third && { triple: true }),
    pairOnRight: pair === right, relation, ...(rootSigns && { rootSigns }),
    normalized: `${left.normalized} ${relation} ${right.normalized}`,
    variables, exclusions,
  };
}

export function compoundCompiler() {
  let first = true;
  return text => {
    if (!text.trim() || text.length > 512) throw new Error("Expected a comparison of 1..512 characters.");
    const match = first ? comparison.exec(text) : comparison.test(text);
    if (!match) throw new Error("Expected a comparison.");
    try {
      if (!first) return rational(text);
      first = false;
      return parseClaim(text, match);
    } catch (error) {
      throw new Unsupported(error.message);
    }
  };
}

// Reuse a denominator already present in P only on exact divisibility in
// Z[x]. In particular d, d^2 and a separately compiled W denominator squared
// need just the largest power. No numerator or original guard is cancelled.
function commonScale(fractions, { multiply, add }) {
  const leading = p => [...p.keys()].reduce((a, b) => a.length > b.length ? a : b);
  function quotient(p, d) {
    if (d.size === 1 && d.get("") === 1n) return p;
    const key = leading(d), divisor = d.get(key);
    const result = new Map();
    while (p.size) {
      const top = leading(p), n = p.get(top);
      if (!top.startsWith(key) || n % divisor) return null;
      const factor = top.slice(key.length), coefficient = n / divisor;
      result.set(factor, coefficient);
      p = add(p, multiply(d, term(coefficient, factor)), -1n);
    }
    return result;
  }
  const ordered = fractions.map(({ denominator }, i) => {
    const key = leading(denominator), n = denominator.get(key);
    return { i, degree: key.length, magnitude: n < 0n ? -n : n };
  });
  ordered.sort((a, b) => b.degree - a.degree || (a.magnitude < b.magnitude ? 1 : a.magnitude > b.magnitude ? -1 : 0));
  let P = term(1n);
  const scaled = [];
  for (const { i } of ordered) {
    const { numerator, denominator } = fractions[i];
    const scale = quotient(P, denominator);
    if (scale) scaled[i] = multiply(numerator, scale);
    else {
      // For P' = P*d, old numerators acquire d and the new one acquires P.
      for (const j of scaled.keys()) if (scaled[j]) scaled[j] = multiply(scaled[j], denominator);
      scaled[i] = multiply(numerator, P);
      P = multiply(P, denominator);
    }
  }
  return { P, scaled };
}

function polynomialText(poly) {
  let text = "";
  for (const [key, n] of [...poly].sort(([a], [b]) => b.length - a.length)) {
    text += n < 0n ? "-" : text ? "+" : "";
    const digits = String(n < 0n ? -n : n);
    // The compiler accepts 256-bit coefficients but only 32-digit literals.
    let coefficient = digits.slice(0, digits.length % 32 || 32);
    for (let i = coefficient.length; i < digits.length; i += 32) {
      coefficient = `(${coefficient}*10^32+${BigInt(digits.slice(i, i + 32))})`;
    }
    if (!key) text += coefficient;
    else {
      if (coefficient !== "1") text += `${coefficient}*`;
      text += key.length === 1 ? key : `${key[0]}^${key.length}`;
    }
  }
  return text || "0";
}

// Keep existing cuts verbatim when they fit. Both paths independently scale
// an overlong norm; the displayed equation still goes through the compiler.
export function signedNormCut(numerator) {
  let text = `${polynomialText(numerator)}=0`;
  if (text.length > 512) {
    numerator = primitiveSignedNorm(numerator);
    text = `${polynomialText(numerator)}=0`;
  }
  return { numerator, text };
}

function sumScale(operands, ops) {
  const fractions = operands.map(o => o.value);
  const target = operands.at(-1);
  if (target.kind === "plain") {
    const square = p => ops.multiply(p, p);
    fractions[fractions.length - 1] = { numerator: square(target.value.numerator), denominator: square(target.value.denominator) };
  }
  return commonScale(fractions, ops);
}

// Only the linear gap has an odd scale. Never discard a variable sign.
function gapText(E, P) {
  return P.size === 1 && P.get("") > 0n ? polynomialText(E) : `(${polynomialText(E)})/(${polynomialText(P)})`;
}

function differenceCuts(operands, compare) {
  const ops = arithmetic(), { add, multiply } = ops;
  const { P, scaled: [F, G, Q] } = sumScale(operands, ops);
  const gap = add(F, G, -1n), K = add(add(F, G, 1n), Q, -1n);
  const R = add(multiply(K, K), multiply(F, G), -4n);
  const [u, v, w] = operands.map(o => `(${o.source})`);
  const k = `(${u}+${v}-${w}^2)`;
  // The two linear signs need signed P; the residual carries P^2.
  return [
    [`${gapText(gap, P)}>=0`, `${u}-${v}>=0`],
    [`${gapText(K, P)}>=0`, `${k}>=0`],
    [`${polynomialText(R)}${compare}0`, `${k}^2${compare}4*${u}*${v}`],
  ];
}

function tripleCuts(operands, compare) {
  const ops = arithmetic(), { add, multiply } = ops;
  const square = p => multiply(p, p);
  const { P, scaled: [F, G, H, Q] } = sumScale(operands, ops);
  const E = [F, G, H].reduce((p, f) => add(p, f, -1n), Q);
  const pairs = add(multiply(F, G), multiply(add(F, G, 1n), H), 1n);
  const D = add(square(E), multiply(term(4n), pairs), -1n);
  const product = [F, G, H, Q].reduce(multiply, term(64n));
  const residual = add(product, square(D), -1n);
  // E/P keeps the signed scale. D and the final difference have positive
  // scales P^2 and P^4 off the original holes. Prefer small polynomial cuts;
  // compact factored source forms can fit when expanded coefficients do not.
  const e = gapText(E, P);
  const d = polynomialText(D);
  const [u, v, h, w] = operands.map(o => `(${o.source})`);
  const q = operands[3].kind === "plain" ? `${w}^2` : w;
  const k = `(${q}+${h}-${u}-${v})`;
  const factored = `(${k}^2-4*${u}*${v}-4*${q}*${h})`;
  return [
    [`${e}>=0`, `${q}-${u}-${v}-${h}>=0`],
    [`${d}>=0`, `${factored}>=0`],
    [`${polynomialText(residual)}${compare}0`, `${polynomialText(product)}${compare}(${d})^2`,
      `64*${u}*${v}*${q}*${h}${compare}${factored}^2`],
  ];
}

// Choose on the original target, before cancellation. Plain triples retain
// their traditional residual and sign cuts, even with a constant divisor.
export function ratioTarget(operands) {
  const { denominator, guardPolynomials, normalized } = operands.at(-1).value;
  const variable = p => p.size !== 1 || !p.has("");
  return variable(denominator) || (guardPolynomials.some(variable) &&
    (normalized.includes("/") || normalized.includes("^ -")));
}

// A defined origin or a nonnegative ray can rule out negative-target pruning
// without isolation. Nonzero denominators and guards never vanish far enough out.
export function nonnegativeWitness(operands) {
  if (operands.every(({ value: { numerator, denominator, guardPolynomials } }) => {
    const n = numerator.get(""), d = denominator.get("");
    return d && (!n || (n < 0n) === (d < 0n)) && guardPolynomials.every(p => p.has(""));
  })) return true;
  function leading(poly) {
    let degree = -1, negative;
    for (const [key, n] of poly) if (key.length > degree) {
      degree = key.length;
      negative = n < 0n;
    }
    return { degree, negative };
  }
  let left = true, right = true;
  for (const { value: { numerator, denominator } } of operands) {
    if (!numerator.size) continue;
    const n = leading(numerator), d = leading(denominator);
    const positive = n.negative === d.negative;
    right &&= positive;
    left &&= (n.degree + d.degree) % 2 ? !positive : positive;
    if (!left && !right) return false;
  }
  return true;
}

// Called afresh by each path. Only magnitude calculations use these maps;
// the raw denominator and every guard still cut the original domain.
export function fourWorkingOperands(operands, compact = true) {
  const { multiply } = arithmetic();
  function matches(raw, product) {
    if (raw.size !== product.size) return false;
    for (const [key, n] of raw) if (product.get(key) !== n) return false;
    return true;
  }
  return operands.map(operand => {
    const { value } = operand;
    // Plain triple residuals reuse shared constant divisors. Reducing D to
    // D/2, D/3, ... separately can force a much larger product scale.
    if (value.denominator.size === 1 && value.denominator.has("") &&
        (!compact || value.denominator.get("") === 1n)) return operand;
    try {
      const { numerator, denominator, factor } = reduceFraction(value.numerator, value.denominator);
      if (!factor.size || (factor.size === 1 && factor.get("") === 1n)) return operand;
      if (!matches(value.numerator, multiply(factor, numerator)) ||
          !matches(value.denominator, multiply(factor, denominator))) return operand;
      return { ...operand, value: { ...value, numerator, denominator } };
    } catch {
      // Cancellation is optional, including when a witness product exceeds a bound.
      return operand;
    }
  });
}

function fourCuts(operands, compare) {
  const ops = arithmetic(), { add, multiply } = ops;
  const square = p => multiply(p, p);
  const { P, scaled: [F, G, H, I, Q] } = sumScale(operands, ops);
  const a = add(F, G, 1n), b = add(H, I, 1n), sum = add(a, b, 1n);
  const u = multiply(F, G), v = multiply(H, I), uv = multiply(u, v);
  const e2 = add(add(u, v, 1n), multiply(a, b), 1n);
  const e3 = add(multiply(u, b), multiply(v, a), 1n);
  const E = add(Q, sum, -1n), EE = square(E);
  const D = add(EE, e2, -4n);
  const M = add(square(D), add(uv, multiply(Q, e3), 1n), -64n);
  const T = add(add(multiply(EE, add(E, sum, 2n)), multiply(e2, E), 4n), e3, 8n);
  // -R has scale P^8. Keep the two sides separately as a compact fallback
  // if the expanded difference exceeds the comparison compiler's limits.
  const product = multiply(multiply(multiply(term(2048n), uv), Q), T);
  const residual = add(product, square(M), -1n);
  return [
    `${gapText(E, P)}>=0`, `${polynomialText(D)}>=0`, `${polynomialText(M)}>=0`,
    [`${polynomialText(residual)}${compare}0`, `${polynomialText(product)}${compare}(${polynomialText(M)})^2`],
  ];
}

export function reduceCompound({ claim, problem }, legacy) {
  const { kind, op, nested, triple, four, five, relation, pairOnRight, rootSigns } = claim;
  const negate = rootSigns?.every(sign => sign === -1);
  let operands = claim.operands;
  if (negate) {
    const source = `-(${operands.at(-1).source})`;
    const value = rational(source);
    operands = [...operands.slice(0, -1), { kind: "plain", source, value, normalized: value.normalized }];
  }
  const columns = [], reductions = [], steps = [];
  function check(rule, input, reason) {
    let item, text = input;
    if (!Array.isArray(input)) item = compile(text, true);
    else {
      for (const [i, candidate] of input.entries()) {
        try {
          item = compile(candidate, true);
          text = candidate;
          break;
        } catch (error) {
          if (i === input.length - 1) throw error;
        }
      }
    }
    columns.push(item);
    steps.push({ rule, reason, result: text });
    // Each test uses just the input assumptions. Sign splits decide branches,
    // not definedness; the domain tests take precedence.
    if (item.variables.length) reductions.push({ rule, claim: text, assumptions: problem.assumptions });
    return item;
  }
  const plus = op === "+";
  const oriented = pairOnRight ? reverse[relation] : relation;
  const compare = negate ? reverse[oriented] : oriented;
  const positive = [">", ">=", "!="].includes(compare);
  const radicalTarget = operands.at(-1).kind === "sqrt";
  const many = five || four || triple;
  const u = many ? null : `(${operands[0].source})`, v = many ? null : `(${operands[1].source})`;
  const w = many ? null : `(${operands.at(-1).source})`;
  const splitSum = kind === "sqrt" && plus && (many || nested || radicalTarget || relation !== "=");
  const splitDifference = kind === "sqrt" && !plus && relation !== "=";
  let method;
  if (splitSum) {
    method = five ? "sqrt_five_sum" : four ? "sqrt_four_sum" : triple ? "sqrt_triple_sum" : nested ? "sqrt_nested_sum" : "sqrt_sum";
    const target = radicalTarget ? (many ? "sqrt(J)" : "sqrt(H)") : "W";
    const order = `Test sum ${compare} ${target}. `;
    const larger = `the sum is strictly larger (${positive}).`;
    if (many) {
      const auxiliary = [];
      const names = five ? "uvwikj" : four ? "uvwij" : "uvwj";
      for (let i = 0; i < operands.length; i++) {
        const operand = operands[i];
        if (operand.kind === "sqrt") check(`domain_${names[i]}`, `${operand.source}>=0`,
          "Require a nonnegative radicand.");
      }
      const domains = columns.length;
      const { source, value: W } = operands.at(-1);
      if (rootSigns && !negate) {
        method = "sqrt_signed_sum";
        check("target_zero", `${source}=0`, "Keep W's original guards and zeros; either sign is allowed.");
        const working = legacy ? null : fourWorkingOperands(operands, true);
        const crossing = working && signedCrossing(working, operands, rootSigns);
        let order, signedKind, legacyPlan;
        if (crossing) {
          signedKind = "crossing";
          check(method, `${crossing.test}${compare}0`, `Test signed sum ${compare} W. ${crossing.reason}`);
        } else {
          const x = problem.variables[0];
          function column(numerator, role) {
            if (role === "norm") {
              check(method, signedNormCut(numerator).text,
                `Signed residual: S ${compare} W=N/D. Off holes use sign(D)*sign(D*S-N). ` +
                "Split A+sqrt(F)B recursively: check zeros and like signs first; for opposite signs use sign(A)*sign(A^2-F*B^2). " +
                "The norm cut is necessary for equality, not sufficient or equivalent. " +
                "Order is constant between cuts by continuity. Check repeated norm zeros; never assume a sign flip.");
              return columns.length - 1;
            }
            const item = { variables: problem.variables, numerator, denominator: term(1n), guardPolynomials: [] };
            if (role === "auxiliary") auxiliary.push(item);
            return columns.push(item) - 1;
          }
          ({ order, kind: signedKind, legacy: legacyPlan } = legacy ? legacy(column) : signedPlan(working, rootSigns, x, column));
          if (signedKind === "affine") {
            steps.push({
              rule: method,
              reason: `Affine signed chart: S ${compare} W=N/D. ` +
                "d*P=(a*x+b)^2 gives sqrt(P/d)=|a*x+b|/|d|. Keep guards. " +
                "Use primary cuts at kinks and only in-branch zeros. Check endpoints and zero intervals; restore sign(D)*sign(D*S-N).",
            });
          } else if (signedKind === "finite") {
            // This certifies pointwise order, not a new polynomial comparison.
            steps.push({
              rule: method,
              reason: `Finite signed domain: S ${compare} W=N/D. Without assumptions the reduced quadratic domain is nonempty with no open interval. ` +
                "Identify every point by a vanishing radicand numerator and its derivative sign. Off original holes, sign(S-W)=sign(D)*sign(D*S-N). " +
                "For principal roots in A+sqrt(F)B check zeros and like signs first; for opposite signs use sign(A)*sign(A^2-F*B^2). " +
                "Replay with raw factor witnesses and reverse elimination.",
            });
          } else if (signedKind === "complete") {
            // Keep every recursive leaf in the primary union, including its zeros.
            auxiliary.length = 0;
            steps.push({
              rule: method,
              reason: `Complete signed chart: S ${compare} W=N/D with the signed sum on the left. Off original holes, sign(S-W)=sign(D)*sign(D*S-N). ` +
                "The identically zero norm is inconclusive. Cut at all roots of nonzero recursive polynomials so every leaf sign is fixed on each cell. " +
                "In A+sqrt(F)B the principal root is nonnegative: a zero term leaves the other sign, like signs agree, " +
                "and opposite signs give sign(A)*sign(A^2-F*B^2). Replay N-D*S by reverse elimination from the raw fractions and guards.",
            });
          }
        }
        const tests = order ? domains + 1 : columns.length;
        const negative = ["<", "<=", "!="].includes(compare), equal = ["=", "<=", ">="].includes(compare);
        return {
          method, columns, reductions, steps, auxiliary, signedKind, legacy: legacyPlan,
          exactOrder: signedKind === "affine" || signedKind === "finite" || signedKind === "complete" ? order : undefined,
          truth(row) {
            const values = row.truth;
            for (let i = 0; i < tests; i++) {
              if (values[i] === null || (i < domains && values[i] === false)) return null;
            }
            if (!order) return values[tests - 1];
            if (signedKind === "finite" && row.cell.kind !== "root") throw new Unsupported("Finite signed domain contains a defined interval.");
            const sign = order(row.signs);
            if (sign !== -1 && sign !== 0 && sign !== 1) throw new Unsupported("Invalid signed-root order.");
            return sign > 0 ? positive : sign < 0 ? negative : equal;
          },
        };
      }
      const projection = negate
        ? `Negate both sides and reverse any inequality: -S ${oriented} W becomes S ${compare} -W. Below W denotes the negated target. ` : "";
      if (!radicalTarget) check("radical_sign", `${source}>=0`, `${projection}${order}If W < 0 ${larger}`);
      // Do not use assumptions: the report includes claim truth even on
      // ineligible cells. A zero at a single defined endpoint prevents pruning.
      const negative = !radicalTarget && (W.variables.length
        ? !nonnegativeWitness(operands) && !realPartition(columns).some(row => row.truth.every(Boolean))
        : (W.numerator.get("") ?? 0n) < 0n);
      const compact = five || four || ratioTarget(operands);
      const working = negative ? null : fourWorkingOperands(operands, compact);
      const crossing = working && compact && fourCrossing(working, operands);
      const cancellation = working?.some((operand, i) => operand !== operands[i])
        ? "Cancel signed factors only off original holes. " : "";
      const squared = radicalTarget ? `${order}Q=J` : "W>=0: Q=W^2";
      if (negative) {
        check(method, `0${compare}${source}`,
          "W < 0 throughout the domain; the nonnegative sum compares like 0.");
      } else if (crossing) {
        let comparison;
        if (crossing.test !== undefined) comparison = `${crossing.test}${compare}0`;
        else {
          const [p, q] = crossing.point;
          const n = polynomialText(term(p)), d = polynomialText(term(q));
          comparison = `${problem.variables[0]}${compare}${p < 0n ? `(${n})` : n}/${d}`;
        }
        check(method, comparison,
          `${radicalTarget ? order : ""}${cancellation}${crossing.reason}`);
      } else if (five) {
        throw new Unsupported("No complete five-root crossing certificate.");
      } else if (four) {
        const [e, d, m, final] = fourCuts(working, compare);
        const gap = check("cross_term_sign", e,
          `${cancellation}${squared}, a=F+G,b=H+I,u=FG,v=HI. Square: cross terms >=0. If E=Q-a-b<0 ${larger}`);
        const cross = check("cross_term_sign", d,
          `p=sqrt(u),r=sqrt(v),e2=u+v+ab. L=2(p+r)+2sqrt((a+2p)(b+2r)) vs E>=0. L^2>=4e2. If D=E^2-4e2<0 ${larger}`);
        const bound = check("cross_term_sign", m,
          `D>=0 and ab>=4pr give E>=2(p+r). Subtract 2(p+r), square: Bp+Cr+8pr vs A=D+8(u+v), B=4E+8b,C=4E+8a. For e3=ub+va, if M=A^2-B^2u-C^2v-64uv=D^2-64(uv+Qe3)<0 ${larger}`);
        const residual = check(method, final,
          `M>=0 gives A>=Bp. Square (C+8p)r vs A-Bp, then (2AB+16Cv)p vs M+2B^2u (nonnegative). Test -R ${compare} 0, R=M^2-2048uvQT, T=E^3+2(a+b)E^2+4e2E+8e3. E uses signed P; D,M,R scale by P^2,P^4,P^8.`);
        if (residual.numerator.size) {
          auxiliary.push(gap, cross, bound);
          steps.at(-1).reason += " Equality requires R=0. Between residual roots, continuity fixes the comparison on each defined interval, not the signs of E,D,M.";
        }
      } else {
        const [e, d, final] = tripleCuts(working, compare);
        const gap = check("cross_term_sign", e,
          `${cancellation}${squared}. Sum squared >= F+G+H. If E=Q-F-G-H < 0 ${larger}`);
        const cross = check("cross_term_sign", d,
          `E>=0 gives Q>=H,K=E+2H>=0. Square sqrt(F)+sqrt(G) vs sqrt(Q)-sqrt(H), then sqrt(4FG)+sqrt(4QH) vs K. If D=K^2-4FG-4QH < 0 ${larger}`);
        const residual = check(method, final,
          `D>=0: square again, 64FGHQ ${compare} D^2. E uses signed P; D scales by P^2, residual by P^4.`);
        if (compact && residual.numerator.size) {
          auxiliary.push(gap, cross);
          steps.at(-1).reason += " Equality requires a residual root; continuity fixes order between roots on each defined interval.";
        }
      }
      return {
        method, columns, reductions, steps, auxiliary,
        truth(row) {
          const values = row.truth.slice(0, columns.length);
          if (values.includes(null) || values.slice(0, domains).includes(false)) return null;
          return values.slice(domains, -1).includes(false) ? positive : values.at(-1);
        },
      };
    }
    if (!radicalTarget) check("radical_sign", `${w}>=0`, `${order}If W < 0 ${larger}`);
    if (nested) {
      const d = `(${w}^2-${u})`;
      check("cross_term_sign", `${d}>=0`, `W>=0: isolate sqrt(sqrt(F)) vs W - sqrt(F). If D = W^2 - F < 0 ${larger}`);
      check(method, `${u}*(4*${w}+1)${compare}${d}^2`,
        "D>=0: square nonnegative sides, then square (2W+1)*sqrt(F) vs W^2+F.");
    } else {
      const k = `(${radicalTarget ? w : `${w}^2`}-${u}-${v})`;
      const start = radicalTarget ? `${order}H>=0` : "W>=0";
      check("cross_term_sign", `${k}>=0`,
        `${start}: square both sides, 2*sqrt(F*G) vs K = ${radicalTarget ? "H" : "W^2"} - F - G. If K < 0 ${larger}`);
      check(method, `4*${u}*${v}${compare}${k}^2`,
        "For K>=0 squaring preserves order and equality.");
    }
  } else if (splitDifference) {
    method = "sqrt_difference";
    const [gap, cross, residual] = differenceCuts(operands, compare);
    check("radical_sign", gap,
      `Test D ${compare} W. For D=sqrt(U)-sqrt(V), monotonicity gives s=sign(D)=sign(U-V).`);
    check("radical_sign", `${operands[2].source}>=0`,
      "Let t=sign(W). If s!=t, sign(D-W)=sign(s-t); if s=t=0, D=W.");
    check("cross_term_sign", cross,
      "For s=t nonzero, D^2-W^2=K-2*sqrt(UV), K=U+V-W^2. If K<0, sign(D-W)=-s.");
    check(method, residual,
      "For K>=0 square nonnegative terms: R=K^2-4UV. Then sign(D-W)=s*sign(R); two negatives reverse magnitude order. Keep signed scale P for U-V and K; R scales by P^2.");
  } else if (kind === "sqrt") {
    method = plus ? "sqrt_sum" : "sqrt_difference";
    const k = `(${w}^2-${u}-${v})`;
    check("radical_sign", plus ? `${w}>=0` : `${w}*(${u}-${v})>=0`, plus
      ? "The sum is nonnegative. Reject a negative W before squaring."
      : "The principal root is increasing. Require W and U-V to have compatible signs. If either vanishes, the squared equation together with the cross-term sign forces both to vanish.");
    check("cross_term_sign", `${k}${plus ? ">=" : "<="}0`,
      `Squaring gives W^2-U-V = ${plus ? "2" : "-2"}*sqrt(UV). Keep its ${plus ? "nonnegative" : "nonpositive"} sign, including zero.`);
    check(method, `${k}^2=4*${u}*${v}`,
      "Square again. Intersect the candidate equation with both sign tests and the original domain to reverse both squarings.");
  } else if (kind === "log") {
    method = plus ? "log_sum" : "log_difference";
    check(method, plus ? `${u}*${v}=${w}` : `${u}=${w}*${v}`,
      `Natural log is strictly increasing on positive inputs; log(1)=0. Use the ${plus ? "product" : "quotient"} law${plus ? "" : " and multiply by positive V"}. Intersect with each separate positivity condition.`);
  } else {
    method = op === "*" ? "exp_product" : "exp_quotient";
    check(method, `${u}${op === "*" ? "+" : "-"}${v}=${w}`,
      "exp is positive and strictly increasing; exp(0)=1. Products add and quotients subtract exponents. Retain all exponent poles.");
  }
  const tests = columns.length;
  if (kind !== "exp") {
    for (const [i, operand] of operands.entries()) {
      if (operand.kind !== kind) continue;
      check(`domain_${"uvwj"[i]}`, `(${operand.source})${kind === "sqrt" ? ">=" : ">"}0`,
        operand.nested ? "Inner root needs F >= 0; then sqrt(F) >= 0 for the outer root."
          : kind === "sqrt" ? "Require a nonnegative radicand." : "Require the original log argument to be positive independently.");
    }
  }
  return {
    method, columns, reductions, steps,
    truth(row) {
      const values = row.truth.slice(0, columns.length);
      if (values.includes(null) || values.slice(tests).includes(false)) return null;
      if (splitDifference) {
        const [s, t, k, r] = row.signs;
        const order = s !== t ? Math.sign(s - t) : !s ? 0 : k < 0 ? -s : s * r;
        return order > 0 ? positive : order < 0 ? ["<", "<=", "!="].includes(compare) : ["<=", ">="].includes(compare);
      }
      if (splitSum && values.slice(0, tests - 1).includes(false)) return positive;
      return values.every(Boolean);
    },
  };
}
