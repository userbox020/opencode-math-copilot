import { compile } from "./algebra.js";
import { guideById } from "./theorem-facts.js";

const variants = {
  "am-gm": ["Unweighted AM–GM for a nonempty list of real numbers", "points"],
  "cauchy-schwarz": ["Real dot-product inequality for points and other", "points", "other"],
  "triangle-inequality": ["Euclidean norm inequality for points and other in the same real space", "points", "other"],
  jensen: ["Finite convex Jensen on the closed interval: f(Σ wᵢxᵢ) ≤ Σ wᵢf(xᵢ)", "points", "weights", "interval", "expression"],
  "intermediate-value-theorem": ["Closed interval [a,b], a < b, target y = 0 (endpoints included)", "interval", "expression"],
};

function dataField(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && Object.hasOwn(descriptor, "value");
}

function checkArray(value, name, min, max) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max ||
      Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} must be a dense array of ${min === max ? min : `${min}..${max}`} items.`);
  }
  for (let i = 0; i < value.length; i++) {
    if (!dataField(value, i)) throw new Error(`${name} must contain only dense array entries.`);
  }
}

function list(value, name) {
  if (name === "interval") checkArray(value, name, 2, 2);
  else checkArray(value, name, 1, 32);
  return value.map(pair => {
    checkArray(pair, `${name} [p,q]`, 2, 2);
    if (pair.some(n => !Number.isSafeInteger(n) || Math.abs(n) > 1_000_000) || pair[1] <= 0) {
      throw new Error(`${name} requires integers in -1000000..1000000 with q > 0.`);
    }
    return [...pair];
  });
}

function validate(args) {
  if (!args || typeof args !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      !dataField(args, "guide") || typeof args.guide !== "string" || !guideById(args.guide)) {
    throw new Error("Provide a canonical local guide ID.");
  }
  const [variant, ...fields] = variants[args.guide] ?? ["No mechanical variant available"];
  const inputs = {};
  for (const key of Reflect.ownKeys(args)) {
    if (key === "guide") continue;
    if (!fields.includes(key) || !dataField(args, key)) {
      throw new Error(`For ${args.guide} use only: ${["guide", ...fields].join(", ")}.`);
    }
    if (key === "expression") {
      if (typeof args.expression !== "string" || !args.expression.trim()) throw new Error("Provide a nonempty expression.");
      inputs.expression = args.expression;
    } else {
      inputs[key] = list(args[key], key);
    }
  }
  return { variant, inputs };
}

function compare([p, q], [r, s]) {
  return BigInt(p) * BigInt(s) - BigInt(r) * BigInt(q);
}

function weightSum(weights) {
  let n = 0n, d = 1n;
  for (const [p, q] of weights) {
    n = n * BigInt(q) + BigInt(p) * d;
    d *= BigInt(q);
  }
  return n === d;
}

function polynomial(expression, quadraticOnly) {
  // The algebra parser requires a variable, even for a constant function.
  const constant = !/[a-z]/i.test(expression) && /[\d)]\s*$/.test(expression);
  const f = compile(constant ? `${expression}+0*x` : expression);
  if (f.relation || f.variables.some(v => v !== "x") || !f.polynomial) return null;
  // Never discard a possible hole, including one hidden by a reciprocal or zeroth power.
  if (f.exclusions.some(guard => guard.includes("x")) ||
      (f.exclusions.length && !f.evaluate({ x: [0, 1] }))) return null;
  if (quadraticOnly && [...f.polynomial.keys()].some(key => key.length > 2)) return null;
  return f;
}

export function applicability(args) {
  const { variant, inputs } = validate(args);
  const { guide } = args;
  const { points, weights, other, interval, expression } = inputs;
  const requirements = [];
  const nextChecks = [];
  function row(requirement, status, reason, next) {
    requirements.push({ requirement, status, reason });
    if (status !== "satisfied") nextChecks.push(next);
  }
  function check(requirement, result, yes, no, next) {
    if (result === undefined) row(requirement, "unknown", "Required data missing.", next);
    else row(requirement, result ? "satisfied" : "violated", result ? yes : no, next);
  }
  function nonnegative(name, values) {
    const index = values?.findIndex(([p]) => p < 0);
    check(`Nonnegative ${name}`, values && index === -1, `All ${name} are nonnegative.`,
      `${name}[${index}] is negative.`, `Check each ${name} entry; zero is allowed.`);
  }
  function dimensions(name, values) {
    check(`Equal lengths for points and ${name}`, points && values && points.length === values.length,
      `Both lists contain ${points?.length} real entries.`, `Lengths differ: ${points?.length} and ${values?.length}.`,
      `Supply one ${name} entry per point, in matching order.`);
  }

  if (guide === "am-gm") {
    nonnegative("points", points);
  } else if (guide === "cauchy-schwarz" || guide === "triangle-inequality") {
    dimensions("other", other);
  } else if (guide === "jensen" || guide === "intermediate-value-theorem") {
    const jensen = guide === "jensen";
    const order = interval && compare(...interval);
    const validInterval = interval && (jensen ? order <= 0n : order < 0n);
    check(jensen ? "Closed interval a ≤ b" : "Closed interval a < b", validInterval,
      "Endpoints are ordered.", "Endpoints do not satisfy the required order.",
      `Provide interval endpoints with ${jensen ? "a ≤ b" : "a < b"}.`);
    if (jensen) {
      dimensions("weights", weights);
      nonnegative("weights", weights);
      check("Weights sum to 1", weights && weightSum(weights), "Exact sum is 1.", "Exact sum differs from 1.",
        "Supply rational weights normalized to exactly 1.");
      const outside = points && interval && points.findIndex(x => compare(x, interval[0]) < 0n || compare(x, interval[1]) > 0n);
      check("All points in [a,b]", outside === undefined ? undefined : outside === -1,
        "All points lie in the closed interval.", `points[${outside}] is outside the interval.`,
        "Check both endpoints against every point, including those with zero weight.");
    }

    const f = expression && polynomial(expression, jensen);
    const property = jensen ? "Convexity on [a,b]" : "Continuity on [a,b]";
    const advice = `Supply a polynomial in x${jensen ? " of degree at most 2" : ""} with rational coefficients and no domain exclusions.`;
    if (!expression) {
      row(property, "unknown", "Missing expression.", advice);
    } else if (!f) {
      row(property, "unsupported", "Expression outside the supported polynomial class.", advice);
    } else if (!jensen) {
      row(property, "satisfied", "Real polynomials are continuous everywhere.");
    } else if (!validInterval) {
      row(property, "unknown", "No valid interval supplied.", "Specify the interval of convexity.");
    } else {
      const quadratic = f.polynomial.get("xx") ?? 0n;
      check(property, order === 0n || quadratic >= 0n,
        order === 0n ? "Every real function on a singleton is convex." : "The quadratic coefficient is nonnegative.",
        "The quadratic coefficient is negative on a nondegenerate interval.",
        "Check whether the reversed, concave Jensen inequality is intended.");
    }
    if (!jensen) {
      const bracket = "Zero between endpoint values";
      if (!f || !validInterval) {
        row(bracket, "unknown", "Endpoint signs not established.", "Check f(a) and f(b) on a valid interval.");
      } else {
        const [a, b] = interval.map(x => f.evaluate({ x }));
        if (!a || !b) {
          row(bracket, "unsupported", "Endpoint evaluation undefined.", "Check the original function domain.");
        } else {
          check(bracket, a.n * b.n <= 0n, "Endpoint values have opposite signs or include zero.",
            "Both endpoint values have the same strict sign.", "Look for a bracket; failure here does not exclude a root.");
        }
      }
    }
  } else {
    row("Mechanical criteria", "unsupported", "This guide has no implemented applicability check.", guideById(guide).hypotheses);
  }

  const status = ["violated", "unsupported", "unknown"].find(s => requirements.some(r => r.status === s)) ?? "applicable";
  if (status === "applicable") nextChecks.push("Verify that this variant and these inputs match the intended claim.");
  return {
    guide, variant, inputs, status, requirements, nextChecks,
    scope: "Checks only the listed hypotheses for the supplied data and variant; not a proof of your conclusion.",
  };
}
