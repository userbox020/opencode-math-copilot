import { explainResolution } from "./explain-resolution.js";

const decisive = status => status === "established" || status === "refuted";

const outcomes = ["undefinedCount", "domainChangeCount", "lostCount", "gainedCount"];
const sparseFields = [...outcomes, "status"];
const linkFields = ["from", "to", "direction", "checkedCount", "eligibleCount", "excludedCount", ...sparseFields];

// Only the exact stock descriptions of a checked prefix are interchangeable.
// In particular, never rewrite a failure or a budget/limitation diagnostic.
const prefixReasons = new Map([
  ["Collect terms and clear denominators; keep guards.", "Collect & clear; keep guards."],
  ["Multiply by the denominator squared; keep guards.", "Scale by denom²; keep guards."],
  ["Squaring preserves zeros; keep guards.", "Square: same zeros & guards."],
  ["Cubing preserves sign and zeros; keep guards.", "Cube: same signs, zeros & guards."],
  ["Extract a linear factor without cancelling it.", "Factor linear; don't cancel."],
  ["Isolate; reverse order for a negative coefficient.", "Isolate; flip if coeff<0."],
  ["Clear denominators on the original domain and move the constant across.", "Clear on domain; move constant."],
  ["Move the constant across and cube both sides; cubing is strictly increasing.", "Move constant; cube (strictly increasing)."],
]);

// As in brief, use the enclosing answer for identical input metadata. The
// scope is also always present on the envelope (including compact/bundle).
// An empty solver unresolved list is independent of a failed submitted audit.
function shareSolverMetadata(report, shareInputs) {
  const { method, evidence } = report;
  if (!report.rechecked || evidence.status !== "solved" ||
      (method !== "construct" && method !== "compound_solve")) return;
  const trace = report.evidence = { ...evidence };
  if (trace.scope === report.scope) delete trace.scope;
  if (shareInputs) {
    // Keep the direct JS solver's metadata readable but serialize each
    // identical field only once. Restore from the answer in all wire modes.
    // Never manufacture an expression when G155 already used expressionRef.
    const inherit = (key, source) => {
      if (!Object.hasOwn(trace, key)) return;
      const value = trace[key];
      if (value === source || (Array.isArray(value) && Array.isArray(source) &&
          value.length === source.length && value.every((item, i) => item === source[i]))) {
        Object.defineProperty(trace, key, { enumerable: false });
      }
    };
    inherit("expression", report.claim);
    if (report.variables.length === 1) inherit("variable", report.variables[0]);
    inherit("assumptions", report.assumptions);
    inherit("exclusions", report.exclusions);
  }
  if (Array.isArray(trace.unresolved) && !trace.unresolved.length) delete trace.unresolved;
}

