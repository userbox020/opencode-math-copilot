import assert from "node:assert/strict";
import test from "node:test";
import { compute } from "../lib/compute.js";
import { compoundSolve } from "../lib/compound-solve.js";
import { construct } from "../lib/construct.js";
import { explainResolution } from "../lib/explain-resolution.js";
import { recoverChain } from "../lib/recover-chain.js";
import { resolve } from "../lib/resolve.js";
import { resolutionReport } from "../lib/resolve-goals.js";

const problem = { variables: ["x"], domain: "real", quantifier: "solve", claim: "x^2=1" };
const run = input => compute({}, { operation: "resolve", ...input });

function read(request) {
  const raw = run(request);
  assert.ok(raw.startsWith("{") && Buffer.byteLength(raw) < 74000, raw.slice(0, 240));
  return JSON.parse(raw);
}

function checkBrief(input, full = read(input)) {
  const brief = read({ ...input, report: "brief" });
  const { omitted, next, ...summary } = brief.evidence;
  assert.equal(brief.operation, "resolve");
  assert.deepEqual(summary, full.evidence);
  assert.match(next, /report: "evidence".*not a formal proof/);
  const { goals, attempts, evidence, ...answer } = full.result;
  const { goals: kept, evidence: details, ...projected } = brief.result;
  assert.deepEqual(projected, answer);
  assert.deepEqual(kept, goals.filter(goal => goal.status !== "established" || goal.feasibility));
  assert.deepEqual(omitted, { attempts: attempts.length, establishedGoals: goals.length - kept.length, solverTrace: true });
  for (const key of ["cellCount", "eligibleCellCount"]) {
    assert.equal(details[key], evidence[key] === summary[key] ? undefined : evidence[key], key);
  }
  assert.equal(details.method, evidence.method === answer.method ? undefined : evidence.method);
  const soleVariable = answer.variables.length === 1 && answer.variables[0] === evidence.variable;
  assert.equal(details.variable, soleVariable ? undefined : evidence.variable);
  for (const key of ["interpretation", "solutionCells", "roots", "rootPolynomial", "emptyDomain", "branches",
    "substitution", "undefinedCells", "tuples", "parameters", "solution", "witness", "counterexample", "obligations"]) {
    assert.deepEqual(details[key], evidence[key], key);
  }
  for (const key of ["derivation", "attempts", "chain", "certificate"]) assert.ok(!(key in details));
  return brief;
}

function reports(input) {
  const full = read(input);
  assert.deepEqual(read({ ...input, report: "evidence" }), full);
  checkBrief(input, full);
  const { scope, ...facts } = full.result;
  assert.equal(full.operation, "resolve");
  assert.equal(full.evidence.kind, "resolve");
  assert.ok(scope && full.evidence.scope === scope);
  assert.ok(typeof facts.solution === "string" && facts.solution.trim());
  assert.ok(facts.evidence && Array.isArray(facts.unresolved));
  assert.ok(["established", "refuted", "incomplete", "unsupported"].includes(facts.status));
  const compact = read({ ...input, report: "compact" });
  const bundled = read({ ...input, report: "bundle" });
  for (const output of [compact, bundled]) {
    assert.deepEqual(output.evidence, full.evidence);
    assert.deepEqual(output.result, facts);
  }
  const { constraints, established, unresolved } = bundled.bundle;
  assert.equal(constraints.problemId, facts.problemId);
  assert.equal(constraints.budget, facts.budget);
  assert.equal(constraints.parameter, facts.parameter);
  assert.deepEqual(unresolved, facts.unresolved);
  for (const key of ["status", "chainStatus", "targetStatus", "method", "rechecked", "stopReason"]) {
    assert.equal(established[key], facts[key]);
  }
  assert.deepEqual(established.goals, facts.goals.map(({ id, status }) => ({ id, status })));
  assert.equal(established.goalCount, facts.goals.length);
  assert.equal(established.attemptCount, facts.attempts.length);
  assert.equal(established.recheckedCount, facts.attempts.filter(row => row.rechecked === true).length);
  assert.equal(established.eligibleCellCount, facts.evidence.eligibleCellCount);
  assert.equal(established.cellCount, facts.evidence.cellCount);
  return facts;
}

test("resolve accepts either input form and preserves answers in every mode", () => {
  const { problemId } = JSON.parse(compute({}, { operation: "problem", problem })).result;
  const bound = reports({ problem, problemId, budget: 1 });
  assert.equal(bound.problemId, problemId);
  assert.equal(bound.status, "established");
  assert.equal(bound.evidence.solutionCells.length, 2);
  const radical = reports({ expression: "sqrt(t+2)=t", variable: "t", assumptions: ["t>=0"], budget: 4 });
  assert.equal(radical.status, "established");
  assert.equal(radical.evidence.solutionCells.length, 1);
  const parameter = reports({ expression: "a*x=1", parameter: "a" });
  assert.equal(parameter.status, "established");
  assert.ok(parameter.evidence.branches.length > 1);
  const universal = reports({ problem: { ...problem, variables: ["x", "y"], quantifier: "forall",
    claim: "x+y>=0", assumptions: ["x>=0", "y>=0"] } });
  assert.equal(universal.status, "established");
  assert.equal(reports({ problem: { ...problem, quantifier: "forall" } }).status, "refuted");
  assert.equal(reports({ expression: "sqrt(log(x))=0" }).status, "unsupported");
});

test("brief and full explain four principal roots against W or sqrt(J) in the correct order", () => {
  const sum = "sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)";
  for (const [expression, target] of [[`${sum}<=4`, "W"], [`sqrt(16)>=${sum}`, "sqrt(J)"]]) {
    const input = { expression, assumptions: ["x<3"] };
    const full = read(input);
    const { solution, evidence, targetStatus } = full.result;
    assert.equal(targetStatus, "established");
    assert.equal(evidence.method, "sqrt_four_sum");
    assert.equal(checkBrief(input, full).result.solution, solution);
    assert.ok(solution.includes(expression) && solution.includes(`target ${target}`));
    assert.match(solution, /restrictions: x<3/);
    assert.match(solution, /x >= 0; 1 >= 0/);
    const guard = evidence.derivation.find(step => step.rule === (target === "W" ? "radical_sign" : "domain_j"));
    assert.ok(guard.checked && guard.reason);
    assert.equal(guard.result, target === "W" ? "4>=0" : "16>=0");
    if (target === "W") assert.match(solution, /sum <= W.*W < 0.*false/);
    else assert.match(solution, /16 >= 0/);
    const reduction = evidence.derivation.find(step => step.rule === evidence.method);
    assert.ok(reduction.checked && solution.includes(reduction.result));
    assert.match(solution, /Reduced extensions, x>=0: affine slopes >=0, one >0; sum strictly increasing/);
    assert.ok(solution.includes(`${target === "W" ? "W" : "J"}' numerator 0; ${target} nonincreasing where defined with no interior pole.`));
    assert.ok(solution.includes(`At x=1, the principal roots 1, 1, 1, 1 sum to 4=${target}.`));
    assert.match(solution, /Sum-target has sign of \(x-\(1\)\); keep guards and holes/);
    // Even for a reversed input the crossing compares sum minus target to zero.
    assert.ok(reduction.reason.includes(`sum to 4=${target}`));
    assert.match(reduction.reason, /sum minus target has the sign of \(x-\(1\)\)/);
    assert.match(reduction.result, /^x<=1(?:\/1)?$/);
    const replay = evidence.derivation.find(step => step.rule === "original_recheck");
    assert.ok(evidence.rechecked && replay.checked && replay.reason && replay.checkedCells === evidence.cellCount);
    assert.ok(solution.includes(`Rechecked all ${replay.checkedCells} cells: ${replay.included} kept.`));
    assert.match(solution, /Final answer: x in \[0, 1\]/);
  }
});

function restoreReductions(trace) {
  const { domainRules, reductionDefaults, reductions } = trace;
  if (domainRules) assert.match(domainRules, /^uvw(?:i(?:k)?)?$/);
  return reductions.map((row, i) => {
    if (i < domainRules?.length) {
      assert.equal(typeof row, "string");
      row = { rule: `domain_${domainRules[i]}`, claim: row };
    }
    return { ...reductionDefaults, ...row };
  });
}

const stock = {
  collect_terms: "LHS-RHS on domain.",
  clear_denominator_square: "Scale by D²>0; keep holes.",
  quadratic: "Root count by discriminant.",
  factor_split: "Check product; keep guards.",
  linear: "Check product; keep guards.",
  original_recheck: "Repartition all with guards.",
};

