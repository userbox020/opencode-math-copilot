import { compilerArithmetic, copyPolynomial, evaluator, term } from "./polynomial.js";

const relations = ["=", "!=", "<", "<=", ">", ">="];
const unicode = new Map([["≤", "<="], ["≥", ">="], ["≠", "!="]]);
const isLetter = code => (code | 32) >= 97 && (code | 32) <= 122;
const isDigit = code => code >= 48 && code <= 57;
// Lexing splits letter pairs and consumes the entire run of decimal digits.
const letter = token => token !== undefined && isLetter(token.charCodeAt(0));
const integer = token => token !== undefined && isDigit(token.charCodeAt(0));
const digits = [0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n];

// Array.map passes a numeric index as the second argument, not permission.
function checkVariables(count, allowConstant) {
  if (!count && allowConstant !== true) throw new Error("Expected at least one single-letter variable.");
}

function tokenize(text, allowConstant) {
  if (typeof text !== "string") throw new Error("Expected a string expression.");
  if (text.length > 512) throw new Error("Expression exceeds 512 characters.");
  if (!text.trim()) throw new Error("Expected a nonempty expression.");
  if (/\d[eE][+-]?\d/.test(text)) throw new Error("Scientific notation is unsupported.");
  const tokens = [];
  const names = [];
  let depth = 0, comparisons = 0;
  for (let i = 0; i < text.length;) {
    const start = i, code = text.charCodeAt(i);
    let token = text[i++];
    if (isLetter(code)) {
      // Permit juxtaposed pairs such as xy, not identifiers or named calls.
      if (isLetter(text.charCodeAt(i))) {
        const second = text[i++];
        if (isLetter(text.charCodeAt(i)) || /^(ln|lg|pi|if|or)$/i.test(token + second) ||
            /^\s*\(/.test(text.slice(i))) {
          throw new Error("Unsupported word or function; use single letters and explicit products.");
        }
        if (!names.includes(second)) names.push(second);
        tokens.push(token, second);
      } else {
        tokens.push(token);
      }
      if (!names.includes(token)) names.push(token);
      if (names.length > 4) throw new Error("Use at most four distinct variables.");
    } else if (isDigit(code)) {
      while (isDigit(text.charCodeAt(i))) i++;
      if (i - start > 32) throw new Error("Integer literal exceeds 32 digits.");
      tokens.push(i === start + 1 ? token : text.slice(start, i));
    } else {
      if (token === "(") {
        if (++depth > 24) throw new Error("Parenthesis depth exceeds 24.");
      } else if (token === ")") {
        if (--depth < 0) throw new Error("Unmatched closing parenthesis.");
      } else if (!"+-*/^".includes(token)) {
        if (token === " " || /\s/.test(token)) continue;
        if ((token === "!" || token === "<" || token === ">") && text[i] === "=") {
          token += text[i++];
        } else if (token !== "=" && token !== "<" && token !== ">") {
          token = unicode.get(token);
          if (!token) throw new Error(`Unsupported character at position ${start + 1}.`);
        }
        if (depth || ++comparisons > 1) throw new Error("Only one top-level comparison is allowed.");
      }
      tokens.push(token);
    }
    if (tokens.length > 192) throw new Error("Expression exceeds 192 tokens.");
  }
  if (depth) throw new Error("Unclosed parenthesis.");
  checkVariables(names.length, allowConstant);
  return { tokens, variables: names.length > 1 ? names.sort() : names };
}

export function compile(text, allowConstant = false) {
  const { tokens, variables } = tokenize(text, allowConstant);
  const { add, multiply, power, variablePower, unit } = compilerArithmetic();
  const exclusions = [], guardPolynomials = [];
  let index = 0;
  function take(token) {
    if (tokens[index] !== token) return false;
    index++;
    return true;
  }

  // Earlier guards ensure the divisor is defined. Its numerator must also
  // be nonzero, even when a later reciprocal or zeroth power hides it.
  function guard(divisor, zeroPower = false) {
    if (!divisor.n.size) {
      throw new Error(zeroPower ? "0^0 is undefined." : "Division by zero is undefined.");
    }
    // Normalized integers are unsigned atoms or a single unary minus.
    if (integer(divisor.text) || (divisor.text[1] === "-" && /^\(-[1-9]\d*\)$/.test(divisor.text))) return;
    // The parser can transfer a divisor into a later sum via a unit product.
    // Snapshot the guard before that transfer, including nested reciprocals.
    const label = `${divisor.text} != 0`;
    const prior = exclusions.indexOf(label);
    const snapshot = copyPolynomial(divisor.n);
    if (prior < 0) {
      exclusions.push(label);
      guardPolynomials.push(snapshot);
    } else guardPolynomials[prior] = snapshot;
  }

  function atom(token) {
    if (token === "(") {
      const result = sum();
      if (!take(")")) throw new Error("Expected ')' after subexpression.");
      return result;
    }
    if (integer(token)) {
      if (token === "1") return { text: token, n: unit, d: unit };
      if (token.length === 1) return { text: token, n: term(digits[token.charCodeAt(0) - 48]), d: unit };
      const value = token.length <= 15 ? BigInt(Number(token)) : BigInt(token);
      return { text: token[0] === "0" ? String(value) : token, n: term(value), d: unit };
    }
    throw new Error(`Expected a variable, integer or '(' at token ${index}.`);
  }

  function powered() {
    const token = tokens[index++];
    const base = letter(token) ? null : atom(token);
    if (tokens[index] !== "^") return base ?? { text: token, n: term(1n, token), d: unit };
    index++;
    const grouped = take("(");
    const negative = take("-");
    if (!negative) take("+");
    if (!integer(tokens[index])) throw new Error("Expected an integer exponent.");
    const exponent = Number(tokens[index++]);
    if (exponent > 32) throw new Error("Exponent magnitude exceeds 32.");
    if (grouped && !take(")")) throw new Error("Expected a single integer exponent.");
    if (tokens[index] === "^") throw new Error("Group repeated powers explicitly.");
    const invert = negative && exponent !== 0;
    if (invert || exponent === 0) guard(base ?? { text: token, n: term(1n, token) }, exponent === 0);
    const text = `(${base ? base.text : token} ^ ${invert ? "-" : ""}${exponent})`;
    if (!base) {
      const value = exponent ? variablePower(token, exponent) : unit;
      return { text, n: invert ? unit : value, d: invert ? value : unit };
    }
    return {
      text,
      n: power(invert ? base.d : base.n, exponent),
      d: power(invert ? base.n : base.d, exponent),
    };
  }

  function signed() {
    if (tokens[index] === "-") {
      index++;
      const value = powered();
      return { text: `(-${value.text})`, n: multiply(term(-1n), value.n), d: value.d };
    }
    if (tokens[index] === "+") index++;
    return powered();
  }

  function product(allowSign) {
    let value = allowSign ? signed() : powered();
    let afterDivision = false;
    while (true) {
      const next = tokens[index];
      const divide = next === "/";
      const implicit = !divide && next !== "*";
      if (implicit) {
        if (next !== "(" && !letter(next)) return value;
        if (afterDivision) throw new Error("Ambiguous product after division; use parentheses or '*'.");
      } else {
        index++;
      }
      const right = implicit ? powered() : signed();
      if (divide) guard(right);
      value = {
        text: `(${value.text} ${divide ? "/" : "*"} ${right.text})`,
        n: multiply(value.n, divide ? right.d : right.n),
        d: multiply(value.d, divide ? right.n : right.d),
      };
      afterDivision = divide;
    }
  }

  function combine(left, right, op) {
    const text = `(${left.text} ${op} ${right.text})`;
    const sign = op === "+" ? 1n : -1n;
    if (left.d === unit && right.d === unit) {
      return { text, n: add(left.n, right.n, sign, null, true), d: unit };
    }
    return {
      text,
      // When left.n is the shared unit, the first product borrows right.d.
      n: add(multiply(left.n, right.d), multiply(right.n, left.d), sign, right.d),
      d: multiply(left.d, right.d),
    };
  }

  function sum() {
    let value = product(true);
    while (tokens[index] === "+" || tokens[index] === "-") {
      const op = tokens[index++];
      value = combine(value, product(false), op);
    }
    return value;
  }

  const left = sum();
  const relation = index < tokens.length && relations.includes(tokens[index]) ? tokens[index++] : null;
  const right = relation ? sum() : null;
  if (index !== tokens.length) throw new Error(`Unexpected token '${tokens[index]}'; check operators.`);
  const normalized = relation ? `${left.text} ${relation} ${right.text}` : left.text;
  let { n: numerator, d: denominator } = relation ? combine(left, right, "-") : left;
  let scale = denominator === unit ? 1n : denominator.size === 1 ? denominator.get("") : undefined;
  if (scale < 0n) {
    numerator = multiply(term(-1n), numerator);
    scale = -scale;
    denominator = term(scale);
  }
  if (numerator === denominator) numerator = term(1n); // Never expose the shared unit twice.
  return {
    variables, relation, normalized, exclusions, guardPolynomials,
    polynomial: scale === undefined ? null : numerator, scale: scale ?? 1n,
    numerator, denominator,
    evaluate: evaluator(variables, relation, numerator, denominator, guardPolynomials),
  };
}

// One compiler per request. Treat the shared compiled maps as read-only.
export function createCompiler() {
  const cache = new Map();
  return function compileCached(text, allowConstant = false) {
    const cached = cache.get(text);
    if (cached) {
      checkVariables(cached.variables.length, allowConstant);
      return cached;
    }
    if (cache.size >= 64) throw new Error("Request exceeds 64 distinct expressions.");
    const result = compile(text, allowConstant);
    cache.set(text, result);
    return result;
  };
}

function field(object, key) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
    throw new Error(`Expected own data field ${key}.`);
  }
  return descriptor.value;
}

