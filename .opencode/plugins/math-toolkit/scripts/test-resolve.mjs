import assert from "node:assert/strict";
import test from "node:test";
import { compile, createCompiler } from "../lib/algebra.js";
import { fourWorkingOperands } from "../lib/compound-reduction.js";
import { compute } from "../lib/compute.js";
import { construct } from "../lib/construct.js";
import { signedCrossing, signedCrossingReplay } from "../lib/four-crossing.js";
import { arithmetic } from "../lib/polynomial.js";
import { prepareProblem } from "../lib/problem.js";
import { recoverChain } from "../lib/recover-chain.js";
import { resolve } from "../lib/resolve.js";
import { resolutionReport } from "../lib/resolve-goals.js";

const real = { variables: ["x"], domain: "real", quantifier: "solve", claim: "x^2=2" };
const parameter = { parameter: "a", expression: "(a-1)*x^2=a^2-1" };
const recovery = { expression: "(x^2-2)*(x-3)=0", steps: ["(x^2-2)*(x-3)=0", "x=3"] };

function countingCompiler() {
  const cached = createCompiler(), seen = new Map(), hits = [];
  function compiler(text, allowConstant) {
    const item = cached(text, allowConstant);
    if (seen.has(text)) {
      assert.strictEqual(item, seen.get(text));
      hits.push(text);
    } else seen.set(text, item);
    return item;
  }
  return { compiler, seen, hits };
}

test("resolve reuses compiled comparisons across construction, partition and chain checks", () => {
  const problem = { ...real, claim: "1/x=0", assumptions: ["x>=-1"] };
  const { problemId } = prepareProblem(problem);
  for (const [steps, expectedHits] of [[undefined, 4], [[problem.claim, "1=0"], 8]]) {
    const args = { problem, problemId, ...(steps && { steps }) };
    const { compiler, seen, hits } = countingCompiler();
    const result = resolve(args, compiler);
    assert.deepEqual(result, resolve(args, compile));
    assert.deepEqual(result, resolve(args));
    assert.deepEqual([...seen.keys()], [problem.claim, ...problem.assumptions, ...(steps?.slice(1) ?? [])]);
    assert.equal(hits.length, expectedHits);
    assert.equal(hits.filter(text => text === problem.assumptions[0]).length, steps ? 3 : 2);
    assert.deepEqual(result.exclusions, ["x != 0"]);
    assert.equal(result.targetStatus, "established");
    assert.equal(result.chainStatus, steps ? "domain_changed" : "not_supplied");
    assert.equal(result.status, steps ? "incomplete" : "established");
    assert.equal(result.evidence.derivation.at(-1).rule, "original_recheck");
  }
});

test("standalone compilers preserve ID binding, comparison syntax and per-call constant policy", () => {
  const problem = { ...real, claim: "x=x", assumptions: ["1=1"] };
  const steps = [problem.claim, "1=1"];
  for (const run of [resolve, construct, recoverChain]) {
    const args = run === construct ? { problem } : { problem, steps };
    const { compiler, seen, hits } = countingCompiler();
    const result = run(args, compiler);
    assert.deepEqual(result, run(args));
    assert.deepEqual(result, run(args, compile));
    assert.ok(seen.has("1=1"));
    assert.throws(() => prepareProblem(problem, undefined, compiler), /variable/);
    assert.throws(() => run({ ...args, problemId: result.problemId + "0" }, compiler), /problemId/);
    assert.ok(hits.includes("1=1"));
  }
  assert.equal(recoverChain({ problem, steps }).status, "exact_equivalence");
  const bare = recoverChain({ problem, steps: [problem.claim, "1"] });
  assert.equal(bare.status, "unsupported");
  assert.match(bare.reason, /comparison/);
});

function check(args, status = "established") {
  const result = resolve(args);
  assert.equal(result.status, status, result.solution);
  const json = JSON.stringify(result);
  assert.ok(Buffer.byteLength(json) < 64000);
  assert.deepEqual(JSON.parse(json), result);
  assert.ok(result.solution.length && result.scope.length && result.stopReason.length);
  assert.equal(result.budget, args.budget ?? 3);
  assert.ok(result.attempts.length <= result.budget);
  assert.equal(new Set(result.attempts.map(a => a.method)).size, result.attempts.length);
  for (const row of result.attempts) {
    assert.ok(row.method && row.status && row.reason);
    assert.equal(typeof row.selected, "boolean");
    assert.equal(typeof row.rechecked, "boolean");
  }
  if (result.attempts.length) assert.deepEqual(result.attempts.filter(a => a.selected).map(a => a.method), [result.method]);
  assert.ok(result.goals.some(g => g.id === "target" && g.status === result.targetStatus));
  assert.ok(result.goals.some(g => g.id === "domain"));
  assert.equal(result.chainStatus, args.steps ? result.chain.status : "not_supplied");
  if (status === "established") assert.deepEqual(result.unresolved, []);
  return result;
}

test("parameter cancellation loses the full line at the isolated exceptional parameter", () => {
  const steps = [parameter.expression, "x^2=a+1"];
  const result = check({ ...parameter, steps }, "incomplete");
  assert.equal(result.targetStatus, "established");
  assert.equal(result.chainStatus, "refuted");
  assert.equal(result.chain.firstFailure.condition, "a = 1");
  assert.deepEqual(result.variables, ["x", "a"]);
  assert.deepEqual(result.evidence.branches.map(b => b.kind), ["none", "one", "two", "all", "two"]);
  assert.ok(result.evidence.branches.every(b => b.checked));
  assert.match(result.solution, /a = 1: all real/);
  const restricted = check({ ...parameter, steps, assumptions: ["1/(a-1)!=0"] });
  assert.equal(restricted.chainStatus, "exact_equivalence");
  assert.deepEqual(restricted.exclusions, ["(a - 1) != 0"]);
  assert.ok(restricted.evidence.branches.every(b => b.kind !== "all"));
  check({ ...parameter, assumptions: ["x>=0"] }, "unsupported");
  check({ ...parameter, expression: "x^3=a" }, "unsupported");
  check({ ...parameter, assumptions: ["a<0", "a>=0"] }, "incomplete");
});

test("a recovered derivation is not retroactive validation; the budget includes the original audit", () => {
  const only = check({ ...recovery, budget: 1 }, "incomplete");
  assert.equal(only.stopReason, "budget");
  assert.equal(only.targetStatus, "incomplete");
  assert.equal(only.chainStatus, "refuted");
  assert.equal(only.attempts.length, 1);
  const result = check({ ...recovery, budget: 2 }, "incomplete");
  assert.equal(result.targetStatus, "established");
  assert.equal(result.chainStatus, "refuted");
  assert.equal(result.chain.firstFailure.lostCount, 2);
  assert.equal(result.chain.recovery.rechecked, true);
  assert.equal(result.evidence.solutionCells.length, 3);
  assert.equal(result.evidence.roots.filter(r => r.lower && r.upper).length, 2);
  assert.ok(result.evidence.rootPolynomial);
  assert.match(result.solution, /refuted/);
  const changed = check({ expression: "1/x=0", steps: ["1/x=0", "1=0"] }, "incomplete");
  assert.equal(changed.chainStatus, "domain_changed");
  assert.deepEqual(changed.exclusions, ["x != 0"]);
  assert.equal(check({ expression: "2*x=6", steps: ["2*x=6", "x=3"] }).chainStatus, "exact_equivalence");
  assert.throws(() => resolve({ ...recovery, steps: ["x=3", "x=3"] }), /first step/i);
});

function unchecked(result, from, to, match) {
  const suffix = result.chain.unverifiedSuffix ?? result.chain.uncheckedSteps;
  assert.deepEqual([suffix.from, suffix.to ?? suffix.through], [from, to]);
  assert.match(suffix.reason, match);
  const detail = result.unresolved.find(s => s.includes(`Unchecked steps ${from}..${to}`));
  assert.ok(detail?.includes(suffix.reason));
  assert.ok(result.goals.some(g => g.id === "chain:suffix" && g.status === "open" && g.reason === detail));
}

test("ordinary prefix verdict, recovery and independent target survive unsupported syntax and chart limits", () => {
  const expression = "x*(x-1)=0";
  for (const [suffix, reason] of [["sin(x)=0", /Unsupported word/], ["x=(", /parenthesis/i], ["x^25=1", /degree exceeds 24/]]) {
    const steps = [expression, "x=1", suffix, "x=2"];
    const bad = check({ expression, steps, budget: 2 }, "incomplete");
    assert.equal(bad.targetStatus, "established");
    assert.equal(bad.chainStatus, "refuted");
    assert.equal(bad.chain.firstFailure.to, 2);
    assert.equal(bad.chain.recovery.rechecked, true);
    assert.equal(bad.evidence.solutionCells.length, 2);
    assert.deepEqual(bad.attempts.map(a => a.method), ["recover_chain", "construct"]);
    unchecked(bad, 3, 4, reason);
    const sound = check({ expression, assumptions: ["x!=0"], steps }, "incomplete");
    assert.equal(sound.targetStatus, "established");
    assert.equal(sound.chainStatus, "unsupported");
    assert.equal(sound.chain.verifiedPrefixLength, 2);
    assert.deepEqual(sound.chain.transitions.map(t => t.status), ["exact_equivalence"]);
    unchecked(sound, 3, 4, reason);
  }
  const only = check({ expression, steps: [expression, "x=1", "sin(x)=0"], budget: 1 }, "incomplete");
  assert.equal(only.chainStatus, "refuted");
  assert.equal(only.targetStatus, "incomplete");
  assert.equal(only.stopReason, "budget");
  unchecked(only, 3, 3, /Unsupported word/);
  assert.throws(() => resolve({ expression, steps: ["x=1", "sqrt(x)=1"] }), /first step/i);
});

