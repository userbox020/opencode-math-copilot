import { compile } from "./algebra.js";
import { arithmetic, term } from "./polynomial.js";

const comparison = /!=|<=|>=|[≤≥≠=<>]/;
const reverse = { "=": "=", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };
const named = /^(sqrt|log|ln|exp)\s*\(/;
const literalOffset = /^(?:(\d{1,32})(?:\s*\/\s*(\d{1,32}))?|\(\s*(\d{1,32})\s*\/\s*(\d{1,32})\s*\))$/;
const power = /^(?:(\d{1,32})|\(\s*(\d{1,32})(?:\s*\/\s*(\d{1,32}))?\s*\))\s*\^\s*\(([\s\S]*)\)$/;

export class Unsupported extends Error {}

function rational(text) {
  // Do not let implicit multiplication reinterpret an identifier or a call.
  if (/[A-Za-z]\s*[A-Za-z(]/.test(text)) throw new Error("Use single letters and explicit products.");
  return compile(text, true);
}

function closingParen(text, open) {
  let depth = 1;
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")" && --depth === 0) return i;
  }
  throw new Error("Unclosed parenthesis.");
}

function rootOffset(sign, text) {
  const match = literalOffset.exec(text);
  if (match) {
    const p = BigInt(match[1] ?? match[3]), denominator = match[2] ?? match[4];
    const q = BigInt(denominator ?? 1);
    if (!q) throw new Error("A square root offset requires a positive denominator.");
    // Keep the literal fraction, even for p = 0, q = 1 or a common factor.
    const literal = denominator === undefined ? String(p) : `(${p}/${q})`;
    return { sign, signedP: sign === "+" ? p : -p, q, literal };
  }
  const grouped = text.startsWith("(") && closingParen(text, 0) === text.length - 1;
  if (!grouped && !/^(?:\d{1,32}\s*\*\s*)?[A-Za-z]$/.test(text)) {
    throw new Error("Expected a literal, variable, integer times a variable or grouped rational offset.");
  }
  const value = rational(text);
  if (value.relation || value.variables.length !== 1) throw new Error("Expected a one-variable rational offset.");
  return { sign, value, source: grouped ? text : `(${text})` };
}

function side(text, base) {
  const call = named.exec(text);
  const end = call && closingParen(text, call[0].length - 1);
  const source = base ? base[4] : call ? text.slice(call[0].length, end) : text;
  const value = rational(source);
  if (value.relation) throw new Error("Nested comparisons are unsupported.");
  const arg = value.normalized;
  if (base) {
    const p = BigInt(base[1] ?? base[2]), q = BigInt(base[3] ?? 1);
    if (!p || !q || p === q) throw new Error("Use a positive rational base other than one.");
    const label = q === 1n ? String(p) : `(${p}/${q})`;
    return { kind: "power", source, value, p, q, label, normalized: `${label}^(${arg})` };
  }
  const name = call?.[1];
  const kind = name === "ln" ? "log" : name ?? "plain";
  const guard = kind === "sqrt" ? `${arg} >= 0` : kind === "log" ? `${arg} > 0` : null;
  if (call && end !== text.length - 1) {
    const tail = text.slice(end + 1).trim(), sign = tail[0];
    if (kind !== "sqrt" || !["+", "-"].includes(sign)) throw new Error("Expected a whole-side function.");
    const offset = rootOffset(sign, tail.slice(1).trim());
    return {
      kind, source, value, guard, offset,
      normalized: `sqrt(${arg}) ${sign} ${offset.value?.normalized ?? offset.literal}`,
    };
  }
  return { kind, source, value, guard, normalized: name ? `${name}(${arg})` : arg };
}

