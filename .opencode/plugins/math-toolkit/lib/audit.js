import { compile } from "./algebra.js";
import { firstIssue } from "./audit-issue.js";
import { normalizePoint } from "./verification-domain.js";

const reverse = { "=": "=", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error("Expected own data fields.");
  return field.value;
}

function list(value, name, min, max) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} must be a dense array of ${min}..${max} items.`);
  }
  return Array.from({ length: value.length }, (_, i) => data(value, i));
}

function pair(value, name) {
  const values = list(value, name, 2, 2);
  if (!values.every(Number.isSafeInteger)) throw new Error(`${name} requires safe integers.`);
  return values;
}

function texts(value, name, min, max) {
  const items = list(value, name, min, max);
  for (const [i, text] of items.entries()) {
    if (typeof text !== "string" || !text.trim() || text.length > 512) {
      throw new Error(`${name} entry ${i + 1} must be a nonempty string of at most 512 characters.`);
    }
  }
  return items;
}

function validate(args, repairing) {
  const keys = ["steps", "variable", "assumptions", "direction", "range", "samples"];
  if (repairing) keys.push("replacements");
  if (!args || typeof args !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !keys.includes(key))) {
    throw new Error(`Use only ${keys.join(", ")}.`);
  }
  const get = (key, fallback) => Object.hasOwn(args, key) ? data(args, key) : fallback;
  const variable = get("variable", "x"), direction = get("direction", "equivalent");
  if (typeof variable !== "string" || !/^[a-zA-Z]$/.test(variable)) throw new Error("Use one variable letter.");
  if (!["implies", "equivalent"].includes(direction)) throw new Error("Use direction implies or equivalent.");
  const steps = texts(get("steps"), "steps", 2, 10);
  const assumptions = texts(get("assumptions", []), "assumptions", 0, 8);
  const replacements = list(get("replacements", []), "replacements", 0, 3)
    .map((chain, i) => texts(chain, `replacement ${i + 1}`, 2, 10));
  let range, samples;
  if (Object.hasOwn(args, "range")) {
    if (Object.hasOwn(args, "samples")) throw new Error("Do not combine range and samples.");
    range = pair(get("range"), "range");
    if (range[1] < range[0] || range[1] - range[0] > 10000) throw new Error("Use lo <= hi and at most 10001 integers.");
  } else if (Object.hasOwn(args, "samples")) {
    samples = list(get("samples"), "samples", 1, 32).map(value => {
      const point = pair(value, "sample [p,q]");
      if (point[1] <= 0) throw new Error("Sample denominator must be positive.");
      return normalizePoint(point);
    });
  }
  return { variable, direction, steps, assumptions, replacements, range, samples };
}

function comparison(text, variable) {
  // The expression parser requires a variable. A trailing zero term lets it
  // check constant comparisons too, without completing an unfinished RHS.
  const constant = !/[A-Za-z]/.test(text) && /[\d)]\s*$/.test(text);
  const item = compile(constant ? `${text}+0*${variable}` : text);
  if (!item.relation || item.variables.some(name => name !== variable)) {
    throw new Error(`Expected one comparison in ${variable} only.`);
  }
  return item;
}

function probes(items, variable) {
  const points = new Map();
  function add(p, q = 1) {
    if (points.size === 32 || !Number.isSafeInteger(p) || !Number.isSafeInteger(q) || !q) return;
    const point = normalizePoint([p, q]);
    points.set(point.join("/"), point);
  }
  for (const n of [0, 1, -1, 2, -2, 3, -3]) add(n);
  add(1, 2);
  add(-1, 2);
  // Prefer exact roots of linear residuals and denominators. Include
  // opposite signs (squaring) and adjacent points (strict inequalities).
  const roots = [];
  for (const item of items) {
    for (const poly of [item.numerator, item.denominator]) {
      if (poly.has(variable) && [...poly.keys()].every(key => key.length <= 1)) {
        const p = Number(-(poly.get("") ?? 0n)), q = Number(poly.get(variable));
        add(p, q);
        roots.push([p, q]);
      }
    }
  }
  for (const [p, q] of roots) add(-p, q);
  for (const [p, q] of roots) {
    add(p - q, q);
    add(p + q, q);
  }
  for (let n = 4; n <= 12; n++) {
    add(n);
    add(-n);
  }
  return [...points.values()];
}

function prepare(args, repairing) {
  const input = validate(args, repairing);
  const { variable, range, samples, direction } = input;
  const assumptions = [], chains = [];
  let location;
  try {
    for (const [i, text] of input.assumptions.entries()) {
      location = { assumption: i + 1 };
      assumptions.push(comparison(text, variable));
    }
    for (const [attempt, texts] of [input.steps, ...input.replacements].entries()) {
      const chain = texts.map((text, i) => {
        const from = Math.max(1, i);
        location = { from, to: from + 1, step: i + 1, ...(attempt ? { attempt } : {}) };
        return comparison(text, variable);
      });
      chains.push(chain);
    }
  } catch (error) {
    return { status: "unsupported", scope: "Not evaluated.", direction, transitions: [],
      firstIssue: { ...location, status: "unsupported", checkedTransitions: 0 },
      firstFailure: { ...location, reason: error.message } };
  }
  for (const chain of chains.slice(1)) {
    if (chain[0].normalized !== chains[0][0].normalized) throw new Error("Replacements must retain the original claim.");
  }
  const points = range ? Array.from({ length: range[1] - range[0] + 1 }, (_, i) => [range[0] + i, 1])
    : samples ?? probes([...chains[0], ...assumptions], variable);
  const grid = range
    ? { evidence: "integer_range", range, scope: "All integers in the closed range under the original assumptions only." }
    : { evidence: samples ? "samples" : "rational_probes", samples: points,
        scope: `${samples ? "Supplied samples (including repeats)" : "Automatic rational probes"} only; agreement is not proof.` };
  // Charge across all attempts, including the independent finite-set recheck.
  // Polynomial expansion is separately bounded by compile().
  const work = items => items.reduce((cost, item) => cost + 1 + 33 * item.exclusions.length +
    [...item.numerator.keys(), ...item.denominator.keys()].reduce((n, key) => n + 1 + key.length, 0), 0);
  let cost = chains.reduce((n, chain) => n + work(chain) + work(assumptions), 0);
  if (repairing && range && chains.length === 1) cost += 2 * work([...assumptions, chains[0][0]]);
  if (points.length * cost > 4_000_000) throw new Error("Aggregate audit work limit exceeded; reduce the grid or chain.");
  return { variable, direction, grid, points, assumptions, chains };
}

function algebra(before, after, variable) {
  const a = before.polynomial, b = after.polynomial;
  if (!a || !b || before.exclusions.length || after.exclusions.length) return null;
  if ([...a.keys(), ...b.keys()].every(key => !key)) {
    const zero = { [variable]: [0, 1] };
    return before.evaluate(zero).holds === after.evaluate(zero).holds ? "equal_constant_truth" : null;
  }
  if (!a.size || a.size !== b.size) return null;
  const [key, x] = a.entries().next().value, y = b.get(key);
  if (!y) return null;
  for (const [term, value] of a) if (value * y !== (b.get(term) ?? 0n) * x) return null;
  // Both residual denominators are positive constants.
  const negative = x * y < 0n;
  if ((negative ? reverse[before.relation] : before.relation) === after.relation) {
    return negative ? "negative_scaling" : "positive_scaling";
  }
  return negative && before.relation === after.relation ? "check_inequality_reversal" : null;
}

function transition(from, direction) {
  return {
    from, to: from + 1, direction, checkedCount: 0, eligibleCount: 0, excludedCount: 0,
    undefinedCount: 0, domainChangeCount: 0, lostCount: 0, gainedCount: 0, examples: [],
  };
}

function observe(t, point, before, after) {
  const hole = before === null || after === null;
  const changed = (before === null) !== (after === null);
  const lost = before === true && after !== true, gained = after === true && before !== true;
  if (hole) t.undefinedCount++;
  if (changed) t.domainChangeCount++;
  if (lost) t.lostCount++;
  if (gained) t.gainedCount++;
  if (!hole && !lost && !gained) return;
  const kind = lost ? "lost" : gained ? "gained" : changed ? "domain_change" : "undefined";
  // Preserve a witness of each discrepancy, prioritizing refutations over shared holes.
  const prior = t.examples.find(e => e.kind === kind);
  if (prior) {
    if ((lost && point[0] === 0) || (gained && before === null)) Object.assign(prior, { point, before, after });
    return;
  }
  if (t.examples.length === 3) {
    const index = t.examples.findIndex(e => e.kind === "undefined");
    if (index < 0 || kind === "undefined") return;
    t.examples.splice(index, 1);
  }
  t.examples.push({ kind, point, before, after });
}

function conclude(t, before, after, context) {
  const { variable, direction, grid } = context;
  const reason = algebra(before, after, variable);
  const wrongSign = reason === "check_inequality_reversal";
  const hints = [];
  if (wrongSign) hints.push("Check inequality reversal after multiplying or dividing by a negative number.");
  if (t.domainChangeCount) hints.push("Check cancellation and retain original denominator exclusions.");
  if (t.lostCount) {
    hints.push("Restore the lost branch before dividing by a possibly zero factor.");
    if (t.examples.some(e => e.kind === "lost" && e.point[0] === 0)) {
      hints.push(`Check ${variable}=0 separately before dividing by ${variable}.`);
    }
  }
  if (t.gainedCount) {
    hints.push("Check for extraneous solutions after squaring or clearing denominators.");
    if (direction === "implies") t.note = "Extra solutions alone do not refute forward implication.";
  }
  if (hints.length) t.heuristicHints = hints;
  if (!t.eligibleCount) t.status = "no_eligible_points";
  else if (t.lostCount || (direction === "equivalent" && t.gainedCount)) t.status = "refuted";
  else if (t.domainChangeCount) t.status = "domain_changed";
  else if (t.undefinedCount === t.eligibleCount) t.status = "undefined_only";
  else if (reason && !wrongSign) {
    t.status = "exact_equivalence";
    t.algebra = reason;
  } else t.status = grid.range ? "bounded_agreement" : "sampled_agreement";
}

function eligible(context, bindings) {
  return context.assumptions.every(item => item.evaluate(bindings)?.holds === true);
}

function scan(context, chain) {
  const { variable, direction, grid, points } = context;
  const transitions = chain.slice(1).map((_, i) => transition(i + 1, direction));
  let excludedCount = 0;
  for (const point of points) {
    const bindings = { [variable]: point };
    if (!eligible(context, bindings)) {
      excludedCount++;
      continue;
    }
    let before = chain[0].evaluate(bindings)?.holds ?? null;
    for (const t of transitions) {
      const after = chain[t.from].evaluate(bindings)?.holds ?? null;
      observe(t, point, before, after);
      before = after;
    }
  }
  for (const t of transitions) {
    t.checkedCount = points.length;
    t.excludedCount = excludedCount;
    t.eligibleCount = points.length - excludedCount;
    conclude(t, chain[t.from - 1], chain[t.from], context);
  }
  const failure = transitions.find(t => t.status === "refuted");
  const status = ["refuted", "no_eligible_points", "domain_changed", "undefined_only",
    "sampled_agreement", "bounded_agreement", "exact_equivalence"].find(s => transitions.some(t => t.status === s));
  return {
    status, ...grid, variable, direction, checkedCount: points.length, excludedCount,
    eligibleCount: points.length - excludedCount, transitions,
    firstIssue: firstIssue(transitions),
    firstFailure: failure ? { from: failure.from, to: failure.to } : null,
  };
}

export function audit(args) {
  const context = prepare(args, false);
  return context.status ? context : scan(context, context.chains[0]);
}

// Construct a complete finite solution set, then independently compare its
// membership with the original guarded comparison on the whole original grid.
function correctSet(context) {
  const original = context.chains[0][0], solutions = [];
  let definedCount = 0;
  for (const point of context.points) {
    const bindings = { [context.variable]: point };
    if (!eligible(context, bindings)) continue;
    const value = original.evaluate(bindings);
    if (!value) continue;
    definedCount++;
    if (value.holds) solutions.push(point[0]);
    if (solutions.length > 32) return { rechecked: false, reason: "Complete list exceeds 32 solutions." };
  }
  if (!definedCount) return { rechecked: false, reason: "Original claim undefined throughout eligible range." };
  const proposed = new Set(solutions);
  let mismatches = 0;
  for (const point of context.points) {
    const bindings = { [context.variable]: point };
    const holds = eligible(context, bindings) && original.evaluate(bindings)?.holds === true;
    if (proposed.has(point[0]) !== holds) mismatches++;
  }
  return { rechecked: true, solutions, checkedCount: context.points.length, mismatches };
}

export function repair(args) {
  const context = prepare(args, true);
  if (context.status) return { ...context, attempts: [], stopReason: "unsupported" };
  const { chains, grid } = context;
  const original = scan(context, chains[0]);
  const attempts = [];
  const result = (status, stopReason, unresolved, extra = {}) => ({
    status, scope: grid.scope, original, attempts, stopReason, unresolved, ...extra,
  });
  if (!original.eligibleCount) return result("unresolved", "no_eligible_points", ["Check the original assumptions."]);
  if (["exact_equivalence", "bounded_agreement", "sampled_agreement"].includes(original.status)) {
    return result("no_failure_found", original.status, original.status === "exact_equivalence" ? [] :
      ["Agreement on the grid does not establish general validity."]);
  }
  const key = chain => JSON.stringify(chain.map(item => item.normalized));
  const seen = new Set([key(chains[0])]);
  for (const [index, chain] of chains.slice(1).entries()) {
    const fingerprint = key(chain);
    if (seen.has(fingerprint)) return result("unresolved", "duplicate", ["Repeated chain; no new check."]);
    seen.add(fingerprint);
    const check = scan(context, chain);
    attempts.push({ attempt: index + 1, rechecked: true, status: check.status,
      firstFailure: check.firstFailure, firstIssue: check.firstIssue, transitions: check.transitions });
    if (check.status === "exact_equivalence" || check.status === "bounded_agreement") {
      return result("replacement_checked", check.status, check.status === "exact_equivalence" ? [] :
        ["Replacement checked only within the original integer range."]);
    }
  }
  if (chains.length === 1 && grid.range && chains[0][0].relation === "=") {
    const correction = correctSet(context);
    if (correction.rechecked && !correction.mismatches) {
      return result("bounded_solution_set", "bounded_recheck", [
        "The original derivation remains unresolved. Only the finite solution list was corrected.",
      ], { correction });
    }
    return result("unresolved", "exhausted", [correction.reason ?? "Recheck failed."], { correction });
  }
  return result("unresolved", "exhausted", ["No exact or exhaustive bounded correction established."]);
}
