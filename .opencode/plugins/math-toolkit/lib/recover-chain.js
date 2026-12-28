import { isProxy } from "node:util/types";
import { compile, createCompiler } from "./algebra.js";
import { arithmetic } from "./polynomial.js";
import { prepareProblem } from "./problem.js";
import { realAudit } from "./real-audit.js";
import { createChartMemo, reduceFraction } from "./real-roots.js";

const equivalent = "exact_equivalence";
const repairable = status => status === "refuted" || status === "domain_changed";
const scope = "Equivalence and definedness under original assumptions; counts are real cells. Recovery neither validates the chain nor solves the problem.";

class Unsupported extends Error {}

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error(`Expected own data field ${key}.`);
  return field.value;
}

function request(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !["problem", "problemId", "steps"].includes(key))) {
    throw new Error("Use only problem, problemId and steps.");
  }
  const problemId = Object.hasOwn(args, "problemId") ? data(args, "problemId") : undefined;
  if (Object.hasOwn(args, "problemId") && typeof problemId !== "string") throw new Error("Expected a problemId string.");
  const steps = data(args, "steps");
  if (isProxy(steps) || !Array.isArray(steps) || Object.getPrototypeOf(steps) !== Array.prototype ||
      steps.length < 2 || steps.length > 10 || Reflect.ownKeys(steps).length !== steps.length + 1) {
    throw new Error("Expected a dense array of 2..10 steps.");
  }
  return { problem: data(args, "problem"), problemId, steps: Array.from({ length: steps.length }, (_, i) => {
    const text = data(steps, i);
    if (typeof text !== "string" || !text.trim() || text.length > 512) {
      throw new Error(`Step ${i + 1} must be a comparison string of 1..512 characters.`);
    }
    return text;
  }) };
}

function renderTerm(key, n, first) {
  const sign = n < 0n ? "-" : first ? "" : "+";
  const value = n < 0n ? -n : n;
  const power = key.length > 1 ? `${key[0]}^${key.length}` : key;
  return sign + (!key ? String(value) : value === 1n ? power : `${value}*${power}`);
}

function render(poly) {
  if (!poly.size) return "0";
  if (poly.size <= 2) {
    const entries = poly.entries();
    const [key, n] = entries.next().value;
    if (poly.size === 1) return renderTerm(key, n, true);
    const [other, m] = entries.next().value;
    return key.length >= other.length ? renderTerm(key, n, true) + renderTerm(other, m, false)
      : renderTerm(other, m, true) + renderTerm(key, n, false);
  }
  let text = "";
  for (const [key, n] of [...poly].sort(([a], [b]) => b.length - a.length)) {
    text += renderTerm(key, n, !text);
  }
  return text;
}

// Extract one actual linear factor, leaving the entire residual (which may
// have irrational roots). Never divide the comparison by a variable factor.
function factor(poly, variable, degree, chart) {
  const constant = poly.get("") ?? 0n;
  for (const { cell } of chart) {
    if (!cell.point) continue;
    const [p, q] = cell.point.map(BigInt);
    // The final exact remainder check requires -p * previous = constant.
    if (constant && (!p || constant % p)) continue;
    const quotient = new Map();
    let previous = 0n;
    for (let i = degree; i > 0; i--) {
      const value = (poly.get(variable.repeat(i)) ?? 0n) + p * previous;
      if (value % q) break;
      previous = value / q;
      if (previous) quotient.set(variable.repeat(i - 1), previous);
      if (i === 1 && -p * previous === constant) {
        const linear = new Map([[variable, q]]);
        if (p) linear.set("", -p);
        return { linear: render(linear), quotient: render(quotient), p, q };
      }
    }
  }
}

// The compiler records every divisor, including guards inside other guards.
// Keep the original expression when its polynomial expansion is too large.
function writtenZero(original, item = original) {
  const exclusions = item === original ? original.exclusions : new Set([...original.exclusions, ...item.exclusions]);
  return "0" + Array.from(exclusions, g => {
    const base = g.split(" != ")[0];
    return base.startsWith("(") ? `*${base}^0` : `*(${base})^0`;
  }).join("").replaceAll(" ", "");
}

function rewriteSource(item, original, variable) {
  const { numerator, denominator, relation } = item;
  // Every nonconstant denominator factor comes from a guarded division or
  // power. Reintroduce those guards, including hidden reciprocal/zero-power
  // holes, as an explicitly partial zero on the right.
  const guards = new Set();
  for (const poly of original.guardPolynomials) if (!poly.has("") || poly.size > 1) guards.add(render(poly));
  if (item !== original) {
    for (const poly of item.guardPolynomials) if (!poly.has("") || poly.size > 1) guards.add(render(poly));
  }
  let zero = "", compactZero = "0";
  // A zeroth power checks the same nonzero base without multiplying the
  // denominator of the entire residual by every guard.
  for (const guard of guards) {
    zero += `${zero ? "+" : ""}0/(${guard})`;
    compactZero += `*(${guard})^0`;
  }
  if (!zero) zero = "0";
  const ordered = !["=", "!="].includes(relation);
  const square = ordered && !item.polynomial;
  const poly = square ? arithmetic().multiply(numerator, denominator) : numerator;
  let degree = 0;
  for (const key of poly.keys()) degree = Math.max(degree, key.length);
  const lead = variable.repeat(degree);
  const a = poly.get(lead);
  const c = poly.get("") ?? 0n;
  const guarded = value => value === "0" ? zero : value + (guards.size ? `+${zero}` : "");
  const positiveOp = a < 0n ? relation.replace(/[<>]/, sign => sign === "<" ? ">" : "<") : relation;
  // Only text derived from this fixed polynomial is chart-independent.
  let residual, negated, product, partition, unexpanded;
  const rendered = () => residual ??= render(poly);
  const negative = () => negated ??= render(new Map([...poly].map(([key, n]) => [key, -n])));
  function guardVariant(index) {
    if (index === 1) return compactZero;
    if (!degree) return;
    unexpanded ??= writtenZero(original, item);
    if (unexpanded.length < compactZero.length) return unexpanded;
  }
  function getProduct(chart) {
    if (partition !== chart) {
      product = factor(poly, variable, degree, chart);
      partition = chart;
    }
    return product;
  }
  return { variable, relation, ordered, square, poly, degree, lead, a, c, guards, zero, compactZero, guarded, positiveOp,
    rendered, negative, getProduct, guardVariant };
}

// ax^(2k+r) = a(x^k-1)(x^(k+r)+x^r) + ax^r, r >= 0.
function splitBinomial({ degree, variable, a, lead, poly, relation, guarded }, k = Math.floor(degree / 2)) {
  const r = degree - 2 * k;
  const first = render(new Map([[variable.repeat(k), a], ["", -a]]));
  const second = render(new Map([[variable.repeat(k + r), 1n], [variable.repeat(r), 1n]]));
  const right = new Map([[variable.repeat(r), -a]]);
  for (const [key, n] of poly) if (key !== lead) {
    const coefficient = (right.get(key) ?? 0n) - n;
    if (coefficient) right.set(key, coefficient);
    else right.delete(key);
  }
  return [`(${first})*(${second})${relation}${guarded(render(right))}`,
    "Factor a difference of squares in the leading power and move the remainder across."];
}

// For a full chart, change the grouping, not the residual polynomial. Take
// out a power only from a nontrivial upper sum; keep every lower term.
function* partialFactors(source) {
  const { poly, variable, degree, relation, guarded, a, c } = source;
  const powers = [...poly.keys()].map(key => key.length).filter(Boolean).sort((a, b) => b - a);
  const cuts = new Set([powers[1], powers[2], powers.at(-1), 1, 2]);
  for (const cut of cuts) {
    if (!cut || cut > powers[1] || powers.length < 2) continue;
    const upper = new Map(), rest = new Map();
    for (const [key, n] of poly) {
      if (key.length >= cut) upper.set(key.slice(cut), n);
      else rest.set(key, -n);
    }
    const factor = renderTerm(variable.repeat(cut), 1n, true);
    yield [`${factor}*(${render(upper)})${relation}${guarded(render(rest))}`,
      "Factor the upper terms without dividing out any roots."];
  }
  // Sparse sums can have just one nonconstant term. The complementary
  // powers give different factorizations without raising the input degree.
  if (degree >= 2 && poly.size > 1) {
    for (const k of new Set([Math.floor(degree / 2), 1, 2, 3])) {
      if (2 * k <= degree) yield splitBinomial(source, k);
    }
  }
  // Shift a quadratic before factoring. Unlike completing the square
  // this does not square large coefficients or rescale the residual.
  if (degree === 2) {
    for (const h of [1n, -1n, 2n, 3n]) {
      const b = (poly.get(variable) ?? 0n) + a * h;
      if (!b) continue;
      const quotient = render(new Map([[variable, a], ["", b]]));
      const base = render(new Map([[variable, 1n], ["", -h]]));
      yield [`(${base})*(${quotient})${relation}${guarded(String(-c - h * b))}`,
        "Divide out a shifted linear factor with its exact remainder."];
    }
  }
}

