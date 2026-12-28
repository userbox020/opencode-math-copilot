// Sparse integer polynomials. A monomial is its sorted list of factors, "" for 1.
const maxDegree = 32;
const maxTerms = 128;
const maxCoefficient = (1n << 256n) - 1n;
const minCoefficient = -maxCoefficient;
const abs = n => n < 0n ? -n : n;

export function term(n, key = "") {
  return n === 0n ? new Map() : new Map().set(key, n);
}

export function copyPolynomial(p) {
  const result = new Map();
  for (const [key, n] of p) result.set(key, n);
  return result;
}

function degree(p) {
  let result = 0;
  for (const key of p.keys()) result = Math.max(result, key.length);
  return result;
}

function checked(n) {
  if (n > maxCoefficient || n < minCoefficient) throw new Error("Polynomial coefficient exceeds 256 bits.");
  return n;
}

function product(m, n) {
  if (m === 0n) throw new RangeError("Division by zero"); // Invalid sparse input, as before.
  if (m === 1n) return checked(n);
  if (n === 1n) return checked(m);
  if (n === 0n) return 0n;
  // Bound the temporary to 512 bits, then reject overflow even if a sum would cancel it.
  return checked(checked(m) * checked(n));
}

function monomial(left, right) {
  const key = left + right;
  if (!left || !right) return key;
  // An ordered sequence of code units is already ordered by the default string sort.
  for (let i = 1; i < key.length; i++) {
    if (key.charCodeAt(i - 1) > key.charCodeAt(i)) return [...key].sort().join("");
  }
  return key;
}

function store(p, key, n) {
  if (!n) return p.delete(key);
  if (p.size === maxTerms && !p.has(key)) throw new Error("Polynomial exceeds 128 terms.");
  p.set(key, n);
}

function accumulate(p, key, n) {
  store(p, key, checked((p.get(key) ?? 0n) + n));
}

// At most 33 powers, with at most 33 products per power. For inputs below
// 2^125 even the sum of their absolute products is below 2^256.
const smallLimit = 1n << 125n, negativeLimit = -smallLimit;
const smallInteger = n => typeof n === "bigint" && n !== 0n && n > negativeLimit && n < smallLimit;

function scale(p, scalar, right) {
  const result = new Map();
  const small = smallInteger(scalar);
  for (const [key, n] of p) {
    const value = small && smallInteger(n) ? scalar * n : right ? product(n, scalar) : product(scalar, n);
    store(result, key, value);
  }
  return result;
}

// Two linear factors need only three output slots. The first row of the
// sparse product determines their insertion order, even if the middle cancels.
function linearProduct(a, b) {
  const u = a.get(""), v = b.get("");
  if (!smallInteger(u) || !smallInteger(v)) return;
  const keys = a.keys();
  const first = keys.next().value;
  const x = first === "" ? keys.next().value : first;
  if (typeof x !== "string" || x.length !== 1) return;
  const m = a.get(x), n = b.get(x);
  if (!smallInteger(m) || !smallInteger(n)) return;
  const result = new Map();
  const middle = m * v + u * n;
  const constantFirst = first === "";
  const middleFirst = constantFirst !== (b.keys().next().value === "");
  if (middleFirst && middle) result.set(x, middle);
  if (constantFirst) result.set("", u * v);
  else result.set(x + x, m * n);
  if (!middleFirst && middle) result.set(x, middle);
  if (constantFirst) result.set(x + x, m * n);
  else result.set("", u * v);
  return result;
}

function tryUnivariateProduct(a, b) {
  let variable, degreeA = 0, degreeB = 0;
  let small = true;
  const degrees = [], coefficients = [], keys = [];
  for (const p of a === b ? [b] : [a, b]) {
    for (const [key, n] of p) {
      if (typeof key !== "string" || typeof n !== "bigint" || !n) return;
      if (small && (n >= smallLimit || n <= negativeLimit)) small = false;
      if (p === b) {
        degrees.push(key.length);
        coefficients.push(n);
        degreeB = Math.max(degreeB, key.length);
      } else degreeA = Math.max(degreeA, key.length);
      if (key.length > maxDegree) return;
      if (keys[key.length] === key) continue;
      keys[key.length] = key;
      if (!key.length) continue;
      variable ??= key.charCodeAt(0);
      for (let i = 0; i < key.length; i++) if (key.charCodeAt(i) !== variable) return;
    }
  }

  if (a === b) degreeA = degreeB;
  const totalDegree = degreeA + degreeB;
  if (totalDegree > maxDegree) throw new Error("Polynomial degree exceeds 32.");
  const sums = new Array(totalDegree + 1);
  const order = [];
  for (const [left, m] of a) {
    for (let i = 0; i < degrees.length; i++) {
      const k = left.length + degrees[i];
      const prior = sums[k];
      const value = small ? m * coefficients[i] : product(m, coefficients[i]);
      // Cancellation deletes a Map entry; a later insertion goes at the end.
      if (!prior) {
        sums[k] = value;
        order.push(k);
      } else {
        const sum = prior + value;
        sums[k] = small ? sum : checked(sum);
        if (!sum) order.splice(order.indexOf(k), 1);
      }
    }
  }
  const result = new Map();
  const powers = keys[degreeA] + keys[degreeB];
  for (const k of order) result.set(keys[k] ?? powers.slice(0, k), sums[k]);
  return result;
}

export function arithmetic() {
  return operations(null);
}

// Parser temporaries are already bounded: atoms have degree <= 1 and at
// most 32 decimal digits, and each operation preserves the sparse limits.
// Only the local unit may be shared between fractions. A cross product
// can also borrow the other denominator until the sum is complete.
export function compilerArithmetic() {
  return operations(term(1n));
}

