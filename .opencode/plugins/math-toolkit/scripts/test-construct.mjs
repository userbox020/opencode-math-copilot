import assert from "node:assert/strict";
import test from "node:test";
import { construct } from "../lib/construct.js";
import { prepareProblem } from "../lib/problem.js";

const root = root => ({ kind: "root", root });
const interval = (lower = "-infinity", upper = "+infinity") => ({ kind: "interval", open: true, lower, upper });
const step = (report, rule) => report.derivation.find(item => item.rule === rule);
const points = report => report.solutionCells.map(cell => report.roots.find(r => r.id === cell.root).point);

function check(input, status = "solved") {
  const report = construct(typeof input === "string" ? { expression: input } : input);
  const json = JSON.stringify(report);
  assert.ok(Buffer.byteLength(json) < 42000);
  assert.deepEqual(JSON.parse(json), report);
  assert.equal(report.status, status, report.reason ?? json);
  assert.equal(report.rechecked, status !== "unsupported");
  if (report.rechecked) {
    assert.ok(report.derivation.every(s => s.checked === true));
    const replay = step(report, "original_recheck");
    assert.equal(replay.checkedCells, 2 * report.roots.length + 1);
    assert.equal(replay.included, report.solutionCells.length);
    assert.equal(replay.included + replay.omitted, replay.checkedCells);
  } else {
    assert.deepEqual(report.solutionCells, []);
    assert.ok(report.unresolved.length);
  }
  return report;
}

test("construct returns algebraic isolators, repeated roots and checked factors", () => {
  const irrational = check("x^2=2");
  assert.deepEqual(irrational.rootPolynomial, ["1", "0", "-2"]);
  assert.deepEqual(irrational.solutionCells, [root("r1"), root("r2")]);
  assert.ok(irrational.roots.every(r => r.lower && r.upper && !r.point));
  assert.equal(step(irrational, "quadratic").discriminant, "8");
  const repeated = check("9x^2-6x+1=0");
  assert.deepEqual(points(repeated), [["1", "3"]]);
  assert.equal(step(repeated, "quadratic").discriminant, "0");
  assert.equal(step(repeated, "factor_split").factors[0].multiplicity, 2);
  const product = check("(x-37)(x+2)^3(2x-1)=0");
  assert.deepEqual(points(product), [["-2", "1"], ["1", "2"], ["37", "1"]]);
  assert.deepEqual(step(product, "factor_split").factors.map(f => f.multiplicity), [3, 1, 1]);
  assert.deepEqual(points(check({ expression: "5t-3=-4", variable: "t" })), [["-1", "5"]]);
});

test("construct checks sign changes and every rational boundary on the original domain", () => {
  const report = check("(x^2-2)/x≥0");
  assert.deepEqual(report.rootPolynomial, ["1", "0", "-2", "0"]);
  assert.equal(report.roots[1].claim, null);
  assert.equal(step(report, "clear_denominator_square").result, "x^3 - 2*x >= 0");
  assert.deepEqual(report.solutionCells, [
    root("r1"), interval("r1", "r2"), root("r3"), interval("r3"),
  ]);
  assert.deepEqual(check("(2-x)/(x+3)<0").solutionCells, [interval(undefined, "r1"), interval("r2")]);
  assert.deepEqual(check("1/(-x^2)<0").solutionCells, [interval(undefined, "r1"), interval("r1")]);
  assert.deepEqual(check("1/(x-1)<=1/(x+1)").solutionCells, [interval("r1", "r2")]);
  assert.deepEqual(check("x^2!=0").solutionCells, [interval(undefined, "r1"), interval("r1")]);
  assert.deepEqual(check("(x-2)^2<=0").solutionCells, [root("r1")]);
});

test("construct does not restore hidden holes after cancellation, inversion or zero powers", () => {
  const cancelled = check("(x^2-1)/(x-1)=0");
  assert.deepEqual(points(cancelled), [["-1", "1"]]);
  assert.equal(cancelled.roots[1].claim, null);
  const hidden = check({ expression: "1/(1/x)=x", assumptions: ["1/(x-2)>0"] });
  assert.deepEqual(hidden.exclusions, ["x != 0", "(1 / x) != 0", "(x - 2) != 0"]);
  assert.deepEqual(hidden.solutionCells, [interval("r2")]);
  assert.equal(hidden.roots[0].claim, null);
  assert.deepEqual(hidden.roots[1].assumptions, [null]);
  assert.deepEqual(check("(1/(x^2-2))^0=1").solutionCells, [
    interval(undefined, "r1"), interval("r1", "r2"), interval("r2"),
  ]);
  assert.deepEqual(check("x^-1=0").solutionCells, []);
});

test("abs sign-split keeps negative and zero RHS cases distinct for all comparisons", () => {
  for (const op of ["=", "<", "<="]) assert.deepEqual(check(`abs(x)${op}-2`).solutionCells, []);
  for (const op of ["!=", ">", ">="]) {
    const result = check(`abs(x)${op}-2`);
    assert.equal(result.solutionCells.length, result.cellCount);
    assert.equal(step(result, "abs_sign_split").negativeRight, true);
  }
  assert.deepEqual(points(check("abs(2x-1) = 3")), [["-1", "1"], ["2", "1"]]);
  assert.deepEqual(check("abs(x)≤0").solutionCells, [root("r1")]);
  assert.deepEqual(check("abs(x)<0").solutionCells, []);
  assert.deepEqual(check("abs(x)≠0").solutionCells, [interval(undefined, "r1"), interval("r1")]);
  assert.deepEqual(check("abs(x)<2").solutionCells, [interval("r1", "r2")]);
});

