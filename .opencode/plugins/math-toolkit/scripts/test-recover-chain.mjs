import assert from "node:assert/strict";
import test from "node:test";
import { compile, createCompiler } from "../lib/algebra.js";
import { compute } from "../lib/compute.js";
import { explainResolution } from "../lib/explain-resolution.js";
import { prepareProblem } from "../lib/problem.js";
import { realAudit } from "../lib/real-audit.js";
import { recoverChain } from "../lib/recover-chain.js";
import { resolve } from "../lib/resolve.js";

function request(steps, assumptions = []) {
  return { problem: { variables: ["x"], domain: "real", quantifier: "solve", claim: steps[0], assumptions }, steps };
}

function reconstructed(stage, submitted) {
  if ("steps" in stage) {
    assert.ok(!("format" in stage) && !("replacement" in stage));
    return stage.steps;
  }
  assert.equal(stage.format, "submitted_edit");
  assert.equal(typeof stage.replacement, "string");
  if ("restartAt" in stage) return [...submitted.slice(0, stage.restartAt), stage.replacement];
  const steps = [...submitted];
  steps[stage.replacedStep - 1] = stage.replacement;
  return steps;
}

function checked(input) {
  const result = recoverChain(input);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 13000);
  assert.ok(!("chart" in result));
  const recovery = result.recovery;
  assert.equal(recovery.status, "rechecked");
  assert.equal(recovery.rechecked, true);
  assert.ok(recovery.attempts > 0 && recovery.attempts <= 3);
  const steps = reconstructed(recovery, input.steps);
  assert.deepEqual(steps.slice(0, -1), input.steps.slice(0, recovery.restartAt));
  assert.equal(recovery.checkedTransitions, steps.length - 1);
  const forms = steps.map(text => compile(text, true).normalized);
  assert.ok(!forms.slice(0, -1).includes(forms.at(-1)));
  const replay = realAudit({ steps, variable: input.problem.variables[0],
    direction: "equivalent", assumptions: input.problem.assumptions });
  assert.equal(replay.status, "exact_equivalence");
  assert.equal(replay.cellCount, recovery.cellCount);
  return result;
}

test("lost irrational factors have an exact isolator; recovery does not replace the verdict", () => {
  const result = checked(request(["(x^2-2)(x-3)=0", "x-3=0"]));
  assert.equal(result.status, "refuted");
  assert.equal(result.verifiedPrefixLength, 1);
  assert.equal(result.firstFailure.lostCount, 2);
  assert.equal(result.firstFailure.gainedCount, 0);
  assert.ok(!result.replay && !result.iteration);
  assert.equal(result.firstFailure.witness.kind, "lost");
  const { polynomial, lower, upper } = result.firstFailure.witness.cell;
  assert.deepEqual(polynomial, ["1", "-3", "-2", "6"]);
  assert.ok(lower && upper);
});

test("division by x loses the exact zero branch unless excluded by an original assumption", () => {
  const steps = ["x(x-2)=0", "x=2"];
  const result = checked(request(steps));
  assert.deepEqual(result.firstFailure.witness.cell.point, ["0", "1"]);
  assert.equal(result.firstFailure.lostCount, 1);
  assert.equal(compile(result.recovery.steps.at(-1)).evaluate({ x: [0, 1] }).holds, true);
  const valid = recoverChain(request(steps, ["x!=0"]));
  assert.equal(valid.status, "exact_equivalence");
  assert.equal(valid.verifiedPrefixLength, 2);
  assert.ok(!valid.recovery && !valid.firstFailure);
});

test("strict order is retained at endpoints and on both sides of a pole", () => {
  const strict = checked(request(["-2*x<4", "x>=-2"]));
  assert.equal(strict.firstFailure.gainedCount, 1);
  assert.equal(strict.recovery.steps.at(-1), "x>-2");
  const pole = checked(request(["(x-2)/(x+1)>0", "x-2>0"]));
  assert.equal(pole.firstFailure.lostCount, 1);
  assert.equal(pole.firstFailure.witness.cell.kind, "interval");
  assert.equal(pole.firstFailure.domainChangeCount, 1);
  const corrected = compile(pole.recovery.steps.at(-1));
  assert.equal(corrected.evaluate({ x: [-1, 1] }), null);
  assert.equal(corrected.evaluate({ x: [-2, 1] }).holds, true);
  assert.equal(corrected.evaluate({ x: [2, 1] }).holds, false);
});

test("an earlier pure domain change takes priority over a later refutation", () => {
  const result = checked(request(["(x^2-1)/(x-1)=0", "x+1=0", "x=1"]));
  assert.equal(result.status, "domain_changed");
  assert.equal(result.firstFailure.from, 1);
  assert.equal(result.firstFailure.to, 2);
  assert.equal(result.firstFailure.reason, "domain_changed");
  assert.equal(result.firstFailure.witness.before, null);
  assert.equal(result.firstFailure.witness.after, false);
  assert.equal(result.firstFailure.domainChangeCount, 1);
  assert.equal(result.transitions[1].status, "refuted");
  assert.equal(result.recovery.restartAt, 1);
  assert.deepEqual(result.faultCells, [[2, 0, 0, 1], [3, 1, 1, 1]]);
});

test("fault cells use the original claim and eligible partition through the last covered fault", () => {
  const steps = ["(x-2)/(x-1)=0", "x=1", "x=1", "0=(2*x-4)/(x-1)", "x=2", "(x-2)/(x-2)=0",
    "x=5", "sin(x)=0", "x=6"];
  const result = checked(request(steps, ["x<=3"]));
  assert.equal(result.transitions[1].status, "exact_equivalence");
  assert.equal(result.unverifiedSuffix.from, 8);
  assert.deepEqual(result.iteration.changes.map(c => c.step), [2, 3, 5]);
  assert.equal(result.iteration.firstFailure.to, 6);
  assert.deepEqual(result.faultCells, [
    [2, 1, 1, 1], [3, 1, 1, 1], [5, 0, 0, 1], [6, 1, 0, 2], [7, 1, 0, 1],
  ]);
  const split = checked(request(["x>0", "x>=3", "x<=0"]));
  assert.equal(split.replay.firstFailure.lostCount, 1);
  assert.deepEqual(split.faultCells, [[2, 1, 0, 0], [3, 3, 2, 0]]);
  const maximum = checked(request(["x=0", ...Array(9).fill("x=1")]));
  assert.deepEqual(maximum.faultCells, Array.from({ length: 9 }, (_, i) => [i + 2, 1, 1, 0]));
  for (const input of [request(["x=2", "2*x=4"]), request(["x=2", "2*x=4", "sin(x)=0"]),
    request(["x=1", "x=2"], ["x<0", "x>0"]), request(["1/x=1", "2/x=2"], ["x=0"])]) {
    assert.ok(!("faultCells" in recoverChain(input)));
  }
});

for (const [suffix, reason] of [["sin(x)=0", /Unsupported word/], ["x^25=1", /degree exceeds 24/]]) {
  test(`an unchecked ${suffix} does not erase an exact refutation or its recovery`, () => {
    const steps = ["x(x-1)=0", "x=1"];
    const prefix = recoverChain(request(steps));
    const result = checked(request([...steps, suffix]));
    assert.equal(result.status, "refuted");
    assert.equal(result.verifiedPrefixLength, 1);
    assert.deepEqual(result.firstFailure, prefix.firstFailure);
    assert.deepEqual(result.transitions, prefix.transitions);
    assert.deepEqual(result.firstFailure.witness.cell.point, ["0", "1"]);
    assert.equal(result.unverifiedSuffix.from, 3);
    assert.equal(result.unverifiedSuffix.to, 3);
    assert.match(result.unverifiedSuffix.reason, reason);
    assert.equal(result.replay.status, "unsupported");
    assert.equal(result.replay.rechecked, false);
    assert.deepEqual(result.replay.unverifiedSuffix, result.unverifiedSuffix);
    assert.equal(result.replay.steps.at(-1), suffix);
  });

  test(`equivalence before ${suffix} is not full chain success`, () => {
    const result = recoverChain(request(["x(x-1)=0", "x=1", suffix, "x=2"], ["x!=0"]));
    assert.equal(result.status, "unsupported");
    assert.equal(result.verifiedPrefixLength, 2);
    assert.equal(result.transitions.length, 1);
    assert.equal(result.transitions[0].status, "exact_equivalence");
    assert.equal(result.firstFailure.from, 2);
    assert.equal(result.firstFailure.to, 3);
    assert.equal(result.unverifiedSuffix.from, 3);
    assert.equal(result.unverifiedSuffix.to, 4);
    assert.match(result.unverifiedSuffix.reason, reason);
    assert.equal(result.reason, result.unverifiedSuffix.reason);
    assert.ok(!result.recovery && !result.firstFailure.witness);
  });
}

test("prefix fallback retains the earliest domain change and the nearest unsupported boundary", () => {
  const steps = ["(x^2-1)/(x-1)=0", "x+1=0", "x=1"];
  const result = checked(request([...steps, "x^25=1", "sin(x)=0"]));
  assert.equal(result.status, "domain_changed");
  assert.deepEqual(result.firstFailure, recoverChain(request(steps)).firstFailure);
  assert.equal(result.transitions[1].status, "refuted");
  assert.equal(result.unverifiedSuffix.from, 4);
  assert.equal(result.unverifiedSuffix.to, 5);
  assert.match(result.unverifiedSuffix.reason, /degree exceeds 24/);
  assert.equal(result.replay.status, "refuted");
  assert.equal(result.replay.firstFailure.to, 3);
  assert.deepEqual(result.replay.unverifiedSuffix, result.unverifiedSuffix);
});

test("a first unsupported transition leaves later steps unchecked", () => {
  const result = recoverChain(request(["x=0", "sin(x)=0", "x=1"]));
  assert.equal(result.status, "unsupported");
  assert.equal(result.verifiedPrefixLength, 0);
  assert.deepEqual(result.transitions, []);
  assert.equal(result.unverifiedSuffix.from, 2);
  assert.equal(result.unverifiedSuffix.to, 3);
  assert.ok(!result.recovery);
});

test("hidden reciprocal and zero-power guards survive even if assumptions mask a hole", () => {
  const input = request(["1/(1/x)*(x-1)^0=2", "x=2"], ["x!=1"]);
  const result = checked(input);
  const corrected = compile(result.recovery.steps.at(-1));
  for (const x of [0, 1]) assert.equal(corrected.evaluate({ x: [x, 1] }), null);
  assert.equal(corrected.evaluate({ x: [2, 1] }).holds, true);
});