// Ordinary exact links have an implicit base: equivalent direction, coverage
// from their own chart, and zero outcomes. At zero-based index i, restore as
// {...base, ...transitionDefaults, from:i+1, to:i+2, ...row}. Failures use
// only their chart's base and always retain their own indices.
function shareTransitions(chain) {
  const { transitions, replay } = chain;
  if (!transitions?.length) return;
  function onChart(row, chart) {
    return row?.direction === "equivalent" && row.checkedCount === chart.cellCount &&
      row.eligibleCount === chart.eligibleCellCount && row.excludedCount === chart.cellCount - chart.eligibleCellCount &&
      outcomes.every(key => Number.isInteger(row[key]) && row[key] >= 0);
  }
  let canonical = true;
  for (const [i, row] of transitions.entries()) {
    if (!onChart(row, chain)) return;
    if (row.from !== i + 1 || row.to !== i + 2) canonical = false;
  }
  const defaults = {};
  // A nonzero mode saves one field per matching row but costs a default
  // and an explicit override on every zero. Keep zeros implicit on ties.
  if (transitions.length >= 3) {
    for (const key of sparseFields) {
      // At most nine links. Count in first-occurrence order, skipping
      // candidates whose remaining suffix cannot beat the current mode.
      let best = 2;
      if (key !== "status") {
        best = 1;
        for (const row of transitions) if (row[key] === 0) best++;
      }
      for (let i = 0; i + best < transitions.length; i++) {
        const value = transitions[i][key];
        if (key !== "status" && value === 0) continue;
        let count = 1;
        for (let j = i + 1; j < transitions.length; j++) if (transitions[j][key] === value) count++;
        if (count > best) {
          defaults[key] = value;
          best = count;
        }
      }
    }
  }
  if (Object.keys(defaults).length) chain.transitionDefaults = defaults;
  function sparse(row, shared) {
    delete row.direction;
    delete row.checkedCount;
    delete row.eligibleCount;
    delete row.excludedCount;
    for (const key of outcomes) if (row[key] === (shared?.[key] ?? 0)) delete row[key];
  }
  // Keep one row per submitted link, including {}. Do not mutate the
  // endpoints on failures, replays or any other copy of the audit.
  chain.transitions = transitions.map(row => {
    const keys = Object.keys(row);
    if (canonical && keys.length === linkFields.length && keys.every((key, i) => key === linkFields[i]) &&
        !Object.getOwnPropertySymbols(row).length) {
      const result = {};
      for (const key of outcomes) if (row[key] !== (defaults[key] ?? 0)) result[key] = row[key];
      if (row.status !== defaults.status) result.status = row.status;
      return result;
    }
    sparse(row, defaults);
    if (row.status === defaults.status) delete row.status;
    if (!canonical) return row;
    const { from, to, ...rest } = row;
    return rest;
  });
  for (const chart of [chain, replay]) {
    const failure = chart?.firstFailure;
    if (!onChart(failure, chart)) continue; // Includes unsupported suffixes without counts.
    sparse(failure);
    if (failure.reason === failure.status) delete failure.reason;
  }
  const original = chain.firstFailure?.witness?.cell;
  const witness = replay?.firstFailure?.witness;
  if (original && witness?.cell && original.kind === witness.cell.kind &&
      original.polynomial?.length === witness.cell.polynomial?.length) {
    const cell = JSON.stringify(original);
    const cellRef = "result.chain.firstFailure.witness.cell";
    if (cell.length > cellRef.length + 5 && cell === JSON.stringify(witness.cell)) {
      delete witness.cell;
      witness.cellRef = cellRef;
    }
  }
}

// Wire-only defaults for a complete multi-edit audit. Prefix lengths are
// firstFailure.from on each chart. Recovery checked restartAt links, replay
// checked transitions.length. A stage inherits coverage from the submitted
// chart (iteration from recovery), unless it has its own [all,eligible].
// Do not apply these conventions to partial, unsupported or atypical audits.
function shareAudit(chain) {
  const { recovery, replay, iteration, transitions, firstFailure: first } = chain;
  const second = replay?.firstFailure;
  if (iteration?.rechecked !== true || iteration.status !== "exact_equivalence" ||
      recovery?.rechecked !== true || replay?.rechecked !== false || !first?.witness || !second?.witness ||
      chain.unverifiedSuffix || replay.unverifiedSuffix || iteration.unverifiedSuffix ||
      !transitions?.length || transitions[0].from !== undefined || first.direction || second.direction ||
      chain.verifiedPrefixLength !== first.from || replay.verifiedPrefixLength !== second.from ||
      recovery.checkedTransitions !== recovery.restartAt || replay.checkedTransitions !== transitions.length ||
      ![chain, recovery, replay, iteration].every(stage => Number.isInteger(stage.cellCount) &&
        Number.isInteger(stage.eligibleCellCount) && !Object.hasOwn(stage, "coverage"))) return;
  const link = transitions[first.from - 1];
  if (!link || first.to !== first.from + 1 || first.status !== chain.status || second.status !== replay.status ||
      sparseFields.some(key => (first[key] ?? 0) !== (link[key] ?? chain.transitionDefaults?.[key] ?? 0))) return;

  // Submitted failure inherits its exact link, replay only its own status.
  // Witness defaults by kind: lost T/F, gained F/T, domain_change ?/F,
  // undefined ?/? (null = ?). Always retain deviations, including null.
  // root = [lower,upper,polynomial]; sample denotes an interval.
  function failure({ status, witness, ...rest }, submitted) {
    if (submitted) for (const key of outcomes) delete rest[key];
    const { kind, cell } = witness;
    witness = { ...witness };
    if (witness.before === (kind === "lost" ? true : kind === "gained" ? false : null)) delete witness.before;
    if (witness.after === (kind === "gained" ? true : kind === "undefined" ? null : false)) delete witness.after;
    if (cell?.kind === "root" && cell.lower && cell.upper && cell.polynomial && !("root" in cell)) {
      const { kind, lower, upper, polynomial, ...other } = cell;
      witness.cell = { root: [lower, upper, polynomial], ...other };
    } else if (cell?.kind === "interval" && cell.sample && !("root" in cell)) {
      const { kind, ...other } = cell;
      witness.cell = other;
    }
    return { ...rest, witness };
  }
  function coverage(stage, base) {
    const { cellCount, eligibleCellCount, ...rest } = stage;
    if (cellCount !== base.cellCount || eligibleCellCount !== base.eligibleCellCount) {
      rest.coverage = [cellCount, eligibleCellCount];
    }
    return rest;
  }
  chain.auditDefaults = true;
  if (chain.scope === "Real-cell test: same domain and solutions under assumptions. Fixes neither validate input nor solve the target.") {
    chain.scope = "Real cells under assumptions; fixes neither validate nor solve.";
  } else if (chain.scope === "Real-cell domain & solution test. Fixes neither validate input nor solve the target.") {
    chain.scope = "Real cells; fixes neither validate nor solve.";
  }
  delete chain.verifiedPrefixLength;
  chain.firstFailure = failure(first, true);
  chain.recovery = coverage(recovery, chain);
  delete chain.recovery.checkedTransitions;
  chain.replay = coverage(replay, chain);
  delete chain.replay.checkedTransitions;
  delete chain.replay.verifiedPrefixLength;
  chain.replay.firstFailure = failure(second, false);
  chain.iteration = coverage(iteration, recovery);
}