// The exact difference is P, even for linear P. This costs no new chart
// roots or polynomial slots when P itself is already present. Vary the
// square, not a scalar on the comparison, if a retained line used it.
function* shiftedSquares(source) {
  const { variable, degree, poly, relation, compactZero } = source;
  const k = Math.max(1, Math.floor(degree / 2));
  const key = variable.repeat(k);
  for (const h of [1n, -1n, 2n, -2n, 3n, -3n, 4n, -4n]) {
    const square = new Map([[key + key, 1n], [key, 2n * h], ["", h * h]]);
    let right;
    try { right = arithmetic().add(square, poly, -1n); } catch { continue; }
    const base = render(new Map([[key, 1n], ["", h]]));
    const rest = render(right).replace(/\d{33,}/g, blocks);
    yield [`(${base})^2${relation}${rest}${compactZero === "0" ? "" : "+" + compactZero}`,
      "Complete a shifted square and retain the exact remainder on the original domain."];
  }
}

function* rewrites(source, pass, chart) {
  const { variable, relation, ordered, square, poly, degree, lead, a, c, guards, zero, guarded, positiveOp, getProduct,
    rendered, negative } = source;
  if (pass >= 3) {
    // Power only the source residual, never another proposal or the guard
    // terms. For order, this is already the denominator-square residual.
    if (!degree) return;
    const power = (terms, n) => terms.size === 1 && (a === 1n || a === -1n)
      ? `${a < 0n && n % 2 ? "-" : ""}${variable}^${degree * n}` : `(${terms === poly ? rendered() : render(terms)})^${n}`;
    if (pass === 5) {
      // Late alternatives for sparse sources, including charts with no
      // room for another squarefree factor. Split the leading coefficient
      // between the sides of 2P, never cancel a power of the variable.
      if (degree >= 2 && poly.size > 1 && poly.size <= 4) {
        const right = new Map([...poly].map(([key, n]) => [key, key === lead ? -n : -2n * n]));
        yield [`${render(new Map([[lead, a]]))}${relation}${guarded(render(right))}`,
          "Double the comparison and move one leading term and the lower terms across."];
      }
      if (degree >= 4 && poly.size === 2 && c) yield splitBinomial(source);
      if (poly.size === 1 && degree >= 5) {
        for (const n of [degree - 2, degree - 4]) {
          if (n > 2) yield [`${variable}^${n}${positiveOp}${zero}`,
            "Reduce the positive exponent by an even number, preserving sign and zeros."];
        }
      }
      if (!ordered && degree > 6 && degree * 2 <= 32) {
        yield [`${power(poly, 2)}${relation}${zero}`, "Squaring preserves zeros; keep guards."];
      }
      if (degree > 4 && degree * 3 <= 32) {
        yield [`${power(poly, 3)}${relation}${zero}`, "Cubing preserves sign and zeros; keep guards."];
      }
      if (degree >= 4 && poly.size === 2 && c) {
        // Even when P^2 or P^3 cannot fit, completing a square in x^k
        // needs only the original degree. Keep any odd factor on the left.
        const k = Math.floor(degree / 2), r = degree % 2;
        const coefficient = render(new Map([[variable.repeat(r), a]]));
        const left = `${coefficient === "1" ? "" : coefficient + "*"}(${variable}^${k}-1)^2`;
        const right = new Map([[variable.repeat(k + r), -2n * a]]);
        if (r) right.set(variable, a);
        if (r || a !== c) right.set("", r ? -c : a - c);
        yield [`${left}${relation}${guarded(render(right))}`,
          "Complete a square in the leading power, retaining the odd factor and the remaining terms."];
      }
      return;
    }
    if (pass === 4) {
      if (poly.size === 1 && degree > 1) {
        const base = ordered && degree % 2 === 0 ? `${variable}^2` : variable;
        yield [`${base}${positiveOp}${zero}`, "Reduce a monomial, preserving its zeros and the sign needed for order."];
      }
      if (degree <= 2) {
        yield [`${power(poly, 5)}${relation}${guarded(negative())}`, "The fifth power plus the residual preserves sign and zeros.", 4 * degree];
        if (degree === 1) yield [`${power(poly, 7)}${relation}${zero}`, "The seventh power is strictly increasing and fixes zero."];
      }
      const residual = rendered();
      if (degree + 2 <= 32) {
        yield [`(${residual})*(${variable}^2+1)${relation}${zero}`, "Multiply by a strictly positive quadratic, preserving the guarded comparison.", "quadratic"];
        yield [`${variable}^2*(${residual})${relation}${guarded(negative())}`, "Distribute the positive quadratic multiplier and move the residual across.", "quadratic"];
      }
      yield [`(${residual})/(${variable}^2+1)${relation}${zero}`, "Divide by a strictly positive quadratic without introducing any real holes.", "quadratic"];
      return;
    }
    if (degree > 6) return;
    if (!ordered) yield [`${power(poly, 2)}${relation}${zero}`, "Squaring preserves zeros; keep guards."];
    if (degree > 4) return;
    const cube = power(poly, 3);
    yield [`${cube}${relation}${zero}`, "Cubing preserves sign and zeros; keep guards."];
    if (c) {
      const left = new Map(poly);
      left.delete("");
      yield [`${power(left, 3)}${relation}${guarded(String((-c) ** 3n))}`, "Move the constant across and cube both sides; cubing is strictly increasing.", 2 * degree];
    }
    yield [`${cube}${relation}${guarded(negative())}`, "The residual cubed plus itself has the same sign and zeros as the residual.", 2 * degree];
    if (degree <= 2) yield [`${power(poly, 5)}${relation}${zero}`, "The fifth power preserves sign and zero on the guarded domain."];
    return;
  }
  if (pass === 2) {
    if (degree === 1 && c && (a > 1n || a < -1n)) {
      // Split off one copy of the variable from the integer coefficient.
      const rest = new Map([[variable, 1n - (a < 0n ? -a : a)], ["", a < 0n ? c : -c]]);
      yield [`${variable}${positiveOp}${guarded(render(rest))}`, "Keep one copy of the variable and move the remaining terms across."];
    }
    const b = poly.get(variable);
    if (degree === 2 && b) {
      // (2ax+b)^2 - (b^2-4ac) = 4a(ax^2+bx+c).
      const discriminant = b * b - 4n * a * c;
      if (discriminant) {
        const base = render(new Map([[variable, 2n * a], ["", b]]));
        yield [`(${base})^2${positiveOp}${guarded(String(discriminant))}`,
          "Complete the square, reversing any inequality for a negative leading coefficient."];
      } else if (positiveOp !== "<" && positiveOp !== ">=") {
        const op = positiveOp === "<=" || positiveOp === "=" ? "=" : "!=";
        const base = render(new Map([[variable, 2n * a], ["", b]]));
        yield [`${base}${op}${zero}`, "A real square is nonnegative and vanishes exactly when its base vanishes."];
      }
    }
    const terms = [...poly].filter(([key]) => key);
    if (terms.length < 2) {
      if (degree >= 2 && c) {
        // For a binomial with a rational root, distribute (qx-p)Q.
        // Both sides still vanish at every root of Q.
        const product = getProduct(chart);
        if (product) {
          const { p, q, quotient } = product;
          const left = render(new Map([[variable, q]]));
          const right = p === 1n ? `(${quotient})` : p === -1n ? `-(${quotient})` : `${p}*(${quotient})`;
          yield [`${left}*(${quotient})${relation}${guarded(right)}`,
            "Distribute the linear factor and keep the full common factor on both sides."];
        }
      }
      return;
    }
    const low = Math.min(...terms.map(([key]) => key.length));
    const power = low === 1 ? variable : `${variable}^${low}`;
    const quotient = new Map(terms.map(([key, n]) => [key.slice(low), n]));
    yield [`${power}*(${render(quotient)})${relation}${guarded(String(-c))}`,
      "Factor the common variable power from the nonconstant terms without cancelling it."];
    if (poly.size >= 3) {
      const key = variable.repeat(low);
      const left = new Map(poly);
      left.delete(key);
      yield [`${render(left)}${relation}${guarded(render(new Map([[key, -poly.get(key)]])))}`,
        "Move the lowest nonconstant term across without dividing by the variable."];
    }
    return;
  }
  // For a linear comparison prefer isolation without guards, collection
  // otherwise. In the second pass try the other form.
  if (degree === 1 && (pass ? guards.size > 0 : guards.size === 0)) {
    const d = a < 0n ? -a : a, n = a < 0n ? c : -c;
    const rhs = n % d ? `${n}/${d}` : String(n / d);
    yield [`${variable}${positiveOp}${guarded(rhs)}`, "Isolate; reverse order for a negative coefficient."];
  } else if (!pass || degree === 1) {
    yield [`${rendered()}${relation}${zero}`, square
      ? "Multiply by the denominator squared; keep guards."
      : "Collect terms and clear denominators; keep guards."];
  }
  if (!pass && degree >= 2) {
    const product = getProduct(chart);
    if (product) yield [`(${product.linear})*(${product.quotient})${relation}${zero}`,
      "Extract a linear factor without cancelling it."];
    if (poly.size > 1) {
      const rest = new Map();
      for (const [key, n] of poly) if (key !== lead) rest.set(key, -n);
      yield [`${renderTerm(lead, a, true)}${relation}${guarded(render(rest))}`, "Move lower-degree terms to the right."];
    }
  }
  if (!pass || !degree) return;
  if (c && (degree === 1 || poly.size > 2)) {
    const left = new Map(poly);
    left.delete("");
    yield [`${render(left)}${relation}${guarded(String(-c))}`, "Clear denominators on the original domain and move the constant across."];
  }
  if (degree === 1 && a < 0n) {
    yield [`${negative()}${positiveOp}${zero}`, "Make the linear coefficient positive, reversing any inequality."];
  }
}