test("restart from the last sound step and replay the entire prefix under the original assumptions", () => {
  const input = request(["x^2=4", "x^2-4=0", "x=2"], ["x<3"]);
  const result = checked(input);
  assert.equal(result.verifiedPrefixLength, 2);
  assert.equal(result.recovery.restartAt, 2);
  assert.match(result.recovery.steps.at(-1), /\*/);
  const limited = checked(request(["x*(x-2)=0", "x=2", "x=3"], ["x>0"]));
  assert.equal(limited.recovery.restartAt, 2);
  assert.deepEqual(limited.recovery.steps, ["x*(x-2)=0", "x=2", "x^2-2*x=0"]);
  assert.equal(limited.verifiedPrefixLength, 2);
});

test("normalized zero comparisons get a zero-set or strictly increasing power, not a copy", () => {
  for (const [claim, wrong, expected] of [
    ["x=0", "x=1", "x^2=0"], ["x≠0", "x=0", "x^2!=0"],
    ["(x) ≥ 0", "x>0", "x^3>=0"], ["x>0", "x>=0", "x^3>0"],
    ["x<=0", "x<0", "x^3<=0"], ["x<0", "x>0", "x^3<0"],
  ]) {
    const result = checked(request([claim, wrong]));
    assert.equal(result.status, "refuted");
    assert.equal(result.recovery.steps.at(-1), expected);
    assert.equal(result.recovery.attempts, 1);
    assert.ok(!result.iteration);
  }
  // Even the first fallback should avoid a reversed, scaled sound suffix.
  const ranked = checked(request(["x=0", "x=1", "0=3*(x)^2"]));
  assert.equal(ranked.recovery.steps.at(-1), "x^3=0");
  assert.equal(ranked.replay.rechecked, true);
  assert.equal(realAudit({ steps: ranked.replay.steps }).status, "exact_equivalence");
});

test("no success from empty or undefined domains", () => {
  const empty = recoverChain(request(["2*x=0", "x=1", "x=0"], ["x>0", "x<0"]));
  assert.equal(empty.status, "no_eligible_cells");
  assert.equal(empty.recovery.rechecked, false);
  assert.ok(!empty.replay);
  const steps = ["1/x=1", "2/x=2"];
  const prefix = recoverChain(request(steps, ["x=0"]));
  const holes = recoverChain(request([...steps, "x=1"], ["x=0"]));
  const gain = recoverChain(request([...steps, "x=0", "sin(x)=0", "x=1"], ["x=0"]));
  assert.ok(!("faultCells" in prefix));
  assert.deepEqual(holes.faultCells, [[3, 0, 0, 1]]);
  assert.deepEqual(gain.faultCells, [[3, 0, 1, 1]]);
  assert.equal(gain.unverifiedSuffix.from, 4);
  for (const result of [prefix, holes, gain]) {
    assert.equal(result.status, "undefined_only");
    assert.deepEqual(result.firstFailure, prefix.firstFailure);
    assert.equal(result.recovery.attempts, 0);
    assert.equal(result.recovery.rechecked, false);
    assert.deepEqual(result.recovery.steps, []);
    assert.ok(!result.replay && !result.iteration);
  }
});

test("an isolated nonzero comparison can be collected without copying or padding a prior line", () => {
  for (const [claim, wrong, expected] of [
    ["x=2", "x=3", "x-2=0"],
    ["x>=-3", "x>-3", "x+3>=0"],
    ["x!=2/3", "x=2/3", "3*x-2!=0"],
  ]) {
    const { recovery } = checked(request([claim, wrong]));
    assert.equal(recovery.steps.at(-1), expected);
    assert.equal(recovery.attempts, 1);
  }
  const exhausted = checked(request(["x=2", " (x-2) = 0 ", "x=1"]));
  assert.equal(exhausted.recovery.restartAt, 2);
  assert.equal(exhausted.recovery.steps.at(-1), "(x-2)^2=0");
  const higher = checked(request(["x^7=2", "x^7-2=0", "x=1"]));
  assert.equal(higher.recovery.steps.at(-1), "(x^7-2)*(x^2+1)=0");
  const limited = recoverChain(request(["x-x=0", "0=0", "x=1"]));
  assert.equal(limited.status, "refuted");
  assert.equal(limited.recovery.status, "incomplete");
  assert.equal(limited.recovery.attempts, 0);
  assert.deepEqual(limited.recovery.steps, []);
});

test("bind the normalized claim and problem ID; reject malformed requests without invoking traps", () => {
  const input = request(["x^2 <= 4", "x<=2"]);
  const { problemId } = prepareProblem(input.problem);
  assert.equal(recoverChain({ ...input, steps: ["(x^2)≤4", "x<=2"], problemId }).problemId, problemId);
  assert.throws(() => recoverChain({ ...input, steps: ["x^2-4<=0", "x<=2"] }), /first step/);
  assert.throws(() => recoverChain({ ...input, problemId: `sha256:${"0".repeat(64)}` }), /does not match/);
  for (const problemId of [undefined, null, 42, ""]) assert.throws(() => recoverChain({ ...input, problemId }), /problemId/);
  for (const steps of [[], ["x=0"], Array(11).fill("x=0"), ["x=0", , "x=1"], ["x=0", 1]]) {
    assert.throws(() => recoverChain({ ...input, steps }));
  }
  assert.throws(() => recoverChain({ ...input, direction: "implies" }));
  let invoked = false;
  const trap = () => { invoked = true; throw new Error("unexpected access"); };
  const proxy = value => new Proxy(value, { get: trap, getPrototypeOf: trap, ownKeys: trap });
  for (const invalid of [proxy(input), { ...input, problem: proxy(input.problem) }, { ...input, steps: proxy(input.steps) },
    { ...input, get steps() { return trap(); } }, { ...input, steps: Object.defineProperty([...input.steps], 1, { get: trap }) }]) {
    assert.throws(() => recoverChain(invalid));
  }
  assert.equal(invoked, false);
});

test("unsupported contexts and steps never yield a checked replacement", () => {
  const input = request(["x=0", "y=0"]);
  for (const patch of [{}, { variables: ["x", "y"] }, { quantifier: "forall" }, { domain: "integer" },
    { claim: "sqrt(x)=0" }, { claim: "x^33=0" }]) {
    const result = recoverChain({ ...input, problem: { ...input.problem, ...patch } });
    assert.equal(result.status, "unsupported");
    assert.ok(!result.recovery);
  }
});

test("report cap retains the exact failure and a reconstructible nine-line restart", () => {
  const steps = [...Array(9).fill("\u3000".repeat(500) + "x(x-2)=0"), "x=2"];
  const result = checked(request(steps));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 13000);
  assert.equal(result.status, "refuted");
  assert.equal(result.firstFailure.from, 9);
  assert.deepEqual(result.firstFailure.witness.cell.point, ["0", "1"]);
  assert.equal(result.recovery.format, "submitted_edit");
  assert.equal(result.recovery.restartAt, 9);
  assert.equal(result.recovery.checkedTransitions, 9);
  assert.ok(!result.replay && !result.iteration);
});

test("a fresh replay changes only the failed destination, keeping the prefix, suffix and assumptions", () => {
  const steps = ["x^2=4", " x^2-4 = 0 ", "x=2", "  (x-2)*(x+2) = 0 ", " x+2=0 "];
  const input = request([...steps], ["x<0"]);
  const { status, firstFailure, recovery, replay, iteration } = checked(input);
  assert.ok(!iteration);
  assert.equal(status, "refuted");
  assert.equal(firstFailure.to, 3);
  assert.equal(recovery.steps.length, 3);
  assert.deepEqual(input.steps, steps);
  assert.equal(replay.replacedStep, 3);
  assert.deepEqual(replay.steps, [...steps.slice(0, 2), recovery.steps.at(-1), ...steps.slice(3)]);
  assert.equal(replay.status, "exact_equivalence");
  assert.equal(replay.rechecked, true);
  assert.equal(replay.verifiedPrefixLength, steps.length);
  assert.equal(replay.checkedTransitions, steps.length - 1);
  assert.ok(!replay.firstFailure && !replay.unverifiedSuffix && !replay.recovery);
  const check = realAudit({ steps: replay.steps, assumptions: input.problem.assumptions });
  assert.equal(check.status, replay.status);
  assert.equal(check.cellCount, replay.cellCount);
  assert.equal(check.eligibleCellCount, replay.eligibleCellCount);
  assert.equal(realAudit({ steps: replay.steps }).status, "refuted");
});

test("the earliest residual issue wins over a later refutation; replay remains a single change", () => {
  const steps = ["2*x=4", "x=1", "x=2", "(x-2)/(x-1)=0", "x=3"];
  const { firstFailure, recovery, replay } = checked(request(steps));
  assert.equal(firstFailure.to, 2);
  assert.equal(recovery.attempts, 1);
  assert.equal(replay.status, "domain_changed");
  assert.equal(replay.rechecked, false);
  assert.equal(replay.verifiedPrefixLength, 3);
  assert.equal(replay.checkedTransitions, 4);
  assert.equal(replay.firstFailure.to, 4);
  assert.equal(replay.firstFailure.domainChangeCount, 1);
  assert.deepEqual(replay.firstFailure.witness.cell.point, ["1", "1"]);
  assert.deepEqual(replay.steps.slice(2), steps.slice(2));
  assert.ok(!replay.recovery && !replay.unverifiedSuffix);
  const bad = checked(request(["2*x=4", "x=1", "x=1"]));
  assert.equal(bad.replay.status, "refuted");
  assert.equal(bad.replay.firstFailure.from, 2);
  assert.equal(bad.replay.firstFailure.lostCount, 1);
  assert.equal(bad.replay.firstFailure.gainedCount, 1);
  assert.equal(bad.replay.rechecked, false);
});

test("replay retains masked guards and catches cancellation of a hole in the suffix", () => {
  const steps = ["1/(1/x)*(x-1)^0=2", "x=2", "(x-2)/x=0"];
  const { replay } = checked(request(steps, ["x!=1"]));
  assert.equal(replay.status, "exact_equivalence");
  const corrected = compile(replay.steps[1]);
  for (const x of [0, 1]) assert.equal(corrected.evaluate({ x: [x, 1] }), null);
  const lost = checked(request([...steps, "x=2"], ["x!=1"]));
  assert.equal(lost.replay.status, "domain_changed");
  assert.equal(lost.replay.firstFailure.to, 4);
  assert.equal(lost.replay.firstFailure.witness.before, null);
});