test("parameter prefix verdict and cuts survive rejected steps with one shared attempt", () => {
  for (const [expression, second, suffix, reason] of [
    ["ax=a", "x=1", "sqrt(x)=1", /Unsupported word/],
    ["ax=a", "x=1", "x=(", /parenthesis/i],
    ["x=0", "x=a^16", "a^10*x=1", /degree|limit/i],
  ]) {
    for (const valid of [false, true]) {
      const steps = [valid ? second : expression, second, suffix, "x=42"];
      const result = check({ expression: steps[0], parameter: "a", steps, budget: 1 }, "incomplete");
      assert.equal(result.targetStatus, "established");
      assert.equal(result.chainStatus, valid ? "unsupported" : "refuted");
      assert.equal(result.chain.checkedTransitions, 1);
      assert.equal(result.chain.uncheckedSteps.unsupportedStep, 3);
      assert.deepEqual(result.chain, result.evidence.chain);
      if (!valid) {
        assert.equal(result.chain.firstFailure.to, 2);
        if (expression === "ax=a") {
          assert.equal(result.chain.firstFailure.condition, "a = 0");
          assert.ok(result.evidence.branches.some(b => b.condition === "a = 0" && b.kind === "all"));
        }
      }
      unchecked(result, 3, 4, reason);
    }
  }
});

test("an ambiguous declared call ends the audit, even when its product would be equivalent", () => {
  for (const input of [{ expression: "x=1" }, { expression: "f*x=f", parameter: "f" }]) {
    const { expression } = input;
    const call = input.parameter ? "f(x)=f" : "x(1)=1";
    for (const prefix of [[expression], [expression, expression], [expression, "x=2"]]) {
      const steps = [...prefix, call, "x=3"];
      const result = check({ ...input, steps }, "incomplete");
      assert.equal(result.targetStatus, "established");
      assert.equal(result.chainStatus, prefix[1] === "x=2" ? "refuted" : "unsupported");
      unchecked(result, prefix.length + 1, steps.length, /ambiguous/i);
    }
  }
  const expression = "x=1";
  const earlier = check({ expression, steps: [expression, "2x=2", "sin(x)=0", "x(1)=1"] }, "incomplete");
  unchecked(earlier, 3, 4, /Unsupported word/);
  assert.throws(() => resolve({ expression, steps: ["x=2", "x(1)=1"] }), /first step/i);
  const mismatch = check({ expression: "f*x=f", parameter: "f", steps: ["x=2", "f(x)=f"] }, "incomplete");
  unchecked(mismatch, 1, 2, /first step/i);
});

test("ordinary alternatives compare original cells to the replayed derivation without dropping guards", () => {
  const input = { expression: "t^2=4", variable: "t", assumptions: ["t>=0"] };
  assert.equal(check({ ...input, budget: 1 }).attempts.length, 1);
  const two = check({ ...input, budget: 2 });
  assert.equal(two.attempts.length, 2);
  assert.equal(two.rechecked, true);
  assert.equal(two.evidence.solutionCells.length, 1);
  assert.deepEqual(two.evidence.roots.find(r => r.id === two.evidence.solutionCells[0].root).point, ["2", "1"]);
  const hidden = check({ expression: "1/(1/x)=x", assumptions: ["1/(x-2)>0"] });
  assert.deepEqual(hidden.exclusions, ["x != 0", "(1 / x) != 0", "(x - 2) != 0"]);
  assert.ok(hidden.goals.some(g => g.id === "guards" && g.status === "established"));
  assert.equal(hidden.evidence.roots[0].claim, null);
  assert.deepEqual(hidden.evidence.roots[1].assumptions, [null]);
  assert.deepEqual(check({ expression: "x^2=-1" }).evidence.solutionCells, []);
  assert.equal(check({ expression: "1/x=0", assumptions: ["x=0"] }, "incomplete").targetStatus, "incomplete");
  const unknown = check({ expression: "x^32=1" }, "unsupported");
  assert.equal(unknown.attempts.length, 2);
  assert.doesNotMatch(unknown.solution, /Final answer: No solution/);
});

test("special compilers bind their own IDs and never silently accept supplied steps", () => {
  for (const expression of ["abs(x)=2", "sqrt(x+2)=x", "log(x-1)<=log(3-x)", "ln(x)=0", "exp(x^2)=exp(4)"]) {
    const simple = check({ expression });
    const problem = { ...real, claim: expression };
    const steps = [expression, "x=2"];
    const audit = check({ problem, problemId: simple.problemId, steps }, "incomplete");
    assert.equal(audit.chainStatus, "unsupported");
    assert.equal(audit.targetStatus, "established");
    assert.throws(() => resolve({ problem: { ...problem, assumptions: ["x>1"] }, problemId: simple.problemId }), /problemId/);
  }
  assert.equal(check({ expression: "sqrt(x+2)=x" }).evidence.solutionCells.length, 1);
  assert.equal(check({ expression: "log(x-1)<=log(3-x)" }).exclusions.length, 2);
  for (const expression of ["foo(x)=0", "x(x)=1", "sin(x)=0", "sqrt(x)+1/0=x"]) check({ expression }, "unsupported");
});

test("shifted root resolution explains isolation and only establishes the larger squared root", () => {
  const expression = "sqrt(x)+1=x";
  const result = check({ expression, budget: 1 });
  assert.equal(result.method, "elementary_solve");
  assert.equal(result.rechecked, true);
  assert.deepEqual(result.evidence.solutionCells, [{ kind: "root", root: "r4" }]);
  assert.equal(result.evidence.roots[1].claim, false);
  assert.match(result.solution, /Isolate the principal root: sqrt\(x\) = \(x - 1\).*\(x - 1\) < 0.*square/);
  const problem = { ...real, claim: expression };
  const audit = check({ problem, problemId: result.problemId, steps: [expression, "x=(x-1)^2"] }, "incomplete");
  assert.equal(audit.targetStatus, "established");
  assert.equal(audit.chainStatus, "unsupported");
  assert.throws(() => resolve({ problem: { ...real, claim: "sqrt(x)=x-1" }, problemId: result.problemId }), /problemId/);
});

test("fractional isolation establishes the target but not a supplied chain in full and brief reports", () => {
  const expression = "sqrt(x)+1/2=x";
  const result = check({ expression, budget: 1 });
  assert.equal(result.method, "elementary_solve");
  assert.equal(result.rechecked, true);
  assert.deepEqual(result.evidence.solutionCells, [{ kind: "root", root: "r4" }]);
  assert.equal(result.evidence.roots[1].claim, false);
  assert.match(result.solution, /Isolate the principal root: sqrt\(x\) = \(x - \(1 \/ 2\)\).*square/);
  const input = { problem: { ...real, claim: expression }, problemId: result.problemId, steps: [expression, "x=(x-1/2)^2"] };
  const audit = check(input, "incomplete");
  assert.equal(audit.targetStatus, "established");
  assert.equal(audit.chainStatus, "unsupported");
  for (const report of ["evidence", "brief"]) {
    const raw = compute({}, { operation: "resolve", ...input, report });
    assert.ok(Buffer.byteLength(raw) < 74000);
    const { result: output } = JSON.parse(raw);
    for (const key of ["problemId", "solution", "status", "targetStatus", "chainStatus", "rechecked"]) {
      assert.equal(output[key], audit[key]);
    }
    for (const key of ["roots", "rootPolynomial", "solutionCells"]) assert.deepEqual(output.evidence[key], audit.evidence[key]);
    assert.equal("derivation" in output.evidence, report !== "brief");
  }
  const { problemId } = result;
  assert.equal(check({ problem: { ...real, claim: expression }, problemId }).problemId, problemId);
  assert.throws(() => resolve({ problem: { ...real, claim: "sqrt(x)+2/4=x" }, problemId }), /problemId/);
});

test("variable root shifts preserve exact results and unsupported chains in full and brief reports", () => {
  const expression = "sqrt(x+2)-(x+1)=-1";
  const result = check({ expression, budget: 1 });
  assert.equal(result.method, "elementary_solve");
  assert.equal(result.rechecked, true);
  assert.match(result.solution, /Isolate the principal root: sqrt\(\(x \+ 2\)\) = \(\(-1\) \+ \(x \+ 1\)\).*< 0.*square/);
  assert.deepEqual(result.evidence.solutionCells, [{ kind: "root", root: "r4" }]);
  assert.equal(result.evidence.roots[1].claim, false);
  const problem = { ...real, claim: expression }, { problemId } = result;
  const input = { problem, problemId };
  assert.equal(check(input).problemId, problemId);
  assert.throws(() => resolve({ problem: { ...problem, claim: "sqrt(x+2)+(x+1)=-1" }, problemId }), /problemId/);
  const chain = { ...input, steps: [expression, "x+2=x^2"] };
  for (const args of [input, chain]) {
    const full = check(args, args.steps ? "incomplete" : "established");
    assert.equal(full.targetStatus, "established");
    assert.equal(full.chainStatus, args.steps ? "unsupported" : "not_supplied");
    const { result: brief } = JSON.parse(compute({}, { operation: "resolve", ...args, report: "brief" }));
    for (const key of ["problemId", "solution", "status", "targetStatus", "chainStatus", "rechecked"]) {
      assert.equal(brief[key], full[key]);
    }
    for (const key of ["roots", "solutionCells"]) assert.deepEqual(brief.evidence[key], full.evidence[key]);
  }
});

test("wrapped exponential comparisons reuse guarded variable-offset leaves", () => {
  const expression = "exp(sqrt(1)-(1/x))=exp(0)";
  const result = check({ expression, budget: 1 });
  assert.equal(result.method, "dependent_solve");
  assert.equal(result.rechecked, true);
  assert.ok(result.exclusions.includes("x != 0"));
  assert.deepEqual(result.evidence.roots.map(r => r.claim), [false, null, true]);
  assert.deepEqual(result.evidence.solutionCells, [{ kind: "root", root: "r3" }]);
  const { problemId } = result;
  assert.equal(check({ problem: { ...real, claim: expression }, problemId }).problemId, problemId);
  assert.throws(() => resolve({ problem: { ...real, claim: "exp(sqrt(1)+(1/x))=exp(0)" }, problemId }), /problemId/);
  for (const claim of ["sqrt(x)+x/2=0", "sqrt(x)+1/x=0", "sqrt(x)+(x)+x=0"]) {
    check({ expression: claim }, "unsupported");
  }
});