// The compiler fully groups each operand and spaces binary operators.
function binary(text) {
  let depth = 0;
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")") depth--;
    if (!depth && text[i] === " ") {
      return [text.slice(1, i), text[i + 1], text.slice(i + 3, -1)];
    }
  }
}

const powered = (base, n) => n === 1 ? base : `(${base} ^ ${n})`;

// Only descend through signs, products and quotients of a comparison with
// zero. Lowering a nonzero exponent by an even amount preserves sign, zeros
// and poles. Never change a summand, a power's base or a zeroth-power guard.
function lowerPowers(text, offset) {
  if (!text.startsWith("(")) return text;
  if (text.startsWith("(-")) return `(-${lowerPowers(text.slice(2, -1), offset)})`;
  const [left, op, right] = binary(text);
  if (op === "^") {
    const n = Number(right), magnitude = Math.abs(n);
    const reduced = (magnitude % 2 ? 1 : 2) + offset;
    return magnitude <= reduced ? text : powered(left, Math.sign(n) * reduced);
  }
  if (op !== "*" && op !== "/") return text;
  return `(${lowerPowers(left, offset)} ${op} ${lowerPowers(right, offset)})`;
}

// The compiler groups every multiplication and power. A long guarded
// product can still fit the parser after lowering multiplicities if we
// omit only the redundant grouping, never a divisor or a zeroth power.
function shortProduct(text) {
  if (!text.startsWith("(") || text.startsWith("(-")) return text;
  const [left, op, right] = binary(text);
  if (op === "*") return `${shortProduct(left)}*${shortProduct(right)}`;
  if (op !== "^") return text;
  const base = left.startsWith("(") && !left.startsWith("(-") && binary(left)[1] === "*"
    ? `(${shortProduct(left)})` : left;
  return `${base}^${right}`;
}

// Against a nonzero side we need value, not just sign. Change one rational
// factor in the submitted expression; never lower unrelated powers.
function regroup(text, k) {
  if (!text.startsWith("(")) return;
  if (text.startsWith("(-")) {
    const inner = regroup(text.slice(2, -1), k);
    if (inner) return `(-${inner})`;
    return;
  }
  const [left, op, right] = binary(text);
  if (op === "^") {
    const n = Number(right);
    if ((n < 0 || left.includes(" / ")) && Math.abs(n) >= 2 * k) {
      const part = Math.sign(n) * k;
      return `(${powered(left, part)} * ${powered(left, n - part)})`;
    }
    return;
  }
  if (op === "/") {
    const unsigned = side => side.startsWith("(-") ? side.slice(2, -1) : side;
    const a = unsigned(left), b = unsigned(right);
    const [u, m] = powerParts(a), [v, n] = powerParts(b);
    const sign = (a !== left) !== (b !== right) ? "-" : "";
    const common = Math.min(m, n);
    if (common > k) {
      // Cancel equally, leaving both exponents positive so the denominator
      // still excludes the base's zeros (even under masking assumptions).
      const cut = u === v ? common - k : k;
      const rest = `(${powered(u, m - cut)} / ${powered(v, n - cut)})`;
      if (u === v) return sign ? `(-${rest})` : rest;
      return `(${sign}${powered(`(${u} / ${v})`, cut)} * ${rest})`;
    }
    if (n > k) return `(${sign}(${a} / ${powered(v, k)}) / ${powered(v, n - k)})`;
    if (m > k) return `(${sign}${powered(u, k)} * (${powered(u, m - k)} / ${b}))`;
  }
  const first = regroup(left, k);
  if (first) return `(${first} ${op} ${right})`;
  const second = regroup(right, k);
  if (second) return `(${left} ${op} ${second})`;
}

function powerParts(text) {
  const power = / \^ (\d+)\)$/.exec(text);
  return power ? [text.slice(1, power.index), Number(power[1])] : [text, 1];
}

// When neither cross multiplication nor expansion fits, change a power
// in place. Unlike splitting exponents into a product this uses a genuine
// difference of squares. Keep the inverse outside the entire identity.
function splitPower(text, k) {
  if (!text.startsWith("(")) return;
  if (text.startsWith("(-")) {
    const inner = splitPower(text.slice(2, -1), k);
    if (inner) return `(-${inner})`;
    return;
  }
  const [left, op, right] = binary(text);
  if (op === "^") {
    const n = Number(right), r = Math.abs(n) - 2 * k;
    if (r < 0 || !/[a-z]/i.test(left)) return;
    const half = powered(left, k);
    const square = `((${half}-1)*(${half}+1)+1)`;
    const result = r ? `(${powered(left, r)}*${square})` : square;
    return n < 0 ? `(1/${result})` : result;
  }
  const a = splitPower(left, k);
  if (a) return `(${a}${op}${right})`;
  const b = splitPower(right, k);
  if (b) return `(${left}${op}${b})`;
}

// Separate multiplicities without finding the roots. At level m, layer
// contains each factor of multiplicity >= m once, rest the remaining copies.
// Keep one copy for odd m and two for even m, including at excluded roots.
function signResidual(poly, math) {
  if (![...poly.keys()].some(key => key.length >= 3)) return poly;
  const derivative = new Map();
  for (const [key, n] of poly) if (key) derivative.set(key.slice(1), BigInt(key.length) * n);
  let { numerator: layer, factor: rest } = reduceFraction(poly, derivative);
  if (rest.has("") && rest.size === 1) return poly;
  let result = new Map([["", 1n]]);
  for (let m = 1; !layer.has("") || layer.size > 1; m++) {
    const { numerator, denominator, factor } = reduceFraction(layer, rest);
    result = math.multiply(result, m % 2 ? numerator : math.power(numerator, 2));
    layer = factor;
    rest = denominator;
  }
  return result;
}

// Write an already checked integer in base 10^32. A product of legal
// literals can be too long to feed back to the parser as a single literal.
function blocks(digits) {
  if (digits.length <= 32) return digits;
  return `(${blocks(digits.slice(0, -32))}*10^32+${BigInt(digits.slice(-32))})`;
}

// Late source-only alternatives for dense expansions and large coefficients.
// Work on the two factors separately when the ordered product would overflow.
function compactSource(item, source, variable) {
  const large = source && [...source.poly.values()].some(n => n >= 10n ** 32n || n <= -(10n ** 32n));
  if (!large && source && source.degree < 3) return;
  try {
    const math = arithmetic();
    const numerator = source ? signResidual(source.poly, math)
      : math.multiply(signResidual(item.numerator, math), signResidual(item.denominator, math));
    if (numerator !== source?.poly) {
      const reduced = { ...item, numerator, polynomial: numerator };
      const compact = rewriteSource(reduced, reduced, variable);
      if (compact.degree !== source?.degree) return compact;
    }
  } catch {
    // Derivative or residual limits need not preclude decimal blocks.
  }
  if (large) return source;
}

function* compactRewrites(item, source, variable, chart, rank) {
  // Only the original claim reaches this fallback. Its multiplicities are
  // independent of the replay chart; extraction of a linear factor is not.
  const compact = rank.compact ??= compactSource(item, source, variable) ?? false;
  if (!compact) return;
  if (compact === source && !source.guards.size) {
    const primitive = primitiveResidual(source);
    if (primitive) yield [`${primitive}${item.relation}0`, "Remove a common positive integer factor from the residual.", true];
  }
  const written = writtenZero(item);
  const zero = written.length < compact.compactZero.length ? written : compact.compactZero;
  const preparation = compact === source ? "Write large coefficients in decimal blocks; keep guards."
    : "Reducing multiplicities by even amounts preserves the residual's sign, zeros and guards.";
  for (const pass of [0, 1, 2, 6, 3, 4, 5]) {
    const forms = pass === 6 ? partialFactors(compact) : rewrites(compact, pass, chart);
    for (const [ordinary, justification, extra] of forms) {
      const text = compact.guards.size ? ordinary.replace(compact.zero, zero) : ordinary;
      if (text.length <= 512) yield [text.replace(/\d{33,}/g, blocks), `${preparation} Next: ${justification}`, false, extra];
    }
  }
}

