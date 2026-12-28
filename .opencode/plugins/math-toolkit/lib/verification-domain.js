const limit = 1_000_000;
const integer = { type: "integer", minimum: -limit, maximum: limit };
const polynomial = { type: "array", minItems: 1, maxItems: 13, items: integer };
const relations = ["=", "!=", "<", "<=", ">", ">=", "prime"];
const directions = ["implies", "equivalent"];
const required = {
  candidates: ["constraints", "candidates"],
  solutions: ["constraints", "candidates", "range"],
  counterexample: ["constraints"],
  step: ["before", "after", "direction"],
};
const constraint = {
  type: "object", additionalProperties: false, required: ["numerator", "relation"],
  description: "Compare N(x)/D(x) with zero. Coefficients highest degree first; D defaults to [1]. A zero D(x) is undefined even before cancellation. For prime omit D: N(x) must be an integer prime; positive integers above 1000000 are out of range.",
  properties: {
    numerator: polynomial, denominator: polynomial,
    relation: { type: "string", enum: relations },
  },
};
const conjunction = { type: "array", minItems: 1, maxItems: 8, items: constraint };
const pair = { type: "array", minItems: 2, maxItems: 2, items: integer };
const point = {
  ...pair, prefixItems: [integer, { ...integer, minimum: 1 }],
  description: "Exact [p,q] for x=p/q, with q >= 1.",
};

export const VERIFICATION_SCHEMA = {
  type: "object", additionalProperties: false, required: ["mode"],
  description: "One-variable conjunctions. candidates: constraints, candidates and optional integerOnly. solutions: constraints, candidates and range. counterexample: constraints. step: before, after and direction. For counterexample and step add exactly one of samples or range. All modes allow assumptions; omit other fields.",
  properties: {
    mode: { type: "string", enum: Object.keys(required) },
    constraints: conjunction, assumptions: conjunction, before: conjunction, after: conjunction,
    direction: { type: "string", enum: directions },
    integerOnly: { type: "boolean" },
    candidates: {
      type: "array", minItems: 0, maxItems: 32, items: point,
      description: "At least one candidate unless mode is solutions.",
    },
    samples: { type: "array", minItems: 1, maxItems: 32, items: point },
    range: { ...pair, description: "Inclusive integer [lo,hi], lo <= hi, at most 10001 integers." },
  },
};

function dataKey(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && Object.hasOwn(descriptor, "value");
}

function checkObject(value, name, keys) {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error(`${name} must be a plain object.`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (!keys.includes(key) || !dataKey(value, key)) {
      throw new Error(`${name} allows only data fields: ${keys.join(", ")}.`);
    }
  }
}

