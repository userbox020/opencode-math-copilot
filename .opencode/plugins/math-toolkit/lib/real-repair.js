import { createCompiler } from "./algebra.js";
import { realAudit, realPartition } from "./real-audit.js";

const compare = ([a, b], [c, d]) => BigInt(a) * BigInt(d) - BigInt(c) * BigInt(b);

// Homogeneous Horner evaluation of descending coefficients at p/q, q > 0.
function negative(poly, [p, q]) {
  let value = BigInt(poly[0]), power = 1n;
  for (let i = 1; i < poly.length; i++) {
    power *= BigInt(q);
    value = value * BigInt(p) + BigInt(poly[i]) * power;
  }
  return value < 0n;
}

function sameRoot(root, cell, polynomial) {
  if (cell.kind !== "root") return false;
  if (root.point || cell.point) return !!root.point && !!cell.point && compare(root.point, cell.point) === 0n;
  // The original squarefree polynomial divides the full chain's union.
  // Intersecting boxes can still isolate DIFFERENT roots. A sign change of
  // the original polynomial inside the intersection certifies a shared root.
  const lo = compare(root.lower, cell.lower) > 0n ? root.lower : cell.lower;
  const hi = compare(root.upper, cell.upper) < 0n ? root.upper : cell.upper;
  return compare(lo, hi) < 0n && negative(polynomial, lo) !== negative(polynomial, hi);
}

// Reinterpret the proposed branches on the independently computed common
// refinement from realAudit. Extra steps can split any proposed interval.
function recheck({ roots, rootPolynomial, solutionCells }, chart, stepCount) {
  const positions = new Map([["-infinity", -1], ["+infinity", chart.length]]);
  let previous = -1;
  for (const root of roots) {
    const index = chart.findIndex(({ cell }) => sameRoot(root, cell, rootPolynomial));
    if (index <= previous) throw new Error("Cannot identify a correction boundary on the common partition.");
    positions.set(root.id, index);
    previous = index;
  }
  let mismatches = 0;
  for (const [i, { truth }] of chart.entries()) {
    const expected = truth[0] === true && truth.slice(stepCount).every(value => value === true);
    const covered = solutionCells.filter(branch => branch.kind === "root"
      ? positions.get(branch.root) === i
      : positions.get(branch.lower) < i && i < positions.get(branch.upper));
    if (covered.length !== Number(expected)) mismatches++;
  }
  return { checkedCount: chart.length, mismatches, rechecked: mismatches === 0 };
}

function correctSet(constraints, original, stepCount) {
  // Build the answer from the original guarded comparison and assumptions
  // alone. Boundaries introduced only by later steps are not solution cuts.
  const rows = realPartition(constraints);
  const roots = [], solutionCells = [];
  const correction = { roots, solutionCells };
  const id = i => `r${(i + 1) / 2}`;
  for (const [i, { cell, truth }] of rows.entries()) {
    if (cell.kind === "root") {
      const root = { id: id(i), claim: truth[0], assumptions: truth.slice(1) };
      if (cell.point) root.point = cell.point;
      else {
        correction.rootPolynomial = cell.polynomial;
        root.lower = cell.lower;
        root.upper = cell.upper;
      }
      roots.push(root);
    }
    if (!truth.every(value => value === true)) continue;
    solutionCells.push(cell.kind === "root" ? { kind: "root", root: id(i) } : {
      kind: "interval", open: true, lower: i ? id(i - 1) : "-infinity",
      upper: i + 1 < rows.length ? id(i + 1) : "+infinity",
    });
  }
  correction.interpretation = "Union of the listed cells. Root bounds isolate one root of rootPolynomial " +
    "(descending coefficients); null means undefined. Rechecked on every original audit cell.";
  return { ...correction, ...recheck(correction, original.chart, stepCount) };
}

// Keep one of each discrepancy per link, referencing the retained audit chart.
function witnesses(original) {
  const examples = [];
  for (const { from, to, lostCount, gainedCount } of original.transitions) {
    for (const [kind, count] of [["lost", lostCount], ["gained", gainedCount]]) {
      if (!count) continue;
      const cellIndex = original.chart.findIndex(({ eligible, truth }) => eligible && (kind === "lost"
        ? truth[from - 1] === true && truth[from] !== true
        : truth[from - 1] !== true && truth[from] === true));
      examples.push({ from, to, kind, cellIndex });
    }
  }
  return examples;
}