test("an earlier source is rechecked after the full prefix before replay", () => {
  const input = request(["x*(x-2)=0", "x=2", "x=3", "x=2"], ["x>0"]);
  const { recovery, firstFailure, replay, iteration } = checked(input);
  assert.ok(!iteration);
  assert.equal(firstFailure.to, 3);
  assert.equal(recovery.restartAt, 2);
  assert.deepEqual(replay.steps, ["x*(x-2)=0", "x=2", "x^2-2*x=0", "x=2"]);
  assert.equal(replay.status, "exact_equivalence");
  assert.equal(realAudit({ steps: replay.steps, assumptions: input.problem.assumptions }).status, replay.status);
  assert.equal(realAudit({ steps: replay.steps }).status, "refuted");
  const multi = checkIteration(request([...input.steps, "x=4", "x=5"], ["x>0"]), [3, 5, 6]);
  assert.equal(multi.iteration.rechecked, true);
  assert.equal(multi.corrected[3], input.steps[3]);
});

test("a shorter restart under partition limits cannot silently replace multiple original steps", () => {
  // The full prefix uses all 64 polynomial slots; adding x-2 needs another.
  const assumptions = Array.from({ length: 8 }, (_, i) => Array.from({ length: i === 7 ? 3 : 8 },
    (_, j) => `(${8 * i + j + 2}*x)^0`).join("*") + (i === 7 ? "*x>3" : "=1"));
  // Retain the collected form too: otherwise it fits the full replay.
  const input = request(["-2*x=-4", "-2*x+4=0", "x=0", "x!=0", "x=0"], assumptions);
  const { recovery, firstFailure, replay, iteration } = checked(input);
  assert.ok(!iteration);
  assert.equal(firstFailure.to, 4);
  assert.equal(recovery.restartAt, 1);
  assert.equal(recovery.attempts, 2);
  assert.match(realAudit({ steps: ["-2*x=-4", "x=0", "x=2"], assumptions }).reason, /64 polynomials/);
  assert.equal(replay.status, "incomplete");
  assert.equal(replay.rechecked, false);
  assert.match(replay.reason, /earlier/);
  assert.deepEqual(replay.steps, []);
  assert.equal(replay.unverifiedSuffix.from, 5);
});

test("malformed and ambiguous suffixes never become complete replays in resolve", () => {
  for (const [suffix, reason] of [["x=(", /parenthesis/i], ["x(x-2)=0", /ambiguous/i]]) {
    for (const middle of [[], ["x=2"], ["x=3"]]) {
      const steps = ["2*x=4", "x=1", ...middle, suffix, "x=2"];
      const { chain, solution } = resolve(request(steps));
      const { replay } = chain;
      assert.equal(chain.status, "refuted");
      assert.equal(chain.firstFailure.to, 2);
      assert.equal(replay.rechecked, false);
      assert.equal(replay.status, middle[0] === "x=3" ? "refuted" : "unsupported");
      assert.equal(replay.firstFailure.to, middle[0] === "x=3" ? 3 : steps.length - 1);
      assert.equal(replay.checkedTransitions, middle.length + 1);
      assert.deepEqual(replay.steps.slice(2), steps.slice(2));
      assert.deepEqual(replay.unverifiedSuffix, chain.unverifiedSuffix);
      assert.match(replay.unverifiedSuffix.reason, reason);
      assert.match(solution, /First failure: 1 → 2/);
      assert.match(solution, /First residual issue: .*Unchecked replay steps/);
      if (middle[0] === "x=3") {
        const { iteration } = chain;
        assert.equal(iteration.status, "unsupported");
        assert.equal(iteration.rechecked, false);
        assert.equal(iteration.checkedTransitions, 2);
        assert.deepEqual(iteration.changes.map(c => c.step), [2, 3]);
        assert.deepEqual(iteration.unverifiedSuffix, chain.unverifiedSuffix);
        assert.deepEqual(iteration.firstFailure, { from: 3, to: 4, reason: chain.unverifiedSuffix.reason });
        assert.match(solution, /Iterative correction: unsupported.*Remaining issue: 3 → 4.*Unchecked steps 4\.\.5/);
      } else assert.ok(!chain.iteration);
    }
  }
});

test("full and brief keep the original verdict and separate replay within the shared budget", () => {
  const steps = ["2*x=4", "x=1", "x-2=0"];
  for (const budget of [1, 2]) {
    const run = report => JSON.parse(compute({}, { operation: "resolve", ...request(steps), budget, report })).result;
    const full = run("evidence"), brief = run("brief");
    assert.equal(full.attempts.length, budget);
    assert.equal(full.targetStatus, budget === 1 ? "incomplete" : "established");
    assert.equal(full.status, "incomplete");
    assert.equal(full.chainStatus, "refuted");
    assert.equal(full.chain.firstFailure.to, 2);
    assert.equal(full.chain.replay.status, "exact_equivalence");
    assert.equal(full.chain.recovery.attempts, 1);
    assert.deepEqual(brief.chain, full.chain);
    assert.equal(brief.solution, full.solution);
    assert.match(full.solution, /does not validate the original chain/);
    assert.match(full.solution, /Corrected replay: after replacing only step 2, all 2 transitions/);
  }
});

test("oversize replay preserves the original failure and small rechecked prefix", () => {
  const steps = ["2*x=4", "x=1", ...Array(8).fill("\u3000".repeat(500) + "x=2")];
  const { firstFailure, recovery, replay } = checked(request(steps));
  assert.equal(firstFailure.to, 2);
  assert.equal(recovery.rechecked, true);
  assert.deepEqual(recovery.steps, ["2*x=4", "2*x-4=0"]);
  assert.equal(replay.status, "exact_equivalence");
  assert.equal(replay.rechecked, true);
  assert.equal(replay.format, "submitted_edit");
  assert.equal(replay.replacedStep, 2);
  const corrected = reconstructed(replay, steps);
  assert.deepEqual(corrected, [...recovery.steps, ...steps.slice(2)]);
  assert.equal(realAudit({ steps: corrected }).status, replay.status);
  assert.equal(replay.checkedTransitions, 9);
});

function checkIteration(input, destinations) {
  const steps = [...input.steps], assumptions = [...input.problem.assumptions];
  const result = checked(input);
  const { firstFailure, recovery, replay, iteration } = result;
  const replacement = reconstructed(recovery, steps).at(-1);
  assert.deepEqual(input.steps, steps);
  assert.deepEqual(input.problem.assumptions, assumptions);
  assert.equal(firstFailure.to, destinations[0]);
  assert.equal(replay.firstFailure.to, destinations[1]);
  assert.equal(replay.rechecked, false);
  assert.deepEqual(iteration.changes.map(c => c.step), destinations);
  assert.equal(iteration.changes[0].replacement, replacement);
  const reused = iteration.changes.slice(1).some(c => c.replacement === replacement);
  assert.equal(iteration.reusedFromStep, reused ? destinations[0] : undefined);
  assert.equal(iteration.checkedTransitions, steps.length - 1);
  assert.ok(!iteration.steps && !iteration.transitions && !iteration.chart && !replay.chart);
  const audit = () => realAudit({ steps, assumptions }, undefined, { checkPrefix: false });
  for (const edit of iteration.changes) {
    const { step, replacement: text } = edit;
    assert.deepEqual(edit, { step, replacement: text });
    const check = audit();
    const residual = check.transitions.find(t => t.status !== "exact_equivalence");
    assert.equal(residual.to, step);
    if (step === destinations[0]) {
      assert.deepEqual(firstFailure, { ...residual, reason: residual.status });
      assert.equal(result.verifiedPrefixLength, residual.from);
      assert.equal(result.status, residual.status);
    }
    if (step === destinations[1]) {
      assert.deepEqual(replay.firstFailure, { ...residual, reason: residual.status });
      assert.deepEqual(reconstructed(replay, input.steps), steps);
      assert.equal(replay.verifiedPrefixLength, residual.from);
      assert.equal(replay.status, residual.status);
    }
    if (text !== replacement) {
      const key = compile(text, true).normalized;
      assert.ok(!steps.some(line => compile(line, true).normalized === key));
    }
    steps[step - 1] = text;
  }
  const final = audit();
  if (iteration.rechecked) {
    assert.equal(iteration.status, "exact_equivalence");
    assert.equal(final.status, "exact_equivalence");
    assert.equal(final.transitions.length, steps.length - 1);
    assert.ok(final.transitions.every(t => t.status === "exact_equivalence"));
    assert.equal(iteration.cellCount, final.cellCount);
    assert.equal(iteration.eligibleCellCount, final.eligibleCellCount);
    assert.ok(final.eligibleCellCount > 0);
    assert.ok(!iteration.firstFailure && !iteration.unverifiedSuffix);
  } else {
    const residual = final.transitions.find(t => t.status !== "exact_equivalence");
    assert.deepEqual(iteration.firstFailure, { from: residual.from, to: residual.to, reason: residual.status });
  }
  return { ...result, corrected: steps };
}

test("one error keeps isolation; consecutive errors avoid a scaled copy of the claim", () => {
  assert.equal(checked(request(["2*x=4", "x=1", "x-2=0"])).recovery.steps.at(-1), "x=2");
  for (const count of [2, 3]) {
    const steps = ["2*x=4", ...Array(count).fill("x=1")];
    const result = checkIteration(request(steps), count === 2 ? [2, 3] : [2, 3, 4]);
    assert.equal(result.status, "refuted");
    assert.equal(result.transitions[1].status, "exact_equivalence");
    assert.equal(result.iteration.rechecked, true);
    assert.equal(result.iteration.cellCount, 3);
    assert.ok(result.replay.cellCount > result.iteration.cellCount);
    assert.deepEqual(result.corrected, ["2*x=4", "(2*x-4)^2=0", "(2*x-4)^3=0", "(2*x)^3=64"].slice(0, count + 1));
    const { solution } = resolve(request(steps));
    assert.match(solution, count === 3 ? /distinct rewrites at steps 3, 4/ : /distinct rewrite at step 3/);
    assert.doesNotMatch(solution, /Reused/);
  }
  const isolated = checkIteration(request(["x=2", "x=1", "x=1"]), [2, 3]);
  assert.deepEqual(isolated.corrected.slice(1), ["(x-2)^2=0", "(x-2)^3=0"]);
  assert.equal(isolated.iteration.rechecked, true);
  // A nonzero guard supplies a positive multiplier unless the chart is full.
  const guarded = checkIteration(request(["1/x=0", "x=1", "x=1"]), [2, 3]);
  assert.deepEqual(guarded.corrected.slice(1), ["1=0/(x)", "(x)^2=0*(x)^0"]);
  const assumptions = Array.from({ length: 8 }, (_, i) => Array.from({ length: i === 7 ? 6 : 8 },
    (_, j) => `(${8 * i + j + 1}*x)^0`).join("*") + "=1");
  const exhausted = request(["1/x=0", "x!=0", "x!=0"], assumptions);
  const fallback = checkIteration(exhausted, [2, 3]);
  assert.deepEqual(fallback.corrected.slice(1), ["1=0/(x)", "1=0/(x)"]);
  assert.equal(fallback.iteration.reusedFromStep, 2);
  assert.match(resolve(exhausted).solution, /Reused the checked rewrite from step 2 at step 3\./);
  // Even the only prefix-derived rewrite can already occur in the suffix.
  const copy = checkIteration(request([...exhausted.steps, "1=0/(x)"], assumptions), [2, 3]);
  assert.equal(copy.iteration.rechecked, true);
  assert.equal(copy.iteration.reusedFromStep, 2);
});