function restoreStep(trace, row) {
  const { signRows, truthRows, resultRef, ...step } = row;
  if (signRows || truthRows) {
    assert.equal(step.rule, "sign_chart");
    assert.equal(step.checked, true);
    assert.ok(!step.signs && !step.truth && !(signRows && truthRows));
    const codes = signRows ? { "-": -1, "0": 0, "+": 1, "?": null } : { T: true, F: false, "?": null };
    const rows = (signRows ?? truthRows).split(" ").map(text => [...text].map(c => {
      assert.ok(Object.hasOwn(codes, c));
      return codes[c];
    }));
    assert.equal(rows.length, step.cells);
    step[signRows ? "signs" : "truth"] = rows;
  }
  if (trace.ruleDefaults && step.checked && !("reason" in step) && Object.hasOwn(stock, step.rule)) {
    step.reason = stock[step.rule];
    if (step.rule === "collect_terms") step.denominator ??= "1";
  }
  if (resultRef) {
    const [, index] = /^reductions\[(\d+)\]\.claim$/.exec(resultRef);
    assert.equal(trace.reductions[index].rule, step.rule);
    assert.ok(!("result" in step));
    step.result = trace.reductions[index].claim;
  }
  if (trace.method === "sqrt_signed_sum" && step.checked) step.reason = restoreSignedReason(step);
  return step;
}

function restoreSignedReason({ rule, reason }) {
  if (rule === "original_domain") return reason.replace(/^Assumptions; see exclusions\. /,
    "Keep all assumptions and original guards: see exclusions. ");
  if (rule === "target_zero" && ["Guard W; either sign.", "Keep W's original guards and zeros; either sign is allowed."].includes(reason)) {
    return "Keep W guards, zeros and both signs.";
  }
  if (rule === "sign_chart") return reason.replace(/^Sturm: claim(, assumptions)?; \?=undefined\.$/,
    (_, assumptions) => `Sturm cells: claim${assumptions ? ", then assumptions" : ""}; null=undefined.`);
  if (rule === "original_recheck") {
    const original = new Map([
      ["Crossing & raw order wherever defined.", "Recompute signed crossing; test original order on all defined cells."],
      ["Raw guards & cancellation; reverse N-D*S with sign(D).",
        "Verify cancellations against raw fractions and guards; rebuild N-D*S, eliminate roots in reverse order and restore the signed denominator."],
      ["Raw factors & guards; rebuild domain, reverse roots pointwise.",
        "Verify factor witnesses against raw fractions and guards; rebuild the finite domain and eliminate principal roots in reverse order at each defined point."],
      ["Raw factors & guards; reverse on all leaf cuts, match -sign(D)*sign(N-D*S) wherever defined.",
        "Verify factor witnesses against raw fractions and guards; rebuild N-D*S in reverse elimination order with every leaf cut. Compare -sign(D)*sign(N-D*S) with the forward order on every defined cell."],
    ]).get(reason.replace(/^Replay all: /, ""));
    return original ? original + " Independent replay incl. omissions." : reason;
  }
  if (rule !== "sqrt_signed_sum") return reason;
  const order = /^(Signed residual:|Finite signed domain:|Complete signed chart:) S [!<>=]+ W=N\/D/.exec(reason);
  if (!order) return reason
    .replace(/Reduced (.+?): radicands>=0; signed \(([-+, ]+)\) slopes in (\S+) >=0, one >0: principal S strictly increases\./,
      "Reduced extensions $1: radicands >=0; slopes in $3 signed ($2) >=0, one >0. Signed principal sum strictly increases.")
    .replace(/Pole (\S+): W strictly decreases, S-W strictly increases per branch \(\+infinity left, -infinity right\)\./,
      "W strictly decreases on each side of the pole $1. The difference strictly increases on each branch, tending to +infinity from the left and -infinity from the right at the pole.")
    .replaceAll(/principal roots ([-\d, /]+): S=/g, "the principal roots $1 have signed sum ")
    .replace(/sign\(S-W\)=sign\((\S+)\); keep guards & holes\.$/, "Signed sum-W has sign of $1; keep guards and holes.");
  if (order[1] === "Signed residual:") return order[0] +
    ". Off holes use sign(D)*sign(D*S-N). Split A+sqrt(F)B recursively: check zeros and like signs first; " +
    "for opposite signs use sign(A)*sign(A^2-F*B^2). The norm cut is necessary for equality, not sufficient or equivalent. " +
    "Order is constant between cuts by continuity. Check repeated norm zeros; never assume a sign flip.";
  if (order[1] === "Finite signed domain:") return order[0] +
    ". Without assumptions the reduced quadratic domain is nonempty with no open interval. " +
    "Identify every point by a vanishing radicand numerator and its derivative sign. Off original holes, sign(S-W)=sign(D)*sign(D*S-N). " +
    "For principal roots in A+sqrt(F)B check zeros and like signs first; for opposite signs use sign(A)*sign(A^2-F*B^2). " +
    "Replay with raw factor witnesses and reverse elimination.";
  return order[0] + " with the signed sum on the left. Off original holes, sign(S-W)=sign(D)*sign(D*S-N). " +
    "The identically zero norm is inconclusive. Cut at all roots of nonzero recursive polynomials so every leaf sign is fixed on each cell. " +
    "In A+sqrt(F)B the principal root is nonnegative: a zero term leaves the other sign, like signs agree, " +
    "and opposite signs give sign(A)*sign(A^2-F*B^2). Replay N-D*S by reverse elimination from the raw fractions and guards.";
}

test("grouped principal-root checks restore the ordered operand guards, separately from the target", () => {
  for (const claim of [
    "sqrt(x+1)-sqrt(4-x)+sqrt(x+9)<=2",
    "sqrt(100)>=sqrt(x+1)+sqrt(x+4)+sqrt(x+9)+sqrt(x+16)",
    "sqrt(x+4)+sqrt(x+1)+sqrt(x+9)+sqrt(x+16)+sqrt(x+25)>=15",
  ]) {
    const input = { problem: { ...problem, claim, assumptions: ["x<=8"] } };
    const raw = compoundSolve(input);
    const { evidence, targetStatus } = reports(input);
    assert.equal(targetStatus, "established");
    assert.equal(evidence.derivation[1].rule, "radicand_domains");
    const restored = evidence.derivation.map(row => restoreStep(evidence, row)).flatMap(step => {
      if (step.rule !== "radicand_domains") return [step];
      const { reason, checked, results } = step;
      assert.equal(reason, "Radicand>=0.");
      return Object.entries(results).map(([rule, result]) => ({ rule, result, reason, checked }));
    });
    const data = ({ reason, ...step }) => step;
    assert.deepEqual(restored.map(data), raw.derivation.map(data));
    const brief = read({ ...input, report: "brief" }).result.evidence;
    for (const trace of [brief, evidence]) {
      assert.deepEqual(restoreReductions(trace), raw.reductions);
      for (const key of ["solutionCells", "rootPolynomial", "roots"]) assert.deepEqual(trace[key], raw[key]);
    }
  }
});

test("signed chart rows and referenced cuts round-trip through every projection without moving reductions", () => {
  for (const claim of [
    "sqrt(4+5*(x-47))+sqrt(16-12*(x-47))-sqrt(9-8*(x-47))-sqrt(25+11*(x-47))=-2",
    "sqrt(4+2*x)+sqrt(9-3*x)+sqrt(16+12*x)-sqrt(36-6*x)-sqrt(9+12*x)<=0",
    "sqrt(1)+sqrt(x+3)-sqrt(4-x)>=x/2",
    "sqrt(x)-sqrt(10-x)+sqrt(x+3)=0",
    `sqrt(x)-sqrt(10-x)+sqrt(x+3)=(x-1)${"+0".repeat(35)}`,
  ]) {
    const input = { problem: { ...problem, claim, assumptions: ["x>-50", "x!=2"] } };
    const direct = resolve(input);
    assert.equal(direct.targetStatus, "established");
    assert.ok(direct.evidence.derivation.some(row => row.truth));
    assert.ok(direct.evidence.reductions.every(row => row.rule && row.claim));
    const raw = compoundSolve(input);
    for (const report of ["evidence", "compact", "bundle", "brief"]) {
      const { result } = read({ ...input, report });
      const trace = result.evidence;
      assert.equal(result.solution, direct.solution);
      assert.deepEqual(restoreReductions(trace), raw.reductions);
      assert.deepEqual(trace.roots, raw.roots);
      assert.deepEqual(trace.solutionCells, raw.solutionCells);
      if (report === "brief") {
        assert.equal(trace.derivation, undefined);
        continue;
      }
      assert.ok(trace.derivation.some(row => row.truthRows?.includes("?")));
      if (claim.includes("x-47")) {
        assert.equal(trace.domainRules, "uvwi");
        assert.ok(trace.derivation.some(row => row.resultRef));
      }
      if (claim.startsWith("sqrt(1)")) assert.equal(trace.domainRules, undefined);
      if (claim.endsWith("+0")) {
        assert.ok(trace.derivation.find(row => row.rule === "target_zero").resultRef);
        assert.doesNotMatch(explainResolution(result), /Zero test only: undefined/);
      }
      assert.deepEqual(trace.derivation.map(row => restoreStep(trace, row)), direct.evidence.derivation);
      assert.match(explainResolution(result), /Final answer:/);
    }
  }
});

