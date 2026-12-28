import assert from "node:assert/strict";
import test from "node:test";
import { createCompiler } from "../lib/algebra.js";
import { parameterSolve } from "../lib/parameter-solve.js";
import { prepareProblem } from "../lib/problem.js";
import { resolve } from "../lib/resolve.js";

const claim = "(a-1)x^2=a^2-1";
const problem = (text, extra) => ({ variables: ["x", "a"], domain: "real", quantifier: "solve", claim: text, ...extra });
const request = (text, extra) => ({ parameter: "a", problem: problem(text), ...extra });
const kinds = result => result.branches.map(b => b.kind);

function check(input, status = "solved") {
  const result = parameterSolve(typeof input === "string" ? request(input) : input);
  const json = JSON.stringify(result);
  assert.ok(Buffer.byteLength(json) < 40000);
  assert.deepEqual(JSON.parse(json), result);
  assert.equal(result.status, status, result.reason ?? json);
  assert.equal(result.rechecked, status !== "unsupported");
  if (result.rechecked) {
    assert.ok(result.derivation.every(step => step.checked && step.reason));
    const replay = result.derivation.find(step => step.rule === "original_recheck");
    assert.equal(replay.checkedCells, 2 * result.roots.length + 1);
    assert.equal(replay.included + replay.omitted, replay.checkedCells);
    assert.equal(replay.included, result.branches.length);
    assert.equal(new Set(result.branches.map(b => JSON.stringify(b.when))).size, result.branches.length);
    for (const branch of result.branches) {
      assert.ok(branch.checked && branch.condition && branch.reason);
      assert.equal(branch.solutions.length, { all: 1, one: 1, two: 2, none: 0 }[branch.kind]);
    }
  } else {
    assert.deepEqual(result.branches, []);
    assert.ok(result.unresolved.length);
  }
  return result;
}

test("resolve reuses request compilation for parameter preparation and every step without changing cached data", () => {
  const expression = "ax=a", guard = "1/(1/a)>0", next = "x=1";
  for (const steps of [undefined, [expression, next, next]]) {
    const cache = createCompiler(), calls = [], originals = new Map();
    const compile = (text, allowConstant) => {
      assert.equal(allowConstant, true);
      calls.push(text);
      const item = cache(text, allowConstant);
      if (!originals.has(item)) {
        const { evaluate, ...data } = item;
        originals.set(item, structuredClone(data));
      }
      return item;
    };
    const result = resolve({ expression, assumptions: [guard], parameter: "a", ...(steps && { steps }) }, compile);
    assert.equal(result.status, "established");
    assert.deepEqual(result.evidence.branches.map(b => b.condition), ["0 < a"]);
    assert.equal(result.chainStatus, steps ? "exact_equivalence" : "not_supplied");
    assert.equal(calls.filter(text => text === expression).length, steps ? 3 : 2);
    assert.equal(calls.filter(text => text === guard).length, 2);
    assert.equal(calls.filter(text => text === next).length, steps ? 2 : 0);
    assert.equal(originals.size, steps ? 3 : 2);
    for (const [{ evaluate, ...data }, original] of originals) assert.deepEqual(data, original);
  }
});

test("each returned parameter chart is serialized once for its byte limit, including single-step fallback", t => {
  const stringify = t.mock.method(JSON, "stringify");
  for (const steps of [undefined, [claim, claim], [claim, "x^3=1"], ["x=1", claim]]) {
    const result = parameterSolve(request(claim, steps && { steps }));
    assert.equal(result.status, "solved");
    const checks = stringify.mock.calls.filter(call => call.arguments[0] === result);
    assert.equal(checks.length, 1);
    assert.ok(Buffer.byteLength(checks[0].result) < 40000);
  }
});

test("split before cancelling a-1, preserving all real solutions at a=1", () => {
  const result = check(claim);
  assert.deepEqual(result.roots, [{ id: "r1", point: ["-1", "1"] }, { id: "r2", point: ["1", "1"] }]);
  assert.deepEqual(kinds(result), ["none", "one", "two", "all", "two"]);
  assert.deepEqual(result.branches.map(b => b.condition), ["a < -1", "a = -1", "-1 < a < 1", "a = 1", "1 < a"]);
  assert.deepEqual(result.branches[1].solutions, ["0"]);
  assert.deepEqual(result.branches[2].solutions, ["-sqrt(a + 1)", "sqrt(a + 1)"]);
  assert.deepEqual(result.branches[3].when, { kind: "root", root: "r2" });
  assert.deepEqual(result.branches[4].when, { kind: "interval", lower: "r2", upper: "+infinity", open: true });
});

