// Transition verdicts already account for direction and evidence scope.
// In particular, a gain alone need not contradict a forward implication.
export function firstIssue(transitions, retainChart = true) {
  const t = transitions.find(({ status }) => ["refuted", "domain_changed", "undefined_only",
    "no_eligible_points", "no_eligible_cells"].includes(status));
  if (!t) return null;
  const issue = { from: t.from, to: t.to, status: t.status };
  if (retainChart && t.witness) issue.cellIndex = t.witness.cellIndex;
  if (t.examples) {
    const example = t.examples.find(({ kind, before, after }) => {
      if (t.status === "refuted") return kind === (t.lostCount ? "lost" : "gained");
      if (t.status === "domain_changed") return (before === null) !== (after === null);
      return kind === "undefined";
    });
    if (example) issue.point = example.point;
  }
  return issue;
}