test("G186: the affine signed chart keeps target zeros, kinks and assumption cuts without a norm", () => {
  // |x| + 3 = x + 3. The target zero at -3 does not decide the comparison;
  // the kink at 0 must be in the chart.
  const claim = "sqrt(x^2)+sqrt(36)-sqrt(9)=x+3";
  const input = { problem: { ...problem, claim, assumptions: ["x!=1"] } };
  const full = read(input), brief = checkBrief(input, full);
  const raw = compoundSolve(input);
  const { evidence: trace, solution } = full.result;
  assert.equal(full.result.targetStatus, "established");
  assert.equal(trace.method, "sqrt_signed_sum");
  assert.ok(full.result.rechecked && trace.rechecked);
  const order = trace.derivation.find(step => step.rule === trace.method);
  assert.ok(order.checked && !("result" in order) && !("resultRef" in order));
  assert.match(order.reason, /^Affine signed chart: S = W=N\/D\. /);
  assert.ok(solution.includes(order.reason));
  assert.doesNotMatch(`${order.reason}\n${solution}`, /\bnorm\b|necessary for equality|sign flip|0=0|undefined\./i);
  assert.match(solution, /Final answer: x in \[0, 1\) ∪ \(1, \+infinity\)\.$/);
  assert.deepEqual(trace.roots.map(root => root.point), [["-3", "1"], ["0", "1"], ["1", "1"]]);
  const chart = restoreStep(trace, trace.derivation.at(-2));
  assert.deepEqual(chart.truth, [[false, true], [false, true], [false, true], [true, true],
    [true, true], [true, false], [true, true]]);
  const replay = trace.derivation.at(-1);
  assert.equal(replay.rule, "original_recheck");
  assert.ok(replay.checked);
  assert.match(replay.reason, /raw fractions and guards.*N-D\*S.*reverse.*-sign\(D\)\*sign\(N-D\*S\)/);
  assert.deepEqual([trace.cellCount, trace.eligibleCellCount, replay.checkedCells, replay.included, replay.omitted], [7, 6, 7, 3, 4]);
  assert.deepEqual(trace.derivation.map(row => restoreStep(trace, row)), resolve(input).evidence.derivation);
  assert.ok(!raw.reductions.some(row => row.rule === trace.method));
  for (const result of [full.result, brief.result]) {
    assert.deepEqual(result.exclusions, raw.exclusions);
    assert.deepEqual(restoreReductions(result.evidence), raw.reductions);
    assert.deepEqual(result.evidence.roots, raw.roots);
    assert.deepEqual(result.evidence.solutionCells, raw.solutionCells);
  }
});

test("G182: a non-affine zero norm uses a complete signed chart, not a candidate equality cut", () => {
  const claim = "sqrt(x^2+1)-sqrt(x^2+1)+sqrt(x^2)=x";
  const input = { problem: { ...problem, claim, assumptions: ["x!=1"] } };
  const full = read(input), brief = checkBrief(input, full);
  const { evidence: trace, solution } = full.result;
  assert.equal(full.result.targetStatus, "established");
  assert.equal(trace.method, "sqrt_signed_sum");
  assert.ok(full.result.rechecked && trace.rechecked);
  const order = trace.derivation.find(step => step.rule === trace.method);
  assert.ok(order.checked && !("result" in order) && !("resultRef" in order));
  assert.match(order.reason, /^Complete signed chart: S = W=N\/D.*zero norm.*inconclusive/i);
  assert.match(solution, /zero norm.*inconclusive/i);
  assert.doesNotMatch(`${order.reason}\n${solution}`, /norm cut|necessary for equality|sign flip|0=0|undefined\./i);
  assert.match(solution, /Final answer: x in \[0, 1\) ∪ \(1, \+infinity\)\.$/);
  assert.deepEqual(trace.derivation.map(row => restoreStep(trace, row)), resolve(input).evidence.derivation);
  const raw = compoundSolve(input);
  assert.ok(!raw.reductions.some(row => row.rule === trace.method));
  for (const result of [full.result, brief.result]) assert.deepEqual(restoreReductions(result.evidence), raw.reductions);
});

test("G179: full and brief retain finite signed claims, excluded ties and distinct empty outcomes", () => {
  const y = "(x-2639)", f = `${y}^2-2`;
  const claim = `${y}=sqrt(${f})-sqrt(${f})+sqrt(2-${y}^2)-sqrt(2-${y}^2)+sqrt(${y}^2)`;
  for (const [condition, eligible, included] of [["x>2639", 1, true], ["x<2639", 1, false], ["x=2639", 0, false]]) {
    const input = { problem: { ...problem, claim, assumptions: [condition] } };
    const full = read(input), brief = checkBrief(input, full);
    const { result, evidence: summary } = full;
    const { evidence } = result;
    assert.equal(result.claim, claim);
    assert.deepEqual(result.assumptions, [condition]);
    assert.equal(result.status, eligible ? "established" : "incomplete");
    assert.equal(result.targetStatus, result.status);
    assert.equal(result.rechecked, true);
    assert.equal(summary.eligibleCellCount, eligible);
    assert.equal(evidence.emptyDomain, !eligible);
    const pair = evidence.roots.filter(t => t.claim !== null);
    assert.deepEqual(pair.map(t => [t.claim, ...t.assumptions]), [[false, condition === "x<2639"], [true, included]]);
    assert.deepEqual(evidence.solutionCells, included ? [{ kind: "root", root: pair[1].id }] : []);
    const chart = restoreStep(evidence, evidence.derivation.find(row => row.rule === "sign_chart"));
    assert.deepEqual(chart.truth.filter(row => row[0] !== null), pair.map(t => [t.claim, ...t.assumptions]));
    const raw = compoundSolve(input);
    if (eligible) assert.deepEqual(evidence.derivation.map(row => restoreStep(evidence, row)), resolve(input).evidence.derivation);
    for (const trace of [evidence, brief.result.evidence]) assert.deepEqual(restoreReductions(trace), raw.reductions);
  }
});

const inputFields = ["expression", "variable", "assumptions", "exclusions"];

function inputBytes(trace) {
  return Buffer.from(JSON.stringify(inputFields.map(key => trace[key])));
}

function restoreInputs({ evidence, claim, variables, assumptions, exclusions }) {
  const { expressionRef, ...trace } = evidence;
  if (expressionRef !== undefined) assert.equal(expressionRef, "result.claim");
  return { expression: claim, variable: variables[0], assumptions, exclusions, ...trace };
}

