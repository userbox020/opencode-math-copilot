import assert from "node:assert/strict";
import { test } from "node:test";
import { obligations } from "../lib/obligations.js";
import { prepareProblem } from "../lib/problem.js";
import { strategy } from "../lib/strategy.js";

const solve = { domain: "real", variables: ["x"], quantifier: "solve", claim: "x(x-2)=0" };
const failed = { problem: solve, steps: [solve.claim, "x-2=0"] };
const multi = { domain: "real", variables: ["x", "y"], quantifier: "forall", claim: "x>=y" };

function run(args) {
  const before = structuredClone(args);
  const result = strategy(args);
  assert.deepEqual(args, before);
  assert.equal(result.problemId, prepareProblem(args.problem).problemId);
  const methods = result.attempts.map(a => a.method);
  assert.equal(methods[0], "obligations");
  assert.ok(methods.length <= (args.budget ?? 3));
  assert.equal(new Set(methods).size, methods.length);
  assert.ok(result.stopReason);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 35000);
  return result;
}

test("one attempt diagnoses a lost root; more budget partitions without certifying the steps", () => {
  const one = run({ ...failed, budget: 1 });
  assert.equal(one.attempts.length, 1);
  assert.equal(one.stopReason, "budget");
  assert.equal(one.attempts[0].firstFailure.from, 1);
  const more = run(failed);
  assert.deepEqual(one.attempts[0], more.attempts[0]);
  const cases = more.attempts[1];
  assert.equal(cases.method, "branches");
  assert.equal(cases.status, "partitioned");
  assert.equal(cases.splitSource, "lost_factor");
  assert.equal(cases.split, "x");
  const zero = cases.branches.find(branch => branch.kind === "zero");
  assert.equal(zero.status, "unresolved");
  assert.ok(zero.witness);
  assert.notEqual(more.status, "established");
  assert.ok(more.unresolved.length);
});

test("a third action reuses the guarded exact set without claiming another check or a fixed chain", () => {
  const problem = { ...solve, claim: "(x^2-2)(x-3)=0", assumptions: ["x>0"], obligations: ["Explain division"] };
  const input = { problem, steps: [problem.claim, "x-3=0"] };
  const two = run({ ...input, budget: 2 });
  assert.deepEqual(two.attempts.map(a => a.method), ["obligations", "branches"]);
  const result = run({ ...input, budget: 4 });
  assert.deepEqual(result.attempts.slice(0, 2), two.attempts);
  assert.deepEqual(result.attempts.map(a => a.method), ["obligations", "branches", "repair"]);
  const proposal = result.attempts[2];
  assert.equal(proposal.status, "proposed");
  assert.equal(proposal.reused, "obligations");
  assert.equal(proposal.rechecked, false);
  assert.equal(proposal.from, result.attempts[0].firstFailure.from);
  const { solutionCells, roots, rootPolynomial } = obligations(input);
  assert.equal(solutionCells.length, 2);
  assert.ok(rootPolynomial);
  assert.deepEqual(proposal.correction, { solutionCells, roots, rootPolynomial });
  assert.equal(result.targetStatus, "established");
  assert.equal(result.status, "incomplete");
  assert.ok(result.unresolved.some(reason => reason.startsWith("chain:")));
  assert.ok(result.unresolved.some(reason => reason.includes("Explain division")));
  assert.match(result.next[0], /repair.*exact/);
  assert.equal(run({ ...input, split: "x^2-2", budget: 4 }).attempts.length, 1);
});