// Space-separated rows in cell order, one character per original column:
// -/0/+ = -1/0/1, T/F = true/false, ? = null. Never convert unknown data.
function chartRows(step) {
  const { signs, truth, ...rest } = step;
  const rows = signs ?? truth;
  if (!Array.isArray(rows) || rows.length !== step.cells || Boolean(signs) === Boolean(truth) ||
      !rows.length || !rows[0]?.length || "signRows" in rest || "truthRows" in rest) return step;
  let text = "";
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== rows[0].length) return step;
    if (text) text += " ";
    for (const v of row) {
      if (v === null) text += "?";
      else if (signs && (v === 0 || v === 1 || v === -1)) text += v ? v > 0 ? "+" : "-" : "0";
      else if (truth && typeof v === "boolean") text += v ? "T" : "F";
      else return step;
    }
  }
  return { ...rest, [signs ? "signRows" : "truthRows"]: text };
}

// Only stock, checked text is shared. The rule and exact data (including
// normalized comparisons) stay on each step. Unknown reasons pass through.
const checkedReasons = new Map([
  ["collect_terms", "LHS-RHS on domain."],
  ["clear_denominator_square", "Scale by D²>0; keep holes."],
  ["quadratic", "Root count by discriminant."],
  ["factor_split", "Check product; keep guards."],
  ["linear", "Check product; keep guards."],
  ["original_recheck", "Repartition all with guards."],
]);

// Only shorten whole checked templates. The three orders have different
// certificates: neither a finite point test nor a complete chart has a cut
// result to share. Keep the sign rule inline if the explanation fell back.
const signedOrders = new Map([
  ["Signed residual:", [
    ". Off holes use sign(D)*sign(D*S-N). Split A+sqrt(F)B recursively: check zeros and like signs first; " +
    "for opposite signs use sign(A)*sign(A^2-F*B^2). The norm cut is necessary for equality, not sufficient or equivalent. " +
    "Order is constant between cuts by continuity. Check repeated norm zeros; never assume a sign flip.",
    "Norm zero necessary, not sufficient for equality. Continuity between cuts; test repeats, no assumed flip.",
  ]],
  ["Finite signed domain:", [
    ". Without assumptions the reduced quadratic domain is nonempty with no open interval. " +
    "Identify every point by a vanishing radicand numerator and its derivative sign. Off original holes, sign(S-W)=sign(D)*sign(D*S-N). " +
    "For principal roots in A+sqrt(F)B check zeros and like signs first; for opposite signs use sign(A)*sign(A^2-F*B^2). " +
    "Replay with raw factor witnesses and reverse elimination.",
    "Before assumptions: nonempty isolated quadratic points, identified by radicand numerator zero and derivative sign.",
  ]],
  ["Complete signed chart:", [
    " with the signed sum on the left. Off original holes, sign(S-W)=sign(D)*sign(D*S-N). " +
    "The identically zero norm is inconclusive. Cut at all roots of nonzero recursive polynomials so every leaf sign is fixed on each cell. " +
    "In A+sqrt(F)B the principal root is nonnegative: a zero term leaves the other sign, like signs agree, " +
    "and opposite signs give sign(A)*sign(A^2-F*B^2). Replay N-D*S by reverse elimination from the raw fractions and guards.",
    "Identically zero norm inconclusive. Cut all roots of nonzero recursive polynomials to fix leaf signs.",
  ]],
]);