test("shifted root pairs explain sign and magnitude checks without certifying supplied steps", () => {
  const expression = "sqrt(4)+x=sqrt(1)+2*x";
  const result = check({ expression, budget: 1 });
  assert.equal(result.method, "elementary_solve");
  assert.equal(result.rechecked, true);
  assert.equal(result.attempts.length, 1);
  assert.deepEqual(result.evidence.solutionCells, [{ kind: "root", root: "r5" }]);
  assert.deepEqual(result.evidence.roots[4].point, ["1", "1"]);
  assert.equal(result.evidence.roots.at(-1).claim, false);
  const step = result.evidence.derivation[1];
  assert.ok(step.checked && result.solution.includes(step.reason));
  assert.match(step.reason, /nonnegative.*D = B - A.*sign of F - G.*square.*T < 0.*T\^2.*D < 0/);
  const problem = { ...real, claim: expression }, { problemId } = result;
  for (const args of [{ problem, problemId }, { problem, problemId, steps: [expression, "x=1"] }]) {
    const full = check(args, args.steps ? "incomplete" : "established");
    assert.equal(full.targetStatus, "established");
    assert.equal(full.chainStatus, args.steps ? "unsupported" : "not_supplied");
    for (const report of ["evidence", "brief"]) {
      const raw = compute({}, { operation: "resolve", ...args, report });
      assert.ok(Buffer.byteLength(raw) < 74000);
      const { result: output } = JSON.parse(raw);
      for (const key of ["problemId", "solution", "status", "targetStatus", "chainStatus", "rechecked"]) {
        assert.equal(output[key], full[key]);
      }
      for (const key of ["roots", "rootPolynomial", "solutionCells"]) assert.deepEqual(output.evidence[key], full.evidence[key]);
      assert.equal("derivation" in output.evidence, report !== "brief");
    }
  }
  assert.throws(() => resolve({ problem: { ...problem, claim: "sqrt(4)-x=sqrt(1)+2*x" }, problemId }), /problemId/);
  for (const claim of ["sqrt(x)+(x^9)=sqrt(1)", "sqrt(x)+x=sqrt(1)-x/2", "sqrt(x)+y=sqrt(1)+y"]) {
    const bad = check({ expression: claim, budget: 1 }, "unsupported");
    assert.equal(bad.rechecked, false);
    assert.deepEqual(bad.evidence.solutionCells, []);
  }
});

test("wrapped exponentials replay a shifted pair including offset guards and the original ID", () => {
  const claim = "exp(sqrt(4)+(1/x))=exp(sqrt(1)+2/4)";
  const result = check({ expression: claim, budget: 1 });
  assert.equal(result.method, "dependent_solve");
  assert.equal(result.rechecked, true);
  assert.ok(result.exclusions.includes("x != 0"));
  assert.ok(result.evidence.derivation.some(step => step.rule === "sqrt_shifted_pair" && step.checked));
  const { roots, solutionCells } = result.evidence;
  assert.equal(roots.find(r => r.point?.[0] === "0").claim, null);
  assert.equal(solutionCells.length, 1);
  assert.deepEqual(roots.find(r => r.id === solutionCells[0].root).point, ["-2", "1"]);
  const problem = { ...real, claim }, { problemId } = result;
  assert.equal(check({ problem, problemId }).problemId, problemId);
  assert.throws(() => resolve({ problem: { ...problem, claim: claim.replace("2/4", "1/2") }, problemId }), /problemId/);
});

test("dependent reductions reuse fractional root leaves without allowing arbitrary nested radicals", () => {
  const expression = "exp(sqrt(x)-(1/2))=exp(0)";
  const result = check({ expression, budget: 1 });
  assert.equal(result.method, "dependent_solve");
  assert.equal(result.rechecked, true);
  assert.ok(result.exclusions.includes("x >= 0"));
  assert.deepEqual(result.evidence.solutionCells, [{ kind: "root", root: "r2" }]);
  assert.deepEqual(result.evidence.roots[1].point, ["1", "4"]);
  const { problemId } = result;
  assert.equal(check({ problem: { ...real, claim: expression }, problemId }).problemId, problemId);
  assert.throws(() => resolve({ problem: { ...real, claim: "exp(sqrt(x)-1/3)=exp(0)" }, problemId }), /problemId/);
  for (const claim of ["sqrt(log(x))+1/2=0", "sqrt(x)+1/2=exp(x)", "sqrt(x)+(1)=2"]) {
    check({ expression: claim }, "unsupported");
  }
});

test("wrapped power pairs and over-depth exponentials reach the dependent solver", () => {
  for (const [claim, endpoint, closed] of [
    ["exp((1/2)^(x))<exp((1/2)^(0))", "0", false],
    ["exp(2^(x))>=exp(2^(3))", "3", true],
  ]) {
    const result = check({ expression: claim, budget: 1 });
    assert.equal(result.method, "dependent_solve");
    assert.deepEqual(result.evidence.roots[0].point, [endpoint, "1"]);
    assert.deepEqual(result.evidence.solutionCells, [
      ...(closed ? [{ kind: "root", root: "r1" }] : []),
      { kind: "interval", open: true, lower: "r1", upper: "+infinity" },
    ]);
    check({ problem: { ...real, claim }, problemId: result.problemId });
  }
  const deep = check({ expression: "exp(exp(exp(exp(exp(exp(x))))))=exp(exp(exp(exp(exp(1)))))" }, "unsupported");
  assert.equal(deep.method, "dependent_solve");
  assert.match(deep.evidence.reason, /depth limit/i);
  assert.equal(check({ expression: "exp(x)=exp(3)" }).method, "elementary_solve");
  check({ expression: "sqrt(log(x))=0" }, "unsupported");
});

test("nested reductions retain dependencies, original guards and independently open labels", () => {
  const claim = "exp(exp(x))=exp(1)";
  const nested = check({ expression: claim, budget: 1 });
  assert.equal(nested.method, "dependent_solve");
  const deps = nested.evidence.dependencies;
  assert.ok(deps.length >= 2);
  assert.deepEqual(nested.goals.filter(g => g.id.startsWith("dep:")), deps);
  const target = nested.goals.find(g => g.id === "target");
  assert.ok(target.dependsOn.includes("domain") && target.dependsOn.includes(deps.at(-1).id));
  assert.equal(deps.at(-1).claim, claim);
  assert.deepEqual(deps.at(-1).dependsOn, [deps.at(-2).id]);
  const problem = { ...real, claim };
  const replay = check({ problem, problemId: nested.problemId, steps: [claim, "x=17"] }, "incomplete");
  assert.equal(replay.targetStatus, "established");
  assert.equal(replay.chainStatus, "unsupported");
  assert.throws(() => resolve({ problem: { ...problem, assumptions: ["x>0"] }, problemId: nested.problemId }), /problemId/);
  const labeled = check({ problem: { ...real, claim: "log(exp(1/x))=1", obligations: ["dep:1"] } }, "incomplete");
  assert.equal(labeled.targetStatus, "established");
  assert.ok(labeled.exclusions.includes("x != 0"));
  assert.ok(labeled.goals.some(g => g.id === "label:1" && g.status === "open"));
  assert.ok(labeled.goals.some(g => g.id === "dep:1" && g.status === "established"));
  const empty = check({ expression: claim, assumptions: ["x<0", "x>=0"] }, "incomplete");
  assert.ok(empty.goals.some(g => g.id.startsWith("dep:") && g.status === "open"));
});

test("missing, cyclic, open and unchecked subgoals cannot close an otherwise decisive report", () => {
  const problem = { ...real, claim: "exp(exp(x))=exp(1)", assumptions: [], obligations: [] };
  const original = check({ problem });
  const domain = original.goals.find(g => g.id === "domain");
  for (const change of [
    e => { e.reductions = e.dependencies; delete e.dependencies; },
    e => e.dependencies.pop(),
    e => { e.dependencies.at(-1).dependsOn = []; },
  ]) {
    const evidence = structuredClone(original.evidence);
    change(evidence);
    const result = resolutionReport({ problem, budget: original.budget }, { ...original, goals: [domain], evidence });
    assert.equal(result.targetStatus, "incomplete");
    assert.deepEqual(result.goals.find(g => g.id === "domain"), domain);
    assert.ok(result.unresolved.some(s => s.includes("nested dependency chain")));
  }
  for (const change of [
    e => e.dependencies[0].dependsOn.push("dep:missing"),
    e => e.dependencies[0].dependsOn.push(e.dependencies.at(-1).id),
    e => { e.dependencies[0].status = "open"; },
    e => { e.rechecked = false; },
  ]) {
    const evidence = structuredClone(original.evidence);
    change(evidence);
    const result = resolutionReport({ problem, budget: original.budget }, { ...original, goals: [], evidence });
    assert.equal(result.targetStatus, "incomplete");
    assert.equal(result.status, "incomplete");
    assert.equal(result.rechecked, false);
    assert.ok(result.goals.some(g => g.id === evidence.dependencies.at(-1).id && g.status === "open"));
    assert.ok(result.unresolved.some(s => s.includes("dep:")));
  }
});

test("compound equations bind their own IDs and solve on the original restricted cells", () => {
  for (const [claim, value] of [
    ["sqrt(x+1)+sqrt(x-2)=3", "3"],
    ["sqrt(x)-sqrt(4)=-1", "1"],
    ["sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)=5", "1"],
    ["log(x-1)+log(x+1)=log(8)", "3"],
    ["exp(x)*exp(x+1)=exp(3)", "1"],
  ]) {
    const result = check({ expression: claim, budget: 1 });
    assert.equal(result.method, "compound_solve");
    assert.ok(!result.goals.some(g => g.id.startsWith("dep:")));
    const { roots, solutionCells } = result.evidence;
    assert.equal(solutionCells.length, 1);
    assert.deepEqual(roots.find(r => r.id === solutionCells[0].root).point, [value, "1"]);
    const problem = { ...real, claim };
    const replay = check({ problem, problemId: result.problemId, steps: [claim, "x=0"] }, "incomplete");
    assert.equal(replay.chainStatus, "unsupported");
    assert.equal(replay.targetStatus, "established");
    assert.throws(() => resolve({ problem: { ...problem, assumptions: ["x!=1"] }, problemId: result.problemId }), /problemId/);
  }
});

