import assert from "node:assert/strict";
import { test } from "node:test";
import { applyTheorem } from "../lib/apply-theorem.js";
import { prepareProblem } from "../lib/problem.js";
import { guideById } from "../lib/theorem-facts.js";

const problem = {
  variables: ["x", "y"], domain: "real", quantifier: "forall",
  claim: "(x+y)^2 >= 4xy", assumptions: ["0<=2*x", "y>0"],
};
const am = { guide: "am-gm", problem };
const map = (...values) => values.map((expression, i) => ({ variable: "abcd"[i], expression }));

function open(input, status) {
  const result = applyTheorem(input);
  assert.equal(result.status, status);
  assert.equal(result.rechecked, false);
  assert.ok(result.unresolved.length);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 32000);
  return result;
}

test("AM–GM rechecks the exact conclusion and each sign, leaving feasibility and labels separate", () => {
  const spec = { ...problem, obligations: ["Handle equality"] };
  const { problemId } = prepareProblem(spec);
  const result = applyTheorem({ problem: spec, problemId });
  assert.equal(result.status, "applied");
  assert.equal(result.guide, "am-gm");
  assert.deepEqual(result.evidence, guideById(result.guide));
  assert.equal(result.problemId, problemId);
  assert.equal(result.rechecked, true);
  assert.equal(result.feasibility, "not_checked");
  assert.deepEqual(result.unresolved, spec.obligations);
  assert.deepEqual(result.substitutions, map("x", "y"));
  assert.deepEqual(result.requirements.map(r => r.assumption), [1, 2]);
  assert.deepEqual(result.conclusion.scale, { numerator: "1", denominator: "1" });
  assert.equal(result.witness.root, "(x)-(y)");
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  open({ ...am, problemId }, "unsupported");
  const contradictory = applyTheorem({ ...am, problem: { ...problem, assumptions: [...problem.assumptions, "y<0"] } });
  assert.equal(contradictory.status, "applied");
  assert.equal(contradictory.feasibility, "not_checked");
});

test("AM–GM remains incomplete if a sign was dropped, reversed, or only asserted in a label", () => {
  for (const assumptions of [["x>=0"], ["x>=0", "y<0"], ["x*y>=0"], ["x!=0", "y>=0"]]) {
    const result = open({ problem: { ...problem, assumptions, obligations: ["y>=0"] } }, "incomplete");
    assert.equal(result.guide, "am-gm");
    assert.equal(result.conclusion.matched, true);
    assert.ok(result.requirements.some(row => row.status === "open"));
  }
});

test("nonlinear substitutions can be mined or supplied simultaneously, with rational scaling and reversed sides", () => {
  const spec = { ...problem, domain: "integer", assumptions: [],
    claim: "6*(x^2+1)*(y-2)^2 <= 3*(x^2+1+(y-2)^2)^2/2" };
  for (const extra of [{}, { substitutions: map("x^2+1", "(y-2)^2") }]) {
    const result = applyTheorem({ ...am, problem: spec, ...extra });
    assert.equal(result.status, "applied");
    assert.ok(result.requirements.every(row => row.method && row.status === "satisfied"));
    assert.deepEqual(result.witness.scale, { numerator: "3", denominator: "2" });
    assert.equal(result.witness.orientation, "RHS - LHS");
  }
  const explicit = map("x^2/2", "1");
  const result = applyTheorem({ ...am, substitutions: explicit, problem: { ...spec, claim: "x^4-4x^2+4>=0" } });
  assert.equal(result.status, "applied");
  assert.deepEqual(result.substitutions, explicit);
  assert.deepEqual(result.witness.scale, { numerator: "4", denominator: "1" });
});

test("Cauchy–Schwarz matches permuted variables and structured coordinates", () => {
  const spec = { ...problem, assumptions: [], variables: ["x", "y", "u", "v"],
    claim: "(x*y-u*v)^2>=0" };
  const permuted = applyTheorem({ guide: "cauchy-schwarz", problem: spec });
  assert.equal(permuted.status, "applied");
  assert.equal(permuted.rechecked, true);
  assert.ok(permuted.attempts > 1 && permuted.attempts <= 24);
  const result = applyTheorem({ problem: { ...spec,
    claim: "((x+1)^2+y^2)*(u^2+(v^2)^2) >= ((x+1)*u+y*v^2)^2" } });
  assert.equal(result.status, "applied");
  assert.equal(result.guide, "cauchy-schwarz");
  assert.equal(result.evidence.provenance, "local_guide");
  assert.deepEqual(result.substitutions, map("(x + 1)", "y", "u", "(v ^ 2)"));
  open({ guide: "cauchy-schwarz", problem: { ...spec, claim: "(x^2+y^2)*(u^2+v^2)>=(x*u+y*v)^2+1" } }, "not_matched");
});

test("Jensen midpoint is checked on the real line, including fractional scaling", () => {
  const result = applyTheorem({ problem: { ...problem, assumptions: [], claim: "((x+y)/2)^2 <= (x^2+y^2)/2" } });
  assert.equal(result.guide, "jensen");
  assert.equal(result.status, "applied");
  assert.deepEqual(result.witness.scale, { numerator: "1", denominator: "4" });
  assert.ok(result.requirements.every(row => row.status === "satisfied"));
});

test("wrong conclusions, strictness and mismatched substitutions do not apply", () => {
  for (const claim of ["(x+y)^2>4xy", "4xy<(x+y)^2", "(x+y)^2=4xy", "(x+y)^2<=4xy",
    "(x+y)^2>=5xy", "x^2>=0", "0*x>=0"]) {
    const result = open({ ...am, problem: { ...problem, claim } }, "not_matched");
    assert.equal(result.conclusion.matched, false);
  }
  const mismatch = open({ ...am, substitutions: map("x", "y+1") }, "not_matched");
  assert.deepEqual(mismatch.substitutions, map("x", "y+1"));
  assert.match(mismatch.conclusion.comparison, /y\+1/);
  for (const substitutions of [map("x"), map("x", "y", "1"), map("z", "y"), map("x>=0", "y"),
    map("x", "x".repeat(129)), [], Array(2), [...map("x"), ...map("y")]]) {
    open({ ...am, substitutions }, "unsupported");
  }
});

test("guards survive cancellation; no rational substitutions or hidden holes", () => {
  for (const expression of ["1/x", "x+x^0-1", "x+0*(1/(1/x))"]) {
    open({ ...am, substitutions: map(expression, "y") }, "unsupported");
  }
  const result = open({ ...am, problem: { ...problem, claim: "(x+y)^2+0/x>=4xy" } }, "unsupported");
  assert.deepEqual(result.exclusions, ["x != 0"]);
  open({ ...am, problem: { ...problem, assumptions: ["x>=0", "y+0/x>=0"] } }, "unsupported");
});

test("no arbitrary guide, pasted retrieval, unsupported rule, accessor or nonuniversal claim is trusted", () => {
  for (const guide of ["not-a-guide", "__proto__", "AM–GM inequality", guideById("am-gm").conclusion,
    "intermediate-value-theorem", guideById("am-gm")]) open({ problem, guide }, "unsupported");
  for (const quantifier of ["exists", "solve"]) open({ ...am, problem: { ...problem, quantifier } }, "unsupported");
  open({ ...am, evidence: guideById("am-gm") }, "unsupported");
  let read = false;
  open({ problem, get guide() { read = true; return "am-gm"; } }, "unsupported");
  assert.equal(read, false);
});