// A divisor already required to be nonzero can serve as an invertible
// factor, even on a saturated chart. Work with the original residual when
// clearing the denominator or expanding a power would exceed input limits.
function* guardedForms(item, source, variable) {
  const { relation, normalized, exclusions } = item;
  const [left, right] = normalized.split(` ${relation} `);
  const raw = right === "0" ? left : `(${left}-${right})`;
  const forms = [[raw, "0"]];
  if (source?.degree) {
    const written = writtenZero(item);
    const zero = written.length < source.compactZero.length ? written : source.compactZero;
    forms.push([`(${primitiveResidual(source) ?? source.rendered()})`, zero]);
  }
  const factors = new Set();
  for (const [i, poly] of item.guardPolynomials.entries()) {
    if (poly.size === 1 && poly.has("")) continue;
    const guard = exclusions[i].split(" != ")[0];
    // A nonzero positive power also guarantees its base is nonzero.
    const [base] = powerParts(guard);
    factors.add(base);
  }
  for (const base of [...factors].sort((a, b) => a.length - b.length).slice(0, 2)) {
    for (const [residual, zero] of forms) {
      for (const n of [2, 4]) {
        const factor = `(${base})^${n}`;
        yield [`${residual}/${factor}${relation}${zero}`, "Divide the residual by an even power of a nonzero original guard."];
        yield [`${residual}*${factor}${relation}${zero}`, "Multiply by an even power of an original guard, retaining its exclusion."];
      }
    }
  }
  for (const [residual, zero] of forms) {
    const positive = `(${variable}^2+1)`;
    yield [`${residual}*${positive}${relation}${zero}`, "Scale the original residual by a positive quadratic.", false, "quadratic"];
    yield [`${residual}/${positive}${relation}${zero}`, "Divide the original residual by a positive quadratic.", false, "quadratic"];
    yield [`${residual}/${positive}^2${relation}${zero}`, "Divide by the square of a positive quadratic.", false, "quadratic"];
  }
}

// A constant residual need not be total. On its guarded domain every
// even power of an excluded divisor is positive. For a zero residual use
// its exact truth value to choose the corresponding strict sign test.
function* constantForms(item, source) {
  const { c, relation, compactZero, variable } = source;
  const op = c ? relation : ["=", "<=", ">="].includes(relation) ? ">" : "<";
  const sign = c < 0n ? "-" : "";
  const written = writtenZero(item);
  const zero = written.length < compactZero.length ? written : compactZero;
  const bases = new Set();
  for (const [i, poly] of item.guardPolynomials.entries()) {
    if (poly.size === 1 && poly.has("")) continue;
    const [base] = powerParts(item.exclusions[i].split(" != ")[0]);
    bases.add(base.replaceAll(" ", ""));
  }
  const reason = c ? "Replace the constant by an expression of the same strict sign, keeping every guard."
    : "Express the zero comparison's truth value by a strict sign test on the guarded domain.";
  for (const base of bases) {
    for (const n of [2, 4, 6, 8]) yield [`${sign}(${base})^${n}${op}${zero}`, reason];
  }
  for (const n of [1, 2, 3, 4]) {
    yield [`${sign}${powered(`(${variable}^2+1)`, n)}${op}${zero}`, reason, false, "quadratic"];
  }
}

// The ordered numerator times denominator can itself exceed the arithmetic
// limit. These last choices need only the original compiled comparison.
function* lastRewrites(item, source, variable, chart, rank) {
  const { relation, normalized } = item;
  const reverse = relation.replace(/[<>]/, sign => sign === "<" ? ">" : "<");
  const [left, right] = normalized.split(` ${relation} `);
  if (source?.degree >= 2) {
    for (const [text, reason] of partialFactors(source)) {
      yield [source.guards.size ? text.replace(source.zero, source.compactZero) : text, reason];
    }
  }
  if (left === "0" || right === "0") {
    const side = left === "0" ? right : left;
    for (const offset of [0, 2, 4]) {
      const reduced = lowerPowers(side, offset);
      if (reduced === side) break;
      const value = rank.structural && side.length > 512 ? shortProduct(reduced) : reduced;
      yield [`${value}${left === "0" ? reverse : relation}0`, "Lower powers by even amounts, preserving signs, zeros and poles."];
    }
  }
  if (source && !source.degree) {
    if (rank.structural) yield* constantForms(item, source);
    if (!source.guards.size) return;
    // A constant residual can still be partial. Keep the divisors as written
    // when their expansions make even the compact guarded zero too large.
    const zero = writtenZero(item);
    if (zero.length >= source.compactZero.length) return;
    yield [`${source.rendered()}${relation}${zero}`, "Collect the constant residual, retaining the unexpanded guards.", true];
  }
  const residual = right === "0" ? left : left === "0" ? `(-${right})` : `(${left}-${right})`;
  if (left !== "0" && right !== "0") {
    yield [`${residual}${relation}0`, "Subtract the right side without clearing any denominators."];
  }
  // Power the unexpanded comparison, not an earlier correction. This keeps
  // even very large reciprocal and zero-power guards in their original form.
  if (item.guardPolynomials.length && source?.degree && source.degree <= 10) {
    for (const n of [3, 5]) yield [`${residual}^${n}${relation}0`, "An odd power preserves sign and zero on the original domain."];
  }
  function* regrouped() {
    if (!item.guardPolynomials.length || (source && !source.degree)) return;
    for (const k of [1, 2, 3]) {
      const a = regroup(left, k), b = a ? undefined : regroup(right, k);
      if (!a && !b) break;
      const lhs = a ?? left, rhs = b ?? right;
      yield [`${lhs}${relation}${rhs}`, "Regroup powers, preserving values and poles."];
      if (left !== "0" && right !== "0") {
        yield [`(${lhs}-${rhs})${relation}0`, "Regroup powers and subtract the right side."];
      }
    }
  }
  // Regrouping preserves net multiplicities. In a multi-fault search,
  // compile those fallbacks only if the genuinely new forms run out.
  if (!rank.structural) yield* regrouped();
  yield* compactRewrites(item, source, variable, chart, rank);
  if (!source || source.degree) yield* guardedForms(item, source, variable);
  if (rank.structural) {
    if (source?.degree) yield* shiftedSquares(source);
    for (let k = 1; k <= 8; k++) {
      const a = splitPower(left, k), b = a ? undefined : splitPower(right, k);
      if (!a && !b) break;
      yield [`${a ?? left}${relation}${b ?? right}`, "Factor a difference of squares inside a power, keeping its value and poles."];
    }
    yield* regrouped();
  }
  yield [`${right}${reverse}${left}`, "Exchange sides and reverse any inequality.", true];
  const negate = side => side === "0" ? "0" : `-${side}`;
  yield [`${negate(left)}${reverse}${negate(right)}`, "Negate both sides and reverse any inequality.", true];
}

// Only split at a binary + or - in the outer sum. In particular, signs on
// exponents, factors and divisors belong to the term, not to the sum.
function transpose(side, other) {
  let depth = 0;
  for (let i = side.length - 1; i > 0; i--) {
    if (side[i] === ")") depth++;
    if (side[i] === "(") depth--;
    if (depth || !"+-".includes(side[i])) continue;
    const rest = side.slice(0, i).trimEnd();
    if (!/[a-z0-9)]$/i.test(rest)) continue;
    const term = side.slice(i + 1).trimStart();
    const sign = side[i] === "+" ? "-" : other === "0" ? "" : "+";
    return [rest, (other === "0" ? "" : other) + sign + term];
  }
}

// A common positive integer can be too large to write, even though the
// primitive residual fits. Divide coefficients only, never variable factors.
function primitiveResidual(source) {
  if (!source?.degree) return;
  let divisor = 0n;
  for (const coefficient of source.poly.values()) {
    let n = coefficient < 0n ? -coefficient : coefficient;
    while (n) [divisor, n] = [n, divisor % n];
    if (divisor === 1n) return;
  }
  return render(new Map([...source.poly].map(([key, n]) => [key, n / divisor])));
}

// Use the accepted spelling, not the compiler's deep binary tree. Retain
// token boundaries and the submitted operator width even at the input cap.
function* writtenRewrites(text, item, original, source) {
  const primitive = primitiveResidual(source);
  if (primitive) {
    const written = writtenZero(original, item);
    const zero = written.length < source.compactZero.length ? written : source.compactZero;
    yield [`${primitive}${item.relation}${zero}`, "Remove a common positive integer factor from the guarded residual."];
  }
  const [left, op, right] = text.split(/(!=|<=|>=|[≤≥≠=<>])/).map(s => s.trim().replace(/\s+/g, " ")
    .replace(/(?<=[a-z0-9)])(?: *[+-] *0+)+$/i, ""));
  const reverse = op.replace(/[<>≤≥]/, s => ({ "<": ">", ">": "<", "≤": "≥", "≥": "≤" })[s]);
  // An assumption may have masked an original hole in a shorter prefix
  // line. Restore its guard, including any divisors inside the guard.
  const missing = original.exclusions.filter(g => !item.exclusions.includes(g));
  const extra = missing.length ? "+" + writtenZero({ exclusions: missing }) : "";
  for (const [a, b, relation] of [[left, right, op], [right, left, reverse]]) {
    let pair = [a, b];
    for (let i = 0; i < 3; i++) {
      pair = transpose(...pair);
      if (!pair) break;
      yield [`${pair[0]}${relation}${pair[1]}${extra}`, "Move summands across, keeping the original guards."];
    }
  }
  if (left !== "0" && right !== "0") {
    yield [`${left}-(${right})${op}0${extra}`, "Subtract the right side without clearing any denominators."];
  }
  yield [`${right}${reverse}${left}${extra}`, "Exchange sides and reverse any inequality."];
  const group = side => /^[+-]/.test(side) || transpose(side, "0") ? `(${side})` : side;
  const a = group(left), b = group(right);
  const times = (n, side) => side === "0" ? "0" : n + side;
  yield [`${times("-", a)}${reverse}${times("-", b)}${extra}`, "Negate both sides and reverse any inequality."];
  yield [`${times("2*", a)}${op}${times("2*", b)}${extra}`, "Double both sides, retaining guards."];
}