test("compound comparisons keep source IDs, guarded branches and unsupported chain verdicts", () => {
  for (const [claim, method, rule] of [
    ["sqrt(x)+sqrt(1)≤2", "compound_solve", "sqrt_sum"],
    ["sqrt(4)>=sqrt(x)+sqrt(1)", "compound_solve", "sqrt_sum"],
    ["2≥sqrt(sqrt(x))+sqrt(x)", "compound_solve", "sqrt_nested_sum"],
    ["exp(sqrt(x)+sqrt(sqrt(x)))<=exp(2)", "dependent_solve", "sqrt_nested_sum"],
    ["sqrt(x)+sqrt(1)+sqrt(1)≤3", "compound_solve", "sqrt_triple_sum"],
    ["sqrt(9)≥sqrt(x)+sqrt(1)+sqrt(1)", "compound_solve", "sqrt_triple_sum"],
    ["exp(sqrt(x)+sqrt(1)+sqrt(1))<=exp(sqrt(9))", "dependent_solve", "sqrt_triple_sum"],
    ["log(exp(3))>=sqrt(x)+sqrt(1)+sqrt(1)", "dependent_solve", "sqrt_triple_sum"],
    ["sqrt(1/(x+1)^4)+sqrt(4/(1+x)^4)+sqrt(9/(x+1)^4)<=(7-x)/(x+1)^2", "compound_solve", "sqrt_triple_sum"],
    ["sqrt(-36/(x-2))>=sqrt(-1/(x-2))+sqrt(4/(2-x))+sqrt(-9/(x-2))", "compound_solve", "sqrt_triple_sum"],
    ["exp((7-x)/(x+1))>=exp(sqrt(1/(x+1)^2)+sqrt(4/(1+x)^2)+sqrt(9/(x+1)^2))", "dependent_solve", "sqrt_triple_sum"],
    ["sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)≤4", "compound_solve", "sqrt_four_sum"],
    ["sqrt(-100/(x-2))≥sqrt(-1/(x-2))+sqrt(4/(2-x))+sqrt(-9/(x-2))+sqrt(16/(2-x))", "compound_solve", "sqrt_four_sum"],
    ["exp(sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1))<=exp(sqrt(16))", "dependent_solve", "sqrt_four_sum"],
    ["log(exp(4))>=sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)", "dependent_solve", "sqrt_four_sum"],
    ["sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)<=11-x", "compound_solve", "sqrt_four_sum"],
    ["exp(sqrt(101-x))>=exp(sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15))", "dependent_solve", "sqrt_four_sum"],
    ["sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)<=20/(x+1)", "compound_solve", "sqrt_four_sum"],
    ["log(exp((13+7*x)/(x+1)))>=sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)", "dependent_solve", "sqrt_four_sum"],
    ["sqrt(x)-sqrt(4)≤-1", "compound_solve", "sqrt_difference"],
    ["exp(-1)>=exp(sqrt(x)-sqrt(4))", "dependent_solve", "sqrt_difference"],
    ["log(exp(sqrt(x)-sqrt(1)))<=0", "dependent_solve", "sqrt_difference"],
    ["sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)+sqrt(x+24)<=16-x", "compound_solve", "sqrt_five_sum"],
    ["exp(sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x))<=exp(sqrt(26-x))", "dependent_solve", "sqrt_five_sum"],
    ["log(exp(5))>=sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)", "dependent_solve", "sqrt_five_sum"],
  ]) {
    const problem = { ...real, claim, assumptions: ["x*(x-1)*(x-2)=0"] };
    const full = check({ problem, budget: 1 });
    assert.equal(full.method, method);
    assert.equal(full.rechecked, true);
    assert.equal(full.evidence.expression, claim);
    const step = full.evidence.derivation.find(s => s.rule === rule);
    assert.ok(step.checked);
    if (rule === "sqrt_four_sum" || rule === "sqrt_five_sum") {
      // The compact explanation shortens the prose but keeps the anchor or residual and actual test.
      const detail = step.reason.match(/At x=1, the principal roots [^.]+\.|Test -R [^.]+\./)?.[0];
      assert.ok(detail && full.solution.includes(detail));
      assert.ok(full.solution.includes(rule === "sqrt_four_sum" ? `Hence ${step.result}.` : step.result));
    } else if (rule === "sqrt_difference") assert.ok(full.solution.includes(step.result));
    else assert.ok(full.solution.includes(step.reason));
    assert.deepEqual(full.evidence.solutionCells.map(c => full.evidence.roots.find(r => r.id === c.root).point),
      [["0", "1"], ["1", "1"]]);
    const { problemId } = full;
    const audit = check({ problem, problemId, steps: [claim, "x<=1"] }, "incomplete");
    assert.equal(audit.chainStatus, "unsupported");
    assert.equal(audit.targetStatus, "established");
    assert.throws(() => resolve({ problem: { ...problem, claim: claim.replace(/≤|≥|<=|>=/, "!=") }, problemId }), /problemId/);
    const { result: brief } = JSON.parse(compute({}, { operation: "resolve", problem, problemId, budget: 1, report: "brief" }));
    for (const key of ["problemId", "solution", "status", "targetStatus", "rechecked"]) assert.equal(brief[key], full[key]);
    for (const key of ["roots", "rootPolynomial", "solutionCells"]) assert.deepEqual(brief.evidence[key], full.evidence[key]);
  }
  for (const expression of [
    "sqrt(sqrt(x))+sqrt(x+1)=2", "sqrt(x)+sqrt(1)<sqrt(2)<3", "sqrt(x)-sqrt(1)>sqrt(4)",
    "sqrt(x)-sqrt(sqrt(x))>2", "sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)=7+2/(x-2)",
    "sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)=x+4", "sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)=6",
  ]) {
    assert.equal(check({ expression }, "unsupported").rechecked, false);
  }
});

function signedInputs(sources) {
  return sources.map((source, i) => ({
    kind: i === sources.length - 1 ? "plain" : "sqrt", value: compile(source, true),
  }));
}

function signedReplay(raw, signs, witness) {
  const columns = [];
  const order = signedCrossingReplay(raw, signs, witness, arithmetic(), poly => columns.push(poly) - 1);
  const row = x => columns.map(poly => {
    let n = 0n;
    for (const [key, a] of poly) n += a * x ** BigInt(key.length);
    return n > 0n ? 1 : n < 0n ? -1 : 0;
  });
  return { columns, order, row };
}

test("G161 signed crossing: both bounds, endpoint zeros, reflection and interleaved square pivots", () => {
  for (const [sources, signs, point, orders] of [
    [["x", "4-x", "0", "-2"], [1, -1, 1], [0n, 1n], [[0n, 0], [4n, 1]]],
    [["x", "4-x", "0", "2"], [1, -1, 1], [4n, 1n], [[0n, -1], [4n, 0]]],
    [["x", "-x", "0", "0"], [1, -1, 1], [0n, 1n], [[0n, 0]]],
    [["1", "x+1", "0", "0"], [1, -1, 1], [0n, 1n], [[-1n, 1], [0n, 0], [1n, -1]]],
    [["x", "5-x", "4", "1/x"], [1, -1, 1], [1n, 1n], [[1n, 0], [5n, 1]]],
    [["0", "2*x", "5-2*x", "1", "x-1/2"], [1, -1, 1, -1], [-1n, 2n], [[0n, 1], [1n, -1]]],
    [["x+9899", "105-x", "x+20", "102-x", "x+43", "120"], [1, -1, 1, -1, 1],
      [101n, 1n], [[100n, -1], [101n, 0], [102n, 1]]],
  ]) {
    const raw = signedInputs(sources), witness = signedCrossing(fourWorkingOperands(raw), raw, signs);
    assert.deepEqual(witness.point, point);
    assert.equal(compile(witness.test).relation, null);
    const { order, row } = signedReplay(raw, signs, witness);
    for (const [x, expected] of orders) assert.equal(order(row(x)), expected);
  }
});

test("G161 signed crossing: replay raw qN-pD, signed denominators and hidden holes at a removed anchor", () => {
  const raw = signedInputs(["x*(x-1)/(4*(x-1))", "(5-x)*(x-3)/(x-3)", "(x-4)^0", "(1-2*x)*(x-2)/(2*(x-2))"]);
  const signs = [1, -1, 1], witness = signedCrossing(fourWorkingOperands(raw), raw, signs);
  assert.deepEqual(witness.point, [1n, 1n]);
  assert.match(witness.reason, /0<=x<=5.*\(\+, -, \+\).*1\/2, 2, 1.*-1\/2=W/);
  const { columns, order, row } = signedReplay(raw, signs, witness);
  assert.equal(order(row(0n)), -1);
  assert.equal(order(row(5n)), 1);
  for (const x of [1n, 2n, 3n, 4n]) assert.throws(() => order(row(x)), /crossing certificate/);
  for (const source of ["4*x^2-8*x+4", "(4-(5-x))*(3-x)", "0", "-4*x^2+12*x-8"]) {
    const expected = compile(source, true).numerator;
    const i = columns.findIndex(poly => poly.size === expected.size && [...poly].every(([k, n]) => expected.get(k) === n));
    assert.notEqual(i, -1, source);
    const forged = row(0n);
    forged[i] = -forged[i] || 1;
    assert.throws(() => order(forged), /crossing certificate/);
  }
  for (const patch of [
    { dir: -1n }, { point: [2n, 1n] }, { test: "x+1" }, { rootSigns: [1, 1, -1] },
    { roots: [[-1n, 2n], [2n, 1n], [1n, 1n]] }, { roots: [[1n, 2n], [3n, 1n], [2n, 1n]] },
  ]) assert.throws(() => signedReplay(raw, signs, { ...witness, ...patch }), /crossing certificate/);
  for (const changed of [[1, 1, 1], [1, -1, -1], [1, 1, -1], [1, -1, 0], [1, -1]]) {
    assert.throws(() => signedReplay(raw, changed, witness), /crossing certificate/);
  }
});

