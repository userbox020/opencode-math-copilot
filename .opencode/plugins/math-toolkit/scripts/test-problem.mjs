import assert from "node:assert/strict";
import { test } from "node:test";
import { compile, createCompiler } from "../lib/algebra.js";
import { prepareProblem, problem } from "../lib/problem.js";

const base = { variables: ["x"], domain: "real", quantifier: "forall", claim: " x^2 ≥ 0 " };

test("interpretation keeps the original input, defaults lists and exposes no compiled data", () => {
  const result = problem({ problem: base });
  assert.equal(result.status, "interpreted");
  assert.match(result.scope, /no proof.*not evidence/);
  assert.deepEqual(result.problem, { ...base, assumptions: [], obligations: [] });
  assert.notEqual(result.problem.variables, base.variables);
  assert.deepEqual(result.normalized, { claim: "(x ^ 2) >= 0", assumptions: [] });
  assert.deepEqual(result.exclusions, []);
  assert.deepEqual(result.unresolved, []);
  assert.match(result.problemId, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(problem({ problem: result.problem, problemId: result.problemId }), result);
  assert.equal(prepareProblem({ ...base, claim: "x ^ 2 >= 0" }, result.problemId).problemId, result.problemId);
});

test("nested guard maps stay aligned with the original exclusions even after cancellation", () => {
  const spec = {
    ...base, claim: "(1/((x-1)/(x+1)))^0=1", assumptions: ["1/(x+1)>0", "1/x!=0"],
    obligations: ["Check endpoints"],
  };
  const { claim, assumptions, exclusions } = prepareProblem(spec);
  assert.deepEqual(claim.guardPolynomials, [
    new Map([["x", 1n], ["", 1n]]), new Map([["x", 1n], ["", -1n]]), new Map([["x", 1n], ["", 1n]]),
  ]);
  assert.deepEqual(exclusions, [
    "(x + 1) != 0", "((x - 1) / (x + 1)) != 0", "(1 / ((x - 1) / (x + 1))) != 0", "x != 0",
  ]);
  assert.equal(claim.evaluate({ x: [1, 1] }), null);
  assert.equal(claim.evaluate({ x: [-1, 1] }), null);
  assert.equal(claim.evaluate({ x: [0, 1] }).holds, true);
  assert.equal(assumptions[1].evaluate({ x: [0, 1] }), null);
  const result = problem({ problem: spec });
  assert.deepEqual(result.exclusions, exclusions);
  assert.deepEqual(result.normalized.assumptions, ["(1 / (x + 1)) > 0", "(1 / x) != 0"]);
  assert.deepEqual(result.unresolved, spec.obligations);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("identity is insensitive to field order and spacing but tracks interpretation drift", () => {
  const spec = { ...base, variables: ["y", "x"], assumptions: ["1/y > 0"], obligations: ["Check endpoints"] };
  const { problemId } = prepareProblem(spec);
  const same = problem({
    problem: spec, problemId,
    compare: { obligations: [" Check   endpoints "], assumptions: [" 1 / y>0 "], claim: "x^2>=0",
      domain: "real", variables: ["y", "x"], quantifier: "forall" },
  });
  assert.equal(same.status, "unchanged");
  assert.equal(same.compareProblemId, problemId);
  assert.deepEqual(same.changedFields, []);
  for (const [change, fields] of [
    [{ domain: "integer" }, ["domain"]],
    [{ variables: ["x", "y"] }, ["variables"]],
    [{ claim: "x*x>=0" }, ["claim"]],
    [{ claim: "x^2 + 0/x >= 0" }, ["claim", "exclusions"]],
    [{ assumptions: [] }, ["assumptions", "exclusions"]],
    [{ assumptions: ["1/y >= 0"] }, ["assumptions"]],
    [{ obligations: [] }, ["obligations"]],
    [{ quantifier: "solve", domain: "integer" }, ["domain", "quantifier"]],
    [{ quantifier: "exists" }, ["quantifier"]],
  ]) {
    const compare = { ...spec, ...change };
    const result = problem({ problem: spec, problemId, compare });
    assert.equal(result.status, "drift");
    assert.deepEqual(result.changedFields, fields);
    assert.equal(result.problemId, problemId);
    assert.notEqual(result.compareProblemId, problemId);
    assert.equal(result.compareProblemId, prepareProblem(compare).problemId);
    assert.throws(() => prepareProblem(compare, problemId), /problemId/);
    assert.throws(() => problem({ problem: compare, problemId, compare: spec }), /problemId/);
  }
});

test("unsupported grammar, unbound variables and malformed structured data fail closed", () => {
  for (const change of [
    { variables: [] }, { variables: ["x", "x"] }, { variables: ["xy"] }, { variables: [1] },
    { variables: ["x", "y", "z", "a", "b"] }, { domain: "natural" }, { quantifier: "all" },
    { claim: "x^2" }, { claim: "x/(x-x)=1" }, { claim: "sin(x)=0" }, { claim: "x=1;throw 1" },
    { claim: "x+0*(y/y)=0" }, { claim: null }, { assumptions: ["1/y>0"] }, { assumptions: ["x"] },
    { assumptions: [null] }, { assumptions: undefined }, { assumptions: Array(9).fill("x=0") },
    { obligations: "Check endpoints" }, { obligations: [" "] }, { obligations: [true] },
    { obligations: ["a\nb"] }, { obligations: ["a".repeat(121)] }, { obligations: Array(9).fill("label") },
    { assumptions: Array(1) }, { obligations: Object.assign([], { extra: true }) }, { [Symbol()]: true },
    { problemId: "unexpected" }, { exclusions: [] },
  ]) {
    assert.throws(() => problem({ problem: { ...base, ...change } }));
    assert.throws(() => problem({ problem: base, compare: { ...base, ...change } }));
  }
  for (const args of [null, {}, { problem: null }, { problem: Object.create(base) },
    { problem: base, compare: undefined }, { problem: base, problemId: undefined },
    { problem: base, problemId: "bad" }, { problem: base, extra: true }]) {
    assert.throws(() => problem(args));
  }
});

test("no user accessors or coercions run during validation", () => {
  let calls = 0;
  const get = () => { calls++; return "x=1"; };
  const accessor = { enumerable: true, get };
  for (const args of [
    Object.defineProperty({}, "problem", accessor),
    { problem: Object.defineProperty({ ...base }, "claim", accessor) },
    { problem: { ...base, assumptions: Object.defineProperty([], 0, accessor) } },
    { problem: { ...base, claim: { toString: get } } },
    { problem: new Proxy(base, { ownKeys: get }) },
    { problem: { ...base, obligations: new Proxy([], { get }) } },
  ]) assert.throws(() => problem(args));
  assert.equal(calls, 0);
});

test("exact duplicate compilations are reused only within the bounded request", () => {
  const cached = createCompiler();
  const spec = { ...base, assumptions: [base.claim, base.claim] };
  const prepared = prepareProblem(spec, undefined, cached);
  assert.equal(prepared.claim, prepared.assumptions[0]);
  assert.equal(prepared.claim, prepared.assumptions[1]);
  assert.equal(prepareProblem(spec, prepared.problemId, cached).claim, prepared.claim);
  assert.notEqual(compile(base.claim), prepared.claim);
  assert.notEqual(createCompiler()(base.claim), prepared.claim);
  assert.throws(() => cached("x ="), /Expected/);
  for (let i = 0; i < 63; i++) cached(`x=${i}`);
  assert.throws(() => cached("x=63"), /64 distinct/);
  assert.equal(cached(base.claim), prepared.claim);
  assert.equal(createCompiler()("x=63").normalized, "x = 63");
});