test("chain audit separates invalid cancellation from the exact corrected answer", () => {
  const steps = ["(a - 1)*x^2 = a^2 - 1", "(a-1)(x^2-a-1)=0", "x^2=a+1"];
  const result = check(request(claim, { steps }));
  assert.equal(result.chain.status, "refuted");
  const { from, to, condition, reason } = result.chain.firstFailure;
  assert.deepEqual([from, to, condition], [2, 3, "a = 1"]);
  assert.match(reason, /all.*two/);
  assert.equal(result.branches.find(b => b.condition === condition).kind, "all");
  const restricted = check({ parameter: "a", problem: problem(claim, { assumptions: ["a!=1"] }), steps });
  assert.equal(restricted.chain.status, "exact_equivalence");
  assert.equal(restricted.chain.transitions, 2);
  assert.equal(restricted.chain.checkedTransitions, 2);
  assert.deepEqual(restricted.chain.links, [1, 2].map(from => ({
    from, to: from + 1, status: "exact_equivalence", establishesChain: true,
    checkedCells: restricted.eligibleCellCount, failingCells: 0,
  })));
  assert.ok(!kinds(restricted).includes("all"));
});

test("every link covers the shared chart after a failed cancellation, including later local equivalences", () => {
  const steps = ["ax=a", "2ax=2a", "x=1", "2x=2", "x=0", "ax=0", "x=0"];
  const { chain, branches } = check(request(steps[0], { steps }));
  assert.equal(chain.status, "refuted");
  assert.equal(chain.checkedTransitions, 6);
  assert.equal(chain.uncheckedSteps, undefined);
  assert.deepEqual(chain.links.map(link => [link.from, link.to, link.status, link.establishesChain,
    link.checkedCells, link.failingCells, link.witness?.branchIndex]), [
    [1, 2, "exact_equivalence", true, 3, 0, undefined],
    [2, 3, "refuted", false, 3, 1, 1],
    [3, 4, "exact_equivalence", false, 3, 0, undefined],
    [4, 5, "refuted", false, 3, 3, 0],
    [5, 6, "refuted", false, 3, 1, 1],
    [6, 7, "refuted", false, 3, 1, 1],
  ]);
  const { branchIndex, reason } = chain.links[1].witness;
  const { condition, when } = branches[branchIndex];
  assert.deepEqual(chain.firstFailure, { from: 2, to: 3, condition, when, reason });
  assert.match(chain.links[3].witness.reason, /unique roots differ/);
  assert.match(chain.links[4].witness.reason, /one to all/);
  assert.match(chain.links[5].witness.reason, /all to one/);
});

test("guarded irrational degeneracies cite eligible branches only; empty domains do not certify links", () => {
  const steps = ["(a^2-2)x=0", "x=0", "(a^2-2)x=0", "2(a^2-2)x=0"];
  const spec = problem(steps[0], { assumptions: ["1/(1/a)>0"], obligations: ["Check model"] });
  const { problemId } = prepareProblem(spec);
  const result = check({ parameter: "a", problem: spec, problemId, steps }, "incomplete");
  assert.equal(result.problemId, problemId);
  assert.deepEqual(result.unresolved, spec.obligations);
  assert.deepEqual(result.assumptions, spec.assumptions);
  assert.deepEqual(kinds(result), ["one", "all", "one"]);
  assert.deepEqual(result.chain.links.map(link => [link.checkedCells, link.failingCells, link.witness?.branchIndex]),
    [[3, 1, 1], [3, 1, 1], [3, 0, undefined]]);
  assert.equal(result.chain.firstFailure.condition, result.branches[1].condition);
  assert.equal(result.chain.links[2].establishesChain, false);
  const empty = check({ parameter: "a", problem: problem(steps[0], { assumptions: ["a/a=1", "a=0"] }), steps }, "incomplete");
  assert.equal(empty.chain.status, "unsupported");
  assert.equal(empty.chain.checkedTransitions, 0);
  assert.deepEqual(empty.chain.links, []);
});

test("degree drops from quadratic to linear, constant, or identity", () => {
  assert.deepEqual(kinds(check("ax^2+x=0")), ["two", "one", "two"]);
  assert.deepEqual(kinds(check("ax^2=1")), ["none", "none", "two"]);
  const linear = check("ax=1");
  assert.deepEqual(kinds(linear), ["one", "none", "one"]);
  assert.deepEqual(linear.branches[0].solutions, ["(1)/(a)"]);
  assert.deepEqual(kinds(check("ax=a")), ["one", "all", "one"]);
  assert.deepEqual(kinds(check("a=1")), ["none", "all", "none"]);
  for (const text of ["0=0", "x-x=0", "a=a"]) assert.deepEqual(kinds(check(text)), ["all"]);
  assert.deepEqual(kinds(check("1=0")), ["none"]);
  assert.deepEqual(kinds(check("x^2+1=0")), ["none"]);
  assert.deepEqual(kinds(check("x^2=0")), ["one"]);
  assert.deepEqual(check("x/2=1").branches[0].solutions, ["2"]);
});