test("G161 signed crossing: reject unsupported domains, missing anchors and unproved pole branches", () => {
  const signs = [1, -1, 1], valid = signedInputs(["x", "5-x", "1", "1-x"]);
  const witness = signedCrossing(valid, valid, signs);
  for (const sources of [
    ["x", "x+3", "1", "1-x"], ["x", "5-x", "1", "x-1"], ["x", "5-x", "-1", "1-x"],
    ["x", "-1-x", "1", "0"], ["1", "4", "1", "1-x"], ["x+2", "2-x", "0", "0"],
    ["x", "5-x", "1", "1+1/(x-2)"], ["x", "5-x", "1", "99"],
  ]) {
    const raw = signedInputs(sources);
    assert.equal(signedCrossing(fourWorkingOperands(raw), raw, signs), null);
    assert.throws(() => signedReplay(raw, signs, witness), /crossing certificate/);
  }
});

test("G161 signed crossing: cap raw difference products and reduced partial sums before cancellation", () => {
  const signs = [1, -1, 1], huge = signedInputs(["x*(2^15)^17/((2^15)^17)", "5-x", "1", "2"]);
  const reduced = signedInputs(["x", "5-x", "1", "2"]);
  assert.equal(signedCrossing(reduced, huge, signs), null);
  assert.throws(() => signedReplay(huge, signs, signedCrossing(reduced, reduced, signs)), /crossing certificate/);
  // At x=0 the last two roots cancel the first two. The first three
  // have coprime denominators; their negative numerator or denominator
  // exceeds 128 bits even though the final answer fits.
  for (const [bits, offset] of [[42n, 3n], [43n, 0n]]) {
    const [a, b, c] = [1n, 2n, 3n].map(i => {
      const q = (1n << bits) - i;
      return `(${offset * q + 1n}/${q})`;
    });
    const raw = signedInputs([`${a}^2`, `${b}^2`, `${c}^2`, `x+${a}^2`, `${b}^2`, `-${c}`]);
    assert.equal(signedCrossing(fourWorkingOperands(raw), raw, [-1, -1, -1, 1, 1]), null);
  }
});

test("G166 signed poles: two anchors, endpoint equality, reflected and scaled branches", () => {
  const signs = [1, 1, -1];
  for (const [sources, left, pole, right, samples] of [
    [["x", "x", "5-x", "2*(x-1)/(x-2)"], 1, 2, 4, [[0, -1], [1, 0], [3, -1], [4, 0], [5, 1]]],
    [["-x", "-x", "5+x", "2*(x+1)/(x+2)"], 1, 2, 4, [[-5, 1], [-4, 0], [-3, -1], [-1, 0], [0, -1]]],
    [["x", "x", "4-x", "1+6/(x-2)"], 0, 2, 4, [[0, 0], [1, 1], [3, -1], [4, 0]]],
    [["x", "x", "1", "(7*x-10)/(3*(x-2))"], 1, 2, 4, [[0, -1], [1, 0], [4, 0], [100, 1]]],
  ]) {
    const raw = signedInputs(sources), cert = signedCrossing(fourWorkingOperands(raw), raw, signs);
    assert.deepEqual([cert.left.point, cert.pole, cert.right.point], [left, pole, right].map(x => [BigInt(x), 1n]));
    const { order, row } = signedReplay(raw, signs, cert);
    for (const [x, want] of samples) assert.equal(order(row(BigInt(x))), want);
    assert.throws(() => order(row(cert.dir * BigInt(pole))), /crossing certificate/);
  }
  const raw = signedInputs(["37*x-100", "37*x-100", "105-37*x", "1", "1", "2*(37*x-101)/(37*x-102)"]);
  const five = [...signs, 1, -1], cert = signedCrossing(fourWorkingOperands(raw), raw, five);
  assert.deepEqual([cert.left.point, cert.right.point], [[101n, 37n], [104n, 37n]]);
  signedReplay(raw, five, cert);

  const expression = "sqrt(x)+sqrt(x)-sqrt(5-x)=2*(x-1)/(x-2)";
  for (const assumptions of [[], ["1/(x-1)!=0"]]) {
    const { evidence, rechecked } = check({ expression, assumptions });
    assert.equal(rechecked, true);
    const at = x => evidence.roots.find(r => r.point?.join("/") === `${x}/1`);
    assert.deepEqual([at(1).claim, at(2).claim, at(4).claim], [true, null, true]);
    assert.deepEqual(at(1).assumptions, assumptions.map(() => null));
    assert.deepEqual(evidence.solutionCells.map(c => c.root), assumptions.length ? [at(4).id] : [at(1).id, at(4).id]);
  }
});

test("G166 signed poles: outward bounds certify one or both rootless branches, never equality or a miss", () => {
  const signs = [1, 1, -1];
  for (const [target, cut, expected] of [
    ["3/8+21/(4*(x-2))", "(x-(4))/(x-(2))", [1, 1, -1, 0, 1]],
    ["27/8+27/(8*(x-2))", "-(x-(1))/(x-(2))", [-1, 0, -1, -1, -1]],
    ["(18*x+45)/(10*(x-2))", "-1/(x-(2))", [1, 1, -1, -1, -1]],
  ]) {
    const raw = signedInputs(["x", "x", "5-x", target]);
    const cert = signedCrossing(fourWorkingOperands(raw), raw, signs);
    assert.equal(cert.test, cut);
    const { order, row } = signedReplay(raw, signs, cert);
    assert.deepEqual([0n, 1n, 3n, 4n, 5n].map(x => order(row(x))), expected);
    const result = check({ expression: `sqrt(x)+sqrt(x)-sqrt(5-x)>${target}`, assumptions: ["x*(x-1)*(x-3)*(x-4)*(x-5)=0"] });
    assert.equal(result.rechecked, true);
    assert.deepEqual(result.evidence.solutionCells.map(c => result.evidence.roots.find(r => r.id === c.root).point[0]),
      ["0", "1", "3", "4", "5"].filter((_, i) => expected[i] > 0));
  }
  const reflected = signedInputs(["-x", "-x", "5+x", "0", "27/8-27/(8*(x+2))"]);
  const four = [...signs, 1], cert = signedCrossing(fourWorkingOperands(reflected), reflected, four);
  assert.equal(cert.test, "-((-x)-(1))/((-x)-(2))");
  const { order, row } = signedReplay(reflected, four, cert);
  assert.deepEqual([-5n, -3n, -1n, 0n].map(x => order(row(x))), [-1, -1, 0, -1]);
  for (const sources of [
    ["x", "x", "5-x", "5/2+1/(x-2)"], // right anchor only
    ["x", "x", "5-x", "1+1/(x-2)"], // left anchor only
    ["x", "x+3", "3-2*x", "x/(x-1/2)"], // irrational equality at 0, exact right anchor at 1
    ["x", "x", "5-x", "-1/(x-2)"], // wrong derivative
  ]) {
    const raw = signedInputs(sources);
    assert.equal(signedCrossing(fourWorkingOperands(raw), raw, signs), null);
  }
});

test("G166 signed poles: raw differences on each branch, removed anchors and guard-only holes", () => {
  const signs = [1, 1, -1], raw = signedInputs([
    "x*(x-1)/(x-1)", "x*(x-3)^0", "5-x", "2*(x-1)*(x-4)/((x-2)*(x-4))",
  ]);
  const cert = signedCrossing(fourWorkingOperands(raw), raw, signs);
  const { order, row, columns } = signedReplay(raw, signs, cert);
  for (const x of [1n, 2n, 3n, 4n]) assert.throws(() => order(row(x)), /crossing certificate/);
  for (const [x, expected, sources] of [
    [0n, -1, ["(x-1)^2", "2*(x-1)*(x-4)"]],
    [5n, 1, ["(x-1)*(x-4)", "(4-x)*(x-4)"]],
  ]) {
    assert.equal(order(row(x)), expected);
    for (const source of sources) {
      const poly = compile(source, true).numerator;
      const index = columns.findIndex(p => p.size === poly.size && [...poly].every(([k, n]) => p.get(k) === n));
      assert.notEqual(index, -1, source);
      const corrupt = row(x);
      corrupt[index] *= -1;
      assert.throws(() => order(corrupt), /crossing certificate/);
    }
  }
  const huge = signedInputs(["x*(2^15)^17/((2^15)^17)", "x", "5-x", "2*(x-1)/(x-2)"]);
  assert.equal(signedCrossing(fourWorkingOperands(raw), huge, signs), null);
  assert.throws(() => signedReplay(huge, signs, cert), /crossing certificate/);
  const expression = "sqrt(x*(x-1)/(x-1))+sqrt(x*(x-3)^0)-sqrt(5-x)=2*(x-1)*(x-4)/((x-2)*(x-4))";
  const { evidence, rechecked } = check({ expression });
  assert.equal(rechecked, true);
  assert.deepEqual(evidence.solutionCells, []);
  for (const x of [1, 2, 3, 4]) assert.equal(evidence.roots.find(r => r.point?.join("/") === `${x}/1`).claim, null);
});

test("G166 signed poles: reject missing, swapped, forged or inward branch witnesses", () => {
  const signs = [1, 1, -1];
  for (const target of ["2*(x-1)/(x-2)", "(18*x+45)/(10*(x-2))"]) {
    const raw = signedInputs(["x", "x", "5-x", target]);
    const cert = signedCrossing(fourWorkingOperands(raw), raw, signs);
    const { left, right } = cert;
    for (const patch of [
      { left: null }, { right: undefined }, { left: right, right: left }, { pole: [3n, 1n] },
      { test: "x-1" }, { reason: "" }, { dir: -1n }, { left: { ...left, point: [2n, 1n] } },
      { right: { ...right, point: [3n, 1n] } }, { left: { ...left, negative: true } },
      ...(left.roots ? [
        { left: { ...left, roots: [[0n, 1n], [2n, 1n], [2n, 1n]] } },
        { right: { ...right, roots: [[2n, 1n], [2n, 1n], [-1n, 1n]] } },
        { left: { point: left.point, bounds: left.roots } },
      ] : [
        { left: { ...left, bounds: [[0n, 1n], [0n, 1n], [2n, 1n]] } },
        { right: { ...right, bounds: [[2n, 1n], [2n, 1n], [0n, 1n]] } },
        { right: { ...right, bounds: [[9n, 4n], [9n, 4n], [0n, 1n]] } }, // not strict
      ]),
    ]) assert.throws(() => signedReplay(raw, signs, { ...cert, ...patch }), /crossing certificate/);
  }
});