test("exhausted source forms give three independently rechecked edits without powering a proposal", () => {
  for (const [prefix, expected] of [
    [["x=0"], ["x^2=0", "x^3=0", "x^3=-x"]],
    [["x>=0"], ["x^3>=0", "x^3>=-x", "x^5>=0"]],
    [["x=2", "x-2=0"], ["(x-2)^2=0", "(x-2)^3=0", "x^3=8"]],
    [["x<-2", "x+2<0"], ["(x+2)^3<0", "x^3<-8", "(x+2)^3<-x-2"]],
  ]) {
    const input = request([...prefix, "x=1", "x=3", "x=4"]);
    const { corrected, iteration } = checkIteration(input, [1, 2, 3].map(i => i + prefix.length));
    assert.equal(iteration.rechecked, true);
    assert.deepEqual(corrected, [...prefix, ...expected]);
    assert.ok(!iteration.reusedFromStep);
  }
});

test("powered inequalities retain masked reciprocal and zero-power holes even at zero", () => {
  const input = request(["1/(1/x)*(x-1)^0>=0", "x=3", "x=4", "x=5"], ["x!=0", "x!=1"]);
  const { corrected, iteration } = checkIteration(input, [2, 3, 4]);
  assert.equal(iteration.rechecked, true);
  assert.equal(realAudit({ steps: corrected }).status, "exact_equivalence");
  assert.deepEqual(corrected.slice(1), ["x^3>=0/(x)+0/(x-1)", "x^3>=-x+0/(x)+0/(x-1)", "x^5>=0/(x)+0/(x-1)"]);
  for (const text of corrected.slice(1)) {
    const item = compile(text);
    for (const x of [0, 1]) assert.equal(item.evaluate({ x: [x, 1] }), null);
  }
});

test("three different checked forms come from the original, not from a bad destination", () => {
  for (const [claim, expected] of [
    ["2*x+1<=6", ["(2*x-5)^3<=0", "(2*x)^3<=125", "(2*x-5)^3<=-2*x+5"]],
    ["-2*x<-4", ["(-2*x+4)^3<0", "(-2*x)^3<-64", "(-2*x+4)^3<2*x-4"]],
    ["x^2+x=6", ["(x+3)*(x-2)=0", "(2*x+1)^2=25", "x*(x+1)=6"]],
  ]) {
    const steps = [claim, "x=1", "x=1", "x=9"];
    const { iteration, corrected } = checkIteration(request(steps), [2, 3, 4]);
    assert.equal(iteration.rechecked, true);
    assert.deepEqual(corrected.slice(1), expected);
    assert.ok(!("reusedFromStep" in iteration));
  }
  const fractional = checkIteration(request(["x>=3/5", "x>0", "x>0"]), [2, 3]);
  assert.deepEqual(fractional.corrected.slice(1), ["(5*x-3)^3>=0", "(5*x)^3>=27"]);
});

test("complete the square for either sign, strictness and zero discriminant", () => {
  for (const [claim, expected] of [
    ["2*x^2+3*x-1<0", "(4*x+3)^2<17"],
    ["-2*x^2+3*x+1<=0", "(-4*x+3)^2>=17"],
    ["-2*x^2+3*x+1>0", "(-4*x+3)^2<17"],
    ["-2*x^2+3*x+1!=0", "(-4*x+3)^2!=17"],
    ["x^2+x+2=0", "(2*x+1)^2=-7"],
  ]) {
    const { corrected, iteration } = checkIteration(request([claim, "x=1", "x=2", "x=3"]), [2, 3, 4]);
    assert.equal(iteration.rechecked, true);
    assert.equal(corrected[1], expected);
  }
  const double = request(["-x^2+2*x-1>=0", "x=2", "x=3", "x=4", "x^2-2*x<=-1"]);
  assert.equal(checkIteration(double, [2, 3, 4]).corrected[2], "-2*x+2=0");
  const single = checked(request(["x^2+x-3=0", "x^2=-x+3", "x^2+x=3", "x=1"]));
  assert.equal(single.recovery.restartAt, 3);
  assert.equal(single.recovery.steps.at(-1), "(2*x+1)^2=13");
});

test("masked reciprocal and zeroth-power holes survive even in a completed square", () => {
  const steps = ["-2*(1/(1/x))^2+3*x>=-(x-1)^0", "x=0", "x=1", "x=2", "-2<=-4*x^2+6*x"];
  const result = checkIteration(request(steps, ["x!=0", "x!=1"]), [2, 3, 4]);
  assert.equal(result.iteration.rechecked, true);
  assert.equal(result.corrected[1], "(-4*x+3)^2<=17+0/(x)+0/(x-1)");
  assert.equal(realAudit({ steps: result.corrected.slice(0, 4) }).status, "exact_equivalence");
  for (const text of result.corrected.slice(1, 4)) {
    const item = compile(text);
    for (const x of [0, 1]) assert.equal(item.evaluate({ x: [x, 1] }), null);
  }
});

test("extract the full monomial and distribute a binomial factor without losing either branch", () => {
  for (const [claim, expected, roots] of [
    ["x^4+3*x^2=0", "x^2*(x^2+3)=0", [0]],
    ["x^2=4", "x*(x-2)=-2*(x-2)", [-2, 2]],
  ]) {
    const { corrected, iteration } = checkIteration(request([claim, "x=1", "x=3", "x=5"]), [2, 3, 4]);
    assert.equal(iteration.rechecked, true);
    assert.equal(corrected[2], expected);
    for (const x of roots) assert.equal(compile(expected).evaluate({ x: [x, 1] }).holds, true);
  }
  const steps = ["x^3+x+1=0", "x=1", "x=2", "x=3", "-2=2*x*(x^2+1)"];
  const { corrected } = checkIteration(request(steps), [2, 3, 4]);
  assert.deepEqual(corrected.slice(1), ["(x^3+x+1)^2=0", "(x^3+x+1)^3=0", "(x^3+x)^3=-1", steps[4]]);
});

test("defer a scaled or reversed untouched residual until fresh alternatives run out", () => {
  const steps = ["-3*x>=-6", "x=1", "x=3", "x=4", "0>=6*x-12"];
  const { corrected, iteration } = checkIteration(request(steps), [2, 3, 4]);
  assert.equal(iteration.rechecked, true);
  assert.deepEqual(corrected.slice(1), ["(-3*x+6)^3>=0", "(-3*x)^3>=-216", "(-3*x+6)^3>=3*x-6", steps[4]]);
});

test("first and later edits avoid padded, regrouped or scaled sound forms across spaced errors", () => {
  for (const [claim, middle, last, expected] of [
    ["2*x+3=7", "x+5=2+5", "(x-2)+5=5", ["(2*x-4)^2=0", "(2*x-4)^3=0", "(2*x)^3=64"]],
    ["x=2", "0=3*((x-2))", "((2*x-4)^2)+x=x", ["(x-2)^3=0", "x^3=8", "(x-2)^3=-x+2"]],
    ["x^2=4", "0=(2*x-4)*(3*x+6)", "x^2-4+x=x", ["x*(x-2)=-2*(x-2)", "(x^2-4)^2=0", "(x^2-4)^3=0"]],
    ["x=0", "3*(x*x)=0", "0=(2*x)^3", ["x^3=-x", "x^5=0", "x^5=-x"]],
  ]) {
    const input = request([claim, "x=9", middle, "x=8", last, "x=7"]);
    const { corrected, iteration } = checkIteration(input, [2, 4, 6]);
    assert.equal(iteration.rechecked, true);
    assert.deepEqual(corrected, [claim, expected[0], middle, expected[1], last, expected[2]]);
  }
});

test("retained flattened powers and recollected terms block even projectively scaled replacements", () => {
  const input = request(["x=3", "x=1", "0=(2*x-6)*(15-5*x)", "x=1",
    "(3-x)*(3-x)*(2*x-6)=0", "x=2", "27=x*x*x+2*x-x-x"]);
  const { corrected, iteration } = checkIteration(input, [2, 4, 6]);
  assert.equal(iteration.rechecked, true);
  // For this family even full polynomial expansion distinguishes each
  // replacement. Cross-multiply coefficients independently of ranking.
  const residuals = corrected.map(text => compile(text).polynomial);
  for (const { step } of iteration.changes) {
    const poly = residuals[step - 1];
    const [key, n] = poly.entries().next().value;
    for (const other of residuals) {
      if (other === poly) continue;
      assert.ok(poly.size !== other.size || !other.has(key) ||
        [...poly].some(([p, m]) => !other.has(p) || m * other.get(key) !== n * other.get(p)));
    }
  }
});

test("net factors, scaled sums and nested inverses block copies even across masked holes", () => {
  for (const [last, assumptions] of [["(1+x^3)^2/(2*x^3+2)=9/2", []], ["9=((1+x^3)^-1)^-1", ["x!=-1"]]]) {
    const steps = ["(x+1)^0*x=2", "x=7", "(x-2)^2*(1+x)/(3*x+3)=0", "x=8",
      "0=(2-x)^3/(1/(x+1))*(2+2*x)^-1", "x=9", last];
    const { iteration, corrected } = checkIteration(request(steps, assumptions), [2, 4, 6]);
    assert.equal(iteration.rechecked, true);
    // The untouched lines already supply (x-2)^2, (x-2)^3 and x^3-8.
    assert.deepEqual(iteration.changes.map(c => c.replacement),
      ["(x-2)^3=-x+2+0/(x+1)", "(x-2)^5=0/(x+1)", "(x-2)^5=-x+2+0/(x+1)"]);
    assert.equal(realAudit({ steps: corrected }).status, "exact_equivalence");
    for (const { replacement } of iteration.changes) {
      assert.equal(compile(replacement).evaluate({ x: [-1, 1] }), null);
    }
  }
});