test("irrational discriminant cuts and negative leading coefficient use exact formulas", () => {
  const result = check("-x^2+2ax-2=0");
  assert.deepEqual(result.rootPolynomial, ["1", "0", "-2", "0"]);
  assert.ok(result.roots[0].lower && result.roots[0].upper && !result.roots[0].point);
  assert.ok(result.roots[2].lower && result.roots[2].upper && !result.roots[2].point);
  assert.deepEqual(kinds(result), ["two", "one", "none", "none", "none", "one", "two"]);
  assert.deepEqual(result.branches[0].solutions, ["(-2*a - sqrt(4*a^2 - 8))/(-2)", "(-2*a + sqrt(4*a^2 - 8))/(-2)"]);
  assert.deepEqual(result.branches[1].solutions, ["(-2*a)/(-2)"]);
  assert.deepEqual(kinds(check("(a^2-2)x^2=0")), ["one", "all", "one", "all", "one"]);
});

test("parameter-only domains preserve strict boundaries, isolated points and holes", () => {
  const solve = assumptions => check({ parameter: "a", problem: problem("x^2=a", { assumptions }) });
  assert.deepEqual(solve(["a>0", "2a<1"]).branches.map(b => b.condition), ["0 < a < 1/2"]);
  assert.deepEqual(kinds(solve(["a^2=2"])), ["none", "two"]);
  assert.deepEqual(kinds(solve(["1/(1/a)>=0"])), ["two"]);
  assert.deepEqual(kinds(solve(["a^2<=0"])), ["one"]);
  const empty = check({ parameter: "a", problem: problem("x=a", { assumptions: ["a>0", "a<=0"] }) }, "incomplete");
  assert.equal(empty.emptyDomain, true);
  assert.deepEqual(empty.branches, []);
});

test("step audit checks same-cardinality changes, mixed degrees and isolated irrational losses", () => {
  const audit = (...steps) => check(request(steps[0], { steps })).chain;
  for (const pair of [["x=a", "x=1"], ["x^2=1", "x^2=2"], ["(x-a)^2=0", "x=1"],
    ["x=1", "(x-a)^2=0"], ["(x-1)^2=0", "(x+1)^2=0"]]) {
    assert.equal(audit(...pair).status, "refuted");
  }
  assert.equal(audit("x=a", "(x-a)^2=0", "2x=2a").status, "exact_equivalence");
  assert.equal(audit("x^2+1=0", "1=0").status, "exact_equivalence");
  assert.equal(audit("x^2=a", "(a^2+1)(x^2-a)=0").status, "exact_equivalence");
  const change = audit("(a^2-2)x=0", "x=0");
  assert.equal(change.status, "refuted");
  assert.equal(change.firstFailure.condition, "a = r1");
  for (const steps of [["x=1", "x=1"], ["x=a", "x^3=a"], ["x=a", "x/x=1"], ["x=a", "x=b"], ["x=a", "x>a"]]) {
    const { chain } = check(request("x=a", { steps }));
    assert.equal(chain.status, "unsupported");
    assert.equal(chain.uncheckedSteps.from, steps[0] === "x=a" ? 2 : 1);
  }
});