test("planner and solver metadata restore independently of a submitted failure", () => {
  for (const [claim, verdict] of [
    ["(x^2-49)/(x-7)=0", "domain_changed"],
    ["x^2<=7", "refuted"],
    ["sqrt(x+1)-sqrt(4-x)+sqrt(x+9)<=2", "not_supplied"],
    ["sqrt((x^2-4)/(x-2))+sqrt(x+5)+sqrt(x+10)+sqrt(x+17)<=10", "not_supplied"],
  ]) {
    const radical = claim.includes("sqrt");
    const input = { problem: { ...problem, claim, assumptions: ["x<=8", "x > -9"] },
      ...(!radical && { steps: [claim, "x=-7", "x=5", "x=4"] }) };
    const raw = (radical ? compoundSolve : construct)({ problem: input.problem });
    const full = read(input).result;
    assert.equal(full.targetStatus, "established");
    assert.equal(full.chainStatus, verdict);
    if (!radical) assert.ok(full.unresolved.length && full.chain.firstFailure.witness);
    for (const mode of ["evidence", "compact", "bundle", "brief"]) {
      const { evidence: summary, result } = read({ ...input, report: mode });
      assert.ok(!("method" in summary));
      assert.equal(result.method, radical ? "compound_solve" : "construct");
      for (const key of ["claim", "assumptions", "variables", "exclusions", "status", "targetStatus",
        "chainStatus", "unresolved", "problemId", "rechecked", "solution", "chain"]) {
        assert.deepEqual(result[key], full[key], key);
      }
      const trace = result.evidence;
      assert.equal(trace.method, raw.method);
      assert.ok(!("scope" in trace) && !("unresolved" in trace));
      assert.equal(summary.scope, full.scope);
      assert.deepEqual(trace.unresolved ?? [], raw.unresolved);
      for (const key of inputFields) assert.ok(!(key in trace), `${mode}: ${key}`);
      assert.deepEqual(inputBytes(restoreInputs(result)), inputBytes(raw));
      for (const key of ["cellCount", "eligibleCellCount"]) assert.equal(summary[key], raw[key]);
      for (const key of ["emptyDomain", "solutionCells", "rootPolynomial", "roots"]) assert.deepEqual(trace[key], raw[key]);
      if (mode === "brief") {
        assert.equal(result.attempts, undefined);
        assert.equal(trace.derivation, undefined);
        assert.equal(summary.omitted.attempts, full.attempts.length);
        assert.equal(summary.omitted.solverTrace, true);
        continue;
      }
      const rendered = explainResolution(result);
      assert.ok(rendered.includes("Final answer:") && rendered.includes(result.claim));
      for (const guard of result.exclusions) assert.ok(rendered.includes(guard), guard);
      const comparisons = rows => rows.filter(row => row.comparison).map(row => row.comparison);
      assert.deepEqual(comparisons(trace.derivation), comparisons(raw.derivation));
      assert.equal(trace.rechecked, raw.rechecked);
      const selected = result.attempts.filter(row => row.selected);
      assert.equal(selected.length, 1);
      assert.equal(selected[0].method, result.method);
      assert.equal(selected[0].rechecked, raw.rechecked);
      for (const rule of ["sign_chart", "original_recheck"]) {
        const data = rows => rows.filter(row => row.rule === rule).map(({ reason, ...row }) => row);
        assert.equal(data(trace.derivation).length, 1);
        assert.deepEqual(data(trace.derivation.map(row => restoreStep(trace, row))), data(raw.derivation));
      }
    }
  }
});

test("submitted input defaults preserve normalized text, ordered overrides and the explicit long claim reference", () => {
  const claim = `t${"\u3000".repeat(90)}=5`;
  const input = { problem: { ...problem, variables: ["t"], claim, assumptions: ["t<8", "t>-1"] },
    steps: [claim, "t=4"] };
  const original = construct({ problem: input.problem });
  const standalone = read({ problem: input.problem }).result;
  assert.deepEqual(inputBytes(standalone.evidence), inputBytes(original));
  const logarithms = { problem: { ...problem, claim: "log(x-1)+log(x+1)=log(8)", assumptions: ["x<8"] } };
  const other = read(logarithms).result;
  assert.equal(other.method, "compound_solve");
  assert.deepEqual(inputBytes(other.evidence), inputBytes(compoundSolve(logarithms)));
  for (const report of ["evidence", "compact", "bundle", "brief"]) {
    const { result } = read({ ...input, report });
    assert.deepEqual(inputBytes(restoreInputs(result)), inputBytes(original));
    assert.ok(!("expression" in result.evidence));
    assert.equal(result.evidence.expressionRef, report === "brief" ? undefined : "result.claim");
    if (report !== "brief") {
      assert.equal(result.evidence.derivation[0].comparison, original.derivation[0].comparison);
      assert.notEqual(result.evidence.derivation[0].comparison, claim);
    }
  }

  const problemWithHoles = { ...problem, claim: "(x+1)/(x-2)=0", assumptions: ["x<8", "1/(x+3)>0"], obligations: [] };
  const steps = [problemWithHoles.claim, "x=4"];
  const request = { problem: problemWithHoles, steps, budget: 3 };
  const solved = read(request).result;
  const raw = construct({ problem: problemWithHoles });
  assert.ok(raw.exclusions.length >= 2);
  const overrides = { expression: raw.derivation[0].comparison, variable: "y",
    assumptions: [...raw.assumptions].reverse(), exclusions: [...raw.exclusions].reverse() };
  for (const key of inputFields) {
    const evidence = { ...raw, [key]: overrides[key] };
    assert.notDeepEqual(evidence[key], raw[key]);
    const projected = resolutionReport(request, { ...solved, status: undefined, evidence },
      recoverChain({ problem: problemWithHoles, steps }));
    const wire = JSON.parse(JSON.stringify(projected));
    assert.deepEqual(wire.evidence[key], overrides[key]);
    assert.deepEqual(inputBytes(restoreInputs(wire)), inputBytes(evidence));
    for (const other of inputFields) if (other !== key) assert.ok(!(other in wire.evidence));
  }
});

test("brief shares the escaped answer and preserves the replayed nested comparison", () => {
  const label = 'Check 界: "},\\"evidence\\":{"';
  const input = { problem: { ...problem, claim: "exp(exp((x+19)/(x-8)))=exp(exp(7))",
    assumptions: ["x>2"], obligations: [label] } };
  const full = read(input);
  const { evidence, goals, targetStatus } = full.result;
  assert.equal(targetStatus, "established");
  assert.ok(evidence.rechecked && evidence.dependencies.length >= 2);
  for (const [i, row] of evidence.dependencies.entries()) {
    const step = evidence.derivation[evidence.dependencies.length - i - 1];
    assert.deepEqual(goals.find(goal => goal.id === row.id), row);
    assert.ok(step.checked && step.reason && step.reason === row.reason);
    if (i) assert.equal(step.result, evidence.dependencies[i - 1].claim);
  }
  const brief = checkBrief(input, full);
  assert.deepEqual(brief.result.unresolved, [label]);
  assert.match(brief.result.solution, /Final answer: x in \{25\/2\}/);
});

test("four-root prose keeps exact answer bounds and links other cuts to both reports", () => {
  const input = { expression: "sqrt(3*x+8)+sqrt(4*x+11)+sqrt(5*x+16)+sqrt(6*x+17)<19" };
  const full = read(input);
  const { solution, evidence, targetStatus } = full.result;
  const brief = checkBrief(input, full);
  assert.equal(targetStatus, "established");
  assert.equal(brief.result.solution, solution);
  assert.ok(evidence.rootPolynomial.length > 1 && evidence.roots.filter(r => r.lower && r.upper).length > 1);
  const right = evidence.solutionCells.at(-1).upper;
  const endpoint = evidence.roots.find(r => r.id === right);
  assert.ok(endpoint.lower && endpoint.upper);
  assert.ok(solution.includes(`${right} in (`) && solution.includes(`Final answer: x in [-8/3, ${right}).`));
  assert.match(solution, /other isolators: result\.evidence\.roots/);
  for (const step of evidence.derivation.filter(s => ["radical_sign", "cross_term_sign", "sqrt_four_sum"].includes(s.rule))) {
    assert.ok(step.checked && step.reason && solution.includes(step.result));
    if (step.rule === "sqrt_four_sum") {
      assert.ok(solution.includes(step.reason.split(" E uses signed P;")[0]));
      assert.match(solution, /Signed P for E; scales D,M,R: P\^2,P\^4,P\^8/);
      assert.match(solution, /Equality needs R=0; continuity fixes order \(not E,D,M signs\) between cuts on domain/);
    }
  }
  const replay = evidence.derivation.find(s => s.rule === "original_recheck");
  assert.ok(replay.checked && replay.checkedCells === replay.included + replay.omitted);
  assert.ok(solution.includes(`Rechecked all ${replay.checkedCells} cells: ${replay.included} kept.`));
});

test("the checked result, original verdict and replay remain distinct in both reports", () => {
  const expression = "4*x=8";
  for (const steps of [[expression, "x=2"], [expression, "x=1", "x=7"]]) {
    const { result } = checkBrief({ expression, steps });
    const { solution, chain, status, targetStatus } = result;
    assert.equal(targetStatus, "established");
    assert.match(solution, /LHS-RHS signs: -0\+/);
    assert.match(solution, /Final answer: x in \{2\}/);
    if (steps.length === 2) {
      assert.equal(status, "established");
      assert.match(solution, /Overall and target: established; supplied chain: exact_equivalence/);
    } else {
      assert.equal(status, "incomplete");
      assert.equal(chain.status, "refuted");
      assert.ok(solution.includes(chain.recovery.steps.at(-1)));
      assert.match(solution, /does not validate the original chain/);
      assert.match(solution, /First residual issue: 2 → 3/);
      assert.match(solution, /All 2 corrected transitions equivalent on fresh audit/);
      assert.match(solution, /Overall: incomplete; target: established; supplied chain: refuted/);
    }
  }
});