test("ranking skips nested zeroth powers and cancels reordered factor lists in a retained line", () => {
  const retained = "0=((x+479)^0*(x+481))^0*(x-397)^2*(x+483)*(x+481)*(x+479)/((479+x)*(x+483)*(481+x))";
  const input = request(["x=397", "x=448", retained, "x=449", "x=450"], ["x!=-479", "x!=-481", "x!=-483"]);
  const { corrected, iteration } = checkIteration(input, [2, 4, 5]);
  assert.equal(iteration.rechecked, true);
  assert.deepEqual(corrected, ["x=397", "(x-397)^3=0", retained, "x^3=62570773", "(x-397)^3=-x+397"]);
});

test("repeated sources and cancelling terms preserve the order of spaced corrections", () => {
  const input = request(["(x-43)*(x+49)=0", "(x^2+6*x)/3 = 2107/3", "(x-43)(x+49) = 0",
    "(x^2+6*x)/3=2107/3", "x=50", "x^2-x+7*x+4+3*x=2111+3*x", "x=50", "x=50"]);
  const { corrected, recovery, iteration } = checkIteration(input, [5, 7, 8]);
  assert.equal(recovery.attempts, 1);
  assert.equal(iteration.rechecked, true);
  assert.deepEqual([corrected[4], corrected[6], corrected[7]],
    ["(6*x+18)^2=76176", "x*(x+6)=2107", "(x^2+6*x-2107)^2=0"]);
});

test("when ordinary powers are retained, use bounded alternatives from the original only", () => {
  const input = request(["x>=0", "x=1", "0<=x^3", "x=1", "0<=x^5", "x=2", "x^3>=-x"]);
  const { iteration } = checkIteration(input, [2, 4, 6]);
  assert.equal(iteration.rechecked, true);
  assert.deepEqual(iteration.changes.map(c => c.replacement), ["x^5>=-x", "x^7>=0", "(x)*(x^2+1)>=0"]);
  const higher = checkIteration(request(["x^5<0", "x=1", "x=1", "x=1"]), [2, 3, 4]);
  assert.equal(higher.iteration.rechecked, true);
  assert.deepEqual(higher.corrected.slice(1), ["x<0", "(x^5)*(x^2+1)<0", "x^2*(x^5)<-x^5"]);
});

test("high monomials preserve parity, orientation and untouched sound forms", () => {
  const even = checkIteration(request(["-x^10<0", "x=3", "x=2", "x=1"]), [2, 3, 4]);
  assert.deepEqual(even.corrected.slice(1), ["x^2>0", "(-x^10)*(x^2+1)<0", "x^2*(-x^10)<x^10"]);
  const odd = checkIteration(request(["x^7>=0", "x=1", "0<=2*x", "x=2", "x=3"]), [2, 4, 5]);
  assert.deepEqual(odd.corrected.slice(1), ["(x^7)*(x^2+1)>=0", "0<=2*x", "x^2*(x^7)>=-x^7", "(x^7)/(x^2+1)>=0"]);
  const limit = checkIteration(request(["x^32=0", "x=1", "x=1", "x=1"]), [2, 3, 4]);
  assert.deepEqual(limit.corrected.slice(1), ["x=0", "(x^32)/(x^2+1)=0", "x^30=0"]);
  for (const result of [even, odd, limit]) assert.equal(result.iteration.rechecked, true);
  const single = checked(request(["x^9=3", "x=1", "0=2*x^9-6"]));
  assert.equal(single.replay.rechecked, true);
  assert.equal(single.replay.steps[1], "(x^9-3)*(x^2+1)=0");
});