// One budget for both sides of the comparison and all intermediate fractions.
function operations(unit) {
  let remaining = 12000;
  function spend(count) {
    remaining -= count;
    if (remaining < 0) throw new Error("Polynomial operation limit exceeded.");
  }

  function add(a, b, sign, borrowed = null, unitProducts = false) {
    // With two unit denominators, charge both cross products alongside
    // the sum, but only charge the denominator product after the sum succeeds.
    const plain = unit && unitProducts;
    spend((a.size + b.size) * (plain ? 2 : 1));
    if (plain && !b.size) {
      spend(1);
      return a;
    }
    const result = unit && a !== unit && a !== borrowed ? a : copyPolynomial(a);
    for (const [key, n] of b) accumulate(result, key, sign * n);
    if (plain) spend(1);
    return result;
  }

  function multiply(a, b) {
    if (!a.size || !b.size) return new Map();
    const pairs = a.size * b.size;
    spend(pairs);
    // A unit product cannot change any bound. Charge it before transferring
    // ownership; the public sparse API still checks and copies either input.
    if (unit) {
      if (a === unit) return b;
      if (b === unit) return a;
    }
    if (a.size > 1 && b.size > 1 && a.size + b.size <= maxDegree + 2) {
      const univariate = pairs === 4 ? linearProduct(a, b) : tryUnivariateProduct(a, b);
      if (univariate) return univariate;
    }
    const scalar = b.size === 1 ? b.get("") : undefined;
    const leftScalar = a.size === 1 && a.has("");
    if (degree(a) + degree(b) > maxDegree) throw new Error("Polynomial degree exceeds 32.");
    if (scalar !== undefined) return scale(a, scalar, true);
    if (leftScalar) return scale(b, a.get(""), false);
    const result = new Map();
    for (const [left, m] of a) {
      for (const [right, n] of b) {
        const value = product(m, n);
        accumulate(result, monomial(left, right), value);
      }
    }
    return result;
  }

  // A singleton stays a singleton through every square and set bit.
  function singletonCost(exponent) {
    let count = 0;
    for (let e = exponent; e; e >>= 1) count += (e > 1 ? 1 : 0) + (e & 1);
    return count;
  }

  function variablePower(name, exponent) {
    spend(2 * singletonCost(exponent)); // Both the variable and its denominator.
    return term(1n, name.repeat(exponent));
  }

  function power(base, exponent) {
    if (degree(base) * exponent > maxDegree) throw new Error("Polynomial degree exceeds 32.");
    if (unit && exponent <= 1) {
      if (!exponent) return unit;
      spend(base.size);
      return base;
    }
    if (unit && base === unit) {
      spend(singletonCost(exponent));
      return unit;
    }
    if (exponent === 2) {
      const square = multiply(base, base);
      // The square is fresh and already checked; charge the final 1 * square.
      if (square.size) spend(square.size);
      return square;
    }
    let result = unit ?? term(1n);
    while (exponent) {
      if (exponent % 2) result = multiply(result, base);
      exponent = Math.floor(exponent / 2);
      if (exponent) base = multiply(base, base);
    }
    return result;
  }
  return unit ? { add, multiply, power, variablePower, unit } : { add, multiply, power };
}

function data(object, key) {
  return Object.getOwnPropertyDescriptor(object, key)?.value;
}

function point(bindings, variables) {
  if (!bindings || typeof bindings !== "object" || Array.isArray(bindings)) {
    throw new Error("Expected variable bindings.");
  }
  const values = new Map();
  let common = 1n;
  for (const name of variables) {
    const pair = data(bindings, name);
    const p = Array.isArray(pair) && data(pair, 0);
    const q = Array.isArray(pair) && data(pair, 1);
    if (!Array.isArray(pair) || pair.length !== 2 ||
        !Number.isSafeInteger(p) || !Number.isSafeInteger(q) || q <= 0) {
      throw new Error(`Binding ${name} must be an own [p,q] pair of safe integers with q > 0.`);
    }
    common *= BigInt(q);
    values.set(name, [p, q]);
  }
  for (const [name, [p, q]] of values) values.set(name, BigInt(p) * (common / BigInt(q)));
  return { values, common };
}

function compare(n, relation) {
  switch (relation) {
    case "=": return n === 0n;
    case "!=": return n !== 0n;
    case "<": return n < 0n;
    case "<=": return n <= 0n;
    case ">": return n > 0n;
    case ">=": return n >= 0n;
    default: return null;
  }
}

export function evaluator(variables, relation, numerator, denominator, guards) {
  // Homogenize every map to the same degree: common^degree cancels in N/D.
  let max = Math.max(degree(numerator), degree(denominator));
  for (const guard of guards) max = Math.max(max, degree(guard));
  return bindings => {
    const { values, common } = point(bindings, variables);
    const powers = [1n];
    for (let i = 1; i <= max; i++) powers.push(powers[i - 1] * common);
    function value(p) {
      let sum = 0n;
      for (const [key, coefficient] of p) {
        let n = coefficient * powers[max - key.length];
        for (const variable of key) n *= values.get(variable);
        sum += n;
      }
      return sum;
    }
    for (const guard of guards) if (!value(guard)) return null;
    let d = value(denominator);
    if (!d) return null;
    let n = value(numerator);
    if (d < 0n) [n, d] = [-n, -d];
    let a = abs(n), b = d;
    while (b) [a, b] = [b, a % b];
    return { n: n / a, d: d / a, holds: compare(n, relation) };
  };
}