const signedReplays = new Map([
  ["Recompute the signed crossing and check the original signed order on every defined cell.",
    "Crossing & raw order wherever defined."],
  ["Verify cancellations against raw fractions and guards; rebuild N-D*S, eliminate roots in reverse order and restore the signed denominator.",
    "Raw guards & cancellation; reverse N-D*S with sign(D)."],
  ["Verify factor witnesses against raw fractions and guards; rebuild the finite domain and eliminate principal roots in reverse order at each defined point.",
    "Raw factors & guards; rebuild domain, reverse roots pointwise."],
  ["Verify factor witnesses against raw fractions and guards; rebuild N-D*S in reverse elimination order with every leaf cut. Compare -sign(D)*sign(N-D*S) with the forward order on every defined cell.",
    "Raw factors & guards; reverse on all leaf cuts, match -sign(D)*sign(N-D*S) wherever defined."],
].map(([original, short]) => [original + " Independent replay: all cells, even omissions.", "Replay all: " + short]));

function signedOrderReason(reason, solution) {
  const prefix = /^(Signed residual:|Finite signed domain:|Complete signed chart:) S (?:[<>]=?|!?=) W=N\/D/.exec(reason);
  if (!prefix) return;
  const [original, short] = signedOrders.get(prefix[1]);
  if (reason.slice(prefix[0].length) !== original) return;
  if (solution.includes("sign(D)*sign(D*S-N)") && solution.includes("sign(A)*sign(A^2-F*B^2)") &&
      solution.includes("A+sqrt(F)B") && solution.includes("like signs")) {
    if (prefix[1] === "Signed residual:" && /Continuity.*repeated zeros.*sign flip/.test(solution)) {
      return `${prefix[0]}. Norm zero necessary for equality, not sufficient. See result.solution.`;
    }
    if (prefix[1] === "Finite signed domain:" && /radicand numerator zeros? and derivative signs?/.test(solution)) {
      return `${prefix[0]}. Point & sign tests: see result.solution.`;
    }
    if (prefix[1] === "Complete signed chart:" && /all roots of nonzero recursive polynomials/.test(solution)) {
      return `${prefix[0]}. Zero norm inconclusive. All leaf cuts: see result.solution.`;
    }
    return `${prefix[0]}. ${short} Signs: see result.solution.`;
  }
  return `${prefix[0]}. ${short} Off holes: sign(D)*sign(D*S-N). Recurse A+sqrt(F)B: zeros/like signs first, else sign(A)*sign(A²-FB²).`;
}

// Only reference exact same-rule claims. Account for the standalone
// renderer's longer stock reason if it can't show an inline zero test.
function signedResult(step, reductions, reason = step.reason) {
  if (typeof step.result !== "string" || "resultRef" in step) return step;
  const index = reductions.findIndex(row => row.rule === step.rule && row.claim === step.result);
  if (index < 0) return step;
  const { result, ...data } = step;
  const resultRef = `reductions[${index}].claim`;
  const cost = 3 + resultRef.length + Buffer.byteLength(reason) - Buffer.byteLength(step.reason);
  return Buffer.byteLength(JSON.stringify(result)) - 2 > cost ? { ...data, reason, resultRef } : step;
}