// Ranking only. Walk the compiler's fully parenthesized notation, not raw
// input. Preserve products and powers of sums; discard scalar factors and
// guard zeros. Keep signed identities until matching addends are removed.
function formKey({ normalized }) {
  const tokens = normalized.match(/\d+|!=|<=|>=|\S/g);
  let i = 0;
  function shape(terms) {
    if (!terms.length) return "0";
    if (terms.length === 1) return terms[0].form;
    if (terms.length === 2) {
      const a = terms[0].form, b = terms[1].form;
      return a === b ? a : a < b ? `${a}+${b}` : `${b}+${a}`;
    }
    return [...new Set(terms.map(t => t.form))].sort().join("+");
  }
  const monomial = form => form === "x" ? 1 : /^x\^\d+$/.test(form) ? Number(form.slice(2)) : 0;
  const negate = terms => terms.map(({ id, form }) => ({ id: id.startsWith("-") ? id.slice(1) : "-" + id, form }));
  function read() {
    const start = i, token = tokens[i++];
    if (token !== "(") return token === "0" ? [] : [{ id: token, form: /^\d/.test(token) ? "c" : "x" }];
    if (tokens[i] === "-") {
      i++;
      const terms = negate(read());
      i++;
      return terms;
    }
    const left = read(), op = tokens[i++];
    if (op === "^") {
      const sign = tokens[i] === "-" ? -1 : 1;
      if (sign < 0) i++;
      const n = sign * Number(tokens[i++]);
      i++;
      if (n === 1 || !left.length) return left;
      const base = shape(left);
      const form = !n || base === "c" ? "c" : monomial(base) ? `x^${monomial(base) * n}` : `(${base})^${n}`;
      return [{ id: tokens.slice(start, i).join(""), form }];
    }
    const rightStart = i;
    const right = read();
    i++;
    if (op === "+") return left.concat(right);
    if (op === "-") return left.concat(negate(right));
    if (!left.length || !right.length) return [];
    const a = shape(left), b = shape(right);
    if (b === "c" || (a === "c" && op === "*")) {
      const terms = b === "c" ? left : right;
      // Keep the scalar as written; never distribute nested constant sums.
      const scalar = (b === "c" ? tokens.slice(rightStart, i - 1) : tokens.slice(start + 1, rightStart - 1)).join("");
      return terms.map(({ id, form }) => ({ id: `(${id}${op}${scalar})`, form }));
    }
    const form = op === "/" ? `(${a})/(${b})` : monomial(a) && monomial(b) ? `x^${monomial(a) + monomial(b)}`
      : a === b ? `(${a})^2` : `(${[a, b].sort().join(")*(")})`;
    return [{ id: tokens.slice(start, i).join(""), form }];
  }
  const left = read();
  i++; // orientation and comparison sign do not confer novelty
  const right = read();
  const unmatched = !right.length ? left : left.filter(({ id }) => {
    const match = right.findIndex(t => t.id === id);
    if (match < 0) return true;
    right.splice(match, 1);
    return false;
  });
  const a = shape(unmatched), b = shape(right);
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

const rankUpper = 1n << 1024n, rankLower = -(1n << 1023n);

// Compare the projective *difference*, not the two written sides. Each
// summand has a rational coefficient and a sorted multiset of factors.
// Treat a sum inside a non-scalar product as an atom: distributing it would
// identify a genuine factorization with its expansion. Only ranking cancels
// identical factors; guards and definedness still belong to the exact audit.
function residualKey({ normalized, relation }) {
  // Match the 1024-character binary bound before reduction, including
  // the minus sign. Integer terms need neither a GCD nor a division.
  const scalar = [];
  const inverses = normalized.includes(" / ") || normalized.includes(" ^ -");
  let variable, sums;
  function term(n, d = 1n, factors = scalar) {
    if (!d || n >= rankUpper || n <= rankLower || d >= rankUpper || d <= rankLower) throw new RangeError();
    if (d === 1n || d === -1n) return { n: d === 1n ? n : -n, d: 1n, factors, key: undefined };
    if (n === d) return { n: 1n, d: 1n, factors, key: undefined };
    let a = n, b = d;
    while (b) [a, b] = [b, a % b];
    if ((d < 0n) !== (a < 0n)) a = -a;
    return { n: n / a, d: d / a, factors, key: undefined };
  }
  // Sorted [atom, exponent, ...] pairs are immutable. Most terms need
  // only the empty array or a single pair, with no map, sort or iterator.
  function id(t) {
    if (t.key !== undefined) return t.key;
    const f = t.factors;
    if (!f.length) return "";
    let key = `${f[0]}^${f[1]}`;
    for (let i = 2; i < f.length; i += 2) key += `*${f[i]}^${f[i + 1]}`;
    return t.key = key;
  }
  // Each operand already has unique sorted factors. Negating and scaling
  // preserve that order, so don't rebuild and sort a map at every addend.
  function collect(left, right) {
    if (!left.length) return right;
    if (!right.length) return left;
    const sum = [];
    let i = 0, j = 0;
    while (i < left.length && j < right.length) {
      const a = left[i], b = right[j], x = id(a), y = id(b);
      if (x < y) sum.push(left[i++]);
      else if (x > y) sum.push(right[j++]);
      else {
        const value = term(a.n * b.d + b.n * a.d, a.d * b.d, b.factors);
        if (value.n) sum.push(value);
        i++;
        j++;
      }
    }
    while (i < left.length) sum.push(left[i++]);
    while (j < right.length) sum.push(right[j++]);
    return sum;
  }
  function primitive(sum) {
    const first = sum[0];
    let text = "";
    for (const t of sum) {
      const { n, d } = term(t.n * first.d, t.d * first.n);
      if (text) text += "+";
      text += `${n}/${d}:${id(t)}`;
    }
    return text;
  }
  function factor(sum) {
    if (sum.length === 1) return sum[0];
    const key = `(${primitive(sum)})`;
    if (inverses) (sums ??= new Map()).set(key, sum);
    return term(sum[0].n, sum[0].d, [key, 1n]);
  }
  function merge(a, b, divide) {
    if (!b.length) return a;
    const factors = [];
    let i = 0;
    for (let j = 0; j < b.length; j += 2) {
      const key = b[j];
      while (i < a.length && a[i] < key) {
        factors.push(a[i], a[i + 1]);
        i += 2;
      }
      let net = divide ? -b[j + 1] : b[j + 1];
      if (a[i] === key) {
        net += a[i + 1];
        i += 2;
      }
      if (net) factors.push(key, net);
    }
    for (; i < a.length; i += 2) factors.push(a[i], a[i + 1]);
    return factors;
  }
  function product(a, b, divide) {
    const factors = merge(a.factors, b.factors, divide);
    return divide ? term(a.n * b.d, a.d * b.n, factors) : term(a.n * b.n, a.d * b.d, factors);
  }
  // Cancellation or a double inverse can leave just one copy of a sum.
  // Restore its addends at their actual scale, without expanding products.
  function unpack(t) {
    if (sums && t.factors.length === 2 && t.factors[1] === 1n) {
      const sum = sums.get(t.factors[0]);
      if (sum) {
        const first = sum[0];
        if (first.n === t.n && first.d === t.d) return sum;
        const scale = term(t.n * first.d, t.d * first.n);
        return sum.map(a => product(a, scale, false));
      }
    }
    return [t];
  }
  const negate = sum => sum.map(t => ({ n: -t.n, d: t.d, factors: t.factors, key: t.key }));
  // Walk the compiler's grouped notation once, not a fresh scan of each
  // left subtree. As before, never rank the base of a zeroth-power guard.
  let skip;
  for (let end = normalized.lastIndexOf(" ^ 0)"); end > 0;) {
    let start = end, depth = 1;
    while (depth && start) {
      const c = normalized[--start];
      if (c === ")") depth++;
      else if (c === "(") depth--;
    }
    (skip ??= new Map()).set(start, end + 5);
    end = normalized.lastIndexOf(" ^ 0)", start - 1);
  }
  let pos = 0;
  function read() {
    const start = pos, token = normalized[pos++];
    if (token === "0") return [];
    if (token !== "(") {
      if (token < "0" || token > "9") return [variable ??= term(1n, 1n, ["x", 1n])];
      while (normalized[pos] >= "0" && normalized[pos] <= "9") pos++;
      return [term(BigInt(normalized.slice(start, pos)))];
    }
    const end = skip?.get(start);
    if (end) {
      pos = end;
      return [term(1n)];
    }
    if (normalized[pos] === "-") {
      pos++;
      const value = negate(read());
      pos++;
      return value;
    }
    const left = read(), op = normalized[pos + 1];
    pos += 3;
    if (op === "^") {
      const end = normalized.indexOf(")", pos);
      const rhs = normalized.slice(pos, end);
      pos = end + 1;
      if (!left.length || rhs === "1") return left;
      const base = factor(left), n = BigInt(rhs);
      const m = n < 0n ? -n : n;
      const factors = base.factors.slice();
      for (let i = 1; i < factors.length; i += 2) factors[i] *= n;
      const power = term(base.n ** m, base.d ** m, factors);
      return n < 0n ? unpack(term(power.d, power.n, factors)) : [power];
    }
    const right = read();
    pos++;
    if (op === "+" || op === "-") return collect(left, op === "+" ? right : negate(right));
    if (!left.length || !right.length) return [];
    if (right.length === 1 && !right[0].factors.length) return left.map(t => product(t, right[0], op === "/"));
    if (op === "*" && left.length === 1 && !left[0].factors.length) return right.map(t => product(t, left[0], false));
    return unpack(product(factor(left), factor(right), op === "/"));
  }
  try {
    const left = read();
    pos += relation.length + 2;
    return primitive(collect(left, negate(read())));
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return ""; // Do not claim novelty for an oversized scalar.
  }
}

// Share proposal and ranking work across searches, never with a recheck.
function ranking(steps, supported, structural) {
  const forms = new Map(), proposals = new Map();
  const describe = structural ? residualKey : formKey;
  let rejected;
  function synthetic(text) {
    let item = proposals.get(text);
    if (item) return item;
    // Charge the same 64 successful texts as createCompiler, even when an
    // exact submitted spelling lets us avoid compiling a duplicate proposal.
    if (proposals.size >= 64 || rejected?.has(text)) return;
    const index = steps.indexOf(text);
    try {
      item = index >= 0 && index < supported.length ? supported[index] : compile(text, true);
    } catch {
      // The same oversized expansion can recur across sources and passes.
      (rejected ??= new Set()).add(text);
      return;
    }
    proposals.set(text, item);
    return item;
  }
  function key(item) {
    let form = forms.get(item.normalized);
    if (form === undefined) {
      form = describe(item);
      forms.set(item.normalized, form);
    }
    return form;
  }
  return { synthetic, key, structural, sources: [], steps };
}

// Reserve slots for the unchanged lines (even bad ones) and assumptions.
// This ranks a single replay or a joint batch, never certifies either.
function replayCapacity(items, destinations, constraints, chart) {
  const polynomials = item => [item.numerator, item.denominator, ...item.guardPolynomials];
  const room = 64 - 3 * destinations.length;
  let count = 2 * (items.length - destinations.length + constraints.length);
  for (const item of items) count += item.guardPolynomials.length;
  for (const item of constraints) count += item.guardPolynomials.length;
  // Counting even the removed guards is a cheap upper bound. Only materialize
  // the fixed union near the slot limit or for a chart without a root cell.
  const fixed = count > room || !chart[1]
    ? items.filter((_, i) => !destinations.includes(i + 1)).concat(constraints).flatMap(polynomials) : null;
  // Keep the old union as an upper bound. Charge the common positive
  // quadratic only once, even if both proposed lines use it.
  const degree = chart[1] ? chart[1].cell.polynomial.length - 1 : fixed.reduce((sum, poly) =>
    sum + Math.max(0, ...[...poly.keys()].map(key => key.length)), 0);
  let cost;
  function quadraticCost() {
    // Horner remainder modulo x^2+1, with coefficients in descending order.
    const quadratic = chart[1]?.cell.polynomial.reduce(([a, b], n) => [b, BigInt(n) - a], [0n, 0n]);
    return quadratic?.every(n => !n) ? 0 : 2;
  }
  // Original/source guards are already present. Only the numerator,
  // denominator and optional positive divisor can require new slots.
  const keys = fixed?.length > room ? new Set(fixed.map(render)) : null;
  function additions(edit) {
    return edit.keys ??= [...new Set(polynomials(edit.item).map(render).filter(key => !keys.has(key)))];
  }
  return (one, two) => {
    const a = one.extra, b = two?.extra ?? 0;
    let extra = (a === "quadratic" ? 0 : a) + (b === "quadratic" ? 0 : b);
    if (a === "quadratic" || b === "quadratic") extra += (cost ??= quadraticCost());
    if (extra && degree + extra > 24) return false;
    if (!keys || keys.size <= room) return true;
    const first = additions(one);
    let slots = keys.size + first.length;
    if (two) {
      for (const key of additions(two)) if (!first.includes(key)) slots++;
    }
    return slots <= 64;
  };
}

// Counts refer to the original common partition, not adjacent transitions
// or the (possibly smaller) replay partition. A solution at a hole changes
// both membership and definedness.
function faultCells({ chart, transitions }, prefix) {
  const faults = [];
  for (let i = prefix; i <= transitions.length; i++) {
    let lost = 0, gained = 0, changed = 0;
    for (const { eligible, truth } of chart) {
      if (!eligible || truth[0] === truth[i]) continue;
      if (truth[0] === true) lost++;
      if (truth[i] === true) gained++;
      if (truth[0] === null || truth[i] === null) changed++;
    }
    if (lost || gained || changed) faults.push([i + 1, lost, gained, changed]);
  }
  return faults;
}

function* candidates(items, starts, variable, chart, rank, fits, sound, prefixLength = items.length) {
  const { synthetic, sources, steps, key } = rank;
  const first = prefixLength < items.length;
  const single = first && items.length - sound.length === 1;
  const end = first ? prefixLength : Math.max(...starts);
  // The batch starts at the claim. Only its first occurrence of each
  // normalized source can add proposals, but keep every original spelling
  // in writtenRewrites below, in submitted order.
  let origins;
  if (!first && starts.length > 1) {
    origins = new Map();
    for (const start of starts) {
      const name = items[start - 1].normalized;
      if (!origins.has(name)) origins.set(name, start);
    }
    starts = [...origins.values()];
  }
  const seen = new Set(), used = new Set();
  for (let i = 0; i < prefixLength; i++) seen.add(items[i].normalized);
  // Don't rank retained lines until a fitting proposal needs that check.
  let indexed = false;
  function alreadyUsed(form) {
    if (!indexed) {
      for (const item of sound) used.add(key(item));
      indexed = true;
    }
    return used.has(form);
  }
  const deferred = [], copies = [], oversized = [];
  let collectedConstant = false;
  for (let pass = 0; pass <= 5; pass++) {
    for (const start of starts) {
      if (sources[start] === null) continue;
      try {
        const source = sources[start] ??= rewriteSource(items[start - 1], items[0], variable);
        for (const [ordinary, reason, extra = 0] of rewrites(source, pass, chart)) {
          for (let variant = 0; variant < (source.guards.size ? 3 : 1); variant++) {
            const zero = variant ? source.guardVariant(variant) : source.zero;
            if (!zero) break;
            const text = variant ? ordinary.replace(source.zero, zero) : ordinary;
            if (text.length > 512) continue;
            const item = synthetic(text);
            if (!item) continue;
            if (start === 1 && !source.degree) collectedConstant = true;
            if (seen.has(item.normalized)) break;
            seen.add(item.normalized);
            const candidate = { start, text, reason, item, extra };
            if (!fits(candidate)) {
              candidate.oversized = true;
              oversized.push(candidate);
              continue;
            }
            const form = key(item);
            // Keep direct isolation for a single ordinary error unless
            // that form is already supplied by an untouched suffix.
            const isolate = single && !pass && source.degree === 1 && source.c && !source.guards.size &&
              !items.some((other, i) => i > prefixLength && key(other) === form);
            if (!isolate && alreadyUsed(form)) {
              if (pass < 3 || rank.structural) {
                const copy = first && sound.some(other => other.normalized === item.normalized);
                (copy ? copies : deferred).push(candidate);
              }
              break;
            }
            used.add(form);
            yield candidate;
            break;
          }
        }
      } catch {
        // Polynomial limits can prevent generating a closed form for this source.
        sources[start] ??= null;
      }
    }
  }
  if (!rank.structural) {
    yield* deferred;
    yield* copies;
  }
  // Preserve the earlier restart choices, but if all fail and there are
  // checks left, still try the original spelling.
  if (first && oversized.length && !rank.structural) yield* oversized.splice(0);
  // The old chart is an upper bound. Keep the established oversized choice
  // if removing the last fault might free space for its positive quadratic.
  // A power of x contributes no new root when the claim already has zero.
  const lastFault = !first && oversized.length && sound.length + 1 === items.length;
  if (lastFault && (!chart[1] || oversized[0].extra !== "quadratic")) {
    if (!rank.structural) return yield* oversized;
  } else if (lastFault) {
    const removed = items.find(item => !sound.includes(item));
    const sharedZero = items[0].numerator.size && !items[0].numerator.has("");
    let retained = chart[1].cell.polynomial.length - 1;
    for (const poly of [removed.numerator, removed.denominator, ...removed.guardPolynomials]) {
      const degrees = [...poly.keys()].map(key => key.length);
      if (degrees.length) retained -= Math.max(...degrees) - (sharedZero ? Math.min(...degrees) : 0);
    }
    if (retained + 2 <= 24) return yield* oversized;
  }
  // Neither late fallback accepts copies of a retained suffix.
  if (first) for (const item of sound) seen.add(item.normalized);
  for (const [raw, reason, allowSameForm, extra = 0] of lastRewrites(items[0], sources[1], variable, chart, rank)) {
    const text = raw.replaceAll(" ", "");
    if (text.length > 512) continue;
    const item = synthetic(text);
    if (!item) continue;
    if (seen.has(item.normalized)) continue;
    seen.add(item.normalized);
    const candidate = { start: 1, text, reason, item, extra };
    if (!fits(candidate)) continue;
    const form = key(item);
    if (alreadyUsed(form)) {
      if (rank.structural) {
        deferred.push(candidate);
        continue;
      }
      if (!allowSameForm) continue;
    }
    used.add(form);
    yield candidate;
  }
  // Leave exhausted simple constant comparisons alone. For larger inputs,
  // prefer new shapes before a reversal or scale of an existing shape.
  if (!collectedConstant || (first && sources[1].guards.size)) {
    const alternatives = [];
    for (let start = 1; start <= end; start++) {
      const item = items[start - 1];
      const source = sources[origins?.get(item.normalized) ?? start];
      for (const [text, reason] of writtenRewrites(steps[start - 1], item, items[0], source)) {
        if (text.length > 512) continue;
        const item = synthetic(text);
        if (!item) continue;
        if (seen.has(item.normalized)) continue;
        seen.add(item.normalized);
        const candidate = { start, text, reason, item, extra: 0 };
        if (!fits(candidate)) continue;
        const form = key(item);
        if (alreadyUsed(form)) alternatives.push(candidate);
        else {
          used.add(form);
          yield candidate;
        }
      }
    }
    if (rank.structural) deferred.push(...alternatives);
    else yield* alternatives;
  }
  if (rank.structural) {
    yield* deferred;
    yield* copies;
  }
  yield* oversized;
}

function incomplete(restartAt, attempts, reason) {
  return { status: "incomplete", restartAt, steps: [], attempts, rechecked: false, reason };
}

function recover(input, audit, length, supported, constraints, rank, faults, memo) {
  const { steps, variable, assumptions } = input;
  let attempts = 0, restartAt = length;
  const fits = replayCapacity(supported, [length + 1], constraints, audit.chart);
  // A sound suffix constrains novelty, but only the prefix supplies algebra.
  const sound = supported.filter((_, i) => !faults.some(([step]) => step === i + 1));
  const forms = candidates(supported, length === 1 ? [1] : [length, 1], variable, audit.chart, rank, fits, sound, length);
  for (const { start, text, reason } of forms) {
    // An earlier source can still supply a direct replacement. Try it after
    // the full sound prefix first, reserving a check for the shorter restart.
    for (const at of start < length && attempts < 2 ? [length, start] : [start]) {
      restartAt = at;
      const corrected = [...steps.slice(0, at), text];
      attempts++;
      // New compiler and new partition, over the entire chain, not just the last link.
      const check = realAudit({ steps: corrected, variable, assumptions, direction: "equivalent" }, undefined, { checkPrefix: false, memo });
      if (check.status === equivalent) {
        return { status: "rechecked", restartAt, steps: corrected, attempts, rechecked: true, reason,
          checkedTransitions: check.transitions.length, cellCount: check.cellCount, eligibleCellCount: check.eligibleCellCount };
      }
      if (attempts === 3) return incomplete(restartAt, attempts, "Exact recheck budget exhausted.");
    }
  }
  return incomplete(restartAt, attempts, "No distinct rewrite passed a complete exact recheck within limits.");
}

function replayChain(input, { firstFailure, recovery, unverifiedSuffix }, memo) {
  const { steps } = input;
  if (recovery.restartAt !== firstFailure.from) {
    const reason = `Recovery restarted at step ${recovery.restartAt}, earlier than the failed transition; no single-step replacement was checked there.`;
    return { replay: { status: "incomplete", rechecked: false, steps: [], checkedTransitions: 0, reason,
      unverifiedSuffix: { from: firstFailure.to + 1, to: steps.length, reason } } };
  }
  const replacedStep = firstFailure.to;
  const corrected = [...steps];
  corrected[replacedStep - 1] = recovery.steps.at(-1);
  // Keep even an unsupported suffix verbatim, but never compile past the
  // original boundary. One fresh partition, with no further rewrite search.
  const end = unverifiedSuffix ? unverifiedSuffix.from - 1 : corrected.length;
  const check = realAudit({ ...input, steps: corrected.slice(0, end) }, undefined, { checkPrefix: false, memo });
  const replay = { replacedStep, steps: corrected, checkedTransitions: check.transitions.length, rechecked: false };
  if (check.status === "unsupported") {
    return { replay: { ...replay, status: "unsupported", reason: check.reason,
      unverifiedSuffix: { from: replacedStep + 1, to: steps.length, reason: check.reason } } };
  }
  const failure = check.transitions.find(t => t.status !== equivalent);
  replay.cellCount = check.cellCount;
  replay.eligibleCellCount = check.eligibleCellCount;
  replay.verifiedPrefixLength = failure?.from ?? end;
  if (unverifiedSuffix) replay.unverifiedSuffix = unverifiedSuffix;
  if (failure) return { replay: { ...replay, status: failure.status, firstFailure: { ...failure, reason: failure.status } },
    chart: check.chart };
  if (unverifiedSuffix) {
    const { from: to, reason } = unverifiedSuffix;
    return { replay: { ...replay, status: "unsupported", reason, firstFailure: { from: to - 1, to, reason } } };
  }
  return { replay: { ...replay, status: equivalent, rechecked: true } };
}

// A high-ranked candidate may need the last two slots by itself. Prefer
// a fitting pair, then a single candidate alongside the checked reuse.
function selectBatch(forms, fits, count) {
  const pool = [];
  for (const candidate of forms) {
    if (count === 1) return [candidate];
    // Oversized fallbacks come last and cannot improve an earlier fit.
    if (candidate.oversized) return [pool[0] ?? candidate];
    const partner = pool.find(other => fits(other, candidate));
    if (partner) return [partner, candidate];
    pool.push(candidate);
  }
  return pool.slice(0, 1);
}

function iterateChain(input, replay, chart, supported, rank, constraints, memo) {
  const { replacedStep, unverifiedSuffix } = replay;
  const end = unverifiedSuffix ? unverifiedSuffix.from - 1 : input.steps.length;
  const replacement = replay.steps[replacedStep - 1];
  const changes = [{ step: replacedStep, replacement }];
  const result = { status: "incomplete", rechecked: false, changes, checkedTransitions: replay.checkedTransitions };
  if (unverifiedSuffix) result.unverifiedSuffix = unverifiedSuffix;
  const stop = (failure, reason, status = "incomplete") => ({
    ...result, status, reason, firstFailure: { from: failure.from, to: failure.to, reason: failure.status },
  });

  // Adjacent errors may agree with each other, or lead back to a sound line.
  // Compare each supported destination to the original, including nulls.
  const items = [...supported];
  items[replacedStep - 1] = rank.synthetic(replacement);
  const destinations = [];
  const sound = items.filter((_, i) => {
    if (i < replacedStep || chart.every(row => !row.eligible || row.truth[i] === row.truth[0])) return true;
    if (destinations.length < 2) destinations.push(i + 1);
    return false;
  });
  if (destinations[0] !== replay.firstFailure.to) return stop(replay.firstFailure, "No further advancing replacement.");

  const current = replay.steps.slice(0, end);
  // Only the originally sound prefix supplies algebra, never the first
  // proposal or even a sound line beyond the original failure.
  const starts = [1];
  for (let step = replacedStep - 1; step > 1; step--) starts.push(step);
  const fits = replayCapacity(items, destinations, constraints, chart);
  const forms = candidates(items, starts, input.variable, chart, rank, fits, sound);
  const selected = selectBatch(forms, fits, destinations.length);
  const proposed = destinations.map((step, i) => ({ step, replacement: selected[i]?.text ?? replacement }));
  const reuse = destinations.map(step => ({ step, replacement }));
  const batches = [proposed];
  if (proposed.some(c => c.replacement !== replacement)) batches.push(reuse);
  // If even joint reuse exceeds a limit, preserve any proven partial advance.
  if (reuse.length === 2) batches.push(reuse.slice(0, 1));
  let reason = "No further advancing replacement.", status = "incomplete";
  for (const batch of batches) {
    const steps = [...current];
    for (const edit of batch) steps[edit.step - 1] = edit.replacement;
    const check = realAudit({ ...input, steps }, undefined, { checkPrefix: false, memo });
    const next = check.transitions.find(t => t.status !== equivalent);
    if (check.status === "unsupported" || !(check.eligibleCellCount > 0) ||
        check.transitions.length !== end - 1 || (next ? next.to <= batch.at(-1).step : check.status !== equivalent)) {
      status = check.status === "unsupported" ? "unsupported" : "incomplete";
      reason = check.reason ?? "Replacement did not advance the exact prefix.";
      continue;
    }
    changes.push(...batch);
    if (batch.some(c => c.replacement === replacement)) result.reusedFromStep = replacedStep;
    if (next) {
      return changes.length === 3 ? stop(next, "Three-change limit reached.") : stop(next, reason, status);
    }
    if (unverifiedSuffix) {
      const { from: to, reason } = unverifiedSuffix;
      return { ...result, status: "unsupported", reason, firstFailure: { from: to - 1, to, reason } };
    }
    return { ...result, status: equivalent, rechecked: true, cellCount: check.cellCount, eligibleCellCount: check.eligibleCellCount };
  }
  return stop(replay.firstFailure, reason, status);
}

function shortWitness({ witness }) {
  const { sample, lower, upper, point, polynomial } = witness.cell;
  const short = pair => pair[0].length <= 32 && pair[1].length <= 32;
  return sample ? short(sample) : short(lower) && short(upper) && (!point || short(point)) &&
    polynomial.length <= 25 && polynomial.every(n => n.length <= 32);
}

// Avoid serializing a small complete correction just to measure it. At most
// 9 transitions and 2 failures (320 bytes each outside the cell), 2 cells
// (31 decimal strings of <=32 chars + punctuation, <=1280 each), 2048 bytes
// for fixed fields/rewrite reason, <160 for nine fault tuples. At <=341 step
// code units even three-byte UTF-8 text cannot trigger the submitted-edit threshold.
function smallCorrection({ recovery, replay, iteration, firstFailure, unverifiedSuffix }) {
  if (unverifiedSuffix || !recovery.rechecked || !(replay?.rechecked || iteration?.rechecked)) return false;
  let length = 0;
  for (const step of recovery.steps) length += step.length;
  for (const step of replay.steps) length += step.length;
  if (iteration) for (const change of iteration.changes) length += change.replacement.length;
  return length <= 341 && shortWitness(firstFailure) && (!replay.firstFailure || shortWitness(replay.firstFailure));
}

// Only called after every audit. Both stages contain exactly one new line;
// all other strings are untouched submitted text, even past a parse boundary.
function submittedEdit(stage, overflow = false) {
  if (!stage?.steps?.length) return;
  const index = stage.replacedStep === undefined ? stage.restartAt : stage.replacedStep - 1;
  let bytes = 0;
  for (const [i, text] of stage.steps.entries()) if (i !== index) bytes += Buffer.byteLength(text);
  if (bytes < 1024 && !overflow) return;
  const replacement = stage.steps[index];
  const edit = { format: "submitted_edit", replacement };
  if (overflow && Buffer.byteLength(JSON.stringify(edit)) >= Buffer.byteLength(JSON.stringify({ steps: stage.steps }))) return;
  delete stage.steps;
  Object.assign(stage, edit);
}

function compact(result) {
  if (smallCorrection(result)) return result;
  const fits = () => Buffer.byteLength(JSON.stringify(result)) < 13000;
  submittedEdit(result.recovery);
  submittedEdit(result.replay);
  if (fits()) return result;
  for (const stage of [result.replay, result.recovery]) {
    submittedEdit(stage, true);
    if (fits()) return result;
  }
  const witness = result.firstFailure.witness;
  if (witness?.cell.polynomial) {
    // The ordinal is exact even if the joint isolation polynomial is huge.
    const { point, lower, upper } = witness.cell;
    witness.cell = point ? { kind: "root", point } : { kind: "root", lower, upper,
      rootIndex: (witness.cellIndex + 1) / 2,
      order: `One-based distinct real roots of numerators, denominators and guards for steps 1..${result.transitions.length + 1} and assumptions, omitting zero polynomials.` };
    if (fits()) return result;
  }
  if (result.iteration) {
    delete result.iteration;
    if (fits()) return result;
  }
  if (result.replay?.steps?.length || result.replay?.format) {
    result.replay = { status: "incomplete", rechecked: false, steps: [], reason: "Corrected replay omitted due to the report limit." };
    if (fits()) return result;
  }
  const { restartAt, attempts } = result.recovery;
  result.recovery = incomplete(restartAt, attempts, "Corrected chain exceeds the report limit.");
  return result;
}

function auditPrefix(input, compiler, memo) {
  const { steps } = input;
  let audit = realAudit(input, compiler, { checkPrefix: false, memo });
  if (audit.status !== "unsupported") return { audit };
  // A parse failure rules out every prefix containing that step. Joint
  // partition limits have no such location. Try at most eight shorter charts,
  // retaining a single common partition for all counts and witnesses.
  const limit = audit.firstFailure?.step ?? steps.length;
  for (let length = limit - 1; length >= 2; length--) {
    const prefix = realAudit({ ...input, steps: steps.slice(0, length) }, compiler, { checkPrefix: false, memo });
    if (prefix.status !== "unsupported") {
      return { audit: prefix, unverifiedSuffix: { from: length + 1, to: steps.length, reason: audit.reason } };
    }
    audit = prefix;
  }
  return { audit, unverifiedSuffix: { from: 2, to: steps.length, reason: audit.reason } };
}

export function recoverChain(args, compiler = createCompiler(), boundary) {
  const { problem, problemId, steps } = request(args);
  const unsupported = reason => ({ status: "unsupported", verifiedPrefixLength: 0, transitions: [],
    scope: "No exact chain check established.", reason });
  let prepared;
  try {
    prepared = prepareProblem(problem, problemId, text => {
      try {
        return compiler(text, true);
      } catch (error) {
        throw new Unsupported(error.message);
      }
    });
  } catch (error) {
    if (error instanceof Unsupported || error.message === "Problem uses an undeclared variable.") {
      return unsupported(error.message);
    }
    throw error;
  }
  const { variables, assumptions, domain, quantifier } = prepared.problem;
  if (variables.length !== 1 || domain !== "real" || quantifier !== "solve") {
    return unsupported("Chain recovery requires one real variable and quantifier solve.");
  }
  if (compiler(steps[0], true).normalized !== prepared.normalized.claim) {
    throw new Error("The first step must match the original normalized claim.");
  }
  const input = { steps, assumptions, variable: variables[0], direction: "equivalent" };
  const memo = createChartMemo();
  // resolve may have identified an ambiguous call that algebra would
  // silently parse as a product. Keep it out of both exact checks.
  const prefix = auditPrefix(boundary ? { ...input, steps: steps.slice(0, boundary.from - 1) } : input, compiler, memo);
  const { audit } = prefix;
  const unverifiedSuffix = prefix.unverifiedSuffix ? { ...prefix.unverifiedSuffix, to: steps.length } : boundary;
  if (audit.status === "unsupported") return { ...unsupported(audit.reason), problemId: prepared.problemId, unverifiedSuffix,
    ...(audit.firstFailure && { firstFailure: audit.firstFailure }) };
  // realAudit prioritizes refutations globally; a domain change can precede one.
  const failure = audit.transitions.find(t => t.status !== equivalent);
  const transitions = audit.transitions.map(({ witness, ...counts }) => counts);
  const result = { problemId: prepared.problemId, scope, status: failure?.status ?? equivalent,
    verifiedPrefixLength: failure?.from ?? transitions.length + 1, transitions,
    cellCount: audit.cellCount, eligibleCellCount: audit.eligibleCellCount };
  if (unverifiedSuffix) {
    result.unverifiedSuffix = unverifiedSuffix;
    result.scope += ` Counts and witnesses cover only steps 1..${transitions.length + 1}; later steps are unchecked.`;
    if (!failure) {
      const { from: to, reason } = unverifiedSuffix;
      return { ...result, status: "unsupported", reason, firstFailure: { from: to - 1, to, reason } };
    }
  }
  if (!failure) return result;
  result.firstFailure = { ...failure, reason: failure.status };
  const faults = faultCells(audit, failure.from);
  if (faults.length) result.faultCells = faults;
  // Speculation has its own 64-expression allowance. Only ranking shares
  // submitted expressions; each recheck builds a fresh compiler and chart.
  const supported = repairable(failure.status)
    ? [prepared.claim, ...steps.slice(1, transitions.length + 1).map(text => compiler(text, true))]
    : null;
  const rank = supported && ranking(steps, supported, faults.length > 1);
  result.recovery = supported
    ? recover(input, audit, failure.from, supported, prepared.assumptions, rank, faults, memo)
    : incomplete(failure.from, 0, "No common defined eligible domain to recheck.");
  if (result.recovery.rechecked && failure.to < steps.length) {
    const { replay, chart } = replayChain(input, result, memo);
    result.replay = replay;
    if (repairable(replay.status)) result.iteration = iterateChain(input, replay, chart, supported, rank, prepared.assumptions, memo);
  }
  return compact(result);
}