test("a later repair names the restart without repeating the unchanged prefix", () => {
  const steps = ["3*x+9=39", "3*x=30", "6*x=60", "9*x=90", "x=5", "x=6"];
  const { result } = checkBrief({ expression: steps[0], steps });
  const { solution, chain } = result;
  assert.equal(chain.recovery.restartAt, 4);
  assert.deepEqual(chain.recovery.steps.slice(0, -1), steps.slice(0, 4));
  assert.ok(chain.recovery.rechecked && solution.includes(`Rechecked fix after step 4: ${chain.recovery.steps.at(-1)}`));
  assert.equal(solution.split(steps[0]).length, 2);
  assert.doesNotMatch(solution, /6\*x=60/);
  assert.match(solution, /First failure: 4 → 5/);
  assert.match(solution, /does not validate the original chain/);
  assert.match(solution, /First residual issue: 5 → 6/);
  assert.match(solution, /All 5 corrected transitions equivalent on fresh audit/);
  assert.match(solution, /Overall: incomplete; target: established; supplied chain: refuted/);
});

function chartDefaults({ cellCount, eligibleCellCount }) {
  return { direction: "equivalent", checkedCount: cellCount, eligibleCount: eligibleCellCount,
    excludedCount: cellCount - eligibleCellCount, undefinedCount: 0, domainChangeCount: 0, lostCount: 0, gainedCount: 0 };
}

// Decode the optional audit layer before exercising all existing sparse
// chart, cell reference, edit and reason checks against recoverChain.
function restoreAudit(input) {
  if (!input.auditDefaults) return input;
  const { auditDefaults, ...chain } = structuredClone(input);
  assert.equal(auditDefaults, true);
  const { recovery, replay, iteration } = chain;
  assert.equal(iteration.status, "exact_equivalence");
  assert.equal(iteration.rechecked, true);
  if (chain.scope === "Real cells under assumptions; fixes neither validate nor solve.") {
    chain.scope = "Real-cell test: same domain and solutions under assumptions. Fixes neither validate input nor solve the target.";
  } else if (chain.scope === "Real cells; fixes neither validate nor solve.") {
    chain.scope = "Real-cell domain & solution test. Fixes neither validate input nor solve the target.";
  }
  for (const stage of [recovery, replay, iteration]) {
    const base = stage === iteration ? recovery : chain;
    [stage.cellCount, stage.eligibleCellCount] = stage.coverage ?? [base.cellCount, base.eligibleCellCount];
    delete stage.coverage;
  }
  recovery.checkedTransitions = recovery.restartAt;
  replay.checkedTransitions = chain.transitions.length;
  for (const chart of [chain, replay]) {
    const f = chart.firstFailure;
    chart.verifiedPrefixLength = f.from;
    f.status = chart.status;
    if (chart === chain) {
      const link = { ...chartDefaults(chain), ...chain.transitionDefaults, ...chain.transitions[f.from - 1] };
      assert.equal(link.status, f.status);
      for (const key of ["lostCount", "gainedCount", "undefinedCount", "domainChangeCount"]) {
        if (link[key]) f[key] = link[key];
      }
    }
    const { kind, cell } = f.witness;
    const [before, after] = { lost: [true, false], gained: [false, true],
      domain_change: [null, false], undefined: [null, null] }[kind];
    f.witness = { before, after, ...f.witness };
    if (cell?.root) {
      const { root: [lower, upper, polynomial], ...rest } = cell;
      f.witness.cell = { kind: "root", lower, upper, polynomial, ...rest };
    } else if (cell?.sample && !cell.kind) cell.kind = "interval";
  }
  return chain;
}

function restoreFailure(chart, original) {
  const { firstFailure } = chart;
  const fields = chartDefaults(chart);
  for (const key of Object.keys(fields)) if (key in firstFailure) assert.notEqual(firstFailure[key], fields[key]);
  const failure = { ...fields, reason: firstFailure.status, ...firstFailure };
  if (failure.witness?.cellRef) {
    const { cellRef, ...witness } = failure.witness;
    assert.equal(cellRef, "result.chain.firstFailure.witness.cell");
    assert.ok(original.witness.cell && !("cell" in witness));
    failure.witness = { ...witness, cell: original.witness.cell };
  }
  return failure;
}

const originalPrefixReasons = new Map([
  ["Collect & clear; keep guards.", "Collect terms and clear denominators; keep guards."],
  ["Scale by denom²; keep guards.", "Multiply by the denominator squared; keep guards."],
  ["Square: same zeros & guards.", "Squaring preserves zeros; keep guards."],
  ["Cube: same signs, zeros & guards.", "Cubing preserves sign and zeros; keep guards."],
  ["Factor linear; don't cancel.", "Extract a linear factor without cancelling it."],
  ["Isolate; flip if coeff<0.", "Isolate; reverse order for a negative coefficient."],
  ["Clear on domain; move constant.", "Clear denominators on the original domain and move the constant across."],
  ["Move constant; cube (strictly increasing).", "Move the constant across and cube both sides; cubing is strictly increasing."],
]);

function checkSubmitted(steps, budget) {
  const input = { problem: { ...problem, claim: steps[0], assumptions: ["x>-4"] }, steps };
  const raw = recoverChain(input);
  const { chain: wire, evidence, stopReason, problemId, chainStatus, targetStatus, status } = reports({ ...input, budget });
  const chain = restoreAudit(wire);
  assert.ok(problemId && problemId === raw.problemId);
  assert.equal(chainStatus, raw.status);
  assert.equal(targetStatus, budget === 1 ? "incomplete" : "established");
  assert.equal(status, raw.status === "exact_equivalence" ? targetStatus : "incomplete");
  if (budget === 1) {
    assert.equal(stopReason, "budget");
    assert.deepEqual(evidence, wire);
    assert.deepEqual(restoreAudit(evidence), chain);
  }
  if (!raw.transitions.length) {
    assert.deepEqual(chain, raw);
    return chain;
  }
  const { problemIdRef, transitionDefaults, transitions, scope, ...rest } = chain;
  assert.equal(problemIdRef, "result.problemId");
  assert.ok(!("problemId" in chain));
  rest.problemId = problemId;
  assert.match(scope, /Real-cell test: same domain and solutions under assumptions/);
  if (raw.recovery) assert.match(scope, /neither validate input nor solve the target/);
  if (raw.unverifiedSuffix) assert.ok(scope.includes(`steps 1..${raw.transitions.length + 1} only`));
  const base = chartDefaults(chain);
  const defaults = { ...base, ...transitionDefaults };
  for (const [key, value] of Object.entries(transitionDefaults ?? {})) {
    assert.notEqual(value, base[key]);
    assert.ok(raw.transitions.filter(row => row[key] === value).length >= 2);
  }
  for (const row of transitions) {
    assert.ok(!("from" in row) && !("to" in row));
    for (const key of Object.keys(defaults)) {
      if (key in row) assert.notEqual(row[key], defaults[key]);
    }
  }
  if (raw.firstFailure?.direction) rest.firstFailure = restoreFailure(chain);
  for (const key of ["recovery", "replay"]) {
    if (!raw[key]?.steps?.length) continue;
    const { format, replacement, ...stage } = chain[key];
    const index = key === "recovery" ? stage.restartAt : stage.replacedStep - 1;
    const original = raw[key].steps;
    const edit = { format: "submitted_edit", replacement: original[index] };
    const saved = Buffer.byteLength(JSON.stringify({ steps: original })) - Buffer.byteLength(JSON.stringify(edit));
    if (saved < 32) {
      assert.ok(!("format" in chain[key]) && !("replacement" in chain[key]));
      continue;
    }
    assert.deepEqual({ format, replacement }, edit);
    assert.ok(!("steps" in stage));
    const lines = key === "recovery" ? steps.slice(0, stage.restartAt).concat(replacement) : [...steps];
    if (key === "replay") lines[stage.replacedStep - 1] = replacement;
    rest[key] = { ...stage, steps: lines };
  }
  if (raw.replay?.firstFailure?.direction) {
    rest.replay = { ...rest.replay, firstFailure: restoreFailure(chain.replay, chain.firstFailure) };
  }
  if (originalPrefixReasons.has(rest.recovery?.reason)) {
    assert.equal(rest.recovery.rechecked, true);
    rest.recovery = { ...rest.recovery, reason: originalPrefixReasons.get(rest.recovery.reason) };
  }
  const restored = transitions.map((row, i) => ({ ...base, ...transitionDefaults, from: i + 1, to: i + 2, ...row }));
  assert.deepEqual({ ...rest, scope: raw.scope, transitions: restored }, raw);
  return chain;
}

