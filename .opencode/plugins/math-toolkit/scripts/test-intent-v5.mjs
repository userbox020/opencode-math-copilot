import assert from "node:assert/strict";
import test from "node:test";
import { recommendTaskV4, routeTaskV4 } from "../lib/intent-v4.js";
import { recommendTaskV5, routeTaskV5 } from "../lib/intent-v5.js";
import { profileToolNames } from "../lib/routing.js";

const status = ["math_status"];
const compute = profileToolNames("compute");
const research = profileToolNames("research");
const mixed = [...research.slice(0, -1), ...compute];
const keys = plan => plan.steps.map(({ tool, operation, mode }) =>
  [operation ?? tool, mode].filter(Boolean).join("/"));

function check(task, expected, inventory = compute) {
  assert.deepEqual(routeTaskV5(task), inventory, task);
  const plan = recommendTaskV5(task, inventory);
  assert.deepEqual(keys(plan), expected, task);
  assert.deepEqual(plan.recommended, [...new Set(plan.steps.map(step => step.tool))]);
  assert.deepEqual(plan.available, plan.recommended);
  assert.deepEqual(plan.deferred, []);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
  assert.match(plan.scope, /Advisory.*no execution.*startup/);
  return plan;
}

test("specific operations replace generic advice and accept explicit tags", () => {
  for (const [operation, tasks] of Object.entries({
    repair: ["Repair lost exact solutions", "Recover the lost root after cancellation", "Remove extraneous solutions introduced by squaring"],
    construct: ["Solve a polynomial inequality", "Solve the rational equation x/(x-1)=2", "Solve |2x-3| ≤ 4",
      "Construct the complete solution set", "Find all real roots of x² = 4", "Solve an absolute-value equation"],
    system: ["Solve a linear system", "Check feasibility of these linear constraints", "Perform elementary elimination",
      "Solve the system x+y=2, x-y=0", "Eliminate y from 2x+y=3", "Solve x+y=1 and x-y=0", "Check feasibility of x+y≤3"],
    apply: ["Instantiate this theorem", "Match AM-GM to this goal", "Apply Jensen’s inequality to the target",
      "Use Cauchy–Schwarz to prove x² ≥ 0"],
    argument: ["Check argument dependencies", "Detect proof cycles", "Is this proof circular?", "Audit the proof dependency graph"],
    counterexample: ["Find a counterexample to this theorem", "Minimize a counterexample", "Search for counterexamples to x² > 0"],
    domain_check: ["Check divisibility", "Does 5 divide 20?", "Compute a binomial coefficient", "Evaluate this finite sum",
      "Check the sequence", "Find the derivative of x²", "Check monotonicity on [1,5]", "Compute the matrix product",
      "Verify the dot product", "Calculate a finite probability", "Find the probability of drawing two red balls without replacement"],
    resolve: ["Solve a parameter-dependent equation", "Solve a radical equation", "Solve a logarithmic inequality",
      "Solve an exponential equation", "Solve sqrt(x+2)=x", "Solve log(x)<log(2)", "Solve exp(x)=exp(3)",
      "Compare solution strategies", "Backtrack a failed derivation"],
  })) {
    for (const task of [...tasks, `operation: ${operation}`, `math_compute: ${operation}`,
      `Use math_compute operation="${operation}"`, `{"operation":"${operation}"}`]) {
      check(task, [operation]);
    }
  }
});

test("integrated solving respects source requests, vetoes and distinct operations", () => {
  check("Find a theorem statement, then compare solution strategies", ["resolve", "math_search/statement"], mixed);
  check("Solve sqrt(x+2)=x and backtrack a failed derivation", ["resolve"]);
  check("Solve a radical equation by hand", status, status);
  check("No math_compute. Compare solution strategies; find a lemma", ["math_search/theorem"], research);
  check("Skip operation: resolve; solve a linear system", ["system"]);
  check("Don't backtrack a failed derivation", status, status);
  for (const task of ["Find a paper on how to solve a radical equation", "Find a lemma about operation:resolve",
    "Use math_search mode: method to compare solution strategies", "Explain how to solve sqrt(x+2)=x", "operation:solve"]) {
    assert.deepEqual(recommendTaskV5(task, mixed), recommendTaskV4(task, mixed), task);
  }
});