test("a saturated chart still admits source-only sparse splits and residual powers", () => {
  for (const [op, power] of [["=", 2], [">=", 3]]) {
    const input = request([`x^9${op}3`, "x=1", `x^9-3${op}0`, "x=2", "x=4"], ["x^12+1>0"]);
    const { iteration, corrected } = checkIteration(input, [2, 4, 5]);
    assert.equal(iteration.rechecked, true);
    assert.deepEqual(corrected.slice(0, 4), [input.steps[0], `(x^4-1)*(x^5+x)${op}-x+3`, input.steps[2],
      `(x^9-3)^${power}${op}0`]);
    assert.equal(corrected[4], op === "=" ? "(x^9-3)^3=0" : "x*(x^4-1)^2>=-2*x^5+x+3");
    const partial = checked(request([...input.steps, "x^25=1"], input.problem.assumptions));
    assert.equal(partial.iteration.status, "unsupported");
    assert.equal(partial.iteration.rechecked, false);
    assert.equal(partial.iteration.unverifiedSuffix.from, 6);
    assert.deepEqual(partial.iteration.changes, iteration.changes);
  }
  for (const [degree, last] of [[18, "-2*(x^9-1)^2>=4*x^9+11"], [19, "-2*x*(x^9-1)^2>=4*x^10-2*x+13"]]) {
    const input = request([`-2*x^${degree}>=13`, "x=1", `-2*x^${degree}-13>=0`, "x=2", "x=4"],
      [`x^${21 - degree}-7!=0`]);
    const { iteration, corrected } = checkIteration(input, [2, 4, 5]);
    assert.equal(iteration.rechecked, true);
    assert.equal(corrected[3], last);
    assert.match(corrected[4], /^\(-2\*x\+2\)\*\(/);
    assert.ok(!iteration.reusedFromStep);
  }
});

test("compact partial zeros retain every hole when the ordinary guard product cannot compile", () => {
  const input = request(["-x^9*(x^16)^0*(x^17)^0*(x-3)^0>=0", "x=1", "x=2", "x=4"], ["x!=0", "x!=3"]);
  assert.throws(() => compile("x<=0/(x^16)+0/(x^17)+0/(x-3)"), /degree exceeds 32/);
  const { iteration, corrected } = checkIteration(input, [2, 3, 4]);
  assert.equal(iteration.rechecked, true);
  assert.ok(!iteration.reusedFromStep);
  assert.equal(realAudit({ steps: corrected }).status, "exact_equivalence");
  for (const text of corrected.slice(1)) {
    const item = compile(text);
    assert.deepEqual(item.exclusions, compile(input.steps[0]).exclusions);
    for (const x of [0, 3]) assert.equal(item.evaluate({ x: [x, 1] }), null);
  }
});

test("ordered high quotients need no expanded denominator-square residual", () => {
  assert.throws(() => compile("x^32*x^31>0"), /degree exceeds 32/);
  const single = checked(request(["-x^32/x^31>0", "x<0"]));
  assert.equal(single.status, "domain_changed");
  assert.equal(single.firstFailure.domainChangeCount, 1);
  assert.equal(single.recovery.attempts, 1);
  assert.equal(compile(single.recovery.steps[1]).evaluate({ x: [0, 1] }), null);
  for (const [claim, expected, hole] of [
    ["x^32/x^31>0", "x^3>0*(x^31)^0", 0],
    ["0>-(x-3)^31/(x+7)^32", "-(x-3)/(x+7)^2<0", -7],
    ["(x^2-2)^16/(x^2-9)^15<=0", "(x^2-2)^2/(x^2-9)<=0", 3],
    ["(x-5)^(-32)>0", "(x-5)^(-2)>0", 5],
  ]) {
    const steps = [claim, "x=4", `  ${claim} `, "x=4"];
    const { iteration, corrected } = checkIteration(request(steps, [`x!=${hole}`]), [2, 4]);
    assert.equal(iteration.rechecked, true);
    assert.ok(!iteration.reusedFromStep);
    assert.equal(corrected[2], steps[2]);
    assert.equal(compile(corrected[1]).normalized, compile(expected).normalized);
    assert.equal(realAudit({ steps: corrected }).status, "exact_equivalence");
    for (const { replacement } of iteration.changes) {
      assert.equal(compile(replacement).evaluate({ x: [hole, 1] }), null);
    }
  }
});

function checkFaults(prefix, fault, count, assumptions, hole) {
  const input = request([...prefix, ...Array(count).fill(fault)], assumptions);
  const destinations = Array.from({ length: count }, (_, i) => prefix.length + i + 1);
  const result = count === 1 ? checked(input) : checkIteration(input, destinations);
  assert.equal(result.verifiedPrefixLength, prefix.length);
  assert.equal(result.recovery.restartAt, prefix.length);
  if (count > 1) {
    assert.equal(result.iteration.rechecked, true);
    assert.ok(!result.iteration.reusedFromStep);
  }
  const steps = result.corrected ?? result.recovery.steps;
  assert.deepEqual(steps.slice(0, prefix.length), prefix);
  // A retained line may rely on assumptions. Check the new lines against
  // the claim without them as well as the whole chain under them above.
  const replacements = steps.slice(prefix.length);
  assert.equal(realAudit({ steps: [steps[0], ...replacements] }, undefined, { checkPrefix: false }).status, "exact_equivalence");
  const edits = replacements.map(text => compile(text, true));
  assert.equal(new Set(edits.map(edit => edit.normalized)).size, count);
  for (const edit of edits) assert.equal(edit.evaluate({ x: [hole, 1] }), null);
  return { status: result.status, edits };
}

test("full-chart quotients keep the pole and reserve pure cancellation for single edits", () => {
  assert.throws(() => compile("(x^32-2*x^31)*x^31>0"), /degree exceeds 32/);
  const prefix = ["x^32/x^31>2", "x^32/x^31-2>0", "2<x^32/x^31", "-(x^32/x^31)<-2"];
  for (const count of [1, 2, 3]) {
    const { status, edits } = checkFaults(prefix, "x>2", count, ["x^22-7!=0"], 0);
    assert.equal(status, "domain_changed");
    const expected = count === 1 ? ["x^2/x>2"] :
      ["x^3-2*x^2>0*(x^31)^0", "x*(x^2-2*x)>0*(x^31)^0", "x^2*(x-2)>0*(x^31)^0"];
    assert.deepEqual(edits.map(edit => edit.normalized), expected.slice(0, count).map(text => compile(text).normalized));
  }
  // Independently reducing the powers to x^2/x here would turn x^3 into x.
  const ratio = "-x^32/x^29";
  const { edits } = checkFaults([`${ratio}<=-2`, `${ratio}-(-2)<=0`, `-2>=${ratio}`, `-(${ratio})>=2`],
    "x<=-2", 3, ["x!=0"], 0);
  for (const edit of edits) assert.equal(edit.evaluate({ x: [3, 2] }).holds, true);
});

test("compact original guards work when neither the expanded zero nor normalized input fits", () => {
  const claim = "((x-3)^32)^0*x" + "+0".repeat(26) + ">2";
  assert.throws(() => compile(compile(claim).normalized), /depth exceeds 24/);
  for (const count of [1, 2, 3]) {
    const { status, edits } = checkFaults([claim], "x>2", count, [], 3);
    assert.equal(status, "refuted");
    for (const edit of edits) assert.deepEqual(edit.exclusions, compile(claim).exclusions);
  }
  checkFaults([claim, "x>2"], "x>3", 3, ["x!=3"], 3);
});

test("regroup high rational powers without changing their values across a nonzero threshold", () => {
  for (const ratio of ["(x-1)^22/(x+1)^22", "((x-1)/(x+1))^18", "x^17/(x+1)^20", "(x+1)^(-19)"]) {
    const prefix = [`${ratio}>2`, `${ratio}-2>0`, `2<${ratio}`, `-(${ratio})<-2`];
    const { status, edits } = checkFaults(prefix, "x>2", 3, ["x!=-1"], -1);
    assert.equal(status, "refuted");
    for (const edit of edits) assert.match(edit.normalized, /\*/);
  }
});

test("signed bases and partial quotients retain distinct revisions with or without earlier rearrangements", () => {
  for (const [ratio, holes] of [
    ["(-x)^31/(-x)^30", [0]],
    ["(-x)^29/x^28", [0]],
    ["((x-3)^32)^0*(x-1)^18/(x+1)^19", [-1, 3]],
  ]) {
    const claim = `${ratio}<=2`;
    for (const prefix of [[claim], [claim, `${ratio}-2<=0`, `2>=${ratio}`, `-(${ratio})>=-2`]]) {
      const { edits } = checkFaults(prefix, "x<=2", 3, holes.map(x => `x!=${x}`), holes[0]);
      for (const edit of edits) for (const x of holes) assert.equal(edit.evaluate({ x: [x, 1] }), null);
    }
  }
});

test("unexpanded high powers keep reciprocal and signed zero-power holes even outside the assumptions", () => {
  for (const [claim, holes] of [
    ["1/(1/(x-3)^32)*(x+5)^(-0)>=0", [3, -5]],
    ["((x-3)^32)^(+0)*x>0", [3]],
    ["((x-3)^32)^(-0)=1", [3]],
    ["(x-3)^32/(x-3)^32=1", [3]],
  ]) {
    const input = request([claim, "x=0", "x=0"], holes.map(x => `x!=${x}`));
    const { iteration, corrected } = checkIteration(input, [2, 3]);
    assert.equal(iteration.rechecked, true);
    assert.ok(!iteration.reusedFromStep);
    assert.equal(realAudit({ steps: corrected }).status, "exact_equivalence");
    for (const { replacement } of iteration.changes) {
      for (const x of holes) assert.equal(compile(replacement).evaluate({ x: [x, 1] }), null);
    }
  }
});

test("shifted powers do not reduce inside a sum; unchecked tails stay verbatim", () => {
  const claim = "(x-3)^32-(x-3)^30>=0";
  const steps = [claim, "x=1", "x=1"];
  const { corrected, iteration } = checkIteration(request(steps), [2, 3]);
  assert.equal(iteration.rechecked, true);
  // Reduce multiplicity in the whole difference, not in its summands.
  const reduced = compile("(x-3)^2*((x-3)^2-1)>=0");
  for (const line of corrected.slice(1)) assert.deepEqual(compile(line).numerator, reduced.numerator);
  assert.notEqual(compile(corrected[1]).normalized, compile(corrected[2]).normalized);
  assert.match(corrected[2], /\)\*\(/);
  for (const tail of ["sin(x)=0", "x^25=1"]) {
    const partial = checked(request([...steps, tail, " x=1 "]));
    assert.equal(partial.iteration.status, "unsupported");
    assert.equal(partial.iteration.rechecked, false);
    assert.deepEqual(partial.iteration.changes, iteration.changes);
    assert.deepEqual(partial.replay.steps.slice(3), [tail, " x=1 "]);
    assert.equal(partial.unverifiedSuffix.from, 4);
  }
});

test("saturated sparse binomials retain the lower power without reusing the first correction", () => {
  for (const [prefix, assumptions, last] of [
    [["x^24>2*x", "x^24-2*x>0", "x*(x^23-2)>0"], [], "(x^12-1)*(x^12+1)>2*x-1"],
    [["x^19=2*x", "x^19-2*x=0", "x*(x^18-2)=0"], ["x^5-7!=0"], "(x^9-1)*(x^10+x)=x"],
    [["x^32>2*x^31", "x^32-2*x^31>0", "x*(x^31-2*x^30)>0", "x^31*(x-2)>0"],
      ["x^21-7!=0"], "(x^16-1)*(x^16+1)>2*x^31-1"],
  ]) {
    const input = request([...prefix, "x=0", "x=0"], assumptions);
    const { iteration, corrected } = checkIteration(input, [prefix.length + 1, prefix.length + 2]);
    assert.equal(iteration.rechecked, true);
    assert.ok(!iteration.reusedFromStep);
    assert.ok(corrected.slice(prefix.length).includes(last));
    for (const line of corrected.slice(prefix.length)) assert.match(line, /\*\(/);
  }
  // Dropping the last bad line releases a root; the old quadratic still fits.
  const input = request(["x^19>2*x", "x^19-2*x>0", "x*(x^18-2)>0", "x=0", "x=1"], ["x^3-7!=0"]);
  assert.equal(checkIteration(input, [4, 5]).corrected.at(-1), "(x^19-2*x)*(x^2+1)>0");
});

test("projective ranking sees through flattened powers, collected terms, scaling and a swapped suffix", () => {
  const claim = "x^18>3";
  const suffix = "4+5*x<(2+3*x^3*x^3*x^3-x^9)*(x^9-1)+3*x+2*x";
  const assumptions = ["x^5-11!=0"];
  const input = request([claim, "x=0", suffix, "x=0", "x=0"], assumptions);
  const { corrected, iteration } = checkIteration(input, [2, 4, 5]);
  assert.equal(iteration.rechecked, true);
  assert.equal(corrected[2], suffix);
  // The tempting (x^9-1)*(x^9+1)>2 is already in the unedited suffix.
  assert.deepEqual(iteration.changes.map(c => c.replacement), [
    "(x^9-1)^2>-2*x^9+4", "(x-1)*(x^17+x^16)>-x^16+3", "(x^2-1)*(x^16+x^14)>-x^14+3",
  ]);
});

test("partial factors preserve a dense residual with no spare squarefree degree", () => {
  const prefix = ["x^16+3*x^11-2*x^5+5<0", "-5>x^5*(x^11+3*x^6-2)"];
  for (const count of [2, 3]) {
    const input = request([...prefix, ...Array(count).fill("x=0")], ["x^7-7!=0"]);
    const { iteration } = checkIteration(input, count === 2 ? [3, 4] : [3, 4, 5]);
    assert.equal(iteration.rechecked, true);
    const edits = iteration.changes.map(c => c.replacement);
    assert.deepEqual(edits, ["x^11*(x^5+3)<2*x^5-5", "x*(x^15+3*x^10-2*x^4)<-5",
      "x^2*(x^14+3*x^9-2*x^3)<-5"].slice(0, count));
    for (const text of edits) assert.deepEqual(compile(text).numerator, compile(prefix[0]).numerator);
  }
});

test("high rational rewrites use invertible guarded factors, not reassociation of the ratio", () => {
  const claim = "((x-3)^32)^0*(x-23)^19/(x+31)^20>2";
  const degree = poly => Math.max(...[...poly.keys()].map(key => key.length));
  for (const count of [2, 3]) {
    const { edits } = checkFaults([claim], "x=0", count, ["x!=-31", "x!=3"], -31);
    const degrees = edits.map(edit => [degree(edit.numerator), degree(edit.denominator)]);
    assert.deepEqual(degrees, [[20, 22], [22, 20], [20, 24]].slice(0, count));
    for (const edit of edits) assert.equal(edit.evaluate({ x: [3, 1] }), null);
  }
});

test("with both degrees full, change the inside of a power and keep the masked pole", () => {
  const claim = "(x-19)^20*(x+5)^12/(x+5)^32>7";
  const original = compile(claim);
  const { edits } = checkFaults([claim], "x=0", 3, ["x!=-5"], -5);
  for (const [i, edit] of edits.entries()) {
    assert.deepEqual(edit.numerator, original.numerator);
    assert.deepEqual(edit.denominator, original.denominator);
    const k = i + 1;
    const base = k === 1 ? "(x-19)" : `(x-19)^${k}`;
    const factored = `((${base}-1)*(${base}+1)+1)`;
    const expected = `(x-19)^${20 - 2 * k}*${factored}*(x+5)^12/(x+5)^32>7`;
    assert.equal(edit.normalized, compile(expected).normalized);
  }
});

test("rank only sound guarded forms, distinguishing a missing hole from false", () => {
  const steps = ["1/(1/x)=2", "x=2", "x-2=0", "0/(x)=(x-2)^2", "x=2+0/(x)", "x=3"];
  const { corrected, iteration, replay } = checkIteration(request(steps), [2, 3, 6]);
  assert.equal(replay.status, "domain_changed");
  assert.equal(iteration.rechecked, true);
  assert.deepEqual(iteration.changes.map(c => c.replacement), ["(x-2)^3=0/(x)", "x^3=8+0/(x)", "(x-2)^3=-x+2+0/(x)"]);
  for (const line of corrected) assert.equal(compile(line).evaluate({ x: [0, 1] }), null);
});

test("a positive multiplier cannot crowd the original suffix out of a degree-limited replay", () => {
  const input = request(["x^5>=2", "x=1", "x=3", "x^5-2>=0"], ["x^17-7!=0"]);
  const over = realAudit({ steps: [input.steps[0], "(x^5-2)*(x^2+1)>=0", ...input.steps.slice(2)],
    assumptions: input.problem.assumptions }, undefined, { checkPrefix: false });
  assert.match(over.reason, /degree exceeds 24/);
  const { replay, iteration } = checkIteration(input, [2, 3]);
  assert.equal(replay.steps[1], "(x^2-1)*(x^3+x)>=-x+2");
  assert.equal(iteration.rechecked, true);
  assert.equal(iteration.changes[1].replacement, "(x^5-2)^3>=0");
});

test("a full caller compiler can still recover and replay without spending public expression slots", () => {
  const compiler = createCompiler();
  const input = request(["x^2+x-3=0", "x=1", "x=2", "x=3"]);
  for (const text of input.steps) compiler(text);
  for (let i = 0; i < 60; i++) compiler(`x+${i}=99`);
  assert.throws(() => compiler("x=100"), /64 distinct expressions/);
  const { corrected, ...expected } = checkIteration(input, [2, 3, 4]);
  assert.equal(corrected[1], "(2*x+1)^2=13");
  assert.deepEqual(recoverChain(input, compiler), expected);
});

test("compact guards fit a full chart but no new polynomial can bypass the three checks", () => {
  const guards = start => Array.from({ length: 8 }, (_, i) => Array.from({ length: i === 7 ? 5 : 8 },
    (_, j) => `(${8 * i + j + start}*x)^0`).join("*") + "=1");
  const assumptions = guards(1);
  const input = request(["1/(1/x)=2", "x!=2", "x=2"], assumptions);
  assert.match(realAudit({ steps: [input.steps[0], "x-2=0/(x)", "x=2"], assumptions }).reason, /64 polynomials/);
  const { replay } = checked(input);
  assert.equal(replay.rechecked, true);
  assert.equal(replay.steps[1], "x-2=0*(x)^0");
  assert.equal(compile(replay.steps[1]).evaluate({ x: [0, 1] }), null);
  const full = recoverChain(request(["x=0", "x!=0"], guards(2)));
  assert.equal(full.status, "refuted");
  assert.equal(full.recovery.rechecked, false);
  assert.equal(full.recovery.attempts, 3);
  assert.deepEqual(full.recovery.steps, []);
  assert.match(full.recovery.reason, /budget exhausted/);
});

test("joint ranking can fit two new rewrites in one polynomial slot without losing checked reuse", () => {
  // 60 distinct guards at the same hole, plus 0, 1, -2*x+4 and x-2.
  const assumptions = Array.from({ length: 8 }, (_, i) => Array.from({ length: i === 7 ? 4 : 8 },
    (_, j) => `(${8 * i + j + 1}*x)^0`).join("*") + "=1");
  const steps = ["-2*x=-4", "x!=2", "x!=2", "x!=2"];
  const proposed = [steps[0], "-2*x+4=0", "x=-x+4", "(-2*x+4)^2=0"];
  const over = realAudit({ steps: proposed, assumptions }, undefined, { checkPrefix: false });
  assert.equal(over.status, "unsupported");
  assert.match(over.reason, /64 polynomials/);
  const { replay, iteration } = checked(request(steps, assumptions));
  assert.equal(replay.firstFailure.to, 3);
  assert.equal(iteration.rechecked, true);
  assert.ok(!iteration.reusedFromStep);
  assert.deepEqual(iteration.changes.map(c => c.step), [2, 3, 4]);
  const corrected = [steps[0], ...iteration.changes.map(c => c.replacement)];
  assert.deepEqual(corrected, [steps[0], "(x+1)^2=x^2+4*x-3", "(-2*x+4)*(x^2+1)=0", "x^2*(-2*x+4)=2*x-4"]);
  // The pair must be applied together to release the last occupied slot.
  assert.match(realAudit({ steps: [...corrected.slice(0, 3), steps[3]], assumptions }).reason, /64 polynomials/);
  assert.equal(realAudit({ steps: corrected, assumptions }).status, "exact_equivalence");
  // The remaining bad line still occupies a slot during first replay.
  const packed = request(["x=2", "x!=2", "x!=2", "2*x-4=0"], assumptions);
  const fresh = realAudit({ steps: ["x=2", "(x-2)^2=0", ...packed.steps.slice(2)], assumptions });
  assert.match(fresh.reason, /64 polynomials/);
  const retained = checkIteration(packed, [2, 3]);
  assert.equal(retained.iteration.rechecked, true);
  assert.deepEqual(retained.corrected.slice(1, 3), ["(x+1)^2=x^2+x+3", "(x-1)^2=x^2-3*x+3"]);
  assert.ok(!retained.iteration.reusedFromStep);
});

test("disjoint corrections keep good lines verbatim, including those valid only under assumptions", () => {
  const steps = ["x^2=4", " x^2-4 = 0 ", "x=2", " x+2=0 ", "x=3", " 2*x = -4 ", "x=4", " x=-2 "];
  const result = checkIteration(request(steps, ["x<0"]), [3, 5, 7]);
  assert.equal(result.iteration.rechecked, true);
  assert.equal(realAudit({ steps: result.corrected }).status, "refuted");
  assert.notEqual(result.corrected[4], steps[3]);
  assert.equal(result.corrected[7], steps[7]);
});

test("earliest residual domain changes precede later refutations and retain hidden guards", () => {
  const steps = ["1/(1/x)*(x-1)^0=2", "x=2", "(x-2)/x=0", "x=2", "x=3"];
  const result = checkIteration(request(steps, ["x!=1"]), [2, 4, 5]);
  assert.equal(result.status, "domain_changed");
  assert.equal(result.replay.status, "domain_changed");
  assert.equal(result.iteration.rechecked, true);
  for (const { replacement } of result.iteration.changes) {
    const comparison = compile(replacement);
    for (const x of [0, 1]) assert.equal(comparison.evaluate({ x: [x, 1] }), null);
  }
});

test("a sound suffix constrains ranking without supplying algebra or dropping masked original holes", () => {
  const steps = ["1/(1/x)*(x-1)^0=2", "x=4", " 2*x+1=5 ", "x=3", "x=3"];
  const { corrected, iteration } = checkIteration(request(steps, ["x!=0", "x!=1"]), [2, 4, 5]);
  assert.equal(iteration.rechecked, true);
  assert.equal(corrected[2], steps[2]);
  assert.deepEqual(iteration.changes.map(c => c.replacement),
    ["(x-2)^2=0/(x)+0/(x-1)", "(x-2)^3=0/(x)+0/(x-1)", "x^3=8+0/(x)+0/(x-1)"]);
  assert.ok(!iteration.reusedFromStep);
  for (const { replacement } of iteration.changes) {
    const comparison = compile(replacement);
    for (const x of [0, 1]) assert.equal(comparison.evaluate({ x: [x, 1] }), null);
  }
});

test("three changes stop at the next exact failure even when the suffix is unsupported", () => {
  const steps = ["2*x=4", "x=1", "x=3", "x=4", " x=2 ", "(x-2)/(x-1)=0", "x=5"];
  const { iteration } = checkIteration(request(steps), [2, 3, 4]);
  assert.equal(iteration.status, "incomplete");
  assert.equal(iteration.rechecked, false);
  assert.match(iteration.reason, /limit/);
  assert.deepEqual(iteration.firstFailure, { from: 5, to: 6, reason: "domain_changed" });
  const partial = checked(request([...steps, "x^25=1", "sin(x)=0"]));
  assert.deepEqual(partial.iteration, { ...iteration, unverifiedSuffix: partial.unverifiedSuffix });
  assert.equal(partial.unverifiedSuffix.from, 8);
  assert.match(partial.unverifiedSuffix.reason, /degree exceeds/);
  const { solution } = resolve(request(steps));
  assert.match(solution, /Iterative correction: incomplete.*Remaining issue: 5 → 6.*limit/);
});

test("full and brief report iteration separately without spending another resolution attempt", () => {
  const input = request(["2*x=4", "x=1", "x=2", "x=3", " x-2=0 "]);
  for (const budget of [1, 2, 3, 4]) {
    const run = report => JSON.parse(compute({}, { operation: "resolve", ...input, budget, report })).result;
    const full = run("evidence"), brief = run("brief");
    assert.equal(full.attempts.length, Math.min(budget, 2));
    assert.equal(full.targetStatus, budget === 1 ? "incomplete" : "established");
    assert.equal(full.status, "incomplete");
    assert.equal(full.chainStatus, "refuted");
    assert.equal(full.chain.recovery.attempts, 1);
    assert.equal(full.chain.replay.firstFailure.to, 4);
    assert.equal(full.chain.iteration.rechecked, true);
    assert.deepEqual(brief.chain, full.chain);
    assert.equal(brief.solution, full.solution);
    for (const text of [full.solution, explainResolution({ ...full, unresolved: ["長".repeat(3000)] })]) {
      assert.ok(Buffer.byteLength(text) <= 7000);
      assert.match(text, /supplied chain: refuted/);
      assert.match(text, /First failure: 1 → 2/);
      assert.match(text, /First residual issue: 3 → 4/);
      assert.match(text, /Iterative correction: Checked a distinct rewrite at step 4.*All 4 corrected transitions/);
      assert.doesNotMatch(text, /Reused/);
    }
  }
});

test("compact replay keeps the verified iteration that would push the report over the cap", () => {
  const steps = ["2*x=4", "x=1", "x=3", ...Array(7).fill("x=2")];
  const bytes = result => Buffer.byteLength(JSON.stringify(result));
  const { iteration, ...base } = checked(request(steps));
  assert.equal(iteration.rechecked, true);
  // Pad only untouched suffix lines to put the legacy report just below the cap.
  let extra = 12999 - bytes(base);
  for (let i = 3; i < steps.length; i++) {
    const pad = Math.min(extra, 1500);
    steps[i] += "\u3000".repeat(Math.floor(pad / 3)) + " ".repeat(pad % 3);
    extra -= pad;
  }
  assert.equal(extra, 0);
  const result = checked(request(steps));
  const { steps: lines, ...fields } = base.replay;
  const corrected = [steps[0], lines[1], ...steps.slice(2)];
  assert.equal(bytes({ ...base, replay: { ...fields, steps: corrected } }), 12999);
  assert.ok(bytes(result) < 13000);
  assert.deepEqual(result.iteration, iteration);
  assert.deepEqual(result.firstFailure, base.firstFailure);
  assert.deepEqual(result.recovery, base.recovery);
  assert.deepEqual(result.replay, { ...fields, format: "submitted_edit", replacement: lines[1] });
  assert.deepEqual(reconstructed(result.replay, steps), corrected);
  assert.equal(checkIteration(request(steps), [2, 3]).iteration.rechecked, true);
  const { solution } = resolve(request(steps));
  assert.match(solution, /distinct rewrite at step 3.*All 9 corrected transitions/);
  assert.match(solution, /First residual issue: 2 → 3/);
});

test("each stage counts only untouched UTF-8 bytes, not its replacement or the failed line", () => {
  const claim = "x=2" + "\u3000".repeat(300);
  const wrong = "x=3" + "\u3000".repeat(400);
  for (const bytes of [1023, 1024]) {
    const prefix = [claim, "2*x=4".padEnd(bytes - Buffer.byteLength(claim))];
    const steps = [...prefix, wrong, "x=2"];
    const { recovery, replay } = checked(request(steps));
    assert.equal(recovery.format, bytes === 1024 ? "submitted_edit" : undefined);
    assert.equal(replay.format, "submitted_edit");
    assert.equal(replay.rechecked, true);
    assert.deepEqual(reconstructed(replay, steps), [...reconstructed(recovery, steps), "x=2"]);
  }
  const steps = [claim, wrong, "x=2"];
  const { replay } = checked(request(steps));
  assert.deepEqual(replay.steps, [claim, "x-2=0", "x=2"]);
});

test("raw high-power rewrites retain masked guards and recheck a long dense prefix and spaced faults", () => {
  const coefficients = Array.from({ length: 30 }, (_, i) => 10000000001 + i);
  const left = "1/(1/(x-7)^32)*(x+3)^0" + coefficients.map(n => `+${n}*x`).join("");
  const right = `${coefficients.reduce((a, b) => a + b)}*x`;
  const claim = `${left}≥${right}`;
  assert.throws(() => compile(compile(claim).normalized), /512 characters/);
  const prefix = [claim, `${right}<=${left}`, `${left}-${right}>=0`];
  const steps = [...prefix, "x=0", claim, "x=1", "x=2", claim];
  const input = request(steps, ["x!=-3"]);
  const { recovery, replay, iteration, corrected } = checkIteration(input, [4, 6, 7]);
  assert.equal(recovery.format, "submitted_edit");
  assert.equal(recovery.restartAt, 3);
  assert.equal(replay.format, "submitted_edit");
  assert.equal(replay.replacedStep, 4);
  assert.equal(iteration.rechecked, true);
  assert.ok(!iteration.reusedFromStep);
  assert.equal(realAudit({ steps: corrected }).status, "exact_equivalence");
  for (const { replacement } of iteration.changes) {
    const edit = compile(replacement);
    for (const x of [-3, 7]) assert.equal(edit.evaluate({ x: [x, 1] }), null);
  }
  const tampered = { ...recovery, replacement: "x=0" };
  assert.equal(realAudit({ steps: reconstructed(tampered, steps) }).status, "refuted");
  const altered = [...steps];
  altered[1] = "x=1";
  assert.equal(realAudit({ steps: reconstructed(recovery, altered) }).status, "refuted");
  const tail = [...steps, "sin(x)=0", "  x=7  "];
  const partial = checked(request(tail, input.problem.assumptions));
  assert.equal(partial.iteration.status, "unsupported");
  assert.equal(partial.iteration.rechecked, false);
  assert.deepEqual(partial.iteration.changes, iteration.changes);
  assert.equal(partial.iteration.checkedTransitions, 7);
  assert.equal(partial.unverifiedSuffix.from, 9);
  assert.equal(partial.unverifiedSuffix.to, 10);
  assert.deepEqual(partial.replay.unverifiedSuffix, partial.unverifiedSuffix);
  assert.deepEqual(reconstructed(partial.replay, tail).slice(-2), tail.slice(-2));
});

test("source transpositions fit token limits and keep signs on divisors and exponents", () => {
  const sum = Array.from({ length: 37 }, (_, i) => `+${i + 1}*x`).join("");
  const claim = `((x-3)^32)^0*(x-7)^32${sum}+x/-2+(x+1)^-0≥702*x+x/2+1`;
  assert.throws(() => compile(compile(claim).normalized), /512 characters|192 tokens/);
  const result = checkIteration(request([claim, "x=1", "x=2", "x=4"], ["x!=3", "x!=-1"]), [2, 3, 4]);
  assert.equal(result.iteration.rechecked, true);
  assert.ok(!result.iteration.reusedFromStep);
  assert.equal(realAudit({ steps: result.corrected }).status, "exact_equivalence");
  for (const { replacement } of result.iteration.changes) {
    for (const x of [3, -1]) assert.equal(compile(replacement).evaluate({ x: [x, 1] }), null);
  }
});

test("compact parity reductions retain implicit products and all written guards", () => {
  const guards = Array.from({ length: 20 }, (_, i) => `(${100000000000001 + i}*x)^0`).join("*");
  const left = `((x-7)^32)^0*(x-9)^32*(x x x)^0*${guards}`;
  const claim = `${left}≥0`;
  assert.throws(() => compile(compile(claim).normalized), /512 characters/);
  const { corrected, iteration } = checkIteration(request([claim, "x=0", "x=1", "x=2"], ["x!=0"]), [2, 3, 4]);
  assert.equal(iteration.rechecked, true);
  assert.deepEqual(corrected.slice(1), [2, 4, 6].map(n =>
    `${left.replace("(x-9)^32", `(x-9)^${n}`).replace("x x x", "x*x*x")}>=0`));
  for (const text of corrected.slice(1)) assert.deepEqual(compile(text).exclusions, compile(claim).exclusions);
  assert.equal(realAudit({ steps: corrected }).status, "exact_equivalence");
});

test("remove an oversized common integer without cancelling variable factors", () => {
  const claim = `${"9".repeat(32)}*${"7".repeat(32)}*(x^2+5)${"+0".repeat(28)}=0`;
  assert.throws(() => compile(compile(claim).normalized), /depth exceeds 24/);
  assert.ok(String(compile(claim).numerator.get("xx")).length > 32);
  assert.equal(checked(request([claim, "x=1"])).recovery.steps[1], "x^2+5=0");
  const { corrected, iteration } = checkIteration(request([claim, "x=1", "x=2", "x=3"]), [2, 3, 4]);
  assert.equal(iteration.rechecked, true);
  assert.ok(!iteration.reusedFromStep);
  for (const line of corrected.slice(1)) {
    assert.match(line, /\)\*\(/);
    assert.deepEqual(compile(line).numerator, compile(claim).numerator);
  }
});

test("a saturated guarded comparison can collect a coprime 64-digit product in three new forms", () => {
  const coefficients = Array.from({ length: 31 }, (_, i) => 1000000000 + i);
  const sum = coefficients.map(n => `+${n}*x`).join("") + `-${coefficients.reduce((a, b) => a + b)}*x`;
  const product = `${"9".repeat(32)}*${"7".repeat(32)}`;
  const left = `-(((x-7)^32)^0*(${product}*x^2+x-13)${sum})`;
  const claim = `${left}>=0`;
  assert.equal(claim.length, 512);
  assert.throws(() => compile(compile(claim).normalized), /512 characters/);
  const { edits } = checkFaults([claim, `0<=${left}`], "x=1", 3, ["x!=7"], 7);
  for (const edit of edits) {
    assert.deepEqual(edit.numerator, compile(claim).numerator);
    assert.match(edit.normalized, /10 \^ 32/);
  }
});

test("compact equality explains sign-preserving reduction separately from zero-preserving squaring", () => {
  const claim = "(x-9)^31+1=1";
  const { recovery } = checkIteration(request([claim, "x=8", "x-9=0", "x=7"]), [2, 4]);
  assert.equal(recovery.steps.at(-1), "(x-9)^2=0");
  assert.match(recovery.reason, /Reducing multiplicities by even amounts preserves .*sign.*\. Next: Squaring preserves zeros;/);
});

test("reduce multiplicities in dense guarded products and quotients without losing hidden holes", () => {
  for (const [base, cancellation, hole, reduced] of [
    ["((x-7)^32)^0*(x+3)^32/x^31", "+x-x".repeat(40) + "+0", 0, "-(x+3)^2*x"],
    ["1/(1/(x-7)^11)*(x^2+3*x-2)^10*(x-4)*(x+1)^0", "+x-x".repeat(36), -1, "-(x-7)*(x^2+3*x-2)^2*(x-4)"],
  ]) {
    const left = `-${base}*(1${cancellation})`;
    assert.throws(() => compile(`-(${left})<=0`), /192 tokens/);
    const { edits } = checkFaults([`${left}>=0`, `0<=${left}`], "x=1", 3, ["x!=7", `x!=${hole}`], 7);
    for (const edit of edits) {
      assert.equal(edit.evaluate({ x: [hole, 1] }), null);
      assert.deepEqual(edit.numerator, compile(reduced).numerator);
    }
  }
});

test("ten-line revisions survive large products, dense coefficient collisions and UTF-8 padding", () => {
  const product = `x*${"8".repeat(23)}*${"7".repeat(19)}${"+0".repeat(55)}`;
  const coefficient = "9".repeat(32);
  const dense = Array.from({ length: 11 }, (_, i) => `${coefficient}*x^${i + 1}`).join("+");
  for (const claim of [`${product}>3`, `${product}=3`, `${dense}+${coefficient}*x=2`, "\u3000".repeat(490) + "x>=3"]) {
    for (const count of [1, 2, 3]) {
      const destinations = [2, 5, 8].slice(0, count);
      const steps = Array(10).fill(claim);
      for (const step of destinations) steps[step - 1] = "x=9";
      const input = request(steps);
      const result = count === 1 ? checked(input) : checkIteration(input, destinations);
      assert.equal(result.status, "refuted");
      assert.equal(result.replay.format, "submitted_edit");
      assert.equal(result.replay.replacedStep, 2);
      assert.equal(result.replay.checkedTransitions, 9);
      assert.equal(result.replay.rechecked, count === 1);
      assert.equal(result.recovery.format, Buffer.byteLength(claim) >= 1024 ? "submitted_edit" : undefined);
      assert.ok(!result.iteration?.reusedFromStep);
      if (count > 1) assert.equal(result.iteration.rechecked, true);
      const corrected = result.corrected ?? reconstructed(result.replay, steps);
      assert.equal(realAudit({ steps: corrected }).status, "exact_equivalence");
      for (const [i, text] of corrected.entries()) if (!destinations.includes(i + 1)) assert.equal(text, claim);
    }
  }
});

test("full and brief preserve the same submitted-edit replay and checked iteration", () => {
  const steps = ["2*x=4", "x=1", "x=3", ...Array(7).fill("\u3000".repeat(497) + "x=2")];
  const run = report => JSON.parse(compute({}, { operation: "resolve", ...request(steps), report })).result;
  const full = run("evidence"), brief = run("brief");
  assert.equal(full.status, "incomplete");
  assert.equal(full.chainStatus, "refuted");
  assert.equal(full.chain.replay.format, "submitted_edit");
  assert.equal(full.chain.replay.rechecked, false);
  assert.equal(full.chain.iteration.rechecked, true);
  assert.deepEqual(brief.chain, full.chain);
  assert.equal(brief.solution, full.solution);
  assert.equal(brief.chainStatus, full.chainStatus);
  assert.equal(brief.status, full.status);
  assert.ok(Buffer.byteLength(JSON.stringify(full.chain)) < 13000);
});
