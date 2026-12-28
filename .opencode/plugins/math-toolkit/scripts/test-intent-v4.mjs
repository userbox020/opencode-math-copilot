import assert from "node:assert/strict";
import test from "node:test";
import { recommendTask, routeTaskV3 } from "../lib/intent-v3.js";
import { recommendTaskV4, routeTaskV4 } from "../lib/intent-v4.js";

const status = ["math_status"];
const compute = ["math_compute", ...status];
const research = [
  "math_pdf_index_search", "math_search", "math_manuscript", "math_grep",
  "math_pdf_text", "math_pdf_search", "math_pdf_corpus_search",
];
const mixed = [
  ...research.slice(0, 4), "math_lean_check", "math_lean_verify", "math_lean_search",
  ...research.slice(4), "math_compute", "math_comparator", ...status,
];
const keys = plan => plan.steps.map(({ tool, operation, mode }) => [tool, operation, mode].filter(Boolean).join("/"));

function check(task, inventory, expected) {
  assert.deepEqual(routeTaskV4(task), inventory, task);
  const plan = recommendTaskV4(task, inventory);
  assert.deepEqual(keys(plan), expected, task);
  assert.deepEqual(plan.recommended, [...new Set(expected.map(key => key.split("/")[0]))]);
  assert.deepEqual(plan.available, plan.recommended);
  assert.deepEqual(plan.deferred, []);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
  assert.match(plan.scope, /Advisory.*no execution.*startup/);
  return plan;
}

test("new requests select operations, not generic computation or a theorem keyword search", () => {
  for (const [operation, tasks] of Object.entries({
    problem: ["Preserve the original constraints", "Detect problem drift", "Track the original problem's assumptions"],
    cases: ["Split into cases", "Split x² = 1 into two cases", "Check for missing branches"],
    proof: ["Track proof obligations", "Verify completeness of my proof", "Is this proof complete?"],
    strategy: ["Plan a recovery for a stuck mathematical proof", "Find an alternative strategy", "Suggest another proof strategy"],
    discover: ["Find a sum-of-squares certificate", "Discover a factorization certificate", "Find an SOS certificate for x² ≥ 0"],
    analyze: ["Parse the expression x/(x-1)", "Find the domain of 1/x", "Analyze this expression and its domain"],
    certify: ["Check this polynomial identity", "Verify a sum-of-squares certificate", "Certify this rational equality",
      "Check the provided certificate", "Verify this factorisation certificate"],
    audit: ["Audit my derivation", "Check this derivation step by step"],
    repair: ["Fix the derivation", "Repair my incorrect derivation"],
    grid: ["Enumerate a finite grid", "Find all integer pairs in a bounded box", "Check a multivariable finite grid"],
    applicability: ["Check the hypotheses of Jensen's inequality", "Does AM-GM apply?", "Check the named theorem hypotheses"],
    batch: ["Batch these calculations", "Perform multiple exact calculations", "Run a batch of independent computations"],
  })) {
    for (const task of [...tasks, `Use math_compute operation: "${operation}"`, `operation: ${operation}`, `math_compute: ${operation}`]) {
      check(task, compute, [`math_compute/${operation}`]);
    }
  }
  for (const task of [
    "Find the exact theorem statement for x² + y² = 1", "Locate the proof of Theorem 3",
    "Where is this lemma proved?", "Find the proof location", "Use math_search mode: statement",
    "Find the theorem hypothesis", "What are the hypotheses of Theorem 3?", "Retrieve the conclusion of the lemma",
    "Find the hypotheses of Jensen's inequality", "Find x² = 1 inside a theorem",
    "Find the formula x² + y² = 1 inside a theorem", "Locate a theorem containing this formula",
  ]) check(task, [...research, ...status], ["math_search/statement"]);
});

test("exact real step advice separates exact results from samples", () => {
  for (const task of ["Audit exact real steps", "Check this step over the reals", "Verify these steps exactly over the reals"]) {
    const plan = check(task, compute, ["math_compute/audit"]);
    assert.match(plan.steps[0].action, /exactly over the reals.*domain.*exact: true.*bounded.*samples/);
  }
});

test("problem and proof work preserves mixed obligations, vetoes and maintenance boundaries", () => {
  const task = "Preserve original constraints and split into cases, track proof obligations and plan a recovery for a stuck proof; find an SOS certificate and verify it.";
  const operations = ["problem", "cases", "proof", "strategy", "discover", "certify"].map(op => `math_compute/${op}`);
  const lookup = "Find the conclusion of the theorem";
  check(`${task} ${lookup}; check proposed roots.`, [...research, ...compute],
    ["math_search/statement", ...operations, "math_compute/verify/candidates"]);
  for (const veto of ["By hand", "No math_compute", "Without a calculator"]) {
    check(`${lookup}; ${task} ${veto}.`, [...research, ...status], ["math_search/statement"]);
  }
  check(`No math_search. ${lookup}; ${task}`, compute, operations);
  check(`No tools. ${task} ${lookup}`, status, status);
  check("Do not split into cases; track proof obligations.", compute, ["math_compute/proof"]);
  check("Find an alternative strategy; run math_doctor.", ["math_doctor", ...compute], ["math_compute/strategy", "math_doctor"]);
  check("Find a proof strategy and track proof obligations.", [...research, ...compute], ["math_search/method", "math_compute/proof"]);
});