test("small real systems precede grid sampling and stop on a rechecked complete result", () => {
  const problem = { ...multi, quantifier: "solve", claim: "x+y=10", assumptions: ["x-y=2"] };
  assert.equal(run({ problem, budget: 1 }).stopReason, "budget");
  const result = run({ problem, budget: 4 });
  assert.deepEqual(result.attempts.map(a => a.method), ["obligations", "system"]);
  const check = result.attempts[1];
  assert.equal(check.status, "unique");
  assert.equal(check.rechecked, true);
  assert.deepEqual(check.solution, [["6", "1"], ["4", "1"]]);
  assert.equal(result.status, "established");
  assert.deepEqual(result.unresolved, []);
  const eliminated = run({ problem: { ...problem, claim: "x^2=2", assumptions: ["y=x"] } });
  assert.equal(eliminated.attempts[1].status, "solved");
  assert.equal(eliminated.attempts[1].solutionCells.length, 2);
  assert.equal(eliminated.attempts.length, 2);
  assert.equal(eliminated.status, "established");
  const labeled = run({ problem: { ...problem, assumptions: [], obligations: ["Check units"] },
    steps: [problem.claim, "x=10"], budget: 2 });
  assert.equal(labeled.attempts[1].status, "parametric");
  assert.equal(labeled.targetStatus, "established");
  assert.equal(labeled.status, "incomplete");
  assert.ok(labeled.unresolved.some(reason => reason.includes("Check units")));
  assert.ok(labeled.unresolved.some(reason => reason.startsWith("chain:")));
});

test("feasibility supplies existence only, while infeasibility solves the empty set", () => {
  for (const quantifier of ["solve", "exists"]) {
    const problem = { ...multi, quantifier, claim: "x+y>10" };
    const feasible = run({ problem, budget: 4 });
    assert.deepEqual(feasible.attempts.map(a => a.method), ["obligations", "system"]);
    assert.equal(feasible.attempts[1].status, "feasible");
    assert.ok(feasible.attempts[1].witness);
    assert.equal(feasible.targetStatus, quantifier === "solve" ? "incomplete" : "established");
    assert.equal(feasible.unresolved.length, quantifier === "solve" ? 1 : 0);
    const empty = run({ problem: { ...problem, assumptions: ["x+y<=10"] } });
    assert.equal(empty.attempts[1].status, "infeasible");
    assert.equal(empty.attempts.length, 2);
    assert.equal(empty.status, quantifier === "solve" ? "established" : "refuted");
  }
});

test("an unsupported system gets only one attempt and a box cannot complete the solve", () => {
  const problem = { ...multi, quantifier: "solve", claim: "x^2+y^2=1" };
  const limited = run({ problem, budget: 2 });
  assert.equal(limited.stopReason, "budget");
  const result = run({ problem, budget: 4 });
  assert.deepEqual(result.attempts.map(a => a.method), ["obligations", "system", "grid"]);
  assert.equal(result.attempts[1].status, "unsupported");
  assert.notEqual(result.targetStatus, "established");
  assert.ok(result.unresolved.length);
});

test("a multivariable fallback produces a defined counterexample under the original assumptions", () => {
  const problem = { ...multi, assumptions: ["x>=0", "y=1", "1/(x+1)>0"] };
  const result = run({ problem, steps: [problem.claim, "x-y>=0"], budget: 4 });
  assert.equal(result.attempts[0].status, "unsupported");
  assert.deepEqual(result.attempts.map(a => a.method), ["obligations", "grid"]);
  const last = result.attempts.at(-1);
  assert.equal(last.method, "grid");
  assert.equal(last.status, "counterexample_found");
  assert.deepEqual(last.witness.tuple, [[0, 1], [1, 1]]);
  assert.equal(result.status, "refuted");
  assert.match(last.scope, /sample.*real/);
  assert.ok(last.excludedCount > 0);
});

test("a rechecked certificate can replace an unsupported real partition but is never attempted twice", () => {
  const problem = { ...solve, quantifier: "forall", claim: "x^26+1>=0" };
  const result = run({ problem });
  assert.equal(result.attempts[0].status, "unsupported");
  assert.equal(result.attempts[1].method, "discover");
  assert.equal(result.attempts[1].rechecked, true);
  assert.equal(result.attempts.length, 2);
  assert.equal(result.status, "established");
  const direct = run({ problem: { ...multi, claim: "(x-y)^2>=0" } });
  assert.equal(direct.attempts.length, 1);
  assert.equal(direct.attempts[0].certificate.rechecked, true);
});

