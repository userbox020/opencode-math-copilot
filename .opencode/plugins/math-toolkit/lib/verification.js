import { evaluate, normalizePoint, validateVerification } from "./verification-domain.js";
import { scanVerification } from "./verification-scan.js";

function checkPoint(v, point) {
  const [p, q] = point;
  if ((v.integerOnly || v.mode === "solutions") && q !== 1) {
    return { status: "excluded", reason: "non_integer" };
  }
  if (v.mode === "solutions" && (p < v.range[0] || p > v.range[1])) {
    return { status: "excluded", reason: "outside_range" };
  }
  const domain = evaluate(v.assumptions ?? [], point);
  if (domain.status !== "satisfied") {
    return { ...domain, status: "excluded", group: "assumptions" };
  }
  const result = evaluate(v.constraints, point);
  return result.status === "satisfied" ? result : { ...result, group: "constraints" };
}

function coverage(v, accepted) {
  const claimed = new Set(accepted.map(([p]) => p));
  const missing = [];
  let excludedCount = 0;
  let undefinedCount = 0;
  let solutionCount = 0;
  for (let x = v.range[0]; x <= v.range[1]; x++) {
    const point = [x, 1];
    const { status } = checkPoint(v, point);
    if (status === "excluded") excludedCount++;
    if (status === "undefined") undefinedCount++;
    if (status === "satisfied") {
      solutionCount++;
      if (!claimed.has(x) && missing.length < 32) missing.push(point);
    }
  }
  const missingCount = solutionCount - claimed.size;
  return {
    range: [...v.range],
    solutionCount,
    missingCount,
    missing,
    excludedCount,
    undefinedCount,
    completeness: missingCount ? "incomplete_in_range" : "complete_in_range",
    scope: "All integers in the supplied closed range only; not a general proof.",
  };
}

function correct(v, accepted, report, actions) {
  if (v.mode === "solutions" && report.solutionCount > 32) {
    return { actions, rechecked: false, unresolved: "solution_count_exceeds_limit" };
  }
  const proposed = accepted.concat(report.missing ?? []).map(point => [...point]);
  if (v.mode === "candidates" && !proposed.length) {
    return { actions, proposed, rechecked: false, unresolved: "no_valid_candidates" };
  }
  // The exhaustive count also certifies an empty corrected set in solutions mode.
  const rechecked = proposed.every(point => checkPoint(v, point).status === "satisfied")
    && (v.mode === "candidates" || proposed.length === report.solutionCount);
  return rechecked
    ? { actions, proposed, rechecked }
    : { actions, proposed, rechecked, unresolved: "recheck_failed" };
}

function answers(v) {
  const seen = new Map();
  const accepted = [];
  const actions = new Set();
  let duplicateCount = 0;
  const results = v.candidates.map((candidate, index) => {
    const point = normalizePoint(candidate);
    const key = point.join("/");
    const first = seen.get(key);
    if (first) {
      duplicateCount++;
      actions.add("remove_duplicates");
      return { point, ...first.verdict, duplicateOf: first.index };
    }
    const verdict = checkPoint(v, point);
    seen.set(key, { index, verdict });
    if (verdict.status === "satisfied") accepted.push([...point]);
    else actions.add(`remove_${verdict.status}`);
    return { point, ...verdict };
  });

  const report = v.mode === "solutions" ? coverage(v, accepted) : {
    completeness: "not_established",
    scope: "Supplied candidates only; no completeness claim or general proof.",
  };
  if (report.missingCount) actions.add("add_missing_solutions");
  const errors = accepted.length !== seen.size || report.missingCount;
  const status = !errors ? "accepted" : accepted.length ? "partially_correct" : "rejected";
  if (actions.size) report.correction = correct(v, accepted, report, [...actions]);
  if (report.missing) report.missing = report.missing.slice(0, 8);
  return { status, results, accepted, duplicateCount, ...report };
}

export function verify(v) {
  validateVerification(v);
  const report = v.mode === "candidates" || v.mode === "solutions" ? answers(v) : scanVerification(v);
  return { operation: "verify", mode: v.mode, ...report };
}