test("multi-edit wire defaults recover both audits and checked derivations, including null overrides", () => {
  for (const steps of [
    ["(x-3)*(x+2)/(x-1)=0", "2*(x-3)*(x+2)/(x-1)=0", "(x-3)*(x+2)=0", "x=3", "x=-2", "(x+2)*(x-3)/(x-1)=0"],
    ["x^2<=6", "2*x^2<=12", "x<2", "x^2<6", "x^2-6<=0"],
    ["(x-1)*(x+2)=0", "x^2+x-2=0", "(x-1)*(x+2)/(x-1)=0", "x=1", "x^2+x=2"],
  ]) {
    const input = { problem: { ...problem, claim: steps[0], assumptions: ["x>-4"] }, steps };
    const direct = resolve(input);
    const checked = checkSubmitted(steps, 3);
    assert.deepEqual(checked, direct.chain);
    assert.ok(direct.evidence.derivation.some(row => row.signs));
    for (const report of ["evidence", "compact", "bundle", "brief"]) {
      const { result } = read({ ...input, report });
      assert.equal(result.chain.auditDefaults, true);
      assert.deepEqual(restoreAudit(result.chain), direct.chain);
      assert.equal(result.solution, direct.solution);
      if (report !== "brief") {
        const trace = result.evidence;
        assert.equal(trace.ruleDefaults, true);
        assert.ok(trace.derivation.some(row => row.signRows));
        assert.deepEqual(trace.derivation.map(row => restoreStep(trace, row)), direct.evidence.derivation);
        assert.match(explainResolution(result), /First failure: 2 → 3/);
      }
    }
  }
});

test("checked rule defaults do not overwrite other reasons, obligations or unmatched chart coverage", () => {
  const steps = ["x^2=1", "x=1", "x=4", "x^2-1=0"];
  const input = { problem: { ...problem, assumptions: [], obligations: ["Recheck external condition"] },
    budget: 3, steps, returnJSON: "evidence" };
  const solved = resolve({ steps, expression: steps[0] });
  const raw = construct({ expression: steps[0] });
  const custom = "Independent check: keep both boundary cases.";
  raw.derivation[0].reason = custom;
  const projected = resolutionReport(input, { ...solved, evidence: raw },
    recoverChain({ steps, problem: { ...problem, assumptions: [] } }));
  const trace = JSON.parse(projected.json).evidence;
  assert.equal(trace.ruleDefaults, true);
  assert.equal(trace.derivation[0].reason, custom);
  assert.equal(trace.derivation[0].denominator, "1");
  const chain = recoverChain({ steps, problem: { ...problem, assumptions: [] } });
  chain.replay.checkedTransitions++;
  const { json } = resolutionReport(input, { ...solved, evidence: raw }, chain);
  const result = JSON.parse(json);
  assert.equal(result.chain.auditDefaults, undefined);
  assert.equal(result.chain.replay.checkedTransitions, steps.length);
  assert.equal(result.evidence.derivation[0].reason, custom);
  assert.ok(result.unresolved.includes(input.problem.obligations[0]));
});

test("ordinary transition defaults reconstruct the submitted audit across modes and budgets", () => {
  const valid = checkSubmitted(["x=2", "2*x=4", "x-2=0", "3*x=6"], 2);
  assert.equal(valid.transitionDefaults.status, "exact_equivalence");
  assert.deepEqual(valid.transitions, [{}, {}, {}]);
  const mixed = ["x=2", "x=1", "2*x=2", "x-1=0", "3*x=3", "sin(x)=0"];
  const below = checkSubmitted(mixed.slice(0, 4), 2);
  assert.ok(!("status" in (below.transitionDefaults ?? {})));
  assert.equal(below.transitions[1].status, "exact_equivalence");
  const shared = checkSubmitted(mixed, 4);
  assert.deepEqual(checkSubmitted(mixed, 1), shared);
  assert.equal(shared.transitionDefaults.status, "exact_equivalence");
  assert.equal(shared.transitions[0].status, "refuted");
  assert.equal(shared.firstFailure.status, "refuted");
  assert.equal(shared.unverifiedSuffix.from, 6);
  const steps = ["(x^2-1)/(x-1)=0", "x+1=0", "x=1", "x=2", "sin(x)=0"];
  const chain = checkSubmitted(steps, 3);
  assert.deepEqual(checkSubmitted(steps, 1), chain);
  assert.equal(chain.unverifiedSuffix.from, 5);
  assert.ok(chain.firstFailure.witness && chain.replay.firstFailure.witness);
  assert.ok(chain.transitions[0].undefinedCount && chain.transitions[0].domainChangeCount);
  assert.ok(chain.transitions[1].lostCount && chain.transitions[1].gainedCount);
  assert.ok(chartDefaults(chain).excludedCount > 0);
  assert.ok(chain.recovery.steps && chain.replay.steps);
  const distinct = checkSubmitted(["x=2", "x=7", "x=3", "x=4"], 2);
  assert.notEqual(chartDefaults(distinct).checkedCount, distinct.replay.cellCount);
  assert.notEqual(chartDefaults(distinct).eligibleCount, distinct.replay.eligibleCellCount);
  assert.deepEqual(distinct.transitionDefaults, { status: "refuted", lostCount: 1, gainedCount: 1 });
  const short = checkSubmitted(["x=2", "x=7", "x=3"], 2);
  assert.equal(restoreFailure(short).checkedCount, short.cellCount);
  assert.ok(short.replay.firstFailure.witness);
  checkSubmitted(["x=2", "2*x=4", "x-2=0", "3*x=6", "sin(x)=0"], 3);
  checkSubmitted(["x=2", "sin(x)=0"], 1);
});

test("sparse outcomes keep zero overrides and replay shares only an identical witness cell", () => {
  const steps = ["x=2", "x=7", "x=1", "x=3", "x=3"];
  const mixed = checkSubmitted(steps, 3);
  assert.deepEqual(mixed.transitionDefaults, { lostCount: 1, gainedCount: 1, status: "refuted" });
  assert.deepEqual(mixed.transitions.at(-1), { lostCount: 0, gainedCount: 0, status: "exact_equivalence" });
  const original = mixed.firstFailure.witness.cell, residual = mixed.replay.firstFailure.witness.cell;
  assert.deepEqual(original.point, residual.point);
  assert.notDeepEqual(original, residual);
  const same = checkSubmitted(["x=0", "x=1", "x=1"], 3);
  assert.ok(same.firstFailure.witness.cell);
  assert.equal(same.replay.firstFailure.witness.cellRef, "result.chain.firstFailure.witness.cell");
  assert.deepEqual(checkSubmitted(["x=0", "x=1", "x=1"], 1), same);
  const long = checkSubmitted(Array.from({ length: 10 }, (_, i) => `x=${i}`), 2);
  assert.equal(long.transitions.length, 9);
  assert.deepEqual(long.transitions, Array.from({ length: 9 }, () => ({})));
});

test("noncanonical submitted links retain both endpoints on every row", () => {
  const steps = ["x=2", "2*x=4", "3*x=6", "4*x=8"];
  const input = { problem: { ...problem, claim: steps[0], assumptions: [], obligations: [] }, steps, budget: 1 };
  const result = read(input).result;
  for (const changed of [{ from: 1 }, { to: 4 }]) {
    const chain = recoverChain({ problem: input.problem, steps });
    Object.assign(chain.transitions[1], changed);
    const original = structuredClone(chain.transitions);
    const projected = resolutionReport(input, { ...result, evidence: chain }, chain).chain;
    assert.ok(projected.transitions.every(row => "from" in row && "to" in row));
    assert.deepEqual(projected.transitions.map((row, i) => ({
      ...chartDefaults(projected), ...projected.transitionDefaults, from: i + 1, to: i + 2, ...row,
    })), original);
  }
});

test("manual explanation still locates the submitted and replay failures after projection", () => {
  const steps = ["x=2", "2*x=4", "x=7", "x=3"];
  const result = read({ expression: steps[0], steps }).result;
  const { chain } = result;
  assert.ok(chain.transitions.every(row => !("from" in row) && !("to" in row)));
  const endpoints = ({ firstFailure }) => [firstFailure.from, firstFailure.to];
  assert.deepEqual(endpoints(chain), [2, 3]);
  assert.deepEqual(endpoints(chain.replay), [3, 4]);
  for (const text of [result.solution, explainResolution(result)]) {
    assert.match(text, /First failure: 2 → 3/);
    assert.match(text, /First residual issue: 3 → 4/);
    assert.match(text, /supplied chain: refuted/);
  }
});