function attemptSummary(check, attempt) {
  const { status, firstFailure, cellCount, eligibleCellCount } = check;
  // The only chart retained by repair is the original chain's partition.
  const firstIssue = check.firstIssue && { ...check.firstIssue };
  if (firstIssue) delete firstIssue.cellIndex;
  const transitions = check.transitions.map(({ from, to, status, lostCount, gainedCount, undefinedCount, domainChangeCount }) =>
    ({ from, to, status, lostCount, gainedCount, undefinedCount, domainChangeCount }));
  return { attempt, status, rechecked: status !== "unsupported", firstFailure, firstIssue, cellCount, eligibleCellCount,
    transitions, reason: check.reason };
}

export function realRepair({ replacements = [], ...args }, compileFn = createCompiler()) {
  const original = realAudit(args, compileFn);
  const { steps, assumptions = [] } = args;
  const { variable, direction } = original;
  const attempts = [];
  const base = { original, attempts, scope: original.scope };
  function finish(status, stopReason, unresolved, extra = {}) {
    const result = { ...base, status, stopReason, unresolved, ...extra };
    if (Buffer.byteLength(JSON.stringify(result)) < 58000) return result;
    return { status: "unsupported", original, attempts: [], stopReason: "report_limit",
      scope: original.scope, unresolved: ["Exact repair evidence exceeds the report limit. No correction reported."] };
  }
  if (original.status === "unsupported") {
    return finish("unsupported", "unsupported", [original.reason],
      { reason: original.reason, firstFailure: original.firstFailure });
  }
  const compile = text => compileFn(text, true);
  const chain = steps.map(compile);
  const constraints = [chain[0], ...assumptions.map(compile)];
  base.normalized = { claim: chain[0].normalized, assumptions: constraints.slice(1).map(item => item.normalized) };
  base.exclusions = [...new Set(constraints.flatMap(item => item.exclusions))];
  base.witnesses = witnesses(original);
  base.scope += " Checks only the encoded comparisons, not a general derivation or a problem quantifier.";

  // Validate the whole proposal list before accepting any replacement.
  const keys = [];
  for (const [index, proposal] of replacements.entries()) {
    const normalized = [];
    for (const [i, text] of proposal.entries()) {
      if (typeof text !== "string" || !text.trim() || text.length > 512) {
        throw new Error("Replacement steps must be nonempty strings of at most 512 characters.");
      }
      try {
        const item = compile(text);
        if (!item.relation || item.variables.some(v => v !== variable)) {
          throw new Error(`Expected one comparison in ${variable} only.`);
        }
        normalized.push(item.normalized);
      } catch (error) {
        const firstFailure = { attempt: index + 1, step: i + 1, reason: error.message };
        return finish("unsupported", "unsupported", [error.message], { reason: error.message, firstFailure });
      }
    }
    if (normalized[0] !== chain[0].normalized) throw new Error("Replacements must retain the original claim.");
    keys.push(JSON.stringify(normalized));
  }
  if (!original.eligibleCellCount) {
    return finish("unresolved", "no_eligible_cells", ["No real cell satisfies all original assumptions."]);
  }
  if (!original.chart.some(row => row.eligible && row.truth[0] !== null)) {
    return finish("unresolved", "undefined_only", ["The original claim is undefined throughout the eligible domain."]);
  }
  const forward = direction === "implies" ? ["Forward implication alone does not establish equivalence."] : [];
  if (["exact_equivalence", "exact_implication"].includes(original.status)) {
    return finish("no_failure_found", original.status, forward);
  }
  const seen = new Set([JSON.stringify(chain.map(item => item.normalized))]);
  for (const [index, key] of keys.entries()) {
    if (seen.has(key)) return finish("unresolved", "duplicate", ["Repeated chain; no new check."]);
    seen.add(key);
    const check = realAudit({ ...args, steps: replacements[index] }, compileFn);
    attempts.push(attemptSummary(check, index + 1));
    if (check.status === "unsupported") {
      return finish("unsupported", "unsupported", [check.reason], { reason: check.reason });
    }
    if (["exact_equivalence", "exact_implication"].includes(check.status)) {
      return finish("replacement_checked", check.status, forward);
    }
  }
  if (original.status !== "refuted" || direction !== "equivalent") {
    return finish("unresolved", original.status, [direction === "implies"
      ? "Check the forward implication and original domain separately."
      : "Resolve changed or undefined domains before claiming equivalence."]);
  }
  let correction;
  try {
    correction = correctSet(constraints, original, steps.length);
  } catch (error) {
    return finish("unresolved", "recheck_failed", [error.message]);
  }
  if (!correction.rechecked) return finish("unresolved", "recheck_failed", ["Solution membership recheck failed."]);
  return finish("exact_solution_set", "exact_recheck", [
    "Only the original solution set was corrected. The derivation remains unresolved.",
  ], { correction });
}
