import assert from "node:assert/strict";
import test from "node:test";
import { childSteps, prepareDependent, replayDependent } from "../lib/dependent-plan.js";
import { dependentSolve, eligibleDependent } from "../lib/dependent-solve.js";

const problem = (claim, extra) => ({ variables: ["x"], domain: "real", quantifier: "solve", claim, ...extra });
const points = report => report.solutionCells.map(c => report.roots.find(r => r.id === c.root).point);
const interval = (lower = "-infinity", upper = "+infinity") => ({ kind: "interval", open: true, lower, upper });
const root = { kind: "root", root: "r1" };

function check(claim, extra, status = "solved") {
  const spec = problem(claim, extra);
  const report = dependentSolve({ problem: spec });
  assert.equal(report.status, status, `${claim}: ${report.reason ?? report.status}`);
  assert.ok(Buffer.byteLength(JSON.stringify(report)) < 36000);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  assert.equal(report.rechecked, status !== "unsupported");
  if (status === "unsupported") {
    assert.deepEqual(report.solutionCells, []);
    assert.ok(report.unresolved.length);
    return report;
  }
  assert.equal(eligibleDependent(spec), true);
  assert.ok(report.derivation.every(s => s.rule && s.checked && s.reason));
  assert.equal(report.cellCount, 2 * report.roots.length + 1);
  assert.equal(report.derivation.at(-1).checkedCells, report.cellCount);
  assert.equal(report.dependencies.at(-1).claim, claim);
  assert.ok(report.dependencies.length > 1 && report.dependencies.length <= 32);
  for (const [i, node] of report.dependencies.entries()) {
    assert.equal(node.id, `dep:${i + 1}`);
    assert.deepEqual(node.dependsOn, i ? [`dep:${i}`] : []);
    assert.equal(node.status, report.eligibleCellCount ? "established" : "open");
    assert.ok(node.reason && node.rule);
  }
  return report;
}

test("nested reductions precede the primitive solve; lifted order includes mirrors and strict boundaries", () => {
  const nested = check("exp(exp(x))=exp(1)");
  assert.deepEqual(points(nested), [["0", "1"]]);
  assert.deepEqual(nested.dependencies.map(d => d.rule), ["elementary_solve", "exp_monotonicity"]);
  const negative = interval(undefined, "r1"), positive = interval("r1");
  const expected = {
    "=": [root], "!=": [negative, positive], "<": [negative], ">": [positive],
    "<=": [negative, root], ">=": [root, positive],
  };
  for (const [op, cells] of Object.entries(expected)) {
    assert.deepEqual(check(`exp(log(exp(x)))${op}1`).solutionCells, cells);
    assert.deepEqual(check(`1${op}exp(log(exp(-x)))`).solutionCells, cells);
    assert.deepEqual(check(`0${op}ln(exp(-x))`).solutionCells, cells);
  }
  assert.deepEqual(check("log(exp(exp(x)))≤1").solutionCells, [negative, root]);
  assert.deepEqual(check("exp(exp(x))=1").solutionCells, []);
  assert.deepEqual(check("exp((1/2)^(x))<exp((1/2)^(0))").solutionCells, [positive]);
  assert.deepEqual(points(check("log(exp(x^2)) = ln(exp(1))")), [["-1", "1"], ["1", "1"]]);
  const deep = check("exp(exp(log(exp(exp(x)))))=exp(exp(1))");
  assert.deepEqual(deep.dependencies.map(d => d.rule), ["elementary_solve", "log_exp_inverse", "exp_monotonicity", "exp_monotonicity"]);
});

test("problem-object dispatch preserves the supplied text and binds repeat calls to the normalized ID", () => {
  const spec = problem("  log ( exp ( exp(x) ) ) ≤ 1  ", { assumptions: [" x ≥ -2 "] });
  assert.equal(eligibleDependent(spec), true);
  const base = { problem: spec };
  const result = dependentSolve(base);
  assert.equal(result.status, "solved");
  assert.equal(result.expression, spec.claim);
  assert.equal(result.dependencies.at(-1).claim, spec.claim);
  assert.deepEqual(result.assumptions, spec.assumptions);
  assert.deepEqual(dependentSolve({ ...base, problemId: result.problemId }), result);
  const variant = problem("log(exp(exp(x)))<=1", { assumptions: ["x>=-2"] });
  const repeated = dependentSolve({ problem: variant, problemId: result.problemId });
  assert.equal(repeated.problemId, result.problemId);
  assert.equal(repeated.expression, variant.claim);
  assert.deepEqual(repeated.solutionCells, result.solutionCells);
});

test("compound child retains sign splits, guard cuts and omissions", () => {
  const result = check("exp(sqrt(x+1)+sqrt(x-2))=exp(3)");
  assert.equal(result.dependencies[0].rule, "compound_solve");
  assert.deepEqual(points(result), [["3", "1"]]);
  assert.deepEqual(result.exclusions, ["(x + 1) >= 0", "(x - 2) >= 0"]);
  assert.deepEqual(check("exp(-3)=exp(sqrt(x+1)+sqrt(x-2))").solutionCells, []);
  assert.deepEqual(points(check("exp(log(x)+log(x))=1")), [["1", "1"]]);
  assert.deepEqual(points(check("log(exp(exp(x)*exp(1)))=exp(3)")), [["2", "1"]]);
});