test("abs compares both signed branches even when the right side changes sign or has poles", () => {
  assert.deepEqual(check("abs(x)=x").solutionCells, [root("r1"), interval("r1")]);
  assert.deepEqual(check("abs(x)>x").solutionCells, [interval(undefined, "r1")]);
  assert.deepEqual(check("abs(x)<=-x").solutionCells, [interval(undefined, "r1"), root("r1")]);
  assert.deepEqual(points(check("abs(x-2)=x")), [["1", "1"]]);
  assert.deepEqual(points(check("abs(x)=1/x")), [["1", "1"]]);
  assert.deepEqual(check("abs(1/x)<1/x").solutionCells, []);
  const guarded = check("abs(1/(1/x))>=-1");
  assert.equal(guarded.roots.find(r => r.point[0] === "0").claim, null);
  assert.equal(guarded.solutionCells.length, guarded.cellCount - 1);
  assert.deepEqual(check({ expression: "x=x", assumptions: ["abs(x-1)<1"] }).solutionCells, [interval("r1", "r2")]);
});

test("replay aligns interleaved absolute and ordinary assumptions even on omitted holes", () => {
  const result = check({
    expression: "abs(x-151)<=2",
    assumptions: ["x>=149", "abs(1/(x-151))>=1", "(x-150)^0=1", "abs(x-151)>=0"],
  });
  assert.deepEqual(result.roots.map(r => r.point[0]), ["149", "150", "151", "152", "153"]);
  assert.deepEqual(result.roots[1].assumptions, [true, true, null, true]);
  assert.deepEqual(result.roots[2].assumptions, [true, null, true, true]);
  assert.deepEqual(result.solutionCells, [interval("r2", "r3"), interval("r3", "r4"), root("r4")]);
  assert.deepEqual(step(result, "difference_of_squares").factors, ["x - 153", "x - 149"]);
});

test("construct preserves problem ID, original assumptions and open obligations", () => {
  const problem = { variables: ["t"], domain: "real", quantifier: "solve", claim: "t^2=2", assumptions: ["t>0"] };
  const { problemId } = prepareProblem(problem);
  const result = check({ problem, problemId });
  assert.equal(result.problemId, problemId);
  assert.deepEqual(result.solutionCells, [root("r3")]);
  assert.deepEqual(result.assumptions, ["t>0"]);
  assert.throws(() => construct({ problem: { ...problem, assumptions: ["t<0"] }, problemId }), /problemId/);
  assert.throws(() => construct({ problem, problemId: null }), /problemId/);
  const open = check({ problem: { ...problem, obligations: ["Check original model"] } }, "incomplete");
  assert.deepEqual(open.unresolved, ["Check original model"]);
  assert.deepEqual(open.solutionCells, result.solutionCells);
  for (const different of [{ domain: "integer" }, { quantifier: "exists" }, { variables: ["t", "x"] }]) {
    check({ problem: { ...problem, ...different } }, "unsupported");
  }
});

test("constant identities, contradictions and empty eligible domains remain distinct", () => {
  for (const expression of ["x-x=0", "0=0", "3<4", "abs(-2)=2"]) {
    assert.deepEqual(check(expression).solutionCells, [interval()]);
  }
  for (const expression of ["x-x=1", "x^2+4=0", "0>1"]) {
    const none = check(expression);
    assert.equal(none.emptyDomain, false);
    assert.deepEqual(none.solutionCells, []);
  }
  for (const assumptions of [["x>0", "x<0"], ["x=0"]]) {
    const empty = check({ expression: "x/x=1", assumptions }, "incomplete");
    assert.equal(empty.emptyDomain, true);
    assert.deepEqual(empty.solutionCells, []);
    assert.ok(empty.unresolved.length);
  }
});

test("unsupported grammar and exact work limits never produce sampled answers", () => {
  for (const text of ["abs(abs(x))=1", "abs(x)+(1)=2", "abs(x)=abs(x)", "sqrt(x)=1", "x+y=1",
    "1/0=x", "x^25=1", "x^33=0", "x=1/2x", "x=1.2", "x=1=2", "x=globalThis()"]) {
    check(text, "unsupported");
  }
});

test("construct rejects unknown, mixed, accessor, oversized or sparse data fields", () => {
  const expression = "x=0";
  const invalid = [
    { expression, rechecked: true }, { expression, problemId: "x" }, { expression, operation: "construct" },
    { expression, variable: "xx" }, { problem: {}, expression }, { expression, assumptions: new Array(1) },
    { expression, assumptions: Array(9).fill(expression) }, { expression, assumptions: [" ".repeat(510) + expression] },
    { expression: expression.padEnd(513) }, { expression, assumptions: [null] }, { expression, assumptions: undefined },
    { expression: "x^2" }, { get expression() { assert.fail("getter invoked"); } },
  ];
  for (const data of invalid) assert.throws(() => construct(data), error => error.code !== "ERR_ASSERTION");
  check({ expression: expression.padEnd(512), assumptions: Array(8).fill(expression) });
});