function checkArray(value, name, min, max) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max ||
      Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} must be a dense array of ${min === max ? min : `${min}..${max}`} items.`);
  }
  for (let i = 0; i < value.length; i++) {
    if (!dataKey(value, i)) throw new Error(`${name} must contain only dense array entries.`);
  }
}

function checkIntegers(value, name, schema) {
  checkArray(value, name, schema.minItems, schema.maxItems);
  for (const n of value) {
    if (!Number.isInteger(n) || Math.abs(n) > limit) {
      throw new Error(`${name} requires integers in -1000000..1000000.`);
    }
  }
}

function checkConstraints(list, name) {
  checkArray(list, name, conjunction.minItems, conjunction.maxItems);
  for (const item of list) {
    checkObject(item, name, Object.keys(constraint.properties));
    if (!Object.hasOwn(item, "numerator") || !Object.hasOwn(item, "relation") ||
        !relations.includes(item.relation)) {
      throw new Error(`${name} entries require numerator and relation (=, !=, <, <=, >, >=, prime).`);
    }
    checkIntegers(item.numerator, "numerator", polynomial);
    if (Object.hasOwn(item, "denominator")) {
      if (item.relation === "prime") throw new Error("Omit denominator for prime.");
      checkIntegers(item.denominator, "denominator", polynomial);
    }
  }
}

export function validateVerification(v) {
  checkObject(v, "verification", Object.keys(VERIFICATION_SCHEMA.properties));
  if (!Object.hasOwn(v, "mode") || !VERIFICATION_SCHEMA.properties.mode.enum.includes(v.mode)) {
    throw new Error("Use verification mode candidates, solutions, counterexample or step.");
  }
  const fields = required[v.mode];
  const allowed = ["mode", "assumptions", ...fields];
  if (v.mode === "candidates") allowed.push("integerOnly");
  if (v.mode === "counterexample" || v.mode === "step") {
    if (Object.hasOwn(v, "samples") === Object.hasOwn(v, "range")) {
      throw new Error("Provide exactly one of samples or range.");
    }
    allowed.push("samples", "range");
  }
  if (Object.keys(v).some(key => !allowed.includes(key))) {
    throw new Error(`For this mode use only: ${allowed.join(", ")}.`);
  }
  for (const field of fields) {
    if (!Object.hasOwn(v, field)) throw new Error(`This mode requires ${field}.`);
  }
  if (Object.hasOwn(v, "integerOnly") && typeof v.integerOnly !== "boolean") {
    throw new Error("integerOnly must be a boolean.");
  }
  if (Object.hasOwn(v, "direction") && !directions.includes(v.direction)) {
    throw new Error("Use direction implies or equivalent.");
  }
  for (const name of ["constraints", "assumptions", "before", "after"]) {
    if (Object.hasOwn(v, name)) checkConstraints(v[name], name);
  }
  for (const name of ["candidates", "samples"]) {
    if (!Object.hasOwn(v, name)) continue;
    checkArray(v[name], name, v.mode === "solutions" ? 0 : 1, VERIFICATION_SCHEMA.properties[name].maxItems);
    for (const entry of v[name]) {
      checkIntegers(entry, `${name} [p,q]`, pair);
      if (entry[1] < 1) throw new Error("Point denominator q must be positive.");
    }
  }
  if (Object.hasOwn(v, "range")) {
    checkIntegers(v.range, "range", pair);
    const [lo, hi] = v.range;
    if (lo > hi || hi - lo > 10000) throw new Error("Use lo <= hi with at most 10001 integers.");
  }
}

export function normalizePoint([p, q]) {
  if (q === 0) throw new Error("Point denominator must be nonzero.");
  if (p === 0) return [0, 1];
  if (q < 0) [p, q] = [-p, -q];
  let a = Math.abs(p), b = q;
  while (b) [a, b] = [b, a % b];
  return [p / a, q / a];
}

// Return q^degree * P(p/q). The omitted scale is positive, even for unequal N and D degrees.
function homogeneous(coefficients, p, q) {
  let value = BigInt(coefficients[0]);
  if (q === 1n) {
    for (let i = 1; i < coefficients.length; i++) {
      value = value * p + BigInt(coefficients[i]);
    }
    return value;
  }
  let scale = 1n;
  for (let i = 1; i < coefficients.length; i++) {
    scale *= q;
    value = value * p + BigInt(coefficients[i]) * scale;
  }
  return value;
}

// Fixed trial divisors for the supported range, independent of verification inputs.
const primeDivisors = [2];
for (let n = 3; n * n <= limit; n += 2) {
  if (primeDivisors.every(d => n % d !== 0)) primeDivisors.push(n);
}

function checkPrime(value, scale, index) {
  const failure = { status: "violated", index, reason: "not_prime" };
  if (scale !== 1n) {
    if (value % scale !== 0n) return failure;
    value /= scale;
  }
  if (value < 2n) return failure;
  if (value > BigInt(limit)) throw new RangeError("Prime check requires integer values <= 1000000.");
  const n = Number(value); // Exact after the integer and range checks above.
  for (const d of primeDivisors) {
    if (d * d > n) break;
    if (n % d === 0) return { ...failure, factor: d };
  }
}

function compare(value, relation) {
  switch (relation) {
    case "=": return value === 0n;
    case "!=": return value !== 0n;
    case "<": return value < 0n;
    case "<=": return value <= 0n;
    case ">": return value > 0n;
    case ">=": return value >= 0n;
  }
}

export function evaluate(constraints, point) {
  const p = BigInt(point[0]), q = BigInt(point[1]);
  const denominators = [];
  for (const item of constraints) {
    const d = Object.hasOwn(item, "denominator") ? homogeneous(item.denominator, p, q) : 1n;
    if (d === 0n) return { status: "undefined", index: denominators.length, reason: "denominator_zero" };
    denominators.push(d);
  }
  let failure;
  for (let index = 0; index < constraints.length; index++) {
    const { numerator, relation } = constraints[index];
    const n = homogeneous(numerator, p, q);
    if (relation === "prime") {
      const result = checkPrime(n, q === 1n ? 1n : q ** BigInt(numerator.length - 1), index);
      failure ??= result;
    } else if (!compare(denominators[index] < 0n ? -n : n, relation)) {
      failure ??= { status: "violated", index, reason: "relation_false" };
    }
  }
  return failure ?? { status: "satisfied" };
}