test("short step requests, displayed claims and named applications select precise operations", () => {
  for (const [operation, tasks] of Object.entries({
    audit: ["Audit these steps", "Please audit my steps.", "Check whether the cancellation step is valid",
      "Is this cancellation step justified?"],
    repair: ["Repair the incorrect step in x/x=1", "Fix this step: (a+b)²=a²+b²"],
    certify: ["Certify (a+b)^2 >= 4ab", "Certify x² ≥ 0", "Verify this identity: x^2-1=(x-1)(x+1)",
      "Check the equality (x+1)² = x²+2x+1"],
    applicability: ["Check the application of Jensen’s inequality", "Verify this application of AM-GM"],
  })) {
    for (const task of tasks) check(task, compute, [`math_compute/${operation}`]);
  }
  check("Audit these steps; repair the incorrect step in x/x=1.", compute, ["math_compute/audit", "math_compute/repair"]);
  for (const task of [
    "Audit these steps for migrating the database.", "Audit these steps in the hiring process.",
    "Check the cancellation step in the booking workflow.", "Repair the incorrect step in the installation guide.",
    "Verify this identity in the JavaScript API: x=1.", "Certify the Python version >= 3.",
  ]) check(task, status, status);
});

test("exclusive reasoning vetoes all lanes and every advisory signal", () => {
  for (const veto of ["Only use reasoning", "Use only reasoning", "Only by hand", "Reasoning only", "By hand only"]) {
    check(`${veto}; check the polynomial identity`, status, status);
    const task = `Find the theorem statement; audit these steps; formalize in Lean. ${veto}.`;
    check(task, status, status);
    for (const signal of ["domain_missing", "step_refuted", "hypotheses_unknown", "counterexample_found",
      "certificate_accepted", "unsupported", "source_missing"]) {
      const plan = recommendTaskV4(task, mixed, signal);
      assert.deepEqual(keys(plan), status, `${veto}: ${signal}`);
      assert.deepEqual(plan.deferred, []);
    }
  }
});

test("mixed steps preserve each obligation in lane order and startup inventory in registration order", () => {
  const task = "Parse the expression, then find the theorem statement; check Jensen's hypotheses; audit the derivation and fix the derivation; formalize in Lean.";
  check(task, mixed, ["math_search/statement", "math_compute/analyze", "math_compute/applicability",
    "math_compute/audit", "math_compute/repair", "math_lean_search", "math_lean_verify"]);
  check("Find the statement of the lemma, then find a proof strategy. Check the domain and verify candidates.",
    [...research, ...compute], ["math_search/statement", "math_search/method", "math_compute/analyze", "math_compute/verify/candidates"]);
  check("Check proposed roots, then audit the derivation and audit the derivation.", compute,
    ["math_compute/verify/candidates", "math_compute/audit"]);
  check("Find the theorem statement and check its hypotheses; audit and repair my derivation.", [...research, ...compute],
    ["math_search/statement", "math_compute/applicability", "math_compute/audit", "math_compute/repair"]);
  check("Audit the derivation and fix it.", compute, ["math_compute/audit", "math_compute/repair"]);
  check("Run math_doctor; parse my expression; run math_reindex.", ["math_doctor", ...compute, "math_reindex"],
    ["math_compute/analyze", "math_doctor", "math_reindex"]);
});

test("V3 requests retain their exact inventory and advice, including explicit-only maintenance", () => {
  for (const task of [
    undefined, null, {}, "", "Compute 7 + 5", "Find a theorem and its proof strategy",
    "Check whether x=0 is valid, then find the correct theorem.", "Check this algebraic step",
    "Verify all solutions over [-3,3]", "Look up formalization leads", "Use math_pdf_text and math_compute",
    "Explain how to reindex.", "Run math_doctor, then run math_reindex.", "Run lake build.",
    "No research. Formalize this in Lean.", "Find a lemma, then verify candidates. No calculator.",
  ]) {
    assert.deepEqual(routeTaskV4(task), routeTaskV3(task));
    assert.deepEqual(recommendTaskV4(task, compute), recommendTask(task, compute));
  }
});

