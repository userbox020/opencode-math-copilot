import assert from "node:assert/strict";
import test from "node:test";
import { coneCertificate } from "../lib/cone-certificate.js";
import { prepareProblem } from "../lib/problem.js";

const spec = (claim, assumptions = [], overrides = {}) => ({
  variables: ["x", "y", "z"], domain: "real", quantifier: "forall", claim, assumptions, ...overrides,
});

function check(problem, status = "certified") {
  const result = coneCertificate({ problem });
  assert.equal(result.status, status, result.unresolved.join("; "));
  assert.equal(result.rechecked, status === "certified");
  assert.equal(result.feasibility, "not_checked");
  assert.match(result.scope, /Conditional implication only/);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 30000);
  if (result.rechecked) {
    assert.equal(result.problemId, prepareProblem(problem).problemId);
    assert.ok(result.derivation.length >= 2);
    assert.ok(result.derivation.every(s => s.checked === true && s.rule && typeof s.reason === "string"));
    assert.ok(result.terms.every(t => t.weight.length === 2 && t.weight.every(w => /^[1-9]\d*$/.test(w))));
  } else {
    assert.deepEqual(result.terms, []);
    assert.deepEqual(result.derivation, []);
    assert.ok(result.unresolved.length);
  }
  return result;
}

test("orients both sides and references actual premise gaps, including interval products", () => {
  const xy = check(spec("0<=x*y", ["x>=0", "0<=y"]));
  assert.deepEqual(xy.premises, [1, 2]);
  assert.equal(xy.decomposition, "(x * y) = x * y");
  assert.deepEqual(xy.terms[0].factors.map(f => f.assumption), [1, 2]);
  const bound = check(spec("x*(1-x)>=0", ["0<=x", "x<=1"], { variables: ["x"] }));
  assert.match(bound.decomposition, /x \* \(1 - x\)$/);
  check(spec("x*y>=0", ["x<=0", "y<=0"]));
  check(spec("x*y<=0", ["x>=0", "y<=0"]));
  check(spec("x>=z", ["x>=y", "y>=z"]));
});

test("mixed square, gap product and rational constant use exact original scales", () => {
  const mixed = check(spec("(x-y)^2+x*y>=0", ["x>=0", "y>=0"]));
  assert.ok(mixed.terms.some(t => t.factors.some(f => f.kind === "square")));
  assert.deepEqual(mixed.premises, [1, 2]);
  const weighted = check(spec("x*y/3+1/7>0", ["x/2>=0", "y/5>=0"]));
  assert.deepEqual(weighted.terms.map(t => t.weight), [["10", "3"], ["1", "7"]]);
  assert.equal(weighted.positiveTerm, 2);
  assert.deepEqual(weighted.terms[1].factors, []);
  check(spec("0<=x*y/(-3)", ["x/(-2)>=0", "y>=0"]));
  check(spec("x-x>=0"));
});

test("gap times monomial and affine squares, including expanded pairwise differences", () => {
  for (const claim of ["x*(y-z)^2>=0", "x*y^2+x*z^2>=2*x*y*z", "x*y^4*z^2>=0", "x*(2*y-3*z+1/2)^2>=0"]) {
    const r = check(spec(claim, ["x>=0"]));
    assert.ok(r.terms.some(t => t.factors.some(f => f.kind === "square")));
    assert.deepEqual(r.premises, [1]);
  }
  check(spec("x*y*(x-z)^2>=0", ["x>=0", "y>=0"]));
});

test("strictness needs a positive summand, not just one positive factor", () => {
  const strict = check(spec("x*y*z>0", ["0<x", "y>0", "z>0"]));
  assert.equal(strict.positiveTerm, 1);
  check(spec("x*y*z*w>0", ["0<x", "y>0", "z>0", "w>0"], { variables: ["x", "y", "z", "w"] }));
  check(spec("x*y<0", ["x<0", "y>0"]));
  check(spec("x+y^2>0", ["x>0"]));
  check(spec("x*x>0", ["x>0"]));
  for (const [claim, assumptions] of [
    ["x*y>0", ["x>0", "y>=0"]], ["x*y>0", ["x>=0", "y>0"]],
    ["x*y*z>0", ["x>0", "y>0", "z>=0"]], ["x*(y-z)^2>0", ["x>0"]],
    ["x*(1-x)>0", ["x>0", "x<=1"]], ["x^2>0", []], ["x-x>0", []],
  ]) check(spec(claim, assumptions), "incomplete");
});

test("wrong orientation, missing premises and nearby false claims stay open", () => {
  for (const [claim, assumptions] of [
    ["x*y>=0", ["x>=0", "y<=0"]], ["x*y<=0", ["x>=0", "y>=0"]],
    ["x*y>=0", ["y>=0"]], ["x*(1-x)>=0", ["x>=0"]],
    ["x*y/3>=1/7", ["x/2>=0", "y/5>=0"]], ["x*(y-z)^2>=0", ["x<=0"]],
    ["x^2+y^2>=3*x*y", ["x>=0", "y>=0"]], ["x^2>=1", []],
  ]) check(spec(claim, assumptions), "incomplete");
});

test("unsupported domains, equations, disequalities, guard holes and input bounds", () => {
  for (const problem of [
    spec("x>=0", [], { domain: "integer" }), spec("x>=0", [], { quantifier: "exists" }),
    spec("x>=0", [], { quantifier: "solve" }), spec("x=x"), spec("x!=0"),
    spec("x*y>=0", ["x=y"]), spec("x^2>=0", ["x!=0"]),
    spec("x/x>=1"), spec("x^0>=0"), spec("x^2>=0", ["y/y>=1"]),
    spec("(1/x)^0>=0"), spec("x/(y-y+1)>=0", ["x>=0"]),
    spec("x^33>=0"), spec("(999999999999999999999999*x)^5>=0"),
    spec("x>=0" + " ".repeat(512)), spec("x>=0", ["y>=0" + " ".repeat(512)]),
  ]) check(problem, "unsupported");
});

test("preserves open labels and binds to the original problem, not its feasibility", () => {
  const problem = spec("x*y>=0", ["x>=0", "y>=0", "x<0"], { obligations: ["External lemma"] });
  const r = check(problem);
  assert.deepEqual(r.unresolved, problem.obligations);
  assert.deepEqual(coneCertificate({ problem, problemId: r.problemId }), r);
  const changed = { ...problem, assumptions: ["x<=0", "y>=0"] };
  assert.equal(coneCertificate({ problem: changed, problemId: r.problemId }).status, "unsupported");
});

test("rejects foreign fields, inherited inputs and accessors without invoking them", () => {
  const problem = spec("x^2>=0");
  let calls = 0;
  const descriptor = { enumerable: true, get() { calls++; return problem; } };
  for (const args of [
    { problem, terms: [] }, { problem, problemId: undefined }, { problem, [Symbol()]: true },
    Object.create({ problem }), Object.defineProperty({}, "problem", descriptor),
    Object.defineProperty({ problem }, "problemId", descriptor),
    { problem: Object.defineProperty({ ...problem }, "claim", descriptor) },
    { problem: { ...problem, assumptions: Object.defineProperty([], "0", descriptor) } },
    new Proxy({ problem }, { ownKeys() { calls++; return []; } }),
  ]) assert.equal(coneCertificate(args).status, "unsupported");
  assert.equal(calls, 0);
});