// Presentation only, after reconciliation and explanation. Keep the solver
// objects intact (in particular the trace used for independent wrapper checks).
function shareSolvedTrace(report, radical, wire) {
  const { evidence, problemId } = report;
  const trace = report.evidence = { ...evidence };
  // In full/compact/bundle, restore evidence.problemId from this exact path.
  // Brief already omits a matching ID.
  if (problemId && evidence.problemId === problemId) {
    delete trace.problemId;
    trace.problemIdRef = "result.problemId";
  }
  if (!radical) {
    const [first] = evidence.derivation;
    if (first?.checked !== true || first.source !== "claim" ||
        !["collect_terms", "clear_denominator_square"].includes(first.rule) ||
        typeof first.numerator !== "string") return;
    const polynomialRef = "result.evidence.derivation[0].numerator";
    // The reference key adds three bytes. Rendered polynomials are ASCII
    // without JSON escapes; keep exact byte accounting for other strings.
    const length = /^[\w *+^-]*$/.test(first.numerator) ? first.numerator.length
      : Buffer.byteLength(JSON.stringify(first.numerator)) - 2;
    const share = length >= polynomialRef.length + 3 + 32;
    const multi = wire && report.chain.auditDefaults && evidence.cellCount > 3;
    if (!share && !multi) return;
    if (multi) trace.ruleDefaults = true;
    trace.derivation = evidence.derivation.map((step, i) => {
      if (step.checked !== true) return step;
      if (multi) {
        if (step.rule === "sign_chart") return chartRows(step);
        if (step.reason && checkedReasons.get(step.rule) === step.reason) {
          const { reason, ...data } = step;
          if (step.rule === "collect_terms" && data.denominator === "1") delete data.denominator;
          step = data;
        }
      }
      if (!share || !i || step.polynomial !== first.numerator) return step;
      const { polynomial, ...row } = step;
      return { ...row, polynomialRef };
    });
    return;
  }
  const { assumptions, reductions } = evidence;
  const signed = wire && evidence.method === "sqrt_signed_sum";
  // As with transitionDefaults, read each row as {...reductionDefaults, ...row}.
  // Three rows save bytes even with empty assumptions. Compare ordered strings,
  // not normalized comparisons; never share a branch-specific restriction.
  if (reductions.length >= 3 && reductions.every(row => Array.isArray(row.assumptions) &&
      row.assumptions.length === assumptions.length && row.assumptions.every((s, i) => s === assumptions[i]))) {
    trace.reductionDefaults = { assumptions };
    trace.reductions = reductions.map(({ assumptions, ...row }) => row);
  }
  trace.derivation = evidence.derivation.map(step => {
    if (step.checked !== true) return step;
    const { rule, reason } = step;
    if (signed && rule === "sign_chart") {
      const chart = chartRows(step);
      if (chart !== step && chart.truthRows && /^Sturm cells: claim(, then assumptions)?; null=undefined\.$/.test(reason)) {
        chart.reason = reason.includes("assumptions") ? "Sturm: claim, assumptions; ?=undefined." : "Sturm: claim; ?=undefined.";
      }
      return chart;
    }
    if (rule.startsWith("domain_") && reason === "Require a nonnegative radicand.") {
      return { ...step, reason: "Radicand>=0." };
    }
    if (rule === "target_zero" && reason === "Keep W's original guards and zeros; either sign is allowed.") {
      if (signed) return signedResult({ ...step, reason: "Guard W; either sign." }, reductions, reason);
      return { ...step, reason: "Keep W guards, zeros and both signs." };
    }
    if (rule === "sqrt_signed_sum") {
      const short = signed && signedOrderReason(reason, report.solution);
      if (short) return signedResult({ ...step, reason: short }, reductions);
      // Preserve the oriented domain, every pole/anchor and the actual sign
      // test. Only replace complete solver phrases, not input expressions.
      const crossing = reason
        .replace(/On the reduced extensions for ([^;]+?), the radicands are nonnegative\. With signs \(([+,\s-]+)\), the signed radicand slopes in (\S+) are nonnegative with one positive, so the signed sum of principal roots strictly increases\./,
          "Reduced extensions $1: radicands >=0; slopes in $3 signed ($2) >=0, one >0. Signed principal sum strictly increases.")
        .replace(/W has (negative|zero) derivative in (\S+) and no interior pole\./,
          (_, sign, y) => `dW/d${y}${sign === "zero" ? "=" : "<"}0; no interior pole.`)
        .replace("Thus the signed sum minus W has the sign of ", "Signed sum-W has sign of ")
        .replace("; retain original guards and holes.", "; keep guards and holes.");
      if (!signed || !crossing.startsWith("Test signed sum ") || !crossing.includes("Reduced extensions ")) {
        return { ...step, reason: crossing };
      }
      return signedResult({ ...step, reason: crossing
        .replace(/Reduced extensions (.+?): radicands >=0; slopes in (\S+) signed \(([-+, ]+)\) >=0, one >0\. Signed principal sum strictly increases\./,
          "Reduced $1: radicands>=0; signed ($3) slopes in $2 >=0, one >0: principal S strictly increases.")
        .replace(/W strictly decreases on each side of the pole (\S+)\. The difference strictly increases on each branch, tending to \+infinity from the left and -infinity from the right at the pole\./,
          "Pole $1: W strictly decreases, S-W strictly increases per branch (+infinity left, -infinity right).")
        .replaceAll(/the principal roots ([-\d, /]+) have signed sum /g, "principal roots $1: S=")
        .replace(/Signed sum-W has sign of (\S+); keep guards and holes\.$/, "sign(S-W)=sign($1); keep guards & holes.") }, reductions);
    }
    if (rule === "original_recheck") {
      if (signed && signedReplays.has(reason)) return { ...step, reason: signedReplays.get(reason) };
      return { ...step, reason: reason
        .replace("Recompute the signed crossing and check the original signed order on every defined cell.",
          "Recompute signed crossing; test original order on all defined cells.")
        .replace("Independent replay: all cells, even omissions.", "Independent replay incl. omissions.") };
    }
    if (rule === "radical_sign" || rule === "cross_term_sign") {
      return { ...step, reason: reason.replace(/the sum is strictly larger \((true|false)\)\.$/, "sum larger ($1).") };
    }
    if (rule === "original_domain") {
      const { exclusions } = report;
      const prefix = `Keep all assumptions and original guards: ${exclusions.join("; ")}. `;
      const short = "Keep all assumptions and original guards: see exclusions. ";
      if (reason.startsWith(prefix) && Buffer.byteLength(prefix) > short.length &&
          evidence.exclusions?.length === exclusions.length && exclusions.every((s, i) => s === evidence.exclusions[i])) {
        return { ...step, reason: (signed ? "Assumptions; see exclusions. " : short) + reason.slice(prefix.length) };
      }
    }
    // Only shorten the crossing preamble. Leave cancellation, pole branches,
    // anchors and the signed cut verbatim, including reflected coordinates.
    if ((rule === "sqrt_four_sum" || rule === "sqrt_five_sum") && reason.includes("On the reduced extensions for ")) {
      return { ...step, reason: reason
        .replace(/On the reduced extensions for (\S+)>=(\S+), affine slopes in \1 are nonnegative with one positive, so the sum strictly increases\./,
          "Reduced extensions, $1>=$2: affine slopes >=0, one >0; sum strictly increases.")
        .replace(/([WJ]) has derivative numerator (-?\d+); (W|sqrt\(J\)) is nonincreasing where defined/,
          "$1' numerator $2; $3 nonincreasing where defined") };
    }
    return step;
  });
  // A sum has an ordered run of identical guard checks, one per operand.
  // Keep the target (domain_j), any other metadata and distinct checks
  // separate. Expand results in insertion order to {rule,result,reason,checked}.
  const guards = [];
  for (const name of "uvwik") {
    const step = trace.derivation[1 + guards.length];
    if (step?.rule !== `domain_${name}` || step.checked !== true || step.reason !== "Radicand>=0." ||
        typeof step.result !== "string" || Object.keys(step).length !== 4) break;
    guards.push(step);
  }
  if (guards.length >= 3) {
    trace.derivation.splice(1, guards.length, {
      rule: "radicand_domains", reason: guards[0].reason, checked: true,
      results: Object.fromEntries(guards.map(({ rule, result }) => [rule, result])),
    });
    // A string in the ordered domain prefix is the exact claim of
    // domain_u,v,w,i,k respectively. Keep one slot per input so later
    // reduction references (including long norm cuts) never move.
    if (signed && trace.reductionDefaults && guards.every(({ rule, result }, i) => {
      const row = trace.reductions[i];
      return row?.rule === rule && row.claim === result && Object.keys(row).length === 2;
    })) {
      trace.domainRules = "uvwik".slice(0, guards.length);
      for (let i = 0; i < guards.length; i++) trace.reductions[i] = guards[i].result;
    }
  }
}