test("verification of a witness is not a search; retrieval is not theorem application", () => {
  for (const task of ["Verify the supplied counterexample", "Check my counterexample to x² > 0", "Is x=1 a counterexample?"]) {
    const plan = check(task, ["verify/counterexample"]);
    assert.match(plan.steps[0].action, /supplied.*hypotheses/);
  }
  check("Find the statement of Jensen's theorem and apply Jensen to the goal", ["apply", "math_search/statement"], mixed);
  check("Find the theorem statement, then apply it to my goal", ["apply", "math_search/statement"], mixed);
  check("Use math_search mode: theorem for Jensen", ["math_search/theorem"], research);
  check("Find a theorem about linear systems", ["math_search/theorem"], research);
  check("Find a paper on counterexamples", ["math_search"], research);
  check("Find a counterexample; verify the supplied counterexample", ["verify/counterexample", "counterexample"]);
  check("Find a proof strategy, then solve x² > 0 and check my candidates", ["construct", "verify/candidates", "math_search/method"], mixed);
});

test("no tools and exclusive reasoning suppress all operations, retrieval and signals", () => {
  for (const veto of ["No tools", "Don't use tools", "Reasoning only", "Only use reasoning", "By hand only", "Tool-free"]) {
    const task = `Find the theorem statement; solve x² > 0 and apply AM-GM; run math_doctor. ${veto}.`;
    check(task, status, status);
    for (const signal of ["domain_missing", "step_refuted", "hypotheses_unknown", "counterexample_found", "source_missing"]) {
      assert.deepEqual(keys(recommendTaskV5(task, mixed, signal)), status, `${veto}: ${signal}`);
    }
  }
  check("Solve x²=1 using reasoning only", status, status);
  check("No research, math_compute or Lean. Solve x²=1 and find a lemma", status, status);
  check("Solve a polynomial equation; calculators are not allowed", status, status);
  for (const veto of ["By hand", "No math_compute", "Don't use `math_compute`", "Without a calculator", "No CAS"]) {
    check(`${veto}. Find a lemma; solve a rational inequality.`, ["math_search/theorem"], research);
  }
  check("Find the theorem statement; solve x²=1 by hand", ["math_search/statement"], research);
  check("No research: apply Jensen to this goal", ["apply"]);
  check("Don't solve x²=1; verify proposed roots", ["verify/candidates"]);
  check("Skip operation: system; construct the solution set", ["construct"]);
  check("Solve x²=1 but don't apply AM-GM", ["construct"]);
  check("Don't find a counterexample; apply Jensen to this goal", ["apply"]);
});

test("chatter, explanations and negative requests do not add tools or maintenance", () => {
  for (const task of [
    "Explain linear systems.", "What is a counterexample?", "Describe the derivative of a polynomial.",
    "Define a dot product.", "Explain how to solve x²=1.", "A sequence of events.", "Apply the patch.",
    "Check the software dependency graph.", "Solve a problem in the ticket system.", "Implement a matrix product in Python.",
    "Check proof cycles in the JavaScript API.", "Debug the argument dependencies in this script.",
    "Don't solve this polynomial equation.", "Avoid applying Jensen.", "Do not check the derivative of x².",
    "Do not find a counterexample to x² > 0.", "Never use operation: construct.", "Explain how to reindex.",
  ]) check(task, status, status);
  check("Solve x²=1; run math_doctor; run math_reindex", ["construct", "math_doctor", "math_reindex"],
    ["math_doctor", ...compute, "math_reindex"]);
  check("Solve x²=1; don't run math_reindex", ["construct"]);
});

test("ordinary V4 advice and signal boundaries are preserved", () => {
  for (const task of [undefined, null, {}, "", "Compute 2+2", "Analyze the expression", "Track proof obligations",
    "Check the hypotheses of Jensen's inequality", "Does AM-GM apply?", "Find the hypotheses of Jensen's inequality",
    "Find a proof strategy", "Find dependencies of this theorem", "Show proof dependencies", "Find an SOS certificate",
    "Check this algebraic step", "Fix the derivation", "Verify all solutions over [-3,3]", "Check proposed roots",
    "Run math_doctor; run math_reindex", "Find the theorem statement; audit the derivation"]) {
    assert.deepEqual(routeTaskV5(task), routeTaskV4(task), task);
    assert.deepEqual(recommendTaskV5(task, compute), recommendTaskV4(task, compute), task);
  }
  const registered = Object.freeze([...status]);
  for (const signal of ["domain_missing", "step_refuted", "hypotheses_unknown", "counterexample_found",
    "source_missing", "certificate_accepted", "unsupported"]) {
    assert.deepEqual(recommendTaskV5("Next step?", registered, signal), recommendTaskV4("Next step?", registered, signal));
  }
  const plan = recommendTaskV5("Repair lost solutions; find a lemma", registered, "step_refuted");
  assert.deepEqual(keys(plan), ["repair", "math_search/theorem"]);
  assert.deepEqual(plan.available, []);
  assert.deepEqual(plan.deferred, ["math_compute", "math_search"]);
  assert.match(plan.scope, /not a verification receipt/);
  assert.deepEqual(keys(recommendTaskV5("Don't repair lost solutions", registered, "step_refuted")), status);
});