test("submitted edits independently save at least 32 serialized UTF-8 bytes per stage", () => {
  const padded = bytes => "x=2" + "\u3000".repeat(Math.floor((bytes - 3) / 3)) + " ".repeat(bytes % 3);
  const wrong = "x=1" + "\u3000".repeat(400);
  // One unchanged line of 58/59 bytes yields 31/32 bytes net. With two
  // unchanged lines, another pair of quotes and comma also disappear.
  for (const size of [58, 59]) {
    const chain = checkSubmitted([padded(size), wrong], 2);
    assert.ok(!chain.replay);
    assert.equal(chain.recovery.format, size === 59 ? "submitted_edit" : undefined);
  }
  for (const suffix of [52, 53, 1024]) {
    const chain = checkSubmitted(["x=2", wrong, padded(suffix)], 3);
    assert.ok(chain.recovery.steps);
    assert.equal(chain.replay.format, suffix >= 53 ? "submitted_edit" : undefined);
    assert.equal(chain.replay.rechecked, true);
  }
  const escaped = checkSubmitted(["x=2", wrong, "sin(x)=0", "\t".repeat(22) + '"\\'], 2);
  assert.ok(escaped.recovery.steps && escaped.replay.format === "submitted_edit");
  assert.equal(escaped.replay.unverifiedSuffix.from, 3);
  const steps = [padded(512), wrong, "x=2", "x=9", "sin(x)=0"];
  const chain = checkSubmitted(steps, 4);
  assert.deepEqual(checkSubmitted(steps, 1), chain);
  assert.equal(chain.recovery.format, "submitted_edit");
  assert.equal(chain.replay.format, "submitted_edit");
  assert.equal(chain.replay.firstFailure.to, 4);
  assert.equal(chain.iteration.unverifiedSuffix.from, 5);
  assert.equal(chain.iteration.rechecked, false);
  const late = checkSubmitted(["x=2", padded(60), "2*x=4", wrong, "x=2"], 3);
  assert.equal(late.recovery.restartAt, 3);
  assert.equal(late.replay.replacedStep, 4);
});

test("long ordinary chains share only identical solver input after 256 UTF-8 bytes", () => {
  for (const [source, method, key] of [
    ["(x^2-1)/(x-1)=0", "construct", "expression"],
    // Clearing the denominator would exceed degree 32; use the original partition.
    ["x^17/(x-1)^16=0", "obligations", "claim"],
  ]) {
    const ref = `${key}Ref`;
    for (const bytes of [255, 256]) {
      const space = "\u3000".repeat(75) + " ".repeat(bytes - source.length - 225);
      const claim = source.replace("=", `${space}=`);
      const base = { problem: { ...problem, claim, assumptions: ["x>-3"], obligations: ["Check units"] } };
      const original = read(base).result;
      assert.equal(original.method, method);
      assert.equal(original.evidence[key], claim);
      assert.ok(!(ref in original.evidence));
      const input = { ...base, steps: [claim, "x=2"] };
      const full = reports(input);
      const brief = read({ ...input, report: "brief" }).result;
      assert.equal(full.method, method);
      assert.equal(full.problemId, original.problemId);
      assert.ok(full.exclusions.length && full.chain.firstFailure.witness);
      assert.ok(full.unresolved.includes("Check units"));
      assert.equal(brief.claim, claim);
      assert.ok(!(key in brief.evidence) && !(ref in brief.evidence));
      if (bytes < 256) {
        assert.deepEqual(full.evidence, original.evidence);
      } else {
        const { [ref]: path, ...rest } = full.evidence;
        assert.equal(path, "result.claim");
        assert.ok(!(key in rest));
        assert.deepEqual({ ...rest, [key]: brief.claim }, original.evidence);
        if (method === "construct") {
          const normalized = rest.derivation.find(step => step.source === "claim" && step.comparison);
          assert.ok(normalized && normalized.comparison !== claim);
        }
      }
    }
  }
});

test("brief retains the cancelled pole and cuts at least 40% of rational solve bytes", t => {
  const input = { expression: "(x^2-16)/(x-4)=0" };
  const full = read(input);
  const brief = checkBrief(input, full);
  assert.equal(full.result.evidence.variable, "x");
  assert.ok(full.result.evidence.cellCount > full.result.evidence.eligibleCellCount);
  assert.ok(brief.result.exclusions.length);
  assert.equal(brief.result.evidence.solutionCells.length, 1);
  const bytes = output => Buffer.byteLength(JSON.stringify(output));
  t.diagnostic(`UTF-8 bytes: evidence ${bytes(full)}, brief ${bytes(brief)}`);
  assert.ok(bytes(brief) <= 0.6 * bytes(full));
});

test("open targets and unsupported audits retain guards and diagnoses in smaller reports", () => {
  let fullBytes = 0, briefBytes = 0;
  for (const input of [
    { expression: "sin(x)=1" }, { expression: "sqrt(log(x))=0" },
    { expression: "sqrt(x)=1", assumptions: ["x<0"] },
    { expression: "sqrt(x)=1", steps: ["sqrt(x)=1", "x=1"] },
    { expression: "1/x=0", steps: ["1/x=0", "2/x=0", "f(x)=0"] },
  ]) {
    const full = read(input), brief = checkBrief(input, full);
    const { targetStatus, chainStatus, exclusions, goals, unresolved } = brief.result;
    assert.ok(unresolved.length && goals.every(goal => goal.reason));
    if (input.steps) {
      assert.equal(targetStatus, "established");
      assert.equal(chainStatus, "unsupported");
      assert.ok(exclusions.length && goals.some(goal => goal.id === "chain"));
      assert.ok(full.result.evidence.derivation.some(step => step.rule === "original_recheck" && step.checked && step.reason));
    } else {
      assert.equal(targetStatus, input.assumptions ? "incomplete" : "unsupported");
      assert.ok(goals.some(goal => goal.id === "target" && unresolved.includes(goal.reason)));
    }
    fullBytes += Buffer.byteLength(JSON.stringify(full));
    briefBytes += Buffer.byteLength(JSON.stringify(brief));
  }
  // Aggregate UTF-8 sizes of these five development cases on installed G147.
  assert.ok(fullBytes <= 0.95 * 14647, `evidence: ${fullBytes} bytes`);
  assert.ok(briefBytes <= 0.95 * 10557, `brief: ${briefBytes} bytes`);
});

test("ordinary chains and radical reports save 8% per family with checked traces and answers", t => {
  // Aggregate UTF-8 bytes for these synthetic examples on installed G127 (evidence, brief).
  function measure(family, inputs, fullBytes, briefBytes) {
    let fullTotal = 0, briefTotal = 0;
    for (const item of inputs) {
      const input = Array.isArray(item) ? { expression: item[0], steps: item } : { expression: item };
      const full = read(input), brief = checkBrief(input, full);
      const { solution, targetStatus, evidence } = full.result;
      assert.equal(targetStatus, "established");
      if (input.steps) assert.equal(full.result.chainStatus === "exact_equivalence", family === "verified");
      assert.ok(evidence.derivation.some(step => step.rule === "sign_chart" && step.checked));
      assert.ok(evidence.derivation.some(step => step.rule === "original_recheck" && step.checked));
      assert.match(solution, /Rechecked all \d+ cells/);
      assert.match(solution, /^Final answer: (x in |No solution)/m);
      fullTotal += Buffer.byteLength(JSON.stringify(full));
      briefTotal += Buffer.byteLength(JSON.stringify(brief));
    }
    t.diagnostic(`${family}: ${fullTotal} evidence, ${briefTotal} brief bytes`);
    assert.ok(fullTotal <= 0.92 * fullBytes, `${family} evidence: ${fullTotal} bytes`);
    assert.ok(briefTotal <= 0.92 * briefBytes, `${family} brief: ${briefTotal} bytes`);
  }
  measure("verified", [["2*x=6", "x=3"], ["x^2=1", "(x-1)*(x+1)=0"], ["3*x+4>=1", "x>=-1"],
    ["1/x=0", "2/x=0"], ["x+3=7", "x=4", "2*x=8"]], 20461, 11748);
  measure("invalid", [["x^2=1", "x=1"], ["1/x=0", "1=0"], ["2*x=4", "x=1", "x-2=0"],
    ["2*x=4", "x=1", "x=1"], ["2*x+1<=6", "x=1", "x=1", "x=9"], ["x^2+x=6", "x=1", "x=1", "x=9"],
    ["x*(x-1)=0", "x=1", "sin(x)=0", "x=2"], ["2*x=4", "x=1", "x=1", "x=1"],
    ["-2*x<-4", "x=1", "x=1", "x=9"]], 53723, 38813);
  measure("single", ["sqrt(x+2)=x", "sqrt(x)=1", "sqrt(x)=(x-1)/(x+2)",
    "sqrt((x^2-1)/(x-1))=x", "sqrt(x+2)>x-1"], 19455, 10841);
  measure("shifted", ["sqrt(x)+1=x", "sqrt(x)+1/2=x", "sqrt(x)+x=2", "sqrt(x)-2*x<=1",
    "sqrt(x+2)+(x+1)=0"], 19469, 10746);
  measure("shifted pair", ["sqrt(x)+1=sqrt(x+1)+2", "sqrt(x)+x<sqrt(x+2)-1", "sqrt(x+3)+1=sqrt(x)+2",
    "sqrt(x+1)-1>=sqrt(x-1)", "sqrt(x)+1=sqrt(x+2)"], 22828, 12326);
  measure("compound", ["sqrt(x)+sqrt(x+1)=3", "sqrt(x)-sqrt(x-1)=1", "sqrt(x)+sqrt(x)=2",
    "sqrt(x^2)+sqrt(x+2)=2", "sqrt(x+2)-sqrt(x)=1"], 26789, 15052);
});

