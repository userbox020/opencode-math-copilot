import assert from "node:assert/strict";
import test from "node:test";
import { recommendTask, routeTaskV3 } from "../lib/intent-v3.js";

const status = ["math_status"];
const research = [
  "math_pdf_index_search", "math_search", "math_manuscript", "math_grep",
  "math_pdf_text", "math_pdf_search", "math_pdf_corpus_search",
];
const compute = ["math_compute", ...status];
const formal = ["math_lean_check", "math_lean_verify", "math_lean_search", "math_comparator", ...status];

function check(hint, inventory, expected) {
  assert.deepEqual(routeTaskV3(hint), inventory, hint);
  const result = recommendTask(hint, inventory);
  assert.deepEqual(result.steps.map(({ tool, mode, operation }) =>
    [tool, operation, mode].filter(Boolean).join("/")), expected, hint);
  assert.deepEqual(result.recommended, [...new Set(expected.map(item => item.split("/")[0]))], hint);
  assert.deepEqual(result.available, result.recommended);
  assert.deepEqual(result.deferred, []);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  return result.steps;
}

test("retrieval modes do not treat the subject as a computation or a Lean request", () => {
  for (const [mode, hints] of Object.entries({
    formula: ["Search for formulas like x^2+y^2", "Find a structural match for a²+b²", String.raw`Search for \frac{x}{y}`,
      "Find papers containing this formula x² + y² = 1"],
    method: ["Which technique and conditions apply?", "Suggest a proof strategy for x² ≥ 0."],
    theorem: ["Find a lemma about divisors", "Which theorem applies to this inequality?", "Search for a theorem about x^2"],
    graph: ["Show theorem dependencies", "Theorem graph", "Find dependencies of this theorem",
      "Look up formalization leads", "Use math_search mode: graph for prime divisors"],
  })) {
    for (const hint of hints) check(hint, [...research, ...status], [`math_search/${mode}`]);
  }
});

test("verification modes state the right evidence boundary", () => {
  for (const [mode, boundary, hints] of [
    ["candidates", /original denominators/, ["Check proposed roots", "Verify candidates against the original equation"]],
    ["solutions", /completeness.*finite domain/, ["Is my solution set complete?", "Verify all solutions over [-3,3]"]],
    ["counterexample", /satisfying all hypotheses/, ["Find a counterexample under these assumptions", "Search for counterexamples",
      "Find counterexamples to the theorem", "Search for a counterexample to x² > 0"]],
    ["step", /lost or extraneous/, ["Check this algebraic step", "Are these equations equivalent?", "Did I lose a root by dividing by x?"]],
  ]) {
    for (const hint of hints) {
      const [step] = check(hint, compute, [`math_compute/verify/${mode}`]);
      assert.match(step.action, boundary);
    }
  }
});

test("explicit checks distinguish extra roots and proposed values from assertions", () => {
  for (const hint of ["Check the step: did squaring introduce extra solutions?", "Did squaring introduce extra roots?"]) {
    check(hint, compute, ["math_compute/verify/step"]);
  }
  check("Check whether x=2 satisfies the original equation.", compute, ["math_compute/verify/candidates"]);
  check("Check whether x=0 is valid, then find the correct theorem.", [...research, ...compute],
    ["math_search/theorem", "math_compute/verify/candidates"]);
  check("No math_compute. Check whether x=0 is valid, then find the correct theorem.", [...research, ...status],
    ["math_search/theorem"]);
  for (const hint of [
    "No math_compute. Did squaring introduce extra roots?", "Define extra roots.",
    "Squaring can introduce extra solutions.", "x=0 is valid.", "x=2 satisfies the original equation.",
  ]) check(hint, status, status);
  check("x=0", compute, ["math_compute"]);
});

test("coordinated theorem and strategy lookups preserve request order", () => {
  check("Find a theorem and its proof strategy.", [...research, ...status], ["math_search/theorem", "math_search/method"]);
  check("Find a proof strategy and a lemma.", [...research, ...status], ["math_search/method", "math_search/theorem"]);
  check("Which technique applies to this theorem?", [...research, ...status], ["math_search/method"]);
  check("No math_search. Find a theorem and its proof strategy.", status, status);
  check("Define a theorem and its proof strategy.", status, status);
});