test("bounded, stateless advice favors distinct decisive checks over extended searches", () => {
  const task = "Find a counterexample; solve x²>1 and solve x²>1; operation: construct; verify the dot product; find a lemma";
  const plan = check(task, ["construct", "domain_check", "counterexample", "math_search/theorem"], mixed);
  plan.steps[0].action = "mutated";
  assert.notEqual(recommendTaskV5(task, mixed).steps[0].action, "mutated");
  const long = `${task}; check argument dependencies; solve a linear system; apply AM-GM; repair lost solutions. SYNTHETIC_MARKER`;
  const bounded = recommendTaskV5(long, new Set(compute), "UNKNOWN_MARKER");
  assert.deepEqual(keys(bounded), ["construct", "domain_check", "argument", "system", "apply", "repair"]);
  assert.match(bounded.scope, /remaining obligations/);
  assert.doesNotMatch(JSON.stringify(bounded), /marker/i);
  check(" ".repeat(8192) + task, status, status);
  check("Solve x²>0".padEnd(8192) + "No tools", ["construct"]);
});

test("integrated advice distinguishes nonlinear systems, parameters, functions and universal claims", () => {
  for (const [pattern, tasks] of [
    [/zero-divisor.*tuple.*completeness/i, ["Solve a nonlinear system", "Solve a system of nonlinear equations",
      "Solve x*y=0 and x+y=3", "Solve the system x²+y²=5, x-y=1", "Find all real solutions of xy=2, x+y=3"]],
    [/sign.*positive.*negative.*zero.*reverse/i, ["Solve a parameter inequality", "Solve a parametric inequality",
      "Solve a*x <= 2 for x with parameter a"]],
    [/domain.*signs.*substitute/i, ["Solve √(x+2)=x", "Solve a radical equation", "Solve log(x-1)=0",
      "Solve an exponential inequality", "Find all real solutions of sqrt(x+2)=x"]],
    [/feasibility.*nonempty.*vacuous.*samples.*not a proof/i, ["Check a universal polynomial inequality",
      "Verify x² >= 0 for all real x"]],
  ]) {
    for (const task of tasks) {
      const plan = recommendTaskV5(task, compute);
      assert.deepEqual(keys(plan), ["resolve"], task);
      assert.match(plan.steps[0].action, pattern, task);
      assert.match(plan.steps[0].action, /target.*chain.*invalid step/i, task);
    }
  }
  assert.match(check("Solve a linear system", ["system"]).steps[0].action, /feasible witness.*completeness/);
  assert.match(check("Solve (x²-1)/(x-1)=0", ["construct"]).steps[0].action, /poles.*zero-divisor/);
  const rational = check("Solve x/(y-1)=2 and x+y=4", ["resolve"]);
  assert.match(rational.steps[0].action, /tuple.*completeness.*poles/);
  assert.match(check("Solve (x-a)/(x-1)=0 with parameter a", ["resolve"]).steps[0].action, /sign.*zero.*poles/);
  assert.match(check("Find a counterexample", ["counterexample"]).steps[0].action, /bounded samples.*not a proof/);
  check("Solve x+y=3, x-y=1", ["system"]);
  check("Solve x²=4", ["construct"]);
});