function claim(text, match) {
  const a = text.slice(0, match.index).trim(), b = text.slice(match.index + match[0].length).trim();
  const u = power.exec(a), v = power.exec(b);
  const left = side(a, v && u), right = side(b, u && v);
  if ((left.offset && !["plain", "sqrt"].includes(right.kind)) || (right.offset && !["plain", "sqrt"].includes(left.kind))) {
    throw new Error("A shifted square root requires a rational expression or another square root.");
  }
  const relation = ({ "≤": "<=", "≥": ">=", "≠": "!=" })[match[0]] ?? match[0];
  const sides = [left, right];
  const values = sides.flatMap(s => s.offset?.value ? [s.value, s.offset.value] : [s.value]);
  const guards = sides.flatMap(s => s.guard ? [s.guard] : []);
  return {
    left, right, relation, normalized: `${left.normalized} ${relation} ${right.normalized}`,
    variables: [...new Set(values.flatMap(v => v.variables))],
    exclusions: [...values.flatMap(v => v.exclusions), ...guards],
  };
}

// prepareProblem calls the compiler once for the claim, then for each assumption.
export function elementaryCompiler() {
  let first = true;
  return text => {
    if (!text.trim() || text.length > 512) throw new Error("Expected a comparison of 1..512 characters.");
    const match = comparison.exec(text);
    if (!match) throw new Error("Expected a comparison.");
    try {
      if (!first) return rational(text);
      first = false;
      if (comparison.test(text.slice(match.index + match[0].length))) throw new Error("Use just one comparison.");
      return claim(text, match);
    } catch (error) {
      throw new Unsupported(error.message);
    }
  };
}

function shiftedRoots(left, right, op, comparison) {
  function shift(offset, subtract) {
    if (!offset) return "";
    const sign = subtract ? (offset.sign === "+" ? "-" : "+") : offset.sign;
    return `${sign}${offset.source ?? offset.literal}`;
  }
  // Compile only B-A, not A and B as separate sign cuts. Keep its original
  // denominator and guards even when the difference vanishes identically.
  const d = compile(`0${shift(right.offset, false)}${shift(left.offset, true)}`, true);
  const f = left.value, g = right.value;
  const { add, multiply } = arithmetic();
  const square = p => multiply(p, p);
  const h = multiply(f.denominator, g.denominator);
  const u = multiply(f.numerator, g.denominator), v = multiply(g.numerator, f.denominator);
  const q = d.numerator.size ? square(d.denominator) : term(1n);
  // Clear the positive q from T and q^2*h^2 from the discriminant.
  const t = add(multiply(add(u, v, 1n), q), multiply(h, square(d.numerator)), -1n);
  const p = add(square(t), multiply(multiply(u, q), multiply(v, q)), -4n);
  const cut = (numerator, denominator) => ({ numerator, denominator, variables: [], guardPolynomials: [] });
  const columns = [f, g, d, cut(add(u, v, -1n), h), cut(t, h), cut(p, term(1n))];
  const method = "sqrt_shifted_pair";
  const result = `sqrt(${f.normalized}) - sqrt(${g.normalized}) ${op} ${d.normalized}`;
  const reason = `Require nonnegative radicands F = ${f.normalized} and G = ${g.normalized} and keep all original guards. ` +
    `With signed offsets A, B and D = B - A, compare ${result}. The root difference has the sign of F - G. ` +
    "Unequal signs decide the order; two zeros are equal. For matching nonzero signs, square the magnitudes: " +
    "compare T = F + G - D^2 with 2*sqrt(F*G). If T < 0 the root difference has smaller magnitude; " +
    "otherwise square both nonnegative sides and use the sign of T^2 - 4*F*G. Reverse magnitude order for D < 0.";
  return {
    method, columns, step: { rule: method, comparison, result, reason },
    truth({ signs }) {
      const [a, b, delta, diff, cross, disc] = signs;
      if (signs.slice(0, columns.length).includes(null) || a < 0 || b < 0) return null;
      const order = diff !== delta ? diff - delta : delta * (cross < 0 ? -1 : disc);
      switch (op) {
        case "=": return order === 0;
        case "!=": return order !== 0;
        case "<": return order < 0;
        case "<=": return order <= 0;
        case ">": return order > 0;
        case ">=": return order >= 0;
      }
    },
  };
}