test("wrapped radical comparisons replay isolation and completed-square cuts with original guards", () => {
  for (const claim of [
    "exp(sqrt(-1/x)+sqrt(1))≤exp(sqrt(-4/x))",
    "ln(exp(-2/x))>=sqrt(-1/x)+sqrt(sqrt(-1/x))",
    "exp(exp(-2/x))>=exp(exp(sqrt(sqrt(-1/x))+sqrt(-1/x)))",
  ]) {
    const assumptions = ["(x+1)*(x+2)*(2*x+1)=0"];
    const result = check(claim, { assumptions });
    assert.equal(result.dependencies[0].rule, "compound_solve");
    assert.deepEqual(points(result), [["-1", "1"], ["-1", "2"]]);
    assert.ok(result.exclusions.includes("x != 0"));
    assert.equal(result.roots.find(r => r.point?.[0] === "0").claim, null);
    assert.throws(() => dependentSolve({ problem: problem(claim), problemId: result.problemId }), /problemId/);
  }
  const irr = check("exp(sqrt(sqrt(x))+sqrt(x))=exp(1)");
  assert.ok(irr.rootPolynomial && irr.solutionCells.length === 1);
  const hole = check("log(exp(sqrt(sqrt((1/x)^0))+sqrt((1/x)^0)))≠-1");
  assert.deepEqual(hole.solutionCells, [interval(undefined, "r1"), interval("r1")]);
  assert.equal(hole.roots[0].claim, null);
  const empty = check("exp(sqrt(x)+sqrt(1))>exp(sqrt(-1))", {}, "incomplete");
  assert.equal(empty.eligibleCellCount, 0);
});

test("child algebra, sign conditions and chart precede the single parent replay", () => {
  const compound = check("exp(sqrt(x+1)+sqrt(x-2))=exp(3)").derivation;
  assert.deepEqual(compound.map(step => step.rule), [
    "exp_monotonicity", "compound_solve", "original_domain", "radical_sign", "cross_term_sign",
    "sqrt_sum", "domain_u", "domain_v", "sign_chart", "original_recheck",
  ]);
  assert.deepEqual(compound.slice(3, 8).map(step => step.result), [
    "(3)>=0", "((3)^2-(x+1)-(x-2))>=0", "((3)^2-(x+1)-(x-2))^2=4*(x+1)*(x-2)", "(x+1)>=0", "(x-2)>=0",
  ]);
  const elementary = check("exp(exp(x))=exp(1)").derivation;
  assert.deepEqual(elementary.map(step => step.rule), [
    "exp_monotonicity", "elementary_solve", "original_domain", "exp_monotonicity", "sign_chart", "original_recheck",
  ]);
  assert.equal(elementary[3].comparison, "exp(x) = 1");
  assert.equal(elementary[3].result, "x = 0");
  const ordinary = check("log(exp(2*x+1))=5").derivation;
  assert.deepEqual(ordinary.map(step => step.rule), [
    "log_exp_inverse", "construct", "collect_terms", "linear", "sign_chart", "original_recheck",
  ]);
  assert.equal(ordinary[2].result, "2*x - 4 = 0");
  assert.equal(ordinary[3].factors[0].root, "r1");
});

test("exponential and inverse wrappers lift three-root order, hidden holes and independent sign cuts", () => {
  for (const claim of [
    "exp(sqrt(-1/x)+sqrt(1)+sqrt(1))≤exp(-3/x)",
    "log(exp(sqrt(-9/x)))≥sqrt(1)+sqrt(1)+sqrt(-1/x)",
    "exp(ln(exp(sqrt(1)+sqrt(-1/x)+sqrt(1))))<=exp(sqrt(-9/x))",
  ]) {
    const spec = problem(claim, { assumptions: ["(x+1)*(x+2)*(2*x+1)=0"] });
    const r = check(claim, spec);
    assert.equal(r.dependencies[0].rule, "compound_solve");
    assert.ok(r.derivation.some(s => s.rule === "sqrt_triple_sum"));
    assert.deepEqual(points(r), [["-1", "1"], ["-1", "2"]]);
    assert.equal(r.roots.find(root => root.point?.[0] === "0").claim, null);
    assert.ok(r.exclusions.includes("x != 0"));
    assert.throws(() => dependentSolve({ problem: problem(claim), problemId: r.problemId }), /problemId/);
    const prepared = prepareDependent(spec);
    for (const alter of [
      report => report.derivation.find(s => s.rule === "sqrt_triple_sum").result = "0=0",
      report => report.derivation.at(-2).truth[0][0] = 42,
      report => report.exclusions.shift(), report => report.solutionCells.pop(),
    ]) {
      const changed = structuredClone(r);
      alter(changed);
      assert.throws(() => replayDependent(prepared, changed));
    }
  }
  const hole = check("log(exp(sqrt(1)+sqrt(1)+sqrt((1/x)^0)))≠-3");
  assert.deepEqual(hole.solutionCells, [interval(undefined, "r1"), interval("r1")]);
  assert.equal(hole.roots[0].claim, null);
  assert.equal(check("exp(sqrt(x)+sqrt(1)+sqrt(1))>exp(sqrt(-1))", {}, "incomplete").emptyDomain, true);
  check("exp(sqrt(x)+sqrt(1)+sqrt(sqrt(x)))=exp(3)", {}, "unsupported");
  assert.deepEqual(points(check("log(exp(sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)))=4")), [["1", "1"]]);
  assert.deepEqual(points(check("log(exp(sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)+sqrt(1)))=5")), [["1", "1"]]);
  check("log(exp(sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)+sqrt(1)+sqrt(1)))=6", {}, "unsupported");
});