test("an unsupported suffix cannot hide an earlier refutation or detach its parameter cuts", () => {
  for (const prefix of [["ax=a", "x=1"], ["x=0", "2x=0", "(a^2-2)x=0"]]) {
    const expected = check(request(prefix[0], { steps: prefix }));
    const steps = [...prefix, "x^3=1", "x=1"];
    const result = check(request(prefix[0], { steps }));
    assert.equal(result.chain.status, "refuted");
    assert.deepEqual(result.chain.firstFailure, expected.chain.firstFailure);
    assert.equal(result.chain.firstFailure.condition, prefix.length === 2 ? "a = 0" : "a = r1");
    assert.deepEqual(result.roots, expected.roots);
    assert.deepEqual(result.rootPolynomial, expected.rootPolynomial);
    assert.deepEqual(result.branches, expected.branches);
    assert.equal(result.chain.checkedTransitions, prefix.length - 1);
    const { from, through, reason } = result.chain.uncheckedSteps;
    assert.deepEqual([from, through], [prefix.length + 1, steps.length]);
    assert.match(reason, /Degree in x exceeds two/);
  }
  const steps = ["ax=a", "x=1", "2x=2", "x^3=1"];
  const { chain } = check(request(steps[0], { steps }));
  assert.equal(chain.firstFailure.to, 2);
  assert.equal(chain.checkedTransitions, 2);
  assert.equal(chain.links[1].status, "exact_equivalence");
  assert.equal(chain.links[1].establishesChain, false);
  assert.equal(chain.uncheckedSteps.from, 4);
  assert.equal(chain.uncheckedSteps.unsupportedStep, 4);
  const mixed = [...steps.slice(0, 3), "x=0", "x/x=1", "x=1"];
  const audit = check(request(mixed[0], { steps: mixed })).chain;
  assert.deepEqual(audit.firstFailure, chain.firstFailure);
  assert.equal(audit.checkedTransitions, 3);
  assert.deepEqual(audit.links.map(link => link.failingCells), [1, 0, 3]);
  assert.deepEqual([audit.uncheckedSteps.from, audit.uncheckedSteps.through, audit.uncheckedSteps.unsupportedStep], [5, 6, 5]);
});

test("a sound prefix does not establish equivalence across an unsupported step", () => {
  const steps = ["ax=a", "2ax=2a", "x=(", "x=1"];
  const { chain } = check(request(steps[0], { steps }));
  assert.equal(chain.status, "unsupported");
  assert.equal(chain.checkedTransitions, 1);
  assert.equal(chain.links[0].status, "exact_equivalence");
  assert.equal(chain.links[0].establishesChain, true);
  assert.ok(chain.reason);
  assert.deepEqual(chain.uncheckedSteps, { from: 3, through: 4, unsupportedStep: 3, reason: chain.reason });
});

test("joint chart limits leave the supported prefix audit intact", () => {
  check("a^10*x=1");
  for (const first of ["x=0", "x=a^16"]) {
    const steps = [first, "x=a^16", "a^10*x=1"];
    const { chain } = check(request(steps[0], { steps }));
    assert.equal(chain.status, first === "x=0" ? "refuted" : "unsupported");
    if (first === "x=0") assert.equal(chain.firstFailure.to, 2);
    assert.equal(chain.checkedTransitions, 1);
    assert.equal(chain.links.length, 1);
    assert.equal(chain.uncheckedSteps.from, 3);
    assert.ok(chain.uncheckedSteps.reason);
  }
});

test("declared roles, problem identity and open labels survive exact replay", () => {
  const spec = problem("Y=t", { variables: ["t", "Y"], obligations: ["Check original model"] });
  const { problemId } = prepareProblem(spec);
  const result = check({ parameter: "t", problem: spec, problemId }, "incomplete");
  assert.equal(result.variable, "Y");
  assert.equal(result.problemId, problemId);
  assert.deepEqual(result.unresolved, spec.obligations);
  assert.deepEqual(result.branches[0].solutions, ["t"]);
  const unsupported = check({ parameter: "t", problem: { ...spec, claim: "Y=sqrt(t)" } }, "unsupported");
  assert.equal(unsupported.unresolved[0], spec.obligations[0]);
  assert.throws(() => parameterSolve(request(claim, { problemId })), /problemId/);
  for (const extra of [{ domain: "integer" }, { quantifier: "forall" }, { variables: ["a", "x", "y"] },
    { assumptions: ["x>0"] }]) check({ parameter: "a", problem: problem(claim, extra) }, "unsupported");
  check(request(claim, { parameter: "b" }), "unsupported");
});

test("unsupported equations, hidden holes and resource limits fail closed", () => {
  for (const text of ["x^3=a", "x!=a", "x=b", "1/(1/x)=a", "x/a=1", "x^0=a", "x=1/0",
    "x=sqrt(a)", "a^25=1", "a^20*x^2=a^20", "x=(99999999999999999999)^5"]) {
    check(text, "unsupported");
  }
  for (const extra of [{ parameter: undefined }, { parameter: "aa" }, { steps: [] }, { steps: [claim] },
    { steps: Array(11).fill(claim) }, { steps: [claim, , claim] }, { steps: [null, claim] }, { extra: 1 }]) {
    assert.throws(() => parameterSolve(request(claim, extra)));
  }
  const steps = [claim, claim];
  Object.defineProperty(steps, 0, { get() { assert.fail("getter invoked"); } });
  assert.throws(() => parameterSolve(request(claim, { steps })), /step/);
});