test("G157/G158: full and brief preserve excluded crossings, removed anchors and source IDs", () => {
  const sum = Array(5).fill("sqrt(x)").join("+");
  const held = "(25*x-40)*(x-1)/((3*x-6)*(x-1))";
  for (const [claim, method, endpoint] of [
    ["sqrt(x)-sqrt(1)>2", "compound_solve", "9"],
    ["log(exp(sqrt(x)-sqrt(1)))>2", "dependent_solve", "9"],
    [`${sum}=${held}`, "compound_solve", "4"],
    [`exp(${held})=exp(${sum})`, "dependent_solve", "4"],
  ]) {
    const problem = { ...real, claim, assumptions: ["(x-1)*(x-2)*(x-4)*(x-9)*(x-16)=0", "1/(x-2)!=0"] };
    const full = check({ problem, budget: 1 });
    assert.equal(full.method, method);
    const { roots, solutionCells, derivation, cellCount } = full.evidence;
    assert.equal(derivation.at(-1).checkedCells, cellCount);
    const at = n => roots.find(row => row.point?.join("/") === `${n}/1`);
    const five = endpoint === "4";
    assert.equal(at(1).claim, five ? null : false);
    assert.deepEqual([at(2).claim, ...at(2).assumptions], [five ? null : false, true, null]);
    assert.equal(at(endpoint).claim, five);
    assert.deepEqual(solutionCells, [{ kind: "root", root: at(five ? 4 : 16).id }]);
    const input = { problem, problemId: full.problemId, budget: 1 };
    const { result: brief } = JSON.parse(compute({}, { operation: "resolve", ...input, report: "brief" }));
    for (const key of ["solution", "problemId", "status", "targetStatus", "rechecked", "exclusions"]) assert.deepEqual(brief[key], full[key]);
    for (const key of ["roots", "rootPolynomial", "solutionCells"]) assert.deepEqual(brief.evidence[key], full.evidence[key]);
    const changed = five ? claim.replace(held, "(25*x-40)/(3*x-6)") : claim.replace(">2", ">=2");
    assert.throws(() => resolve({ ...input, problem: { ...problem, claim: changed } }), /problemId/);
  }
});

test("four-root order keeps both exact endpoints, original assumptions and unsupported steps in full and brief", () => {
  const claim = "sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)<=10";
  const problem = { ...real, claim, assumptions: ["x>=0", "x<=1"] };
  const full = check({ problem, budget: 1 });
  const { roots, solutionCells, derivation } = full.evidence;
  assert.equal(full.evidence.method, "sqrt_four_sum");
  assert.match(derivation[0].reason, /Keep all assumptions and original guards:.*F,G,H,I/);
  assert.equal(derivation.filter(s => s.rule === "sqrt_four_sum").length, 1);
  assert.equal(derivation.some(s => s.rule === "cross_term_sign"), false);
  assert.doesNotMatch(derivation.at(-1).reason, /Regroup F,H and G,I|Check W<0/);
  assert.equal(derivation.at(-1).checkedCells, full.evidence.cellCount);
  const endpoints = roots.filter(r => r.assumptions.every(Boolean));
  assert.deepEqual(endpoints.map(r => r.point), [["0", "1"], ["1", "1"]]);
  const [zero, one] = endpoints.map(r => r.id);
  assert.deepEqual(solutionCells, [
    { kind: "root", root: zero }, { kind: "interval", open: true, lower: zero, upper: one }, { kind: "root", root: one },
  ]);
  const input = { problem, problemId: full.problemId, steps: [claim, "x<=1"], budget: 1 };
  const audit = check(input, "incomplete");
  assert.equal(audit.targetStatus, "established");
  assert.equal(audit.chainStatus, "unsupported");
  for (const report of ["evidence", "brief"]) {
    const raw = compute({}, { operation: "resolve", ...input, report });
    assert.ok(Buffer.byteLength(raw) < 74000);
    const { result } = JSON.parse(raw);
    for (const key of ["problemId", "solution", "status", "targetStatus", "chainStatus", "rechecked", "exclusions"]) {
      assert.deepEqual(result[key], audit[key]);
    }
    for (const key of ["roots", "rootPolynomial", "solutionCells"]) assert.deepEqual(result.evidence[key], full.evidence[key]);
    assert.equal("derivation" in result.evidence, report !== "brief");
  }
  assert.throws(() => resolve({ ...input, problem: { ...problem, assumptions: ["x>=0"] } }), /problemId/);
});

test("full and brief retain cancelled holes separately from assumption poles around the four-root anchor", () => {
  const sum = "sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)";
  for (const [claim, simplified, method, cut] of [
    [`${sum}<=(11-x)*(x-2)/(x-2)`, `${sum}<=11-x`, "compound_solve", "2/1"],
    [`exp(sqrt((101-x)*(x-1)/(x-1)))>=exp(${sum})`, `exp(sqrt(101-x))>=exp(${sum})`, "dependent_solve", "1/1"],
  ]) {
    const problem = { ...real, claim, assumptions: ["1/(2*x-1)!=0"] };
    const full = check({ problem, budget: 1 });
    assert.equal(full.method, method);
    const { roots, solutionCells, derivation, cellCount } = full.evidence;
    assert.equal(derivation.at(-1).checkedCells, cellCount);
    assert.equal(derivation.some(s => s.rule === "cross_term_sign"), false);
    const at = p => roots.find(root => root.point?.join("/") === p);
    const zero = at("0/1"), pole = at("1/2"), one = at("1/1"), hole = at(cut);
    assert.deepEqual([pole.claim, ...pole.assumptions], [true, null]);
    assert.deepEqual([hole.claim, ...hole.assumptions], [null, true]);
    assert.deepEqual(solutionCells, [
      { kind: "root", root: zero.id },
      { kind: "interval", open: true, lower: zero.id, upper: pole.id },
      { kind: "interval", open: true, lower: pole.id, upper: one.id },
      ...(hole === one ? [] : [{ kind: "root", root: one.id }]),
    ]);
    const { problemId } = full;
    const { result: brief } = JSON.parse(compute({}, { operation: "resolve", problem, problemId, budget: 1, report: "brief" }));
    for (const key of ["problemId", "solution", "status", "targetStatus", "rechecked", "exclusions"]) {
      assert.deepEqual(brief[key], full[key]);
    }
    for (const key of ["roots", "rootPolynomial", "solutionCells"]) assert.deepEqual(brief.evidence[key], full.evidence[key]);
    assert.equal("derivation" in brief.evidence, false);
    assert.throws(() => resolve({ problem: { ...problem, claim: simplified }, problemId }), /problemId/);
  }
});

test("G153: full and brief preserve both decreasing-sum crossings, the pole and a separate assumption hole", () => {
  const three = "sqrt(1)+sqrt(1-3*x)+sqrt(1-8*x)";
  for (const [claim, method, rule] of [
    [`${three}<=sqrt((45*x+9)/(2*x+1))`, "compound_solve", "sqrt_triple_sum"],
    [`ln(exp(7+3/(-2*x-1)))>=${three}+sqrt(1-15*x)`, "dependent_solve", "sqrt_four_sum"],
  ]) {
    const problem = { ...real, claim, assumptions: ["x<=0", "1/(4*x+3)!=0"] };
    const full = check({ problem, budget: 1 });
    const { roots, solutionCells, derivation, cellCount } = full.evidence;
    assert.equal(full.method, method);
    assert.equal(derivation.at(-1).checkedCells, cellCount);
    assert.equal(derivation.some(s => s.rule === "cross_term_sign"), false);
    const cuts = derivation.filter(s => s.rule === rule && s.checked);
    assert.equal(cuts.length, 1);
    for (const y of [0, 1]) assert.ok(full.solution.includes(`At (-x)=${y}, the principal roots`));
    assert.ok(full.solution.includes(`Hence ${cuts[0].result}.`));
    const at = p => roots.find(row => row.point?.join("/") === p);
    const left = at("-1/1"), hole = at("-3/4"), pole = at("-1/2"), zero = at("0/1");
    assert.deepEqual([hole.claim, ...hole.assumptions], [true, true, null]);
    assert.deepEqual([pole.claim, ...pole.assumptions], [null, true, true]);
    assert.deepEqual(derivation.at(-2).truth[2 * roots.indexOf(zero) + 2], [true, false, true]);
    assert.deepEqual(solutionCells, [
      { kind: "root", root: left.id },
      { kind: "interval", open: true, lower: left.id, upper: hole.id },
      { kind: "interval", open: true, lower: hole.id, upper: pole.id },
      { kind: "root", root: zero.id },
    ]);
    const input = { problem, problemId: full.problemId, budget: 1 };
    const { result: brief } = JSON.parse(compute({}, { operation: "resolve", ...input, report: "brief" }));
    for (const key of ["solution", "problemId", "targetStatus", "rechecked", "exclusions"]) assert.deepEqual(brief[key], full[key]);
    for (const key of ["roots", "solutionCells"]) assert.deepEqual(brief.evidence[key], full.evidence[key]);
    const audit = check({ ...input, steps: [claim, "x>=-1"] }, "incomplete");
    assert.equal(audit.targetStatus, "established");
    assert.equal(audit.chainStatus, "unsupported");
    assert.throws(() => resolve({ ...input, problem: { ...problem, assumptions: ["x<=0"] } }), /problemId/);
  }
});

