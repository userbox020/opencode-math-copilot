import { isProxy } from "node:util/types";
import { createCompiler } from "./algebra.js";
import { prepareProblem } from "./problem.js";
import { realPartition } from "./real-audit.js";

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error("Expected own data fields.");
  return field.value;
}

function record(value, keys) {
  if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error("Expected a plain object.");
  }
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (!keys.includes(key)) throw new Error(`Use only ${keys.join(", ")}.`);
    result[key] = data(value, key);
  }
  return result;
}

function list(value, name, min, max) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} must be a dense array of ${min}..${max} items.`);
  }
  return Array.from({ length: value.length }, (_, i) => data(value, i));
}

const degree = poly => Math.max(-1, ...[...poly.keys()].map(key => key.length));

// Remove positive integer content so scalar changes in the transformed
// residual don't prevent exact division over the integers.
function primitive(poly) {
  let gcd = 0n;
  for (const n of poly.values()) {
    let b = n < 0n ? -n : n;
    while (b) [gcd, b] = [b, gcd % b];
  }
  return new Map([...poly].map(([key, n]) => [key, n / gcd]));
}

function lostFactor(before, after, variable) {
  const m = degree(before), n = degree(after);
  if (n < 0 || m <= n) return null;
  const remainder = primitive(before), divisor = primitive(after), factor = new Map();
  const lead = divisor.get(variable.repeat(n));
  for (let i = m; i >= n; i--) {
    const value = remainder.get(variable.repeat(i)) ?? 0n;
    if (!value) continue;
    if (value % lead) return null;
    const coefficient = value / lead, key = variable.repeat(i - n);
    if (coefficient.toString().length > 33) return null;
    factor.set(key, coefficient);
    for (const [term, k] of divisor) {
      const next = (remainder.get(key + term) ?? 0n) - coefficient * k;
      if (next) remainder.set(key + term, next);
      else remainder.delete(key + term);
    }
  }
  return remainder.size ? null : factor;
}

function render(poly) {
  const terms = [...poly].sort(([a], [b]) => b.length - a.length);
  return terms.map(([key, n], i) => {
    const sign = n < 0n ? (i ? " - " : "-") : (i ? " + " : "");
    const value = n < 0n ? -n : n;
    const power = key.length > 1 ? `${key[0]}^${key.length}` : key;
    return sign + (!key ? String(value) : value === 1n ? power : `${value}*${power}`);
  }).join("");
}

function infer(original, chains, compileFn) {
  const { claim, problem } = original;
  const variable = problem.variables[0];
  function candidate(poly, source) {
    if (!poly || degree(poly) < 1) return null;
    const text = render(poly);
    // Expanded coefficients may exceed the input grammar. In that case
    // keep the original compiled residual, not an approximate factor.
    if (text.length > 512 || /\d{33}/.test(text)) return null;
    return { text, source, item: compileFn(text) };
  }
  for (const chain of chains) {
    for (let i = 1; i < chain.length; i++) {
      const factor = lostFactor(chain[i - 1].numerator, chain[i].numerator, variable);
      const split = candidate(factor, "lost_factor");
      if (split) return split;
    }
  }
  for (const item of [claim, ...chains.flat()]) {
    for (const guard of item.guardPolynomials) {
      const split = candidate(guard, "guard");
      if (split) return split;
    }
  }
  const [left, right] = claim.normalized.split(` ${claim.relation} `);
  return { text: right === "0" ? left : `${left} - ${right}`, source: "residual", item: claim };
}

function automatic(split, inequality, hasPole) {
  const branch = (kind, op, match) => ({ kind, when: `${split} ${op} 0`, match, steps: [] });
  const cases = [branch("zero", "=", sign => sign === 0)];
  if (inequality) {
    cases.push(branch("negative", "<", sign => sign === -1), branch("positive", ">", sign => sign === 1));
  } else {
    cases.push(branch("nonzero", "!=", sign => sign === -1 || sign === 1));
  }
  if (hasPole) cases.push({ kind: "undefined", when: `undefined(${split})`, match: sign => sign === null, steps: [] });
  return cases;
}

function checkBranch(branch, rows, preview) {
  const { when, kind, steps } = branch;
  const eligible = rows.filter(row => row.eligible);
  const solutions = eligible.filter(row => row.solution);
  const assumptionExcluded = rows.filter(row => !row.assumed).length;
  const domainExcluded = rows.length - eligible.length - assumptionExcluded;
  const result = {
    when, ...(kind ? { kind } : {}), eligibleCount: eligible.length, solutionCount: solutions.length,
    assumptionExcluded, domainExcluded, transitionCount: eligible.length && steps.length ? steps.length - 1 : 0,
  };
  if (!eligible.length) {
    const reason = !rows.length ? "empty_condition" : !domainExcluded ? "assumptions"
      : !assumptionExcluded ? "original_domain" : "assumptions_and_domain";
    return { ...result, status: "discarded", reason };
  }
  const failed = [];
  for (let i = 1; i < steps.length; i++) {
    let discrepancy;
    for (const row of eligible) {
      const before = row.truth[steps[i - 1]], after = row.truth[steps[i]];
      if (before !== after && !discrepancy) {
        const kind = before === true ? "lost" : after === true ? "gained" : "domain_change";
        discrepancy = { from: i, to: i + 1, kind, before, after, cell: row.cell };
      }
    }
    if (discrepancy) {
      failed.push(i);
      result.firstFailure ??= discrepancy;
    }
  }
  if (failed.length) {
    result.firstFailure.cell = preview(result.firstFailure.cell);
    return { ...result, status: "refuted", failedFrom: failed };
  }
  if (!solutions.length) return { ...result, status: "discarded", reason: "no_original_solutions" };
  return { ...result, status: steps.length ? "resolved" : "unresolved", witness: preview(solutions[0].cell) };
}

export function branches(args, compileFn = createCompiler()) {
  const input = record(args, ["problem", "problemId", "steps", "split", "branches"]);
  if ("problemId" in input && typeof input.problemId !== "string") throw new Error("Expected a problemId string.");
  const original = prepareProblem(input.problem, input.problemId, compileFn);
  const { problem, problemId, claim, assumptions } = original;
  const unsupported = reason => ({ status: "unsupported", problemId, scope: "Not evaluated.", reason,
    branches: [], unresolved: [reason] });
  if (problem.domain !== "real" || problem.variables.length !== 1) {
    return unsupported("Cases require one real variable.");
  }
  const variable = problem.variables[0];
  function expression(text, comparison = true) {
    if (typeof text !== "string" || !text.trim() || text.length > 512) throw new Error("Expected 1..512 characters.");
    const item = compileFn(text, true);
    if (item.variables.some(name => name !== variable)) throw new Error(`Use only variable ${variable}.`);
    if (!!item.relation !== comparison) throw new Error(comparison ? "Expected a comparison." : "Use a bare split expression.");
    return item;
  }
  function chain(spec, max) {
    if (!("steps" in spec)) return [];
    const steps = list(spec.steps, "steps", 2, max).map(text => expression(text));
    if (steps[0].normalized !== claim.normalized) throw new Error("Steps must retain the original claim as the first step.");
    return steps;
  }
  const hints = chain(input, 10);
  const supplied = "branches" in input ? list(input.branches, "branches", 1, 6).map(value => {
    const spec = record(value, ["when", "steps"]);
    const condition = expression(spec.when);
    return { when: spec.when.trim().replace(/\s+/g, " "), condition, steps: chain(spec, 8) };
  }) : null;
  const chains = hints.length ? [hints] : (supplied ?? []).map(branch => branch.steps);
  const split = "split" in input ? { item: expression(input.split, false),
    text: input.split.trim().replace(/\s+/g, " "), source: "explicit" } : infer(original, chains, compileFn);

  // A single common refinement includes every condition, intermediate step,
  // assumption and hole. Inference-only steps are not branch evidence.
  const items = [], indices = new Map();
  function index(item) {
    if (!indices.has(item.normalized)) {
      indices.set(item.normalized, items.length);
      items.push(item);
    }
    return indices.get(item.normalized);
  }
  const goal = index(claim), guards = assumptions.map(index), factor = index(split.item);
  const cases = supplied?.map(({ when, condition, steps }) => {
    const i = index(condition);
    return { when, steps: steps.map(index), match: (_, truth) => truth[i] === true };
  });
  const cost = items.reduce((sum, item) => sum + [item.numerator, item.denominator, ...item.guardPolynomials]
    .reduce((n, poly) => n + 2 + degree(poly), 0), 0);
  if (cost > 1024) return unsupported("Aggregate branch work limit exceeded.");
  let cells;
  try {
    cells = realPartition(items);
  } catch (error) {
    return unsupported(error.message.slice(0, 240));
  }
  const inequality = !["=", "!="].includes(claim.relation);
  const partitions = cases ?? automatic(split.text, inequality, cells.some(row => row.signs[factor] === null));
  const rows = cells.map(({ cell, truth, signs }) => {
    const assumed = guards.every(i => truth[i] === true);
    const sign = signs[factor], eligible = assumed && truth[goal] !== null;
    const matches = partitions.map(branch => branch.match(sign, truth));
    return { cell, truth, sign, assumed, eligible, matches, solution: eligible && truth[goal] === true,
      count: matches.filter(Boolean).length };
  });
  // Prefer the zero-factor diagnostic even when a large interval or an
  // unrelated root occurs earlier in the real partition.
  rows.sort((a, b) => Number(b.sign === 0) - Number(a.sign === 0));
  const eligible = rows.filter(row => row.eligible);
  const missing = eligible.filter(row => !row.count);
  const missed = missing.filter(row => row.solution);
  const overlap = eligible.filter(row => row.count > 1);
  let remaining = 7500, omittedCells = 0;
  function preview(cell) {
    const size = Buffer.byteLength(JSON.stringify(cell));
    if (size <= remaining) {
      remaining -= size;
      return cell;
    }
    omittedCells++;
    return null;
  }
  function examples(list) {
    omittedCells += Math.max(0, list.length - 2);
    return list.slice(0, 2).map(row => preview(row.cell)).filter(Boolean);
  }
  const missedSolutions = examples(missed), gaps = examples(missing), overlaps = examples(overlap);
  const reports = partitions.map((branch, i) => checkBranch(branch, rows.filter(row => row.matches[i]), preview));
  const unresolved = [];
  if (!eligible.length) unresolved.push("No eligible cells under the assumptions and original domain.");
  if (missing.length) unresolved.push("Cover the missing cells.");
  if (overlap.length) unresolved.push("Separate overlapping cases.");
  for (const [i, branch] of reports.entries()) {
    if (branch.status === "unresolved") unresolved.push(`Branch ${i + 1} needs an equivalence check.`);
    if (branch.status === "refuted") unresolved.push(`Branch ${i + 1} has a failed transition.`);
  }
  const status = !supplied ? "partitioned" : reports.some(branch => branch.status === "refuted") ? "refuted"
    : unresolved.length ? "incomplete" : "checked";
  const result = {
    status, problemId, variable, split: split.text, splitSource: split.source,
    scope: "Exact real cells under the assumptions and original domain. Counts are cells, not points. Only supplied branch transitions are checked for equivalence; no proof of the claim or obligations.",
    checkedCount: rows.length, eligibleCount: eligible.length, solutionCount: eligible.filter(row => row.solution).length,
    excludedCount: rows.length - eligible.length, splitUndefinedCount: rows.filter(row => row.sign === null).length,
    branches: reports, missingCount: missing.length, missing: gaps, overlapCount: overlap.length, overlap: overlaps,
    missedSolutionCount: missed.length, missedSolutions, omittedCells, unresolved,
  };
  if (Buffer.byteLength(JSON.stringify(result)) >= 18000) return unsupported("Branch output exceeds the size limit.");
  return result;
}