// Import only solver-owned subgoals. A declared verdict is not enough:
// every edge must lead to checked evidence, never back to the target.
function dependencies(evidence, goals, unresolved, nestedClaim) {
  // A reduction describes another comparison, not proof that it was solved.
  // Only explicit, replayed dependency rows can become subgoals.
  const rows = evidence.dependencies ?? [];
  const nodes = new Map();
  let valid = true;
  for (const row of rows) {
    if (typeof row.id !== "string" || !/^dep:.+/.test(row.id) || nodes.has(row.id) ||
        !Array.isArray(row.dependsOn) || !row.dependsOn.every(key => typeof key === "string")) {
      unresolved.add("Invalid or duplicate solver dependency.");
      valid = false;
      continue;
    }
    nodes.set(row.id, { ...row });
  }
  const closed = new Map();
  function visit(id) {
    if (closed.has(id)) return closed.get(id);
    const row = nodes.get(id);
    if (!row) return false;
    // A second visit before this node closes is a cycle.
    closed.set(id, false);
    const missing = row.dependsOn.filter(key => !visit(key));
    if (row.status === "established" && !missing.length && evidence.rechecked === true) {
      closed.set(id, true);
      return true;
    }
    if (row.status !== "open") {
      row.status = "open";
      row.reason = missing.length ? `Missing, cyclic or open dependencies: ${missing.join(", ")}.`
        : "Dependency not rechecked.";
    }
    unresolved.add(`${row.id}: ${row.reason}`);
    return false;
  }
  let last = rows.at(-1)?.id;
  if (nestedClaim !== undefined) {
    const root = nodes.get(last);
    if (root) visit(last);
    if (root?.claim !== nestedClaim || !root.dependsOn.length || closed.size !== nodes.size) {
      unresolved.add("Broken nested dependency chain from subproblem to original claim.");
      valid = false;
      last = undefined;
    }
  }
  for (const [id, row] of nodes) {
    if (!visit(id)) valid = false;
    goals.set(id, row);
  }
  return { valid, last };
}

