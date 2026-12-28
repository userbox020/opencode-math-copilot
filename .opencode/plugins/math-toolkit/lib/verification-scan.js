import { evaluate, normalizePoint } from "./verification-domain.js";

function record(examples, example) {
  if (examples.length < 8) examples.push(example);
}

export function scanVerification(v) {
  const step = v.mode === "step";
  const assumptions = v.assumptions ?? [];
  const result = {
    ...(v.range
      ? { evidence: "integer_range", range: v.range, scope: "All integers in the closed range only; not a general proof." }
      : { evidence: "samples", scope: "Supplied samples only, counting repeats; not a general proof." }),
    checkedCount: v.range ? v.range[1] - v.range[0] + 1 : v.samples.length,
    eligibleCount: 0,
    excludedCount: 0,
    undefinedCount: 0,
    undefinedPoints: [],
    ...(step
      ? { direction: v.direction, lostCount: 0, gainedCount: 0, domainChangeCount: 0, lost: [], gained: [], domainChanges: [] }
      : { counterexampleCount: 0, witnesses: [] }),
  };
  const actions = new Set();
  let gainedAtOriginalPole = false;

  for (let i = 0; i < result.checkedCount; i++) {
    const point = v.range ? [v.range[0] + i, 1] : normalizePoint(v.samples[i]);
    if (evaluate(assumptions, point).status !== "satisfied") {
      result.excludedCount++;
      continue;
    }
    result.eligibleCount++;
    if (!step) {
      const conclusion = evaluate(v.constraints, point);
      if (conclusion.status === "undefined") {
        result.undefinedCount++;
        record(result.undefinedPoints, { point, conclusion });
        actions.add("check_conclusion_denominator_restrictions");
      } else if (conclusion.status === "violated") {
        result.counterexampleCount++;
        const { index, reason, factor } = conclusion;
        record(result.witnesses, { point, index, reason, ...(factor === undefined ? {} : { factor }) });
        actions.add("review_failed_claim");
      }
      continue;
    }

    // An original pole is not an assumption: the new step may admit it as a root.
    const before = evaluate(v.before, point);
    const after = evaluate(v.after, point);
    const originalPole = before.status === "undefined";
    const newPole = after.status === "undefined";
    const example = { point, before, after };
    if (originalPole || newPole) {
      result.undefinedCount++;
      record(result.undefinedPoints, example);
      if (originalPole) actions.add("retain_original_denominator_restrictions");
      if (newPole && !originalPole) actions.add("check_new_denominator_restrictions");
    }
    if (originalPole !== newPole) {
      result.domainChangeCount++;
      record(result.domainChanges, example);
    }
    if (before.status === "satisfied" && after.status !== "satisfied") {
      result.lostCount++;
      record(result.lost, example);
      actions.add("restore_lost_branch");
      if (point[0] === 0) actions.add("check_zero_branch_before_dividing");
      if (!newPole) actions.add("review_algebraic_transformation");
    } else if (after.status === "satisfied" && before.status !== "satisfied") {
      result.gainedCount++;
      if (originalPole) gainedAtOriginalPole = true;
      record(result.gained, example);
    }
  }

  if (!step && result.counterexampleCount > 0) {
    result.status = "counterexample_found";
  } else if (step && (result.lostCount > 0 || (v.direction === "equivalent" && result.gainedCount > 0))) {
    result.status = "step_refuted";
  } else if (!result.eligibleCount) {
    result.status = "no_eligible_points";
    actions.add("check_hypotheses");
  } else if (result.undefinedCount > 0) {
    result.status = "partial_domain";
  } else {
    result.status = v.range ? "none_in_range" : "none_in_samples";
  }

  if (step && result.gainedCount > 0) {
    if (v.direction === "implies" && !result.lostCount) {
      result.note = "The result is weaker on the checked eligible points. Extra solutions do not refute forward implication.";
    }
    if (v.direction === "equivalent" || gainedAtOriginalPole) actions.add("filter_extraneous_roots");
  }
  if (actions.size) result.correction = { actions: [...actions], rechecked: false };
  return result;
}