test("full and brief four-root solutions agree on irrational endpoints and distinct kinds of holes", () => {
  const sum = "sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)";
  for (const [claim, method] of [
    [`${sum}<=(10-x)*(4*x-1)^0`, "compound_solve"],
    [`log(exp((10-x)*(4*x-1)^0))>=${sum}`, "dependent_solve"],
    [`${sum}<=(10-x)*(4*x-1)/(4*x-1)`, "compound_solve"],
    [`${sum}<=sqrt((100-x)*(4*x-1)^0)`, "compound_solve"],
  ]) {
    const problem = { ...real, claim, assumptions: ["1/(8*x-1)!=0"] };
    const full = check({ problem, budget: 1 });
    assert.equal(full.method, method);
    const { roots, solutionCells, rootPolynomial, derivation, cellCount } = full.evidence;
    assert.equal(derivation.at(-1).checkedCells, cellCount);
    assert.equal(derivation.filter(s => s.rule === "cross_term_sign").length, 3);
    if (method === "compound_solve") assert.match(derivation.at(-1).reason, /Regroup F,H and G,I/);
    const at = value => roots.find(root => root.point?.join("/") === value);
    const zero = at("0/1"), pole = at("1/8"), hole = at("1/4"), end = roots[roots.indexOf(hole) + 1];
    assert.deepEqual([pole.claim, ...pole.assumptions], [true, null]);
    assert.deepEqual([hole.claim, ...hole.assumptions], [null, true]);
    assert.ok(rootPolynomial && end.lower && end.upper && !end.point);
    assert.deepEqual(solutionCells, [
      { kind: "root", root: zero.id },
      { kind: "interval", open: true, lower: zero.id, upper: pole.id },
      { kind: "interval", open: true, lower: pole.id, upper: hole.id },
      { kind: "interval", open: true, lower: hole.id, upper: end.id },
      { kind: "root", root: end.id },
    ]);
    const { problemId } = full;
    const { result: brief } = JSON.parse(compute({}, { operation: "resolve", problem, problemId, budget: 1, report: "brief" }));
    for (const key of ["problemId", "solution", "status", "targetStatus", "rechecked", "exclusions"]) {
      assert.deepEqual(brief[key], full[key]);
    }
    for (const key of ["roots", "rootPolynomial", "solutionCells"]) assert.deepEqual(brief.evidence[key], full.evidence[key]);
    const simplified = claim.replace("*(4*x-1)^0", "").replace("*(4*x-1)/(4*x-1)", "");
    assert.throws(() => resolve({ problem: { ...problem, claim: simplified }, problemId }), /problemId/);
    assert.throws(() => resolve({ problem: { ...problem, assumptions: [] }, problemId }), /problemId/);
  }
});

test("four-root replay divides a common input denominator exactly and retains both poles", () => {
  const d = "((t-1)*(t+2))";
  const sum = `sqrt(1/(t-1)^2)+sqrt(9/(t+2)^2)+sqrt(4/${d}^2)+sqrt(0)`;
  const run = (expression, status) => check({ expression, variable: "t", budget: 1 }, status).evidence;
  // Multiplication by |d| gives |t+2|+3|t-1|+2 <= 6, but W is negative between the poles.
  for (const [target, radical] of [[`6/${d}`, false], [`sqrt(36/${d}^2)`, true]]) {
    for (const expression of [`${sum}<=${target}`, `${target}>=${sum}`]) {
      const r = run(expression);
      // Eight distinct conjugate roots of ±(t+2) ± 3(t-1) ± 2 = 6 plus two poles.
      assert.equal(r.cellCount, 21);
      const at = value => r.roots.find(root => root.point?.join("/") === value);
      assert.equal(at("-2/1").claim, null);
      assert.equal(at("1/1").claim, null);
      const left = at("1/2").id, pole = at("1/1").id, right = at("5/4").id;
      assert.deepEqual(r.solutionCells, [
        ...(radical ? [{ kind: "root", root: left }, { kind: "interval", open: true, lower: left, upper: pole }] : []),
        { kind: "interval", open: true, lower: pole, upper: right }, { kind: "root", root: right },
      ]);
    }
  }
  const signed = sum.replace(`4/${d}^2`, `-4/(-${d}^2)`).replace("sqrt(0)", "sqrt(0*(1/(4*t-5))^0)");
  const held = run(`${signed}<=6/${d}`);
  assert.equal(held.roots.find(r => r.point?.join("/") === "5/4").claim, null);
  assert.deepEqual(held.solutionCells.map(c => c.kind), ["interval"]);
  const capped = run(`${sum.replace("sqrt(0)", "sqrt(1)")}<=6/${d}`, "unsupported");
  assert.match(capped.reason, /union degree exceeds 24/);
});

test("four-root negative target pruning ignores assumptions and leaves zero and resource limits intact", () => {
  const sum = "sqrt(x^5)+sqrt(1)+sqrt(1)+sqrt((1/(x-2))^0)";
  const negative = check({ expression: `${sum}>-2/(x+1)`, assumptions: ["1/(x-1)>0"], budget: 1 });
  assert.deepEqual(negative.evidence.roots.map(r => [r.point, r.claim, ...r.assumptions]), [
    [["-1", "1"], null, false], [["0", "1"], true, false],
    [["1", "1"], true, null], [["2", "1"], null, true],
  ]);
  assert.equal(negative.evidence.derivation.some(s => s.rule === "cross_term_sign"), false);
  const zero = check({ expression: "sqrt(x^2)+sqrt(0)+sqrt(0)+sqrt(0)=-x^2", budget: 1 });
  assert.ok(zero.evidence.derivation.some(s => s.rule === "cross_term_sign"));
  assert.deepEqual(zero.evidence.solutionCells.map(c => zero.evidence.roots.find(r => r.id === c.root).point), [["0", "1"]]);
  const quartic = check({ expression: "sqrt(x^4)+sqrt(1)+sqrt(1)+sqrt(1)=4", budget: 1, assumptions: ["x=1/2"] });
  assert.deepEqual(quartic.evidence.solutionCells, []);
  assert.deepEqual(quartic.evidence.roots.filter(r => r.claim).map(r => [r.point, ...r.assumptions]),
    [[["-1", "1"], false], [["1", "1"], false]]);
  for (const [expression, reason] of [
    [`${sum}>-x^2`, /degree exceeds 32/],
    [`${sum}>(x-1)/(x+1)`, /degree exceeds 32/],
    ["sqrt(x^4)+sqrt(1)+sqrt(4)+sqrt(9)=7", /union degree exceeds 24/],
  ]) {
    const result = check({ expression, budget: 1, assumptions: ["x=1/2"] }, "unsupported");
    assert.match(result.evidence.reason, reason);
    assert.equal(result.rechecked, false);
    assert.deepEqual(result.evidence.solutionCells, []);
  }
});

test("rational triple targets retain zero and reject assumption-only shortcuts beyond the degree limit", () => {
  const expression = "sqrt(x^2)+sqrt(0)+sqrt(0)=x/(1+x)";
  const result = check({ expression, assumptions: ["x=0"] });
  const { roots, solutionCells } = result.evidence;
  assert.deepEqual(solutionCells.map(c => roots.find(r => r.id === c.root).point), [["0", "1"]]);
  assert.equal(roots.find(r => r.point?.[0] === "-1").claim, null);
  assert.equal(roots.find(r => r.point?.[0] === "-2").claim, true);
  const problem = { ...real, claim: "sqrt(x^9)+sqrt(1)+sqrt(1)<=(x-1)/(x+1)", assumptions: ["x=0"] };
  const refusal = check({ problem }, "unsupported");
  assert.equal(refusal.rechecked, false);
  assert.deepEqual(refusal.evidence.solutionCells, []);
});

test("triple comparisons share the highest monomial power without dropping the zero exclusion", () => {
  const sum = "sqrt(1/u^14)+sqrt(1/u^16)+sqrt(4/u^16)";
  for (const claim of [`${sum}=sqrt(16/u^16)`, `${sum}=4/u^8`]) {
    const problem = { ...real, variables: ["u"], claim };
    const result = check({ problem, budget: 1 });
    const { roots, solutionCells } = result.evidence;
    assert.equal(result.rechecked, true);
    assert.deepEqual(solutionCells.map(c => roots.find(r => r.id === c.root).point), [["-1", "1"], ["1", "1"]]);
    assert.equal(roots.find(r => r.point?.[0] === "0").claim, null);
  }
  const problem = { ...real, variables: ["u"], claim: `${sum}=4/u^17` };
  assert.equal(check({ problem }, "unsupported").rechecked, false);
});

test("parameter regions cover sign changes and poles without borrowing the polynomial step checker", () => {
  for (const expression of ["(a-1)*x<=a^2-1", "(a*x-1)/(x-1)=0"]) {
    const args = { expression, parameter: "a", budget: 1 };
    const result = check(args);
    assert.equal(result.method, "parameter_regions");
    assert.ok(result.evidence.branches.every(b => b.checked));
    assert.ok(result.evidence.branches.some(b => b.condition === "a = 1"));
    if (expression.includes("/")) assert.ok(result.goals.some(g => g.id === "guards" && g.status === "established"));
    const audit = check({ ...args, steps: [expression, "x=0"] }, "incomplete");
    assert.equal(audit.targetStatus, "established");
    assert.equal(audit.chainStatus, "unsupported");
  }
});

test("parameter guard failures are not empty solution sets on a nonempty domain", () => {
  const args = { parameter: "a", assumptions: ["a=1"] };
  const undefinedClaim = check({ ...args, expression: "x/(a-1)=2" }, "incomplete");
  assert.equal(undefinedClaim.evidence.emptyDomain, true);
  assert.equal(undefinedClaim.evidence.eligibleCellCount, 0);
  assert.deepEqual(undefinedClaim.evidence.branches.map(b => b.kind), ["undefined"]);
  assert.equal(undefinedClaim.goals.find(g => g.id === "domain").status, "open");
  const defined = check({ ...args, expression: "(a*x-1)/(x-1)=0" });
  assert.equal(defined.evidence.emptyDomain, false);
  assert.deepEqual(defined.evidence.branches.map(b => b.kind), ["none"]);
});

