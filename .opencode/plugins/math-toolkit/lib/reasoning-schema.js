export const SYMBOLIC_OPERATIONS = [
  "simplify", "factor", "expand", "solve", "diff", "integrate", "limit", "series", "evalf", "det", "eigenvalues",
];
export const REASONING_OPERATIONS = [
  "analyze", "certify", "audit", "grid", "applicability", "repair", "batch",
  "problem", "cases", "proof", "strategy", "discover",
  "construct", "system", "apply", "argument", "counterexample", "domain_check", "resolve",
];

const list = (items, minItems, maxItems) => ({ type: "array", items, minItems, maxItems });
const integer = { type: "integer", minimum: -1000000, maximum: 1000000 };
const pair = list(integer, 2, 2);
const rational = { ...pair, description: "Exact [p,q], q > 0." };
const comparison = { type: "string", minLength: 1, maxLength: 512 };
const letter = { type: "string", pattern: "^[a-zA-Z]$" };
const steps = list(comparison, 2, 10);
const domain = { type: "string", enum: ["real", "integer"] };
const quantifier = { type: "string", enum: ["forall", "exists", "solve"] };
const variables = list(letter, 1, 4);
const assumptions = list(comparison, 0, 8);
const problem = {
  type: "object",
  properties: {
    variables, domain, quantifier,
    claim: { ...comparison, description: "One comparison using only the declared variables." },
    assumptions,
    obligations: list({ type: "string", minLength: 1, maxLength: 120, pattern: "\\S",
      description: "Single-line label for an open obligation, not evidence." }, 0, 8),
  },
  required: ["variables", "domain", "quantifier", "claim"], additionalProperties: false,
};
const points = list(rational, 1, 32);
const guideFields = {
  guide: { type: "string", minLength: 1, description: "Local guide ID for applicability or apply." },
  weights: list(rational, 1, 32),
  other: list(rational, 1, 32),
  interval: list(rational, 2, 2),
};
const nodeId = { type: "string", minLength: 1, maxLength: 32 };
const rationalMatrix = list(list(rational, 1, 6), 1, 6);
const check = {
  type: "object",
  description: "For domain_check, supply only fields for the selected kind. Use exact [p,q] rationals.",
  properties: {
    kind: { type: "string", enum: [
      "divisibility", "binomial", "sum", "sequence", "probability",
      "derivative", "monotonicity", "dot", "matrix_product",
    ] },
    dividend: integer, divisor: integer,
    identity: { type: "string", enum: ["pascal", "symmetry", "vandermonde"] },
    n: integer, k: integer, m: integer,
    expression: comparison, range: pair, expected: rational,
    property: { type: "string", enum: ["increasing", "nondecreasing", "decreasing", "nonincreasing"] },
    weights: list(rational, 1, 64), event: list(integer, 0, 64),
    expectedExpression: comparison, interval: guideFields.interval,
    points, other: guideFields.other,
    leftMatrix: rationalMatrix, rightMatrix: rationalMatrix, expectedMatrix: rationalMatrix,
  },
  required: ["kind"], additionalProperties: false,
};

export const SYMBOLIC_FIELDS = {
  expression: { type: "string" },
  matrix: { type: "array", items: { type: "array", items: { type: "number" } } },
  variable: { type: "string" },
  point: { anyOf: [{ type: "string" }, { type: "number" }] },
  order: { type: "integer", minimum: 1, maximum: 50 },
};

// Code Mode needs flat optional fields. Each operation checks its own combinations.
export const REASONING_FIELDS = {
  domain, assumptions,
  squares: { ...list(comparison, 1, 8), description: "Polynomial expressions to square for an inequality certificate." },
  substitutions: list({
    type: "object", properties: { variable: letter, expression: comparison },
    required: ["variable", "expression"], additionalProperties: false,
  }, 1, 4),
  steps: { ...steps, description: "Ordered comparisons for audit, repair, proof or resolve. For bounded checks use range or points, not both." },
  direction: { type: "string", enum: ["equivalent", "implies"] },
  range: { ...list({ type: "integer" }, 2, 2), description: "Inclusive integer [lo,hi], at most 10001 integers." },
  points,
  replacements: { ...list(steps, 0, 3), description: "Repair: alternative step sequences to recheck." },
  variables,
  constraints: list(comparison, 1, 8),
  ranges: { ...list(pair, 1, 4), description: "Grid or counterexample: inclusive [lo,hi] per variable in declaration order." },
  tuples: { ...list(list(rational, 1, 4), 1, 64), description: "Grid: exact coordinates in variable order, instead of ranges." },
  goal: { type: "string", enum: ["solutions", "counterexample"] },
  symmetry: { type: "boolean" },
  ...guideFields,
  items: list({
    type: "object",
    properties: {
      operation: { type: "string", enum: ["choose", "mod_pow", ...SYMBOLIC_OPERATIONS] },
      values: list(integer, 2, 3),
      ...SYMBOLIC_FIELDS,
    },
    required: ["operation"], additionalProperties: false,
  }, 1, 12),
  exact: { type: "boolean", description: "Audit and repair: unbounded real checks attempt exact checking by default. Set true to forbid fallback or false for probes." },
  problem: { ...problem, description: "Required for problem, cases, proof, strategy, apply, argument and counterexample. Also accepts the full original problem for construct, resolve, discover, analyze, certify, audit, repair and grid." },
  compare: { ...problem, description: "Problem operation only: compare interpretations for changes, not semantic equivalence." },
  problemId: { type: "string", pattern: "^sha256:[0-9a-f]{64}$", description: "Optional expected ID of the supplied original problem." },
  split: { ...comparison, description: "Bare polynomial expression to split into cases, not a comparison." },
  branches: list({
    type: "object", properties: { when: comparison, steps: list(comparison, 2, 8) },
    required: ["when"], additionalProperties: false,
  }, 1, 6),
  application: {
    type: "object", properties: { ...guideFields, points, expression: comparison },
    required: ["guide"], additionalProperties: false,
    description: "Guide and data for checking hypotheses; this does not prove the claim.",
  },
  budget: { type: "integer", minimum: 1, maximum: 4, description: "Strategy or resolve: maximum number of checks." },
  nodes: list({
    type: "object", properties: { id: nodeId, claim: comparison, dependsOn: list(nodeId, 0, 12), quantifier, domain },
    required: ["id", "claim"], additionalProperties: false,
  }, 1, 12),
  conclusion: { ...nodeId, description: "Argument: ID of the conclusion node." },
  corrections: {
    ...list({
      type: "object", properties: { id: { ...nodeId, pattern: "^[A-Za-z][A-Za-z0-9_-]{0,31}$" }, claim: comparison },
      required: ["id", "claim"], additionalProperties: false,
    }, 1, 3),
    description: "Argument only: simultaneously replace claims on distinct existing non-conclusion IDs. Recheck the entire graph under the original problem; see result.repair.revised.",
  },
  check,
  parameter: letter,
};