// The domain and the mathematical target belong to the original problem.
// Neither an external label nor an audit of a proposed chain can settle them.
export function resolutionReport(input, result, chain) {
  const { problem, parameter, budget, steps } = input;
  const { variables, domain, quantifier, claim, assumptions, obligations } = problem;
  const { evidence, attempts, method } = result;
  let { targetStatus, stopReason } = result;
  let rechecked = result.rechecked === true && evidence.rechecked === true;
  const exclusions = result.exclusions ?? evidence.exclusions ?? [];
  const problemId = result.problemId ?? evidence.problemId ?? null;
  if (input.problemId !== undefined && problemId !== input.problemId) {
    throw new Error("problemId does not match the supplied problem or could not be checked.");
  }
  if (steps && !chain) {
    chain = { status: "unsupported", reason: "No step audit for this target." };
  }
  const chainStatus = chain?.status ?? "not_supplied";
  const failedChain = chain && chainStatus !== "exact_equivalence";
  const unresolved = new Set([...obligations, ...(result.unresolved ?? evidence.unresolved ?? [])]);
  const goals = new Map((result.goals ?? []).map(row => [row.id, { ...row }]));
  function goal(id, status, reason, extra) {
    goals.set(id, { ...goals.get(id), id, status, reason, ...extra });
  }
  const nested = method === "dependent_solve" && decisive(targetStatus);
  const { valid, last } = nested || evidence.dependencies?.length
    ? dependencies(evidence, goals, unresolved, nested ? claim : undefined) : { valid: true };
  // The original real partition is exhaustive, but it isn't a second
  // replay. Preserve that distinction instead of setting rechecked on it.
  const partitioned = method === "obligations" && evidence.targetStatus === targetStatus &&
    goals.get("domain")?.eligibleCells > 0 && goals.get("completeness")?.status === "established";
  let settled = decisive(targetStatus) && valid && (rechecked || partitioned);
  let reason = result.reason ?? evidence.reason ?? goals.get("target")?.reason;
  if (!goals.has("domain")) {
    const eligible = result.eligible ?? settled;
    goal("domain", eligible ? "established" : "open", eligible
      ? "Nonempty."
      : "Show feasibility with guards.");
  }
  if (exclusions.length && !goals.has("guards")) {
    goal("guards", settled ? "established" : "open", settled
      ? "All kept."
      : "Check original exclusions.");
  }
  if (parameter && !goals.has("branches")) {
    goal("branches", settled ? "established" : "open", settled
      ? `${evidence.branches.length} cells incl. degree changes.`
      : "Check all admitted cells and degeneracies.");
  }
  if (!goals.has("completeness") && (quantifier === "solve" ||
      (quantifier === "forall" ? targetStatus !== "refuted" : targetStatus !== "established"))) {
    goal("completeness", settled ? "established" : "open", settled
      ? "All eligible inputs."
      : "Cover all eligible inputs, not just samples.");
  }
  const required = new Set(goals.get("target")?.dependsOn);
  for (const id of ["domain", "guards", "branches", "completeness"]) if (goals.has(id)) required.add(id);
  if (last) required.add(last);
  const open = [...required].filter(id => goals.get(id)?.status !== "established");
  if (decisive(targetStatus) && (!settled || open.length)) {
    settled = rechecked = false;
    targetStatus = "incomplete";
    stopReason = "uncertainty";
    reason = open.length ? `Open dependencies: ${open.join(", ")}.` : "Target dependencies not fully checked.";
  }
  goal("target", targetStatus, reason ?? "Original target undecided.", { dependsOn: [...required] });
  if (!settled) unresolved.add(goals.get("target").reason);
  if (chain) {
    const failure = chain.firstFailure;
    const at = failure?.from && failure?.to ? ` ${failure.from}..${failure.to}` : "";
    const cause = failure?.reason ?? chain.reason;
    const why = failedChain
      ? `Chain${at}: ${chainStatus}${cause && cause !== chainStatus ? `: ${cause}` : "."}`
      : "Domain and set preserved.";
    goal("chain", failedChain ? chainStatus : "established", why);
    if (failedChain) unresolved.add(why);
    const suffix = chain.unverifiedSuffix ?? chain.uncheckedSteps;
    if (suffix) {
      const boundary = suffix.unsupportedStep ? ` (unsupported step ${suffix.unsupportedStep})` : "";
      const reason = `Unchecked steps ${suffix.from}..${suffix.to ?? suffix.through}${boundary}: ${suffix.reason}`;
      goal("chain:suffix", "open", reason);
      unresolved.add(reason);
    }
  }
  obligations.forEach((label, i) => goal(`label:${i + 1}`, "open", label, { label }));
  let status = settled ? result.status ?? targetStatus : targetStatus;
  if (status === "established" && (unresolved.size || failedChain || !settled)) status = "incomplete";
  const report = {
    status, targetStatus, chainStatus, problemId, domain, quantifier, variables, claim, assumptions,
    exclusions, ...(parameter && { parameter }), scope: result.scope ?? evidence.scope,
    method, budget, goals: [...goals.values()], attempts, stopReason, evidence,
    ...(chain && { chain }), unresolved: [...unresolved], rechecked,
  };
  report.solution = explainResolution(report);
  const ordinary = steps && !parameter && domain === "real" && quantifier === "solve" &&
    variables.length === 1 && attempts[0]?.method === "recover_chain";
  if (ordinary) {
    shareTransitions(chain);
    if (input.returnJSON) shareAudit(chain);
    const fix = chain.recovery;
    if (fix?.rechecked === true && prefixReasons.has(fix.reason)) fix.reason = prefixReasons.get(fix.reason);
  }
  const radical = method === "compound_solve" && evidence.method?.startsWith("sqrt_");
  if (rechecked && settled && evidence.status === "solved" && (radical || (ordinary && method === "construct"))) {
    shareSolvedTrace(report, radical, input.returnJSON);
  }
  // Only ordinary chains start with the recovery audit. Share exact input
  // text after explanation, never a normalized comparison or a proof step.
  if (ordinary && (method === "construct" || method === "obligations") && Buffer.byteLength(claim) >= 256) {
    for (const key of ["expression", "claim"]) {
      if (evidence[key] !== claim) continue;
      if (report.evidence === evidence) report.evidence = { ...evidence };
      delete report.evidence[key];
      report.evidence[`${key}Ref`] = "result.claim";
    }
  }
  shareSolverMetadata(report, radical || (ordinary && method === "construct"));
  // Omitting the isolators, guards or the failed chain would change the
  // meaning of the answer. Never return a truncated mathematical result.
  let json, bytes;
  if (input.returnJSON === "brief") {
    // Both objects are nonempty. Joining their members replaces `}{` with
    // one comma. Count the full trace before projecting it, but encode the
    // shared solution, chain and input only once.
    const { goals, attempts, evidence, ...answer } = report;
    json = JSON.stringify(answer);
    bytes = Buffer.byteLength(json) + Buffer.byteLength(JSON.stringify({ goals, attempts, evidence })) - 1;
  } else {
    json = JSON.stringify(report);
    bytes = Buffer.byteLength(json);
  }
  if (bytes >= 64000) {
    throw new Error("Resolution exceeds the report size limit. Simplify without dropping guards or obligations.");
  }
  // Brief already skips exact duplicates. Project the original solver fields
  // only after counting the same full trace as every other report mode.
  if (input.returnJSON === "brief") {
    const { reductionDefaults, reductions, domainRules, unresolved } = report.evidence;
    report.evidence = reductionDefaults ? { ...evidence, reductionDefaults, reductions, domainRules } : evidence;
    if (unresolved === undefined && evidence.unresolved !== undefined) {
      if (report.evidence === evidence) report.evidence = { ...evidence };
      delete report.evidence.unresolved;
    }
  }
  return input.returnJSON ? { result: report, json } : report;
}