test("elementary powers preserve order, budget, labels and audit scope without changing integer powers", () => {
  const claim = "(1/2)^(x)<(1/2)^(2)";
  const decreasing = check({ expression: claim, budget: 1 });
  assert.equal(decreasing.method, "elementary_solve");
  assert.equal(decreasing.attempts.length, 1);
  assert.deepEqual(decreasing.evidence.roots[0].point, ["2", "1"]);
  assert.deepEqual(decreasing.evidence.solutionCells, [
    { kind: "interval", open: true, lower: "r1", upper: "+infinity" },
  ]);
  const increasing = check({ expression: "2^(x)=2^(3)" });
  assert.deepEqual(increasing.evidence.roots[0].point, ["3", "1"]);
  assert.deepEqual(check({ expression: "2^((1)+x)=2^(3)" }).evidence.roots[0].point, ["2", "1"]);
  const problem = { ...real, claim, obligations: ["Justify the model"] };
  const open = check({ problem, steps: [claim, "x>2"], budget: 1 }, "incomplete");
  assert.equal(open.chainStatus, "unsupported");
  assert.equal(open.targetStatus, "established");
  assert.ok(open.unresolved.includes(problem.obligations[0]));
  assert.equal(check({ expression: "ln(x)=0" }).method, "elementary_solve");
  assert.equal(check({ expression: "2^(3)=2^(3)" }).method, "construct");
  assert.deepEqual(check({ expression: "x^(0)=1" }).exclusions, ["x != 0"]);
  for (const expression of ["0^0=1", "0^(0)=0^(1)", "2^(x)=3^(3)"]) check({ expression }, "unsupported");
});

test("preserve labels even when a compiler fails or the exact target is already known", () => {
  const obligations = ["Check cancellation", "Verify physical units"];
  const problem = { ...real, obligations, claim: "(x^2-1)/(x-1)=0" };
  const { problemId } = prepareProblem(problem);
  const result = check({ problem, problemId }, "incomplete");
  assert.equal(result.problemId, problemId);
  assert.equal(result.targetStatus, "established");
  assert.deepEqual(result.unresolved, obligations);
  assert.equal(result.goals.filter(g => g.id.startsWith("label:") && g.status === "open").length, 2);
  assert.throws(() => resolve({ problem: { ...problem, obligations: [] }, problemId }), /problemId/);
  for (const claim of ["bad(x)=0", "x^32=1", "sqrt(x)=log(x)"]) {
    const failure = check({ problem: { ...problem, claim } }, "unsupported");
    assert.ok(obligations.every(o => failure.unresolved.includes(o)));
  }
});

test("quantified checks separate exact real coverage, theorem applications and finite misses", () => {
  const all = { ...real, quantifier: "forall" };
  check({ problem: { ...all, claim: "x^2>=0" } });
  const violation = check({ problem: { ...all, claim: "x^2!=2" } }, "refuted");
  assert.ok(violation.evidence.counterexample.root && violation.evidence.rootPolynomial);
  check({ problem: { ...all, assumptions: ["x>0", "x<0"] } }, "incomplete");
  check({ problem: { ...real, quantifier: "exists" } });
  check({ problem: { ...real, quantifier: "exists", claim: "x^2<0" } }, "refuted");
  const theorem = check({ problem: { ...all, variables: ["x", "y", "z"],
    claim: "x^2+y^2+z^2>=x*y+y*z+z*x" }, budget: 4 });
  assert.equal(theorem.method, "theorem_chain");
  assert.ok(theorem.evidence.applications.length);
  const integer = { ...all, domain: "integer", claim: "x!=37" };
  const miss = check({ problem: integer }, "incomplete");
  assert.equal(miss.evidence.status, "not_found_in_bounds");
  check({ problem: { ...integer, claim: "x!=0" } }, "refuted");
});

test("systems require coverage for solves and nonempty hypotheses even for contradictions", () => {
  const problem = { ...real, variables: ["x", "y"], claim: "x+y=3", assumptions: ["x-y=1"] };
  assert.equal(check({ problem }).evidence.status, "unique");
  const feasible = { ...problem, assumptions: ["y>0"] };
  assert.equal(check({ problem: feasible }, "incomplete").evidence.status, "feasible");
  check({ problem: { ...feasible, quantifier: "exists" } });
  const impossible = { ...problem, quantifier: "exists", assumptions: ["x>0", "x<0"] };
  check({ problem: impossible }, "incomplete");
  const no = { ...impossible, assumptions: ["x+y=1"] };
  check({ problem: no, budget: 1 }, "incomplete");
  check({ problem: no, budget: 2 }, "refuted");
  check({ problem: { ...problem, domain: "integer" } }, "unsupported");
});

test("nonlinear systems backtrack once within budget and retain the selected solution, not the failed attempt", () => {
  const problem = { ...real, variables: ["x", "y"], claim: "x^2+y^2=25", assumptions: ["x*y=12"] };
  const limited = check({ problem, budget: 1 }, "unsupported");
  assert.equal(limited.stopReason, "budget");
  assert.equal(limited.method, "system");
  const result = check({ problem, problemId: limited.problemId, budget: 2 });
  assert.deepEqual(result.attempts.map(r => r.method), ["system", "eliminate_system"]);
  assert.equal(result.attempts[1].backtrackedFrom, "system");
  assert.equal(result.attempts[0].rechecked, false);
  assert.equal(result.method, "eliminate_system");
  assert.ok(!result.goals.some(g => g.id.startsWith("dep:")));
  assert.equal(result.evidence.solutionCells.length, 4);
  assert.equal(result.evidence.tuples.length, 4);
  const steps = [problem.claim, "x=3"];
  const audit = check({ problem, steps }, "incomplete");
  assert.equal(audit.targetStatus, "established");
  assert.equal(audit.chainStatus, "unsupported");
  const exists = { ...problem, quantifier: "exists" };
  check({ problem: exists, budget: 2 });
  const impossible = { ...exists, claim: "x^2+y^2=1" };
  assert.equal(check({ problem: impossible, budget: 2 }, "incomplete").stopReason, "budget");
  const no = check({ problem: impossible, budget: 3 }, "refuted");
  assert.deepEqual(no.attempts.map(a => a.method), ["system", "eliminate_system", "eliminate_domain"]);
  assert.equal(no.evidence.domainEvidence.rechecked, true);
  assert.deepEqual(no.evidence.domainEvidence.constraints, problem.assumptions);
  const emptySet = check({ problem: { ...problem, claim: impossible.claim }, budget: 3 });
  assert.deepEqual(emptySet.evidence.solutionCells, []);
  assert.equal(emptySet.goals.find(g => g.id === "domain").feasibility.status, "feasible");
  for (const quantifier of ["solve", "exists"]) {
    const inconsistent = { ...problem, quantifier, assumptions: ["x*y=12", "x*y=13"] };
    const blocked = check({ problem: inconsistent, budget: 4 }, "incomplete");
    assert.equal(blocked.targetStatus, "incomplete");
    assert.equal(blocked.evidence.domainEvidence.status, "infeasible");
    assert.equal(blocked.goals.find(g => g.id === "domain").status, "open");
  }
});

test("an infeasible conjunction needs a checked domain, not a rational probe or the claim itself", () => {
  const problem = { ...real, variables: ["x", "y"], quantifier: "exists", assumptions: ["x^2=2"], claim: "x=0" };
  const limited = check({ problem, budget: 2 }, "incomplete");
  assert.equal(limited.stopReason, "budget");
  const result = check({ problem, budget: 3 }, "refuted");
  assert.deepEqual(result.attempts.map(a => a.method), ["system", "system_domain", "exact_domain"]);
  assert.equal(result.attempts.at(-1).backtrackedFrom, "system_domain");
  const domain = result.goals.find(g => g.id === "domain");
  assert.equal(domain.feasibility.status, "feasible");
  assert.ok(domain.feasibility.rechecked && domain.feasibility.proof);
  const empty = check({ problem: { ...problem, assumptions: ["x^2=-1"] } }, "incomplete");
  assert.equal(empty.goals.find(g => g.id === "domain").feasibility.status, "infeasible");
});

test("strict own request fields, arrays, flags and parameter declarations; no accessor or proxy invocation", () => {
  let touched = false;
  const trap = () => { touched = true; throw new Error("unexpected access"); };
  const proxy = x => new Proxy(x, { get: trap, ownKeys: trap, getPrototypeOf: trap });
  const special = { expression: "sqrt(x)=1" };
  for (const args of [
    {}, null, proxy(special), Object.create(special), { ...special, problem: real }, { ...special, problemId: "forged" },
    { ...special, rechecked: true }, { ...special, [Symbol()]: 1 }, { ...special, parameter: "x" },
    { ...special, variable: undefined }, { ...special, assumptions: null }, { ...special, steps: ["x=1"] },
    { ...special, steps: Array(11).fill("x=1") }, { ...special, steps: Array(2) }, { ...special, steps: proxy([]) },
    { ...special, assumptions: Object.assign(["x>0"], { extra: 1 }) },
    { problem: proxy(real) }, { problem: { ...real, variables: proxy(["x"]) } },
    { problem: { ...real, targetStatus: "established" } }, { problem: real, parameter: "a" },
    { problem: real, problemId: null }, { problem: real, assumptions: [] }, { problem: real, variable: "x" },
    { problem: real, parameter: "aa" }, { problem: { ...real, obligations: [""] } },
    Object.defineProperty({}, "expression", { get: trap, enumerable: true }),
    Object.defineProperty({ ...special }, "budget", { value: 1 }),
    { problem: Object.defineProperty({ ...real }, "claim", { get: trap }) },
    { ...special, steps: Object.defineProperty(["x=1", "x=1"], 0, { get: trap }) },
    ...[0, 5, 1.5, "1", undefined].map(budget => ({ ...special, budget })),
  ]) assert.throws(() => resolve(args));
  assert.equal(touched, false);
});

test("oversized original guard lists fail closed instead of silently dropping exclusions", () => {
  const assumptions = Array.from({ length: 8 }, (_, i) =>
    `${"1/(".repeat(24)}x+${i + 1}${"+0".repeat(42)}${")".repeat(24)}>0`);
  assert.throws(() => resolve({ expression: "x=1", assumptions, budget: 1 }), /size limit/);
});