test("mixed requests keep registration order but steps describe only the requested tools", () => {
  const hint = "Find a lemma, then check proposed solutions and verify completeness of the solution set; formalize in Lean.";
  const names = [...research.slice(0, 4), ...formal.slice(0, 3), ...research.slice(4), "math_compute", ...formal.slice(3)];
  const steps = check(hint, names, ["math_search/theorem", "math_compute/verify/candidates", "math_compute/verify/solutions",
    "math_lean_search", "math_lean_verify"]);
  assert.match(steps.at(-1).action, /expectedType.*receipt.*verified/);
  check("Find a structural match for x^2, then compute 6 * 7.", [...research, ...compute], ["math_search/formula", "math_compute"]);
  check("Which strategy applies? Find a lemma.", [...research, ...status], ["math_search/method", "math_search/theorem"]);
  check("Use math_pdf_text and math_compute.", [...research, ...compute], ["math_pdf_text", "math_compute"]);
  check("Use math_lean_search.", formal, ["math_lean_search"]);
  check("Verify with Comparator.", formal, ["math_comparator"]);
  check("Run math_doctor, then run math_reindex.", ["math_doctor", ...status, "math_reindex"], ["math_doctor", "math_reindex"]);
});

test("vetoes apply across clauses and newly inferred lanes", () => {
  for (const hint of [
    "No tools. Find a lemma; check candidate roots; formalize in Lean; run math_doctor.",
    "No calculator or research. Find a structural match for x^2 and verify candidates.",
    "No research/search. Which strategy applies?", "No math_search. Find a lemma.",
    "No Lean, search or calculator. Find a theorem; formalize in Lean; check candidates.",
    "Don't use math_compute. Find a counterexample.", "Check these candidates by hand.",
    "Do not search for a formula like x^2.", "Don't find a lemma.", "Without Lean, formalize this.",
  ]) check(hint, status, status);
  check("No calculator. Find a lemma and check candidate roots.", [...research, ...status], ["math_search/theorem"]);
  check("No calculator, search for a lemma.", [...research, ...status], ["math_search/theorem"]);
  check("No search. 15 + 16?", compute, ["math_compute"]);
  check("No research: verify candidates.", compute, ["math_compute/verify/candidates"]);
  check("No search. Find a lemma and check candidate roots.", compute, ["math_compute/verify/candidates"]);
  check("Find a lemma without Lean. Formalize in Lean.", [...research, ...status], ["math_search/theorem"]);
  check("No research. Formalize this in Lean.", formal, ["math_lean_search", "math_lean_verify"]);
});

test("direct reasoning and incidental mentions do not request tools", () => {
  for (const hint of [
    undefined, null, {}, "", "Prove that x² ≥ 0.", "Give a proof of the theorem.",
    "What is a lemma?", "Define a counterexample.", "Explain a proof strategy.",
    "What does it mean for a solution set to be complete?", "Explain how to reindex.",
    "Refactor the formula search API.", "Find a method in this JavaScript class.",
    "Show the software dependency graph.", "Check these candidate roots in my Python script.",
  ]) check(hint, status, status);
  check("31 − 15?", compute, ["math_compute"]);
  check("Find prior work on prime gaps.", [...research, ...status], ["math_search"]);
  check("Find papers on how to check for extraneous solutions after squaring.", [...research, ...status], ["math_search"]);
});

test("recommendations are bounded, stateless and independent of the fixed startup inventory", () => {
  const registered = Object.freeze([...compute]);
  const hint = "Find a lemma and check proposed roots. SYNTHETIC_MARKER";
  const plan = recommendTask(hint, registered);
  assert.deepEqual(plan.recommended, ["math_search", "math_compute"]);
  assert.deepEqual(plan.available, ["math_compute"]);
  assert.deepEqual(plan.deferred, ["math_search"]);
  assert.doesNotMatch(JSON.stringify(plan), /synthetic_marker/i);
  assert.match(plan.scope, /Advisory.*startup/);
  plan.steps[0].action = "mutated";
  plan.recommended.length = 0;
  check(" ".repeat(8192) + hint, status, status);
  check("Find a lemma.".padEnd(8192) + "No tools.", [...research, ...status], ["math_search/theorem"]);
  check("", status, status);
  const fresh = recommendTask(hint, new Set(registered));
  assert.deepEqual(fresh.recommended, ["math_search", "math_compute"]);
  assert.notEqual(fresh.steps[0].action, "mutated");
  assert.deepEqual(registered, compute);
});