test("advice respects explicit choices, vetoes, unrelated hints and retrieval boundaries", () => {
  for (const task of ["Solve the nonlinear system x*y=0, x+y=3 using operation: system",
    "Solve the parameter inequality a*x>1 using operation: construct",
    "Solve sqrt(x)=2 with operation: audit"]) {
    assert.deepEqual(keys(recommendTaskV5(task, compute)), [task.split("operation: ")[1]], task);
  }
  for (const task of ["Skip operation: resolve; solve a nonlinear system", "Don't solve a parameter inequality",
    "Solve a nonlinear system without using resolve", "Solve a parameter inequality; skip `resolve`",
    "Never solve x*y=0 and x+y=3", "No CAS; solve a nonlinear system", "Solve a nonlinear system by hand",
    "Solve a nonlinear system; reasoning only"]) {
    assert.deepEqual(keys(recommendTaskV5(task, mixed)), status, task);
  }
  for (const task of ["Compute 2+2", "Explain nonlinear systems", "Check the software log",
    "Find a paper on nonlinear systems", "Find a theorem about parameter inequalities", "Is there a theorem for all x with x² >= 0?",
    "Use math_search mode: method for solving sqrt(x)=2", "Describe the universal inequality",
    "Verify all solutions over [-3,3]", "Check my candidates for sqrt(x)=2"]) {
    assert.deepEqual(recommendTaskV5(task, mixed), recommendTaskV4(task, mixed), task);
  }
  const restricted = recommendTaskV5("No math_compute; find a lemma and solve x*y=0, x+y=3", mixed, "domain_missing");
  assert.deepEqual(keys(restricted), ["math_search/theorem"]);
  assert.deepEqual(keys(recommendTaskV5("Skip operation: system; solve x*y=0 and x+y=3", compute)), ["resolve"]);
  assert.deepEqual(keys(recommendTaskV5("Skip operation: resolve; solve a nonlinear system; solve a linear system", compute)), ["system"]);
  const plan = recommendTaskV5("Find a theorem on nonlinear systems; solve a parameter inequality; solve x/(x-1)=2", mixed);
  assert.deepEqual(keys(plan), ["resolve", "construct", "math_search/theorem"]);
  assert.doesNotMatch(plan.steps[0].action, /tuple|poles/);
  assert.doesNotMatch(plan.steps[1].action, /coefficient|tuple/);
});

test("plain operation vetoes apply before or after a task without suppressing unrelated requests", () => {
  for (const task of ["Solve x^2+y^2=1 and x+y=1", "Solve a parameter inequality",
    "Solve a logarithmic equation", "Verify x² >= 0 for all real x"]) {
    for (const veto of ["without using the resolve operation", "no resolve or system"]) {
      for (const hint of [`${veto}; ${task}`, `${task}; ${veto}`]) {
        assert.deepEqual(keys(recommendTaskV5(hint, mixed)), status, hint);
      }
    }
  }
  for (const [hint, expected] of [
    ["No resolve or system; solve a linear system; solve a parameter inequality; solve x²=4; find a lemma", ["construct", "math_search/theorem"]],
    ["Solve a linear system; solve log(x)=1; skip the `resolve` operation", ["system"]],
    ["Avoid the system and construct operations; solve x²=4; solve a linear system; solve log(x)=1", ["resolve"]],
    ["No resolve or system; no CAS; solve x²=4; find a lemma", ["math_search/theorem"]],
    ["No resolve or system; no tools; find a lemma; solve x²=4", status],
    ["Don't solve a linear system; solve a parameter inequality", ["resolve"]],
  ]) assert.deepEqual(keys(recommendTaskV5(hint, mixed)), expected, hint);
});

test("new advice is request-local, deduplicated and independent of startup registration", () => {
  const registered = Object.freeze([...status]);
  const task = "Solve a nonlinear system";
  assert.deepEqual(routeTaskV5(task), routeTaskV4(task));
  const deferred = recommendTaskV5(task, registered);
  assert.deepEqual(keys(deferred), ["resolve"]);
  assert.deepEqual(deferred.available, []);
  assert.deepEqual(deferred.deferred, ["math_compute"]);
  const hint = "Find the theorem statement; solve x*y=0, x+y=3; solve log(x)=0 twice PRIVACY_MARKER; solve log(x)=0";
  const plan = recommendTaskV5(hint, research, "step_refuted");
  assert.deepEqual(keys(plan), ["resolve", "repair", "math_search/statement"]);
  assert.deepEqual(plan.available, ["math_search"]);
  assert.deepEqual(plan.deferred, ["math_compute"]);
  assert.deepEqual(plan, recommendTaskV5(hint, research, "step_refuted"));
  assert.match(plan.scope, /not a verification receipt/);
  assert.match(plan.steps[0].action, /tuple.*signs/i);
  assert.equal(plan.steps[0].action.match(/substitute candidates/gi)?.length, 1);
  assert.doesNotMatch(JSON.stringify(plan), /marker|x\*y|log\(x\)/i);
  assert.deepEqual(recommendTaskV5(task, registered), deferred);
  assert.deepEqual(routeTaskV5(task), routeTaskV4(task));
});