function terms(p) {
  return [...p].map(([monomial, coefficient]) => ({ monomial, coefficient: String(coefficient) }));
}

export function analyze(args) {
  if (!args || typeof args !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !["expression", "domain", "assumptions"].includes(key))) {
    throw new Error("Algebra analysis accepts only expression, domain and assumptions.");
  }
  const domain = Object.hasOwn(args, "domain") ? field(args, "domain") : "real";
  if (domain !== "real" && domain !== "integer") throw new Error("Use domain real or integer.");
  const list = Object.hasOwn(args, "assumptions") ? field(args, "assumptions") : [];
  if (!Array.isArray(list) || list.length > 8 || Reflect.ownKeys(list).length !== list.length + 1) {
    throw new Error("Assumptions must be a dense array of at most eight comparisons.");
  }
  const main = compile(field(args, "expression"));
  const names = new Set(main.variables);
  const exclusions = new Set(main.exclusions);
  const assumptions = [];
  for (let i = 0; i < list.length; i++) {
    const constraint = compile(field(list, i));
    if (!constraint.relation) throw new Error("Each assumption must be a comparison.");
    for (const name of constraint.variables) names.add(name);
    if (names.size > 4) throw new Error("Use at most four variables including assumptions.");
    for (const guard of constraint.exclusions) exclusions.add(guard);
    assumptions.push(constraint.normalized);
  }
  return {
    interpretation: "Exact numerator / denominator of the expression or LHS minus RHS. Monomial letters multiply; the empty string denotes 1.",
    domain, variables: [...names].sort(), normalized: main.normalized, relation: main.relation,
    assumptions, exclusions: [...exclusions],
    numerator: terms(main.numerator), denominator: terms(main.denominator),
    scope: "Parsing and expansion only; no solving, assumption checking or proof.",
  };
}