test("vetoes cover every inferred lane, including later clauses and named tools", () => {
  const task = "Locate the theorem statement; check the polynomial identity; formalize in Lean.";
  for (const veto of ["No tools", "No Lean, research or calculator", "No calculator or research; without Lean",
    "Do not use math_search, math_compute or Lean", "Tool-free"]) check(`${veto}. ${task}`, status, status);
  for (const veto of ["By hand", "No calculator", "Don't use math_compute", "Without `math_compute`"]) {
    check(`${veto}. ${task} No Lean.`, [...research, ...status], ["math_search/statement"]);
  }
  for (const veto of ["No research", "No search", "No math_search", "Don’t use math_search"]) {
    check(`${task} No Lean. ${veto}.`, compute, ["math_compute/certify"]);
  }
  check("No math_grep. Locate the theorem statement.", [...research.filter(name => name !== "math_grep"), ...status], ["math_search/statement"]);
  check("No calculator, find the theorem statement.", [...research, ...status], ["math_search/statement"]);
  check("No research: audit this derivation.", compute, ["math_compute/audit"]);
  check("No Lean. Run math_lean_build; fix my derivation.", compute, ["math_compute/repair"]);
  check("Audit my derivation by hand; check proposed roots.", status, status);
});

test("no action for negation, exposition, assertions and software chatter", () => {
  for (const task of [
    "I'm stuck.", "I'm stuck on a proof.", "Explain proof obligations.", "Don't find an SOS certificate for x².",
    "Check for missing branches in this switch statement.", "Find an alternative strategy for my Python script.",
    "Track proof obligations in software.", "Check this TLS certificate.", "Detect problem drift in the API.",
    "Don't audit this derivation.", "Don't audit and repair the derivation.", "Do not find the theorem statement for x^2.", "Skip the batch of calculations.",
    "Don't check this polynomial identity: x² = x*x.", "Do not parse the expression x^2.", "Explain a batch of calculations.",
    "Define the domain of an expression.", "A derivation may have errors.", "What is a theorem statement?",
    "Refactor the JavaScript API to check polynomial identities.", "Implement batch calculations in Python.",
    "Check the domain of the server.", "Find a proof location in my software.", "Fix the SQL expression parser.",
  ]) check(task, status, status);
});

test("signals advise without certifying, executing, changing registration or overriding vetoes", () => {
  const registered = Object.freeze([...status]);
  for (const [signal, key] of Object.entries({
    domain_missing: "math_compute/analyze", step_refuted: "math_compute/repair",
    hypotheses_unknown: "math_compute/applicability", counterexample_found: "math_compute/verify/counterexample",
    source_missing: "math_search/statement",
  })) {
    const plan = recommendTaskV4("Next step?", registered, signal);
    assert.deepEqual(keys(plan), [key]);
    assert.deepEqual(plan.available, []);
    assert.deepEqual(plan.deferred, [key.split("/")[0]]);
    assert.match(plan.scope, /user-provided.*not a verification receipt/);
    for (const veto of ["No tools", ...(signal === "source_missing" ? ["No research", "No math_search"] : ["By hand", "No math_compute", "No calculator"])]) {
      assert.deepEqual(keys(recommendTaskV4(veto, registered, signal)), status);
    }
  }
  const task = "Find the theorem statement; audit the derivation; formalize in Lean.";
  const baseline = recommendTaskV4(task, compute);
  for (const signal of ["certificate_accepted", "unsupported"]) {
    const plan = recommendTaskV4(task, compute, signal);
    assert.deepEqual(plan.steps, baseline.steps);
    assert.deepEqual(plan.available, ["math_compute"]);
    assert.deepEqual(plan.deferred, ["math_search", "math_lean_search", "math_lean_verify"]);
    assert.match(plan.scope, /not a verification receipt/);
    if (signal === "certificate_accepted") assert.match(plan.scope, /only if.*target and scope.*checked/);
    else assert.match(plan.scope, /limitation/);
  }
  assert.deepEqual(keys(recommendTaskV4("Audit my derivation.", registered, "step_refuted")), ["math_compute/audit", "math_compute/repair"]);
  assert.deepEqual(keys(recommendTaskV4("Fix the derivation.", registered, "step_refuted")), ["math_compute/repair"]);
  assert.deepEqual(keys(recommendTaskV4("Don't repair the derivation.", registered, "step_refuted")), status);
  assert.deepEqual(registered, status);
  assert.deepEqual(routeTaskV4("Next step?"), status);
});

test("hints are bounded, stateless and never copied into returned plans", () => {
  const task = "Parse the expression. SYNTHETIC_MARKER";
  const plan = recommendTaskV4(task, new Set(compute), "UNRECOGNIZED_MARKER");
  assert.doesNotMatch(JSON.stringify(plan), /marker/i);
  assert.deepEqual(plan, recommendTaskV4(task, compute));
  plan.steps[0].action = "mutated";
  assert.notEqual(recommendTaskV4(task, compute).steps[0].action, "mutated");
  check(" ".repeat(8192) + task, status, status);
  check(task.padEnd(8192) + "No tools", compute, ["math_compute/analyze"]);
  check("No tools".padStart(8192), status, status);
});