test("explicit cases, application and labels are not discharged by a successful claim check", () => {
  const cases = run({ ...failed, branches: [{ when: "x!=0" }], budget: 4 });
  assert.equal(cases.attempts.length, 1);
  assert.ok(cases.attempts[0].missedSolutionCount);
  assert.notEqual(cases.status, "established");
  const theorem = run({ problem: { ...multi, claim: "x^2+y^2>=0" }, application: { guide: "am-gm" } });
  assert.equal(theorem.suggestions[0].id, "am-gm");
  assert.ok(theorem.unresolved.some(reason => reason.startsWith("application:")));
  assert.notEqual(theorem.status, "established");
  const labeled = run({ problem: { ...multi, quantifier: "exists", obligations: ["Proved"] } });
  assert.equal(labeled.targetStatus, "established");
  assert.notEqual(labeled.status, "established");
  assert.ok(labeled.unresolved.some(reason => reason.includes("Proved")));
});

test("an integer sample can witness existence but cannot prove a universal or complete a solve", () => {
  const problem = { ...multi, domain: "integer", claim: "x+y=1", quantifier: "exists" };
  const found = run({ problem });
  const example = found.attempts.at(-1);
  assert.equal(example.method, "grid");
  const [[x], [y]] = example.witness.tuple;
  assert.equal(x + y, 1);
  for (const [quantifier, claim] of [["forall", "x+y<10"], ["exists", "x+y=50"], ["solve", "x+y=1"]]) {
    const result = run({ problem: { ...problem, quantifier, claim } });
    assert.ok(result.attempts.some(a => a.method === "grid"));
    assert.ok(!["refuted", "established"].includes(result.status));
    assert.ok(result.unresolved.length);
  }
});

test("a pole is not a counterexample and an empty sample is not evidence of impossibility", () => {
  const result = run({ problem: { ...multi, claim: "1/(x-y)>0", assumptions: ["x=y"] } });
  const scan = result.attempts.find(a => a.method === "grid");
  assert.ok(scan.undefinedCount > 0);
  assert.equal(scan.witness, undefined);
  assert.notEqual(result.status, "refuted");
  assert.notEqual(result.status, "established");
});

test("theorem and structural leads are ranked advice, not evidence for open conditions", () => {
  const result = run({ problem: { ...solve, claim: "x^2<=4", quantifier: "forall",
    assumptions: ["-2<=x", "x<=2"], obligations: ["Apply Jensen"] } });
  assert.notEqual(result.status, "established");
  assert.ok(result.unresolved.length);
  assert.deepEqual(result.suggestions.map(card => card.id),
    ["jensen", "closed-interval-optimization", "completing-the-square"]);
  assert.ok(result.suggestions.every(card => card.hypotheses && card.caution));
  assert.match(result.scope, /advice|not evidence/i);
  assert.ok(!result.attempts.some(a => a.method === "jensen"));
});

test("rejects injected outcomes, invalid budgets, changed problems and accessors", () => {
  for (const budget of [0, 5, "1", null, undefined, 1.5, NaN, Infinity]) {
    assert.throws(() => strategy({ ...failed, budget }), /budget/);
  }
  for (const extra of [{ established: true }, { status: "established" }, { attempts: [] },
    { problemId: prepareProblem(multi).problemId }, { problem: { ...multi, checked: true } }]) {
    assert.throws(() => strategy({ ...failed, ...extra }));
  }
  let calls = 0;
  const get = () => { calls++; return 1; };
  assert.throws(() => strategy(Object.defineProperty({ ...failed }, "budget", { enumerable: true, get })));
  assert.throws(() => strategy(new Proxy(failed, { ownKeys: get })));
  assert.equal(calls, 0);
});