export function reduceClaim({ left, right, relation, normalized }) {
  const swap = left.kind === "plain";
  const [f, g] = swap ? [right, left] : [left, right];
  const op = swap ? reverse[relation] : relation;
  const pair = f.kind === g.kind;
  const zero = g.kind === "plain" && g.normalized === "0";
  const one = g.kind === "plain" && g.normalized === "1";
  const F = f.value.normalized, G = g.value.normalized;
  const columns = [];
  function reduction(method, reason, target, negativeRight) {
    const item = compile(target, true);
    columns.push(item);
    const step = { rule: method, comparison: normalized, result: item.normalized, reason: `${reason} Compare ${item.normalized}.` };
    return {
      method, step, columns,
      truth({ signs, truth }) {
        if (signs.slice(0, columns.length).includes(null)) return null;
        if (f.kind === "log" && (signs[0] <= 0 || (pair && signs[1] <= 0))) return null;
        if (f.kind === "sqrt") {
          if (signs[0] < 0 || (pair && signs[1] < 0)) return null;
          if (!pair && signs[1] < 0) return negativeRight;
        }
        return truth[columns.length - 1];
      },
    };
  }
  const compareArgs = `(${f.source}) ${op} (${g.source})`;
  if (f.kind === "sqrt" && (pair || g.kind === "plain")) {
    if (pair && (f.offset || g.offset)) return shiftedRoots(f, g, op, normalized);
    let source = g.source, rhs = g.value, isolation = "";
    if (f.offset !== undefined) {
      const offset = f.offset;
      const subtract = offset.value ? offset.sign === "+" : offset.signedP >= 0n;
      source = `(${g.source}) ${subtract ? "-" : "+"} ${offset.source ?? offset.literal}`;
      rhs = compile(source, true);
      isolation = `Isolate the principal root: sqrt(${F}) ${op} ${rhs.normalized}. `;
    }
    columns.push(f.value, rhs);
    if (pair) return reduction("sqrt_monotonicity",
      `Principal square root is strictly increasing for ${F} >= 0 and ${G} >= 0.`, compareArgs);
    const negative = [">", ">=", "!="].includes(op);
    return reduction("sqrt_sign_split",
      `${isolation}Require ${F} >= 0. For ${rhs.normalized} < 0 the principal root is strictly larger, so the claim is ${negative}. ` +
      `For ${rhs.normalized} >= 0 square both nonnegative sides.`, `(${f.source}) ${op} (${source})^2`, negative);
  }
  if (f.kind === "log" && (pair || zero)) {
    columns.push(f.value);
    if (pair) columns.push(g.value);
    return reduction("log_monotonicity",
      `Natural log (log or ln) is strictly increasing for ${F} > 0${pair ? ` and ${G} > 0` : "; log(1) = 0"}.`,
      pair ? compareArgs : `(${f.source}) ${op} 1`);
  }
  if (f.kind === "exp" && (pair || one || zero)) {
    if (zero) {
      // Keep every original guard, but introduce no cut at exponent zero.
      columns.push({ ...f.value, numerator: f.value.denominator });
      return reduction("exp_positive", `exp(${F}) is strictly positive wherever ${F} is defined.`, `1 ${op} 0`);
    }
    return reduction("exp_monotonicity", `exp is strictly increasing on the reals${one ? "; exp(0) = 1" : ""}.`,
      pair ? compareArgs : `(${f.source}) ${op} 0`);
  }
  if (f.kind === "power" && pair && f.p * g.q === g.p * f.q) {
    const increasing = f.p > f.q;
    return reduction("power_monotonicity", increasing ? `${f.label} > 1, so the power is strictly increasing.`
      : `0 < ${f.label} < 1, so the power is strictly decreasing; reverse the comparison.`,
    `(${f.source}) ${increasing ? op : reverse[op]} (${g.source})`);
  }
  throw new Error("Unsupported whole-side elementary comparison. No approximation of constants.");
}