test("brief preserves exact endpoints, parameter cases, poles and system answers", () => {
  const exact = checkBrief({ expression: "(x^2-2)/(x-1)<=0", assumptions: ["x>-2"] }).result;
  assert.equal(exact.status, "established");
  assert.ok(exact.evidence.rootPolynomial && exact.evidence.roots.some(root => root.lower && root.upper));
  assert.ok(exact.evidence.solutionCells.some(cell => cell.open));
  for (const expression of ["(a^2-2)*x=1", "(a*x-1)/(x-1)=0"]) {
    const { result } = checkBrief({ expression, parameter: "a" });
    assert.equal(result.status, "established");
    assert.equal(result.evidence.variable, "x");
    assert.ok(result.evidence.branches.length > 1 && result.evidence.branches.every(b => b.condition));
  }
  const system = { ...problem, variables: ["x", "y"], claim: "x+y=2" };
  assert.ok(checkBrief({ problem: system }).result.evidence.parameters.length);
  assert.ok(checkBrief({ problem: { ...system, assumptions: ["x*y=1"] } }).result.evidence.solutionCells.length);
});

test("brief keeps structured answers and every open label when the explanation hits its text limit", () => {
  const assumptions = Array.from({ length: 8 }, (_, i) => `x${" ".repeat(470)}>=-${i + 2}`);
  const obligations = assumptions.map((_, i) => `${i}: ${"界".repeat(115)}`);
  const { result } = checkBrief({ problem: { ...problem, claim: "x^2<=2", assumptions, obligations } });
  assert.match(result.solution, /exceed the text limit/);
  assert.equal(result.status, "incomplete");
  assert.equal(result.targetStatus, "established");
  assert.deepEqual(result.unresolved, obligations);
  assert.ok(result.evidence.rootPolynomial && result.evidence.solutionCells.length);
});

test("the full UTF-8 limit applies before projection, even if brief would fit", () => {
  const space = "\u3000".repeat(250);
  const claim = `x${space}=1`;
  const steps = [...Array(7).fill(claim), `x${space}=2`, claim, claim];
  const obligations = Array.from({ length: 8 }, (_, i) => i + "界".repeat(118));
  const input = depth => ({ steps, problem: { ...problem, claim, obligations,
    assumptions: obligations.map((_, i) => "1/(".repeat(depth) + `x+${i + 1}` + ")".repeat(depth) + space + ">=0"),
  } });
  const near = checkBrief(input(18));
  assert.deepEqual(near.result.unresolved.slice(0, obligations.length), obligations);
  for (const report of ["evidence", "brief", "compact", "bundle"]) {
    assert.match(run({ ...input(24), report }), /^Reasoning error: Resolution exceeds the report size limit/);
  }
});

test("brief keeps first failure, recovery and unchecked suffixes for both auditors", () => {
  const ordinary = checkBrief({ problem, steps: [problem.claim, "x=1", "f(x)=1"] }).result;
  assert.ok(ordinary.chain.firstFailure && ordinary.chain.recovery && ordinary.chain.unverifiedSuffix);
  const expression = "a*x=0";
  const parameter = checkBrief({ expression, parameter: "a", steps: [expression, "x=0", "f(x)=1"] }).result;
  assert.ok(parameter.chain.firstFailure && parameter.chain.uncheckedSteps);
  for (const result of [ordinary, parameter]) {
    assert.equal(result.targetStatus, "established");
    assert.equal(result.chainStatus, "refuted");
    assert.equal(result.status, "incomplete");
    assert.ok(result.goals.some(goal => goal.id === "chain:suffix"));
  }
});

test("brief is resolve-only and does not bypass input validation", () => {
  assert.equal(run({ problem, report: "other" }), "Reasoning error: report must be evidence, compact, bundle or brief.");
  for (const operation of ["construct", "problem", "proof", "strategy"]) {
    assert.equal(compute({}, { operation, problem, report: "brief" }), "Reasoning error: report must be evidence, compact or bundle.");
  }
  for (const operation of ["solve", "choose", "verify"]) {
    assert.match(compute({}, { operation, report: "brief" }), /^Report error:/);
  }
  for (const input of [{ problem, budget: 0 }, { problem, problemId: "wrong" }, { problem, steps: ["x=1", "x=2"] }]) {
    assert.match(run(input), /^Reasoning error:/);
    assert.equal(run({ ...input, report: "brief" }), run(input));
  }
});

test("empty coverage, open labels and failed steps are not general success", () => {
  const empty = reports({ expression: "sqrt(x)=1", assumptions: ["x<0"] });
  assert.equal(empty.evidence.eligibleCellCount, 0);
  assert.notEqual(empty.targetStatus, "established");
  assert.notEqual(empty.status, "established");
  assert.ok(empty.unresolved.length);
  const label = "Check original interpretation";
  const open = reports({ problem: { ...problem, obligations: [label] } });
  assert.equal(open.status, "incomplete");
  assert.ok(open.unresolved.includes(label));
  const failed = reports({ problem, steps: [problem.claim, "x=1"] });
  assert.equal(failed.targetStatus, "established");
  assert.equal(failed.chainStatus, "refuted");
  assert.notEqual(failed.status, "established");
  assert.ok(failed.unresolved.length && failed.chain.firstFailure);
  const limited = reports({ expression: problem.claim, steps: [problem.claim, "x=1"], budget: 1 });
  assert.equal(limited.stopReason, "budget");
  assert.equal(limited.status, "incomplete");
});

test("resolve enforces strict fields, mode separation, drift checks and benchmark guards", () => {
  const expression = problem.claim;
  const problemId = "sha256:" + "0".repeat(64);
  for (const input of [
    {}, { problem, expression }, { problem, variable: "x" }, { problem, assumptions: [] },
    { expression, problemId }, { problem, problemId }, { problem, problemId: 1 },
    { problem: { ...problem, extra: true } }, { expression, steps: [expression] },
    ...[0, 5, 1.5, "1", null].map(budget => ({ expression, budget })),
    ...["", "ab", "0", null].map(parameter => ({ expression, parameter })),
    ...["domain", "ranges", "exact", "variables", "check", "timeoutMs", "verification", "evidence",
      "solution", "status", "attempts", "rechecked", "unresolved"].map(key => ({ expression, [key]: undefined })),
    { expression, report: "other" }, { expression, report: null },
  ]) assert.match(run(input), /^Reasoning error:/);
  for (const report of ["evidence", "compact", "bundle", "brief"]) {
    assert.match(compute({}, { operation: "resolve", expression, report }, { benchmark: true }), /^Reasoning error:.*benchmark/);
  }
  for (const operation of ["construct", "strategy", "problem"]) {
    assert.match(compute({}, { operation, problem, parameter: "a" }), /^Reasoning error: Unexpected field parameter/);
  }
  for (const operation of ["solve", "simplify", "check_samples"]) {
    assert.match(compute({}, { operation, expression: "x", parameter: "a" }), /^SymPy error: parameter/);
  }
  assert.match(compute({}, { operation: "choose", values: [5, 2], parameter: "a" }), /^Discrete error:/);
  assert.match(compute({}, { operation: "verify", verification: {}, parameter: "a" }), /^Verification error:/);
});