test("G157/G158: wrapped differences and five-root orders replay all cells, guards and omitted points", () => {
  const difference = "sqrt(x)-sqrt(4*(1/(x-3))^0)";
  const five = "sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x*(1/(x-3))^0)";
  for (const [claim, method, wrapper] of [
    [`exp(${difference})≤exp(-1)`, "sqrt_difference", "exp_monotonicity"],
    [`log(exp(-1))>=${difference}`, "sqrt_difference", "log_exp_inverse"],
    [`exp(${five})<=exp(sqrt(26-x))`, "sqrt_five_sum", "exp_monotonicity"],
    [`log(exp(sqrt(26-x)))>=${five}`, "sqrt_five_sum", "log_exp_inverse"],
  ]) {
    const spec = problem(claim, { assumptions: ["x>0", "1/(2*x-1)!=0"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    assert.deepEqual(r.dependencies.map(d => d.rule), ["compound_solve", wrapper]);
    assert.deepEqual(dependentSolve({ problem: spec, problemId: r.problemId }), r);
    const simplified = claim.replace("*(1/(x-3))^0", "");
    assert.throws(() => dependentSolve({ problem: { ...spec, claim: simplified }, problemId: r.problemId }), /problemId/);
    const at = value => r.roots.find(row => row.point?.join("/") === value);
    const zero = at("0/1"), half = at("1/2"), one = at("1/1");
    assert.deepEqual([zero.claim, ...zero.assumptions], [true, false, true]);
    assert.deepEqual([half.claim, ...half.assumptions], [true, true, null]);
    assert.equal(at("3/1").claim, null);
    assert.equal(at(method === "sqrt_difference" ? "9/1" : "26/1").claim, false);
    assert.deepEqual(r.solutionCells, [interval(zero.id, half.id), interval(half.id, one.id), { kind: "root", root: one.id }]);
    for (const rule of [method, ...(method === "sqrt_difference" ? ["domain_u", "domain_v"] : ["domain_k", "domain_j"])]) {
      const changed = structuredClone(r);
      changed.derivation.find(s => s.rule === rule).result = "0=0";
      assert.throws(() => replayDependent(prepared, changed));
    }
    for (let i = 0; i < r.cellCount; i++) {
      const changed = structuredClone(r), row = changed.derivation.at(-2).truth[i];
      row[0] = !row[0];
      if (i % 2) changed.roots[(i - 1) / 2].claim = row[0];
      assert.throws(() => replayDependent(prepared, changed), `${claim}, cell ${i}`);
    }
  }
  const inverse = check("log(exp(sqrt(x)-sqrt(1)))>0");
  assert.deepEqual(inverse.solutionCells, [interval(inverse.roots.find(r => r.point?.join("/") === "1/1").id)]);
  const sum = Array(5).fill("sqrt(x)").join("+");
  const held = check(`exp(${sum})=exp((25*x-40)*(x-1)/((3*x-6)*(x-1)))`);
  assert.deepEqual(points(held), [["4", "1"]]);
  for (const n of [1, 2]) assert.equal(held.roots.find(row => row.point?.join("/") === `${n}/1`).claim, null);
  for (const claim of [`exp(${sum})=exp(7+2/(x-2))`, `log(exp(${sum}))=x+4`]) check(claim, {}, "unsupported");
});

test("G161: wrapped signed chains retain the original child order, guards and all omitted cells", () => {
  const mixed = "sqrt(x)-sqrt(5-x)-sqrt(10-x)";
  const negative = "-(sqrt(x)+sqrt(1)+sqrt(1))";
  for (const [claim, method, cut] of [
    [`exp(${mixed})≤exp(-4*(1/(x-2))^0)`, "sqrt_signed_sum", "target_zero"],
    [`ln(exp(-4*(1/(x-2))^0))>=${mixed}`, "sqrt_signed_sum", "target_zero"],
    [`exp(-3*(1/(x-2))^0)<=exp(${negative})`, "sqrt_triple_sum", "radical_sign"],
  ]) {
    const spec = problem(claim, { assumptions: ["x>0", "1/(2*x-1)!=0"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    assert.equal(r.dependencies[0].rule, "compound_solve");
    assert.equal(r.derivation.some(s => s.rule === method), true);
    const point = value => r.roots.find(row => row.point?.join("/") === value);
    const zero = point("0/1"), half = point("1/2"), one = point("1/1");
    assert.deepEqual([zero.claim, ...zero.assumptions], [true, false, true]);
    assert.deepEqual([half.claim, ...half.assumptions], [true, true, null]);
    assert.equal(point("2/1").claim, null);
    assert.deepEqual(r.solutionCells, [interval(zero.id, half.id), interval(half.id, one.id), { kind: "root", root: one.id }]);
    for (const rule of [method, cut, "domain_w"]) {
      const changed = structuredClone(r);
      changed.derivation.find(s => s.rule === rule).result = "0=0";
      assert.throws(() => replayDependent(prepared, changed));
    }
    const changed = structuredClone(r);
    changed.roots[r.roots.indexOf(zero)].claim = false;
    changed.derivation.at(-2).truth[2 * r.roots.indexOf(zero) + 1][0] = false;
    assert.throws(() => replayDependent(prepared, changed));
    const simplified = { ...spec, claim: claim.replace("*(1/(x-2))^0", "") };
    assert.throws(() => dependentSolve({ problem: simplified, problemId: r.problemId }), /problemId/);
  }
  const split = check(`exp(${mixed})=exp(-3+1/(x-2))`, { assumptions: ["x<2"] });
  assert.deepEqual(points(split), [["1", "1"]]);
  assert.equal(split.roots.find(t => t.point?.join("/") === "2/1").claim, null);
  assert.ok(split.roots.some(t => !t.point && t.claim && !t.assumptions[0]));
  const rising = check(`exp(${mixed})=exp(-3-1/(x-2))`, { assumptions: ["x<2"] });
  assert.equal(rising.roots.find(t => t.point?.join("/") === "2/1").claim, null);
  assert.ok(rising.roots.every(t => !t.claim));
  assert.deepEqual(rising.solutionCells, []);
});

test("G165: dependent plans rebuild the norm cut and reject a forged conjugate even when excluded", () => {
  const chain = "sqrt(x)+sqrt(x+1)-sqrt(4-x)";
  for (const claim of [`exp(${chain})=exp(0)`, `0=log(exp(${chain}))`]) {
    const spec = problem(claim, { assumptions: ["x<1"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    const roots = r.roots.filter(t => !t.point);
    assert.deepEqual(roots.map(t => [t.claim, ...t.assumptions]), [[true, true], [false, false]]);
    assert.deepEqual(r.solutionCells, [{ kind: "root", root: roots[0].id }]);
    const changed = structuredClone(r);
    changed.derivation.find(t => t.rule === "sqrt_signed_sum").result = "x=0";
    assert.throws(() => replayDependent(prepared, changed));
    const i = r.roots.indexOf(roots[1]), forged = structuredClone(r);
    forged.roots[i].claim = true;
    forged.derivation.at(-2).truth[2 * i + 1][0] = true;
    assert.throws(() => replayDependent(prepared, forged));
  }
});

test("G169/G170: wrapped residual replay checks omitted contacts and both neighboring intervals", () => {
  const shifted = "sqrt(x)+sqrt(4)-sqrt(1)";
  const three = check(`exp(${shifted})=exp((7*x+17)*(x-4)/((x+11)*(x-4)))`);
  assert.deepEqual(points(three), [["1", "1"], ["9", "1"]]);
  assert.equal(three.roots.find(t => t.point?.join("/") === "4/1").claim, null);
  for (const [claim, right] of [
    [`exp(${shifted})<=exp((4*x+4)/(x+3))`, false],
    ["log(exp((3*x+5)/(x+3)))>=sqrt(x)+sqrt(5-x)-sqrt(1)", true],
  ]) {
    const spec = problem(claim, { assumptions: ["x<1"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    const i = r.roots.findIndex(t => t.point?.join("/") === "1/1");
    assert.ok(i >= 0);
    assert.deepEqual(r.derivation.at(-2).truth.slice(2 * i, 2 * i + 3), [[true, true], [true, false], [right, false]]);
    for (const cell of [2 * i, 2 * i + 1, 2 * i + 2]) {
      const forged = structuredClone(r), row = forged.derivation.at(-2).truth[cell];
      row[0] = !row[0];
      if (cell % 2) forged.roots[i].claim = row[0];
      assert.throws(() => replayDependent(prepared, forged));
    }
  }
});

test("G174: wrapped quadratic comparisons replay excluded touches, holes and neighboring cells", () => {
  const sum = "sqrt((-x^2)/(-4))+sqrt(4)-sqrt(1)", target = "(-x^2-5)/(-4)*(1/(x-1))^0";
  for (const claim of [`exp(${sum})>=exp(${target})`, `log(exp(${target}))<=${sum}`]) {
    const spec = problem(claim, { assumptions: ["x>0"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    assert.equal(r.dependencies[0].rule, "compound_solve");
    assert.deepEqual(r.solutionCells, []);
    assert.deepEqual(r.derivation.at(-2).truth,
      [[false, false], [true, false], [false, false], [false, false], [false, true], [null, true], [false, true]]);
    for (const cell of [1, 2, 5, 6]) {
      const forged = structuredClone(r), row = forged.derivation.at(-2).truth[cell];
      row[0] = !row[0];
      if (cell % 2) forged.roots[(cell - 1) / 2].claim = row[0];
      assert.throws(() => replayDependent(prepared, forged));
    }
    const forged = structuredClone(r);
    forged.derivation.find(t => t.rule === "sqrt_signed_sum").result = "x^2=1";
    assert.throws(() => replayDependent(prepared, forged));
  }
  const isolated = check("exp(sqrt(x^2-2)+sqrt(2-x^2)-sqrt(1))=exp(-1)");
  assert.deepEqual(isolated.derivation.at(-2).truth, [[null], [true], [null], [true], [null]]);
  check(`exp(${sum})=exp((x^2+1)/(x+1))`, {}, "unsupported");
});

test("G178/G179: wrapped zero-norm order replays both conjugates, guards and undefined neighbors", () => {
  const a = "sqrt(x^2-2*x-2)", b = "sqrt(2+2*x-x^2)";
  const claim = `exp(${a}-${a}+${b}-${b}+sqrt((x-1)^2))=exp((x-1)*(1/(x-4))^0)`;
  const spec = problem(claim, { assumptions: ["x<0"] });
  const r = check(claim, spec), prepared = prepareDependent(spec);
  // At 1 ± sqrt(3), |x-1| = x-1 only at the excluded larger conjugate.
  assert.deepEqual(r.roots.filter(t => !t.point).map(t => [t.claim, ...t.assumptions]), [[false, true], [true, false]]);
  assert.deepEqual(r.solutionCells, []);
  assert.equal(r.roots.find(t => t.point?.join("/") === "4/1").claim, null);
  const guard = "(x - 4) != 0", omitted = structuredClone(r);
  assert.ok(r.exclusions.includes(guard));
  omitted.exclusions.splice(r.exclusions.indexOf(guard), 1);
  assert.throws(() => replayDependent(prepared, omitted));
  for (let i = 0; i < r.cellCount; i++) {
    const forged = structuredClone(r), row = forged.derivation.at(-2).truth[i];
    if (i % 2 === 0) assert.equal(row[0], null);
    row[0] = !row[0];
    if (i % 2) forged.roots[(i - 1) / 2].claim = row[0];
    assert.throws(() => replayDependent(prepared, forged), `cell ${i}`);
  }
});

test("G182/G186: wrapped affine charts replay an omitted interval, endpoint, interior crossing and guard", () => {
  const sum = "sqrt((x+2)^2)+sqrt((x-3)^2)-sqrt((2*x+2)^2)", target = "3*(1/(x+4))^0";
  for (const claim of [`exp(${sum})=exp(${target})`, `log(exp(${target}))=${sum}`]) {
    const spec = problem(claim, { assumptions: ["x>-1"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    assert.deepEqual(points(r), [["0", "1"]]);
    const step = r.derivation.findIndex(s => s.rule === "sqrt_signed_sum");
    assert.match(r.derivation[step].reason, /^Affine signed chart: S = W=N\/D\./);
    assert.ok(!("result" in r.derivation[step]));
    const end = r.roots.findIndex(t => t.point?.join("/") === "-2/1");
    const hit = r.roots.findIndex(t => t.point?.join("/") === "0/1");
    assert.ok(end >= 0 && hit > end);
    assert.deepEqual(r.derivation.at(-2).truth.slice(2 * end, 2 * end + 3),
      [[true, false], [true, false], [false, false]]);
    assert.deepEqual(r.derivation.at(-2).truth.slice(2 * hit, 2 * hit + 3),
      [[false, true], [true, true], [false, true]]);
    for (const cell of [2 * end, 2 * end + 1, 2 * end + 2, 2 * hit, 2 * hit + 1, 2 * hit + 2]) {
      const forged = structuredClone(r), row = forged.derivation.at(-2).truth[cell];
      row[0] = !row[0];
      if (cell % 2) forged.roots[(cell - 1) / 2].claim = row[0];
      assert.throws(() => replayDependent(prepared, forged));
    }
    const metadata = structuredClone(r);
    metadata.roots[end].claim = false;
    assert.throws(() => replayDependent(prepared, metadata));
    const changed = structuredClone(r);
    changed.derivation[step].reason += " Ignore omitted intervals.";
    assert.throws(() => replayDependent(prepared, changed));
    const invented = structuredClone(r);
    invented.derivation[step].result = "x=0";
    assert.throws(() => replayDependent(prepared, invented));
    assert.equal(r.roots.find(t => t.point?.join("/") === "-4/1").claim, null);
    const guard = r.exclusions.indexOf("(x + 4) != 0"), omitted = structuredClone(r);
    assert.ok(guard >= 0);
    omitted.exclusions.splice(guard, 1);
    assert.throws(() => replayDependent(prepared, omitted));
  }
});

test("G186: wrapped replay binds the signed chart to the original guard count", () => {
  const claim = "exp(sqrt(x^2)+sqrt(4*x^2)-sqrt(9*x^2))=1";
  function spec(count) {
    const factors = Array.from({ length: count }, (_, i) => `(${i + 2}*x)^0`);
    const assumptions = Array.from({ length: 8 }, (_, i) => factors.slice(8 * i, 8 * i + 8).join("*") + "=1");
    return problem(claim, { assumptions });
  }
  const step = r => r.derivation.find(s => s.rule === "sqrt_signed_sum");
  const affine = step(check(claim, spec(58)));
  assert.match(affine.reason, /^Affine signed chart:/);
  const guarded = spec(59), r = check(claim, guarded);
  assert.match(step(r).reason, /^Complete signed chart:/);
  assert.deepEqual(r.roots[0].point, ["0", "1"]);
  assert.deepEqual([r.roots[0].claim, ...r.roots[0].assumptions], [true, ...Array(8).fill(null)]);
  assert.deepEqual(r.solutionCells, [interval(undefined, "r1"), interval("r1")]);
  const forged = structuredClone(r);
  step(forged).reason = affine.reason;
  assert.throws(() => replayDependent(prepareDependent(guarded), forged));
  assert.match(check(claim, spec(60), "unsupported").reason, /at most 64 polynomials/);
});

test("wrapped four-root sums retain signed scales, held holes, assumption poles and every checked cut", () => {
  for (const claim of [
    "exp(sqrt(1/x^2)+sqrt(-1/(-x^2))+sqrt(1/x^2)+sqrt((1/(x-2))^0/x^2))≤exp((-x-5)/x)",
    "ln(exp(sqrt(-16/x)))≥sqrt((1/(x-2))^0)+sqrt(1)+sqrt(1)+sqrt(-1/x)",
  ]) {
    const spec = problem(claim, { assumptions: ["(x+1)*(x+2)*(2*x+1)=0", "1/(x-1)<0"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    assert.equal(r.dependencies[0].rule, "compound_solve");
    assert.deepEqual(points(r), [["-1", "1"], ["-1", "2"]]);
    assert.ok(r.exclusions.includes("(x - 2) != 0"));
    const at = n => r.roots.find(root => root.point?.join("/") === `${n}/1`);
    assert.equal(at(-2).claim, false);
    assert.equal(at(0).claim, null);
    assert.equal(at(1).assumptions[1], null);
    assert.equal(at(2).claim, null);
    assert.deepEqual(dependentSolve({ problem: spec, problemId: r.problemId }), r);
    assert.throws(() => dependentSolve({ problem: problem(claim), problemId: r.problemId }), /problemId/);
    for (const alter of [
      report => report.exclusions.splice(report.exclusions.indexOf("(x - 2) != 0"), 1),
      report => report.derivation.find(s => s.rule === "domain_i").result = "1>=0",
      report => report.derivation.findLast(s => s.rule === "cross_term_sign").checked = false,
      report => report.derivation.at(-2).truth[0][1] = null,
      report => report.solutionCells.pop(),
    ]) {
      const changed = structuredClone(r);
      alter(changed);
      assert.throws(() => replayDependent(prepared, changed));
    }
  }
  const hole = check("log(exp(sqrt(1)+sqrt(1)+sqrt(1)+sqrt((1/x)^0)))≠-4");
  assert.deepEqual(hole.solutionCells, [interval(undefined, "r1"), interval("r1")]);
  assert.equal(hole.roots[0].claim, null);
  assert.equal(check("exp(sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1))>exp(sqrt(-1))", {}, "incomplete").emptyDomain, true);
});

test("wrapped falling four-root targets recheck the anchor, omitted cells and original holes", () => {
  const sum = "sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)";
  const target = "(11-x)*(2*x-1)^0";
  const claim = `exp(${sum})<=exp(${target})`;
  const spec = problem(claim, { assumptions: ["1/(3*x-1)!=0"] });
  const r = check(claim, spec), prepared = prepareDependent(spec);
  assert.deepEqual(r.dependencies.map(d => d.rule), ["compound_solve", "exp_monotonicity"]);
  const at = value => r.roots.find(root => root.point?.join("/") === value);
  const zero = at("0/1"), pole = at("1/3"), hole = at("1/2"), one = at("1/1");
  assert.deepEqual([pole.claim, ...pole.assumptions], [true, null]);
  assert.deepEqual([hole.claim, ...hole.assumptions], [null, true]);
  assert.deepEqual(r.solutionCells, [
    { kind: "root", root: zero.id }, interval(zero.id, pole.id), interval(pole.id, hole.id),
    interval(hole.id, one.id), { kind: "root", root: one.id },
  ]);
  assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
  assert.equal(r.derivation.filter(s => s.rule === "sqrt_four_sum").length, 1);
  const holeIndex = r.roots.indexOf(hole), poleIndex = r.roots.indexOf(pole);
  for (const alter of [
    report => report.derivation.find(s => s.rule === "sqrt_four_sum").result = "x<=2",
    report => report.derivation.find(s => s.rule === "sqrt_four_sum").reason = "Unverified anchor.",
    report => report.derivation.find(s => s.rule === "sqrt_four_sum").checked = false,
    report => report.derivation.at(-2).truth[2 * holeIndex + 2][0] = false,
    report => report.roots[holeIndex].claim = report.derivation.at(-2).truth[2 * holeIndex + 1][0] = true,
    report => report.roots[poleIndex].assumptions[0] = report.derivation.at(-2).truth[2 * poleIndex + 1][1] = true,
    report => report.solutionCells.at(-2).lower = pole.id,
    report => report.solutionCells.pop(),
  ]) {
    const changed = structuredClone(r);
    alter(changed);
    assert.throws(() => replayDependent(prepared, changed));
  }
  for (const change of [{ claim: `exp(${sum})<=exp(11-x)` }, { assumptions: [] }, { claim: `ln(exp(${target}))>=${sum}` }]) {
    assert.throws(() => dependentSolve({ problem: { ...spec, ...change }, problemId: r.problemId }), /problemId/);
  }
  const inverse = check(`ln(exp((11-x)*(1/(x-1))^0))>=${sum}`);
  assert.equal(inverse.roots.find(root => root.point?.join("/") === "1/1").claim, null);
  assert.deepEqual(inverse.solutionCells.map(c => c.kind), ["root", "interval"]);
});

test("inverse and exponential wrappers preserve cancelled four-root holes even at the crossing", () => {
  const sum = "sqrt(t)+sqrt(t+3)+sqrt(t+8)+sqrt(t+15)";
  for (const [claim, simplified, cut] of [
    [`ln(exp((13+7*t)*(2-t)/((t+1)*(2-t))))>=${sum}`, `ln(exp((13+7*t)/(t+1)))>=${sum}`, "2/1"],
    [`exp(${sum})<=exp(sqrt((101-t)*(t-1)/(t-1)))`, `exp(${sum})<=exp(sqrt(101-t))`, "1/1"],
  ]) {
    const spec = problem(claim, { variables: ["t"], assumptions: ["1/(2*t-1)!=0"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    assert.equal(r.dependencies[0].rule, "compound_solve");
    assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
    const at = p => r.roots.find(root => root.point?.join("/") === p);
    const zero = at("0/1"), pole = at("1/2"), one = at("1/1"), hole = at(cut);
    assert.deepEqual([pole.claim, ...pole.assumptions], [true, null]);
    assert.deepEqual([hole.claim, ...hole.assumptions], [null, true]);
    assert.deepEqual(r.solutionCells, [
      { kind: "root", root: zero.id }, interval(zero.id, pole.id), interval(pole.id, one.id),
      ...(hole === one ? [] : [{ kind: "root", root: one.id }]),
    ]);
    assert.throws(() => dependentSolve({ problem: { ...spec, claim: simplified }, problemId: r.problemId }), /problemId/);
    const i = r.roots.indexOf(hole);
    for (const alter of [
      report => report.derivation.find(s => s.rule === "sqrt_four_sum").result = "t<1",
      report => report.roots[i].claim = report.derivation.at(-2).truth[2 * i + 1][0] = hole === one,
      report => report.exclusions.shift(),
    ]) {
      const changed = structuredClone(r);
      alter(changed);
      assert.throws(() => replayDependent(prepared, changed));
    }
  }
});

test("G153: wrapped pole-separated orders replay excluded cells, cancelled anchors and assumption poles", () => {
  const three = "sqrt(1)+sqrt(1+3*x)+sqrt(1+8*x)";
  for (const [claim, method, wrapper] of [
    [`log(exp((3-9*x)*(x-1)/((1-2*x)*(x-1))))>=${three}`, "sqrt_triple_sum", "log_exp_inverse"],
    [`exp(${three}+sqrt(1+15*x))≤exp(sqrt((16-116*x)*(x-1)/((1-2*x)*(x-1))))`, "sqrt_four_sum", "exp_monotonicity"],
  ]) {
    const spec = problem(claim, { assumptions: ["x>=0", "1/(4*x-3)!=0"] });
    const r = check(claim, spec), prepared = prepareDependent(spec);
    assert.deepEqual(r.dependencies.map(d => d.rule), ["compound_solve", wrapper]);
    assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
    const at = p => r.roots.find(row => row.point?.join("/") === p);
    const zero = at("0/1"), pole = at("1/2"), excluded = at("3/4"), hole = at("1/1");
    const chart = r.derivation.at(-2).truth, index = row => 2 * r.roots.indexOf(row) + 1;
    assert.deepEqual(chart[index(zero) - 1], [true, false, true]);
    assert.deepEqual(chart[index(pole) - 1], [wrapper === "exp_monotonicity" ? null : false, true, true]);
    assert.deepEqual(chart[index(pole)], [null, true, true]);
    assert.deepEqual(chart[index(excluded)], [true, true, null]);
    assert.deepEqual(chart[index(hole)], [null, true, true]);
    assert.deepEqual(r.solutionCells, [
      { kind: "root", root: zero.id }, interval(pole.id, excluded.id), interval(excluded.id, hole.id),
    ]);
    for (const alter of [
      report => report.derivation.find(s => s.rule === method).result = "x<=1",
      report => report.derivation.at(-2).truth[index(zero) - 1][0] = false,
      report => report.derivation.at(-2).truth[index(pole)][0] = true,
      report => report.roots[r.roots.indexOf(hole)].claim = report.derivation.at(-2).truth[index(hole)][0] = true,
      report => report.solutionCells[1].lower = zero.id,
    ]) {
      const changed = structuredClone(r);
      alter(changed);
      assert.throws(() => replayDependent(prepared, changed));
    }
    const simplified = claim.replace("*(x-1)/((1-2*x)*(x-1))", "/(1-2*x)");
    assert.throws(() => dependentSolve({ problem: { ...spec, claim: simplified }, problemId: r.problemId }), /problemId/);
  }
});

test("wrapped irrational four-root endpoints still replay each sign branch and the residual", () => {
  const sum = "sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)";
  for (const claim of [`exp(${sum})=exp(10-x)`, `ln(exp(sqrt(100-x)))=${sum}`]) {
    const r = check(claim), prepared = prepareDependent(problem(claim));
    assert.equal(r.solutionCells.length, 1);
    assert.ok(r.roots.find(root => root.id === r.solutionCells[0].root).lower);
    const signs = r.derivation.flatMap((s, i) => s.rule === "cross_term_sign" ? [i] : []);
    assert.equal(signs.length, 3);
    for (const i of [...signs, r.derivation.findIndex(s => s.rule === "sqrt_four_sum")]) {
      const changed = structuredClone(r);
      changed.derivation[i].result = "1>=0";
      assert.throws(() => replayDependent(prepared, changed));
    }
  }
});

test("wrapped rational triple targets replay even excluded cells and assumption poles", () => {
  const claim = "exp(sqrt(x^9)+sqrt((1/(x-2))^0)+sqrt(1))>exp(-2/(x+1))";
  const spec = problem(claim, { assumptions: ["1/(x-1)>0"] });
  const r = check(claim, spec), prepared = prepareDependent(spec);
  assert.deepEqual(r.roots.map(root => [root.point, root.claim, ...root.assumptions]), [
    [["-1", "1"], null, false], [["0", "1"], true, false],
    [["1", "1"], true, null], [["2", "1"], null, true],
  ]);
  assert.deepEqual(r.solutionCells, [interval("r3", "r4"), interval("r4")]);
  assert.deepEqual(dependentSolve({ problem: spec, problemId: r.problemId }), r);
  assert.throws(() => dependentSolve({ problem: { ...spec, claim: claim.replace("-2/", "2/") }, problemId: r.problemId }), /problemId/);
  for (const alter of [
    report => report.derivation.at(-2).truth[3][0] = false,
    report => report.derivation.at(-2).truth[5][1] = false,
    report => report.roots[3].claim = true,
    report => report.solutionCells[0].lower = "r2",
    report => report.exclusions.pop(),
  ]) {
    const changed = structuredClone(r);
    alter(changed);
    assert.throws(() => replayDependent(prepared, changed));
  }
  const mirror = "log(exp(6/(x+1)))=sqrt(1/(x+1)^2)+sqrt(4/(1+x)^2)+sqrt(9/(x+1)^2)";
  const restricted = check(mirror, { assumptions: ["x<-1"] });
  assert.deepEqual(restricted.solutionCells, []);
  assert.deepEqual(restricted.derivation.at(-2).truth, [[false, true], [null, false], [true, false]]);
  check("exp(sqrt(x^9)+sqrt(1)+sqrt(1))<=exp((x-1)/(x+1))", { assumptions: ["x=0"] }, "unsupported");
});

test("wrapped signed powers retain both equality endpoints and the pole at the degree limit", () => {
  for (const claim of [
    "exp(-4/(-u^16))=exp(sqrt(4/u^32)+sqrt(1/u^32)+sqrt(-1/(-u^30)))",
    "log(exp(sqrt(-16/(-u^32))))=sqrt(-1/(-u^30))+sqrt(1/u^32)+sqrt(4/u^32)",
  ]) {
    const spec = problem(claim, { variables: ["u"] });
    const r = check(claim, spec);
    assert.deepEqual(points(r), [["-1", "1"], ["1", "1"]]);
    assert.equal(r.roots.find(root => root.point?.[0] === "0").claim, null);
    assert.deepEqual(dependentSolve({ problem: spec, problemId: r.problemId }), r);
  }
});

test("replay rejects changed, missing, reordered and unchecked primitive transformations", () => {
  for (const [claim, rule] of [
    ["exp(sqrt(x+1)+sqrt(x-2))=exp(3)", "sqrt_sum"],
    ["exp(sqrt(x)+sqrt(1))<exp(sqrt(4))", "sqrt_sum"],
    ["log(exp(2))≥sqrt(x)+sqrt(sqrt(x))", "sqrt_nested_sum"],
    ["exp(sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1))<=exp(4)", "sqrt_four_sum"],
    ["exp(sqrt(x)-sqrt(4))>=exp(-1)", "sqrt_difference"],
    ["log(exp(5))>=sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)", "sqrt_five_sum"],
    ["exp(exp(x))=exp(1)", "exp_monotonicity"],
    ["log(exp(2*x+1))=5", "collect_terms"],
  ]) {
    const prepared = prepareDependent(problem(claim)), result = check(claim);
    const index = result.derivation.findLastIndex(step => step.rule === rule);
    assert.ok(index >= result.dependencies.length);
    for (const alter of [
      steps => steps[index].result = "0 = 0", steps => steps[index].checked = false,
      steps => steps.splice(index, 1), steps => steps.splice(index - 1, 2, steps[index], steps[index - 1]),
      steps => (steps.at(-2).truth ?? steps.at(-2).signs)[0][0] = 42,
    ]) {
      const changed = structuredClone(result);
      alter(changed.derivation);
      assert.throws(() => replayDependent(prepared, changed));
    }
    const unchecked = structuredClone(result);
    unchecked.derivation[index].checked = false;
    assert.throws(() => childSteps(unchecked));
  }
});

test("inverse retains hidden holes, positivity and assumptions; labels and empty domains stay open", () => {
  const spec = problem("log(exp(1/(1/t)))=t", { variables: ["t"], assumptions: ["1/(t-1)>0"], obligations: ["external"] });
  const result = check(spec.claim, spec, "incomplete");
  assert.equal(result.variable, "t");
  assert.deepEqual(result.unresolved, ["external"]);
  assert.deepEqual(result.exclusions, ["t != 0", "(1 / t) != 0", "exp((1 / (1 / t))) > 0", "(t - 1) != 0"]);
  assert.deepEqual(result.solutionCells, [interval("r2")]);
  assert.equal(result.roots[0].claim, null);
  assert.deepEqual(result.roots[1].assumptions, [null]);
  const cut = check("exp(log((1/(x-1))^0))=1");
  assert.deepEqual(cut.solutionCells, [interval(undefined, "r1"), interval("r1")]);
  assert.equal(cut.roots[0].claim, null);
  assert.equal(check("exp(sqrt(x))=1", { assumptions: ["x<0"] }, "incomplete").eligibleCellCount, 0);
  assert.deepEqual(check("log(exp(x^2))=2").rootPolynomial, ["1", "0", "-2"]);
  const irrational = check("log(exp((x^2-2)/(x-10)))=0");
  assert.deepEqual(irrational.solutionCells, [root, { kind: "root", root: "r2" }]);
  irrational.roots[0].upper = irrational.roots[0].lower;
  assert.throws(() => replayDependent(prepareDependent(problem(irrational.expression)), irrational));
  assert.deepEqual(dependentSolve({ problem: spec, problemId: result.problemId }), result);
  for (const change of [{ claim: "log(exp(t))=t" }, { claim: "ln(exp(1/(1/t)))=t" }, { assumptions: [] }, { obligations: [] }]) {
    assert.throws(() => dependentSolve({ problem: { ...spec, ...change }, problemId: result.problemId }), /problemId/);
  }
});

test("replay rejects altered guards, cells, boundaries, directions and dependency links despite checked flags", () => {
  const spec = problem("log(exp(exp(1/x)))<=1");
  const result = check(spec.claim);
  const prepared = prepareDependent(spec);
  for (const alter of [
    r => r.exclusions.pop(), r => r.solutionCells.pop(), r => r.solutionCells.push(root),
    r => r.roots[0].point[0] = "42", r => r.roots[0].claim = true, r => r.eligibleCellCount++,
    r => r.dependencies[0].claim = "exp(1/x) >= 1", r => r.dependencies.at(-1).dependsOn = ["dep:2"],
    r => r.dependencies[0].id = "dep:2", r => r.dependencies.at(-1).rule = "exp_monotonicity",
    r => r.dependencies[0].status = "open", r => r.dependencies.reverse(), r => r.dependencies.pop(),
    r => r.assumptions.push("x=1"), r => r.problemId = "other", r => r.derivation[0].result = "exp(1/x) >= 1",
    r => r.unresolved.push("extra"), r => r.emptyDomain = true,
  ]) {
    const changed = structuredClone(result);
    alter(changed);
    assert.throws(() => replayDependent(prepared, changed));
  }
});

test("narrow dispatch rejects classic forms, ambiguous calls, malformed nesting and bounded recursion overflow", () => {
  for (const claim of [
    "x=0", "exp(x)=1", "exp(x)=exp(1)", "sqrt(x)=1", "sqrt(x)+sqrt(x)=1", "log(x)=0",
    "log(exp(x))+(1)=0", "exp(exp(x))+(1)=exp(1)", "exp(exp(x))=2", "exp(exp(x))=exp(1)=0",
    "sqrt(log(x))=0", "exp(sqrt(log(x)))=1", "exp(x(log(x)))=1", "exp(x(x))=1", "log(exp(xx))=0", "exp(exp(x(2)))=1",
    "exp(exp(x))=exp(y)", "log(exp(x/2x))=0", "log(exp(x;1))=1", "exp(exp())=1", "log(exp(x=1))=0",
    "exp(sqrt(sqrt(x))+sqrt(x+1))<exp(2)", "log(exp(sqrt(x)-sqrt(1)))>sqrt(0)",
    "exp(sqrt(sqrt(x))-sqrt(x))<exp(2)", "log(exp(sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+log(x)))=5",
    "log(exp(log(exp(log(exp(log(exp(log(exp(x))))))))))=1",
  ]) {
    assert.equal(eligibleDependent(problem(claim)), false, claim);
    assert.ok(check(claim, { obligations: ["open"] }, "unsupported").unresolved.includes("open"));
  }
  for (const extra of [{ variables: ["x", "y"] }, { domain: "integer" }, { quantifier: "forall" },
    { assumptions: ["x(2)=1"] }, { assumptions: ["xx=0"] }, { assumptions: ["sqrt(x)>0"] }]) {
    check("log(exp(x))=0", extra, "unsupported");
  }
  const spec = problem("log(exp(x))=0");
  for (const args of [
    null, {}, { problem: spec, checked: true }, { problem: spec, problemId: null },
    { get problem() { assert.fail("getter invoked"); } }, { problem: { ...spec, get claim() { assert.fail("getter invoked"); } } },
    { problem: { ...spec, assumptions: Array(1) } }, { problem: { ...spec, obligations: ["a\nb"] } },
    { problem: { ...spec, claim: spec.claim.padEnd(513) } },
  ]) assert.throws(() => dependentSolve(args), error => error.code !== "ERR_ASSERTION");
});
