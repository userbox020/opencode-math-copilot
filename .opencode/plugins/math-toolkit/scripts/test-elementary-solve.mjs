import assert from "node:assert/strict";
import test from "node:test";
import { elementarySolve } from "../lib/elementary-solve.js";

const root = root => ({ kind: "root", root });
const interval = (lower = "-infinity", upper = "+infinity") => ({ kind: "interval", open: true, lower, upper });
const problem = (claim, extra) => ({ variables: ["x"], domain: "real", quantifier: "solve", claim, ...extra });
const points = report => report.solutionCells.map(c => report.roots.find(r => r.id === c.root).point);
const reverse = { "=": "=", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };

function check(claim, extra, status = "solved") {
  const report = elementarySolve({ problem: problem(claim, extra) });
  const json = JSON.stringify(report);
  assert.ok(Buffer.byteLength(json) < 40000);
  assert.deepEqual(JSON.parse(json), report);
  assert.equal(report.status, status, `${claim}: ${report.reason ?? json}`);
  assert.equal(report.rechecked, status !== "unsupported");
  if (report.rechecked) {
    assert.ok(report.derivation.every(step => step.checked && step.reason));
    const replay = report.derivation.find(step => step.rule === "original_recheck");
    assert.equal(replay.checkedCells, 2 * report.roots.length + 1);
    assert.equal(report.cellCount, replay.checkedCells);
    assert.equal(replay.included, report.solutionCells.length);
    assert.equal(replay.omitted + replay.included, report.cellCount);
  } else {
    assert.deepEqual(report.solutionCells, []);
    assert.ok(report.unresolved.length);
  }
  return report;
}

test("principal root rejects spurious squared roots and keeps zero and irrational boundaries", () => {
  const r = check("sqrt(x+2) = x");
  assert.deepEqual(points(r), [["2", "1"]]);
  assert.deepEqual(r.roots.map(t => t.claim), [false, false, false, true]);
  assert.deepEqual(r.roots[1].point, ["-1", "1"]);
  assert.equal(r.eligibleCellCount, r.cellCount - 1);
  assert.ok(r.exclusions.includes("(x + 2) >= 0"));
  assert.match(r.derivation[1].reason, /x < 0.*x >= 0.*\(x \+ 2\) = \(x \^ 2\)/);
  assert.deepEqual(points(check("x = sqrt(x+2)")), [["2", "1"]]);
  assert.deepEqual(check("sqrt(x)≤sqrt(2-x)").solutionCells, [root("r1"), interval("r1", "r2"), root("r2")]);
  assert.deepEqual(check("sqrt(x)<sqrt(2-x)").solutionCells, [root("r1"), interval("r1", "r2")]);
  const irr = check("sqrt(x^2-2)=0");
  assert.deepEqual(irr.rootPolynomial, ["1", "0", "-2"]);
  assert.deepEqual(irr.solutionCells, [root("r1"), root("r2")]);
  assert.ok(irr.roots.every(r => r.lower && r.upper && !r.point));
});

test("all six principal root comparisons and their mirrors distinguish negative, zero and positive RHS", () => {
  const negative = interval(undefined, "r1"), zero = root("r1"), positive = interval("r1");
  const expected = {
    "=": [zero], "!=": [negative, positive], "<": [positive], "<=": [zero, positive],
    ">": [negative], ">=": [negative, zero],
  };
  for (const [op, mirror] of Object.entries(reverse)) {
    assert.deepEqual(check(`sqrt(0)${op}x`).solutionCells, expected[op]);
    assert.deepEqual(check(`x${mirror}sqrt(0)`).solutionCells, expected[op]);
    assert.deepEqual(check(`sqrt(x^2)${op}x`).solutionCells, check(`x${mirror}sqrt(x^2)`).solutionCells);
  }
  assert.deepEqual(check("sqrt(x^2)>x").solutionCells, [negative]);
  assert.deepEqual(check("sqrt(x^2)=x").solutionCells, [zero, positive]);
  assert.deepEqual(points(check("sqrt(1/x^2)=1/x", { assumptions: ["x=1"] })), [["1", "1"]]);
  assert.deepEqual(check("sqrt(1/x^2)=1/x").solutionCells, [positive]);
});

test("shifted root replay rejects the smaller squared root and binds the original offset", () => {
  const r = check("sqrt(x)+1=x");
  assert.equal(r.expression, "sqrt(x)+1=x");
  assert.equal(r.derivation[1].comparison, "sqrt(x) + 1 = x");
  assert.match(r.derivation[1].reason, /sqrt\(x\) = \(x - 1\).*\(x - 1\) < 0.*\(x - 1\) >= 0.*square/);
  // The union includes 0 and 1 as well as both roots of x^2 - 3*x + 1.
  assert.deepEqual(r.rootPolynomial, ["1", "-4", "4", "-1", "0"]);
  assert.deepEqual(r.roots.map(t => t.point), [["0", "1"], undefined, ["1", "1"], undefined]);
  assert.deepEqual(r.roots.map(t => t.claim), [false, false, false, true]);
  assert.deepEqual(r.solutionCells, [root("r4")]);
  assert.deepEqual(check("x=sqrt(x)+1").solutionCells, r.solutionCells);
  assert.equal(check("sqrt ( x ) + 01 = x").problemId, r.problemId);
  for (const claim of ["sqrt(x)-1=x", "sqrt(x)+2=x", "sqrt(x)=x-1", "x=sqrt(x)+1"]) {
    assert.throws(() => elementarySolve({ problem: problem(claim), problemId: r.problemId }), /problemId/);
  }
  assert.notEqual(check("sqrt(x)+0=x").problemId, check("sqrt(x)=x").problemId);
  const large = "9".repeat(32);
  assert.deepEqual(points(check(`sqrt(x)+${large}=${large}+1`)), [["1", "1"]]);
});

test("both integer shifts and orientations split all six comparisons at the shifted zero", () => {
  const negative = interval(undefined, "r1"), zero = root("r1"), positive = interval("r1");
  const expected = {
    "=": [zero], "!=": [negative, positive], "<": [positive], "<=": [zero, positive],
    ">": [negative], ">=": [negative, zero],
  };
  for (const shift of ["+2", "-2"]) {
    for (const [op, mirror] of Object.entries(reverse)) {
      for (const claim of [`sqrt(0)${shift}${op}x`, `x${mirror}sqrt(0)${shift}`]) {
        const r = check(claim);
        assert.deepEqual(r.roots[0].point, [String(Number(shift)), "1"]);
        assert.deepEqual(r.solutionCells, expected[op]);
      }
    }
  }
  assert.deepEqual(check("sqrt(x)-2 < -3").solutionCells, []);
  assert.deepEqual(points(check("-1 = sqrt(x) - 2")), [["1", "1"]]);
});

test("fractional shifts in both orientations split all comparisons before squaring", () => {
  const below = [interval(undefined, "r1"), root("r1"), interval("r1", "r2"), root("r2"), interval("r2", "r3")];
  const equal = root("r3"), above = interval("r3");
  const expected = {
    "=": [equal], "!=": [...below, above], "<": [above], "<=": [equal, above],
    ">": below, ">=": [...below, equal],
  };
  for (const [shift, numerators] of [["+1/2", ["-1", "1", "3"]], ["- ( 1 / 2 )", ["-3", "-1", "1"]]]) {
    for (const [op, mirror] of Object.entries(reverse)) {
      for (const claim of [`sqrt(1)${shift}${op}x`, `x${mirror}sqrt(1)${shift}`]) {
        const r = check(claim);
        assert.deepEqual(r.roots.map(t => t.point), numerators.map(n => [n, "2"]));
        assert.deepEqual(r.solutionCells, expected[op]);
      }
    }
  }
  assert.deepEqual(points(check("sqrt(x)-(1/2)=0")), [["1", "4"]]);
  assert.deepEqual(points(check("sqrt(x)+0/7=x")), [["0", "1"], ["1", "1"]]);
  assert.deepEqual(points(check("2/3=sqrt(x)+2/3")), [["0", "1"]]);
});

test("fractional shift IDs bind the unreduced magnitude, sign and original comparison", () => {
  const r = check("sqrt(x)+1/2=x");
  assert.equal(r.derivation[1].comparison, "sqrt(x) + (1/2) = x");
  assert.match(r.derivation[1].reason, /sqrt\(x\) = \(x - \(1 \/ 2\)\).*< 0.*>= 0.*square/);
  assert.deepEqual(r.roots.map(t => t.claim), [false, false, false, true]);
  assert.deepEqual(r.solutionCells, [root("r4")]);
  assert.equal(check("sqrt ( x ) + ( 01 / 02 ) = x").problemId, r.problemId);
  for (const claim of ["sqrt(x)+3/2=x", "sqrt(x)+1/3=x", "sqrt(x)+2/4=x", "sqrt(x)-1/2=x",
    "sqrt(x)=x-1/2", "x=sqrt(x)+1/2"]) {
    assert.throws(() => elementarySolve({ problem: problem(claim), problemId: r.problemId }), /problemId/);
  }
  assert.notEqual(check("sqrt(x)+1/1=x").problemId, check("sqrt(x)+1=x").problemId);
  assert.notEqual(check("sqrt(x)-0/2=x").problemId, check("sqrt(x)+0/2=x").problemId);
  const large = "9".repeat(32);
  assert.deepEqual(points(check(`sqrt(x)+${large}/${large}=2`)), [["1", "1"]]);
});

test("fractional replay retains denominator signs, hidden holes and assumption exclusions", () => {
  const pole = check("1/x ≥ sqrt(1)+1/2");
  assert.deepEqual(pole.roots.map(t => t.point), [["-2", "1"], ["0", "1"], ["2", "3"], ["2", "1"]]);
  assert.deepEqual(pole.roots.map(t => t.claim), [false, null, true, false]);
  assert.deepEqual(pole.solutionCells, [interval("r2", "r3"), root("r3")]);
  const hidden = check("sqrt((1/(x-2))^0)-1/2=1/(1/x)-1/2", { assumptions: ["1/(x-3)<0"] });
  assert.deepEqual(points(hidden), [["1", "1"]]);
  assert.deepEqual(hidden.roots.map(t => t.claim), [false, null, true, null, false]);
  assert.deepEqual(hidden.roots.at(-1).assumptions, [null]);
  for (const guard of ["(x - 2) != 0", "x != 0", "(1 / x) != 0", "(x - 3) != 0"]) {
    assert.ok(hidden.exclusions.includes(guard));
  }
  assert.equal(check("sqrt(x)+1/2=1/(x-1)", { assumptions: ["x=1"] }, "incomplete").emptyDomain, true);
});

test("fractional offsets accept only bounded unsigned literal pairs with positive denominator", () => {
  for (const offset of ["1/0", "(0/000)", "1/-2", "(1/+2)", "(-1/2)", "+1/2", "x/2", "1/x", "1.0/2", "1/2.0",
    "1/2+1", "(1/2)-1/2", "1/2*x", "(1/2)x", "1/2/3", "(1)/2", "1/(2)", "((1/2))", "1/2)", "(1/2",
    "1 2/3", "1/2 3", "/2", "1/", `${"0".repeat(33)}/2`, `(1/${"9".repeat(33)})`]) {
    check(`sqrt(x)+${offset}=x`, {}, "unsupported");
  }
  for (const claim of ["sqrt(sqrt(x))+1/2=x", "exp(x)=sqrt(x)-(1/2)",
    "sqrt(x)+1/2=x^17", "sqrt(x)+1/2=x=1"]) check(claim, {}, "unsupported");
});

test("variable shifts split all six relations in either orientation without cuts at the offset zero", () => {
  const below = interval(undefined, "r1"), equal = root("r1"), above = interval("r1");
  const expected = {
    "=": [equal], "!=": [below, above], "<": [below], "<=": [below, equal],
    ">": [above], ">=": [equal, above],
  };
  for (const [offset, plus, minus] of [["x", "2", "-2"], ["2 * x", "1", "-1"], ["(x+1)", "1", "-3"]]) {
    for (const sign of ["+", "-"]) {
      const shifted = `sqrt(0)${sign}${offset}`;
      for (const [op, mirror] of Object.entries(reverse)) {
        for (const claim of [`${shifted}${op}2`, `2${mirror}${shifted}`]) {
          const r = check(claim);
          assert.deepEqual(r.roots.map(t => t.point), [[sign === "+" ? plus : minus, "1"]]);
          assert.deepEqual(r.solutionCells, expected[sign === "+" ? op : mirror]);
        }
      }
    }
  }
});

test("variable isolation keeps zero solutions and rejects negative squared impostors", () => {
  assert.deepEqual(points(check("sqrt(x)+x=x")), [["0", "1"]]);
  assert.deepEqual(points(check("0=sqrt(x)-1*x")), [["0", "1"], ["1", "1"]]);
  const r = check("sqrt(x+2)-x=0");
  assert.deepEqual(points(r), [["2", "1"]]);
  assert.deepEqual(r.roots.find(t => t.point?.[0] === "-1").claim, false);
  assert.deepEqual(points(check("sqrt(1)+(x^2)=5")), [["-2", "1"], ["2", "1"]]);
  assert.deepEqual(points(check("sqrt(1)-(x/2)=0")), [["2", "1"]]);
  assert.deepEqual(check("sqrt(1)+0*x=1").solutionCells, [interval()]);
  assert.deepEqual(points(check(`sqrt(0)+${"9".repeat(32)}*x=0`)), [["0", "1"]]);
});

test("grouped offsets retain both denominators, zero powers and masked reciprocal holes", () => {
  const inner = check("1/x >= sqrt(0)+(1/(x-1))");
  assert.deepEqual(inner.roots.map(t => t.claim), [null, null]);
  assert.deepEqual(inner.solutionCells, [interval("r1", "r2")]);
  assert.deepEqual(check("sqrt(0)-(1/(x-1)) <= -1/x").solutionCells, [interval(undefined, "r1"), interval("r2")]);
  const hidden = check("sqrt(1)+((1/(x-2))^0 + 1/(1/x)) = (1/(x-3))^0+2");
  assert.deepEqual(points(hidden), [["1", "1"]]);
  assert.deepEqual(hidden.roots.map(t => t.claim), [null, true, null, null]);
  for (const guard of ["x != 0", "(1 / x) != 0", "(x - 2) != 0", "(x - 3) != 0"]) {
    assert.ok(hidden.exclusions.includes(guard));
  }
  assert.equal(check("sqrt(0)+(x^0)=1", { assumptions: ["x=0"] }, "incomplete").emptyDomain, true);
});

test("offset-only variables and normalized signed structure bind the original problem", () => {
  const spec = problem("sqrt(1)-2*t=5", { variables: ["t"] });
  const r = check(spec.claim, spec);
  assert.equal(r.variable, "t");
  assert.deepEqual(points(r), [["-2", "1"]]);
  assert.deepEqual(elementarySolve({ problem: spec, problemId: r.problemId }), r);
  assert.equal(check("sqrt (1) - (02 * t) = 5", { variables: ["t"] }).problemId, r.problemId);
  for (const claim of ["sqrt(1)+2*t=5", "sqrt(1)-t=5", "sqrt(1)-(t+t)=5", "5=sqrt(1)-2*t", "sqrt(1)=5+2*t"]) {
    assert.throws(() => elementarySolve({ problem: { ...spec, claim }, problemId: r.problemId }), /problemId/);
  }
  assert.notEqual(check("sqrt(1)-0*x=1").problemId, check("sqrt(1)+0*x=1").problemId);
  for (const claim of [spec.claim, "sqrt(1)+t=1", "sqrt(1)+(t-t)=1", "sqrt(x)-0*t=1"]) {
    check(claim, {}, "unsupported");
  }
});

test("variable offsets require a complete tail and one rational group for composite expressions", () => {
  for (const offset of ["2x", "2.0*x", "1 2*x", "+x", "-x", "x+1", "x-x", "x^2", "x*2", "2*(x)", "2*x*x",
    "(x)+(x)", "(x)(x)", "(x)*x", "(x)/2", "(x)+1", "(x-1", "(x))", "()", "(1+1)", "(x=1)",
    "(x+)", "(x/0)", "(x/(x-x))", "(x+y)", "(x(x))", "(xx)", "(sqrt(x))", "(x^17)", `${"0".repeat(33)}*x`]) {
    check(`sqrt(x)+${offset}=x`, {}, "unsupported");
  }
  for (const claim of ["exp(x)=sqrt(1)-(x+1)",
    "sqrt(x)+x=log(x)", "sqrt(x)+x=1=2", "sqrt(log(x))+x=0"]) check(claim, {}, "unsupported");
  assert.deepEqual(points(check("sqrt((x)+(1/2))=1")), [["1", "2"]]);
});

test("shifted root pairs split all six relations in both directions on the original domain", () => {
  const below = [root("r1"), interval("r1", "r2"), root("r2"), interval("r2", "r3"), root("r3"), interval("r3", "r4")];
  const equal = root("r4"), above = interval("r4");
  const expected = {
    "=": [equal], "!=": [...below, above], "<": below, "<=": [...below, equal],
    ">": [above], ">=": [equal, above],
  };
  for (const [op, mirror] of Object.entries(reverse)) {
    for (const [a, b] of [["sqrt(x)", "sqrt(1)+2"], ["sqrt(x)-2", "sqrt(1)"], ["sqrt(x)-1/2", "sqrt(1)+(3/2)"]]) {
      for (const claim of [`${a}${op}${b}`, `${b}${mirror}${a}`]) {
        const r = check(claim);
        assert.equal(r.method, "sqrt_shifted_pair");
        assert.deepEqual(r.roots.map(t => t.point), ["0", "1", "3", "9"].map(n => [n, "1"]));
        assert.equal(r.derivation[2].truth[0][0], null);
        assert.deepEqual(r.solutionCells, expected[op]);
      }
    }
  }
  assert.equal(check("sqrt(x)=sqrt(1)").method, "sqrt_monotonicity");
  assert.equal(check("sqrt(x)+1=x").method, "sqrt_sign_split");
  assert.equal(check("sqrt(x)+1=sqrt(-1-x)", {}, "incomplete").emptyDomain, true);
});

test("root differences distinguish the outer sum, negative shifts, zero magnitudes and coincident roots", () => {
  const outer = check("sqrt(4)=sqrt(1)+x");
  assert.deepEqual(outer.roots.map(t => t.point?.[0]), ["-3", undefined, "-1", "0", "1", undefined, "3"]);
  assert.deepEqual(points(outer), [["1", "1"]]);
  assert.equal(outer.roots.at(-1).claim, false);
  assert.deepEqual(points(check("sqrt(1)=sqrt(4)+x")), [["-1", "1"]]);
  assert.deepEqual(points(check("sqrt(0)+x=sqrt(9)")), [["3", "1"]]);
  assert.deepEqual(points(check("sqrt(x)+x=sqrt(1)-x")), [["1", "4"]]);
  assert.deepEqual(points(check("sqrt((x-1)/x)=sqrt(1)+1")), [["-1", "3"]]);
  assert.deepEqual(points(check("sqrt(x)+x=sqrt(x)-x")), [["0", "1"]]);
  assert.deepEqual(points(check("sqrt(0)-2*x=sqrt(0)+x")), [["0", "1"]]);
  assert.deepEqual(check("sqrt(1)+(x-7)=sqrt(1)+(x-7)").solutionCells, [interval()]);
  assert.deepEqual(check("sqrt(1)+x≠sqrt(1)+(x+1)").solutionCells, [interval()]);
  assert.deepEqual(check("sqrt(1)+0/2≤sqrt(1)-0/3").solutionCells, [interval()]);
  assert.deepEqual(points(check("sqrt(4)+(1/x)=sqrt(1)")), [["-1", "1"]]);
  assert.deepEqual(points(check("sqrt(1)=sqrt(4)+(1/x)")), [["-1", "1"]]);
});

test("cancelling shifts preserve masked poles, zero powers, radicand domains and assumptions", () => {
  const claim = "sqrt((1/(x-4))^0)+(1/(1/x)+(1/(x-2))^0)=sqrt((1/(x-5))^0)+(x+(1/(x-3))^0)";
  const r = check(claim, { assumptions: ["1/(x-6)<0"] });
  assert.deepEqual(r.roots.map(t => t.point[0]), ["0", "2", "3", "4", "5", "6"]);
  assert.deepEqual(r.roots.map(t => t.claim), [null, null, null, null, null, true]);
  assert.deepEqual(r.roots.at(-1).assumptions, [null]);
  assert.equal(r.solutionCells.length, 6);
  for (const guard of ["x != 0", "(1 / x) != 0", "(x - 2) != 0", "(x - 3) != 0", "(x - 4) != 0", "(x - 5) != 0"]) {
    assert.ok(r.exclusions.includes(guard));
  }
  const poles = check("sqrt(1/x)+(1/(x-2))<sqrt(4/x)+(1/(x-2))");
  assert.deepEqual(poles.solutionCells, [interval("r1", "r2"), interval("r2")]);
  assert.deepEqual(poles.roots.map(t => t.claim), [null, null]);
  assert.equal(check("sqrt(1)+(x^0)=sqrt(1)+1", { assumptions: ["x=0"] }, "incomplete").emptyDomain, true);
});

test("shifted pair IDs bind each signed offset, including unreduced literals and offset-only variables", () => {
  const spec = problem("sqrt(4)-2*t=sqrt(1)+2/4", { variables: ["t"] });
  const r = check(spec.claim, spec);
  assert.deepEqual(points(r), [["1", "4"]]);
  assert.deepEqual(elementarySolve({ problem: spec, problemId: r.problemId }), r);
  assert.equal(check("sqrt(4) - (02*t) = sqrt(1) + (02 / 04)", { variables: ["t"] }).problemId, r.problemId);
  for (const claim of ["sqrt(4)+2*t=sqrt(1)+2/4", "sqrt(4)-2*t=sqrt(1)+1/2", "sqrt(4)-2*t=sqrt(1)-2/4",
    "sqrt(4)-(t+t)=sqrt(1)+2/4", "sqrt(1)+2/4=sqrt(4)-2*t"]) {
    const changed = { ...spec, claim };
    check(claim, changed);
    assert.throws(() => elementarySolve({ problem: changed, problemId: r.problemId }), /problemId/);
  }
  assert.notEqual(check("sqrt(x)+0=sqrt(x)").problemId, check("sqrt(x)=sqrt(x)").problemId);
  for (const claim of [spec.claim, "sqrt(0)+t=sqrt(0)+t", "sqrt(x)=sqrt(1)+0*t", "sqrt(x)+(t-t)=sqrt(x)+x",
    "sqrt(1)+x=sqrt(2)+x/2", "sqrt(1)+1/0=sqrt(x)", "sqrt(1)+x+1=sqrt(2)", "sqrt(1)=sqrt(2)+(x)(x)",
    "sqrt(1)+(-1/2)=sqrt(2)", "sqrt(1)=sqrt(x)-2x", "sqrt(x)+x=sqrt(2)+(x/0)"]) {
    check(claim, {}, "unsupported");
  }
  for (const claim of ["sqrt(x^13)+1=sqrt(1)", "sqrt(1)+(x^9)=sqrt(2)", `sqrt(x)+${"9".repeat(32)}=sqrt(1)`]) {
    assert.match(check(claim, {}, "unsupported").reason, /degree|coefficient/);
  }
});

test("shifted sign and magnitude checks preserve poles, hidden holes and assumption guards", () => {
  const pole = check("1/x ≥ sqrt(1)+2");
  assert.deepEqual(pole.roots.map(t => t.point), [["0", "1"], ["1", "3"], ["1", "2"], ["1", "1"]]);
  assert.deepEqual(pole.roots.map(t => t.claim), [null, true, false, false]);
  assert.deepEqual(pole.solutionCells, [interval("r1", "r2"), root("r2")]);
  assert.deepEqual(pole.exclusions, ["x != 0", "1 >= 0"]);
  const hidden = check("sqrt((1/(x-2))^0)-1=1/(1/x)-1", { assumptions: ["1/(x-3)<0"] });
  assert.deepEqual(points(hidden), [["1", "1"]]);
  assert.deepEqual(hidden.roots.map(t => t.claim), [false, null, true, null, false]);
  assert.deepEqual(hidden.roots.at(-1).assumptions, [null]);
  for (const guard of ["(x - 2) != 0", "x != 0", "(1 / x) != 0", "(x - 3) != 0"]) {
    assert.ok(hidden.exclusions.includes(guard));
  }
  for (const assumptions of [["x<0"], ["x=1"]]) {
    const empty = check("sqrt(x)+1=1/(x-1)", { assumptions }, "incomplete");
    assert.equal(empty.emptyDomain, true);
    assert.equal(empty.eligibleCellCount, 0);
    assert.deepEqual(empty.solutionCells, []);
  }
});

test("log and ln need strictly positive arguments, including the non-strict equality boundary", () => {
  const r = check("log(x-1)<=log(3-x)");
  assert.deepEqual(r.roots.map(t => t.point), [["1", "1"], ["2", "1"], ["3", "1"]]);
  assert.deepEqual(r.roots.map(t => t.claim), [null, true, null]);
  assert.deepEqual(r.solutionCells, [interval("r1", "r2"), root("r2")]);
  assert.deepEqual(r.exclusions, ["(x - 1) > 0", "(3 - x) > 0"]);
  assert.equal(r.eligibleCellCount, 3);
  assert.deepEqual(check("ln(3-x)>log(x-1)").solutionCells, [interval("r1", "r2")]);
  assert.deepEqual(check("0≥ln(x)").solutionCells, [interval("r1", "r2"), root("r2")]);
  assert.deepEqual(check("log(x)≠0").solutionCells, [interval("r1", "r2"), interval("r2")]);
  assert.deepEqual(check("log(1/x)<0").solutionCells, [interval("r2")]);
  assert.deepEqual(check("log(-1)=0", {}, "incomplete").solutionCells, []);
});

test("exp retains strict positivity, order and denominator signs without numerical constants", () => {
  assert.deepEqual(points(check("exp(x^2)=exp(4)")), [["-2", "1"], ["2", "1"]]);
  assert.deepEqual(check("exp(1/x)>exp(1/(x-1))").solutionCells, [interval("r1", "r2")]);
  assert.deepEqual(check("1>=exp(x)").solutionCells, [interval(undefined, "r1"), root("r1")]);
  assert.deepEqual(check("exp(x)>1").solutionCells, [interval("r1")]);
  for (const [op, mirror] of Object.entries(reverse)) {
    const all = [">", ">=", "!="].includes(op);
    assert.deepEqual(check(`exp(x)${op}0`).solutionCells, all ? [interval()] : []);
    assert.deepEqual(check(`0${mirror}exp(x)`).solutionCells, all ? [interval()] : []);
    const cut = check(`exp(1/(1/x))${op}0`);
    assert.equal(cut.roots[0].claim, null);
    assert.equal(cut.eligibleCellCount, 2);
    assert.equal(cut.solutionCells.length, all ? 2 : 0);
  }
});

test("same positive rational base reverses order only below one", () => {
  assert.deepEqual(check("2^(x)<2^(1)").solutionCells, [interval(undefined, "r1")]);
  assert.deepEqual(check("(1/2)^(x)<(2/4)^(1)").solutionCells, [interval("r1")]);
  assert.deepEqual(check("(2/3)^(x)≥(2/3)^(0)").solutionCells, [interval(undefined, "r1"), root("r1")]);
  assert.deepEqual(points(check("(3/2)^(1/x)=(3/2)^(2)")), [["1", "2"]]);
});

test("hidden holes survive reciprocation, zero powers, squaring and independent assumptions", () => {
  const r = check("sqrt(1)=(1/(x-2))^0", { assumptions: ["1/(1/x)>0"] });
  assert.deepEqual(r.roots.map(t => t.claim), [true, null]);
  assert.deepEqual(r.roots[0].assumptions, [null]);
  assert.deepEqual(r.solutionCells, [interval("r1", "r2"), interval("r2")]);
  assert.ok(r.exclusions.includes("(x - 2) != 0") && r.exclusions.includes("(1 / (x - 2)) != 0"));
  assert.ok(r.exclusions.includes("x != 0") && r.exclusions.includes("(1 / x) != 0"));
  assert.deepEqual(check("sqrt(1/(1/x))=x").solutionCells, [root("r2")]);
  assert.deepEqual(check("log((1/(x^2-2))^0)=0").solutionCells,
    [interval(undefined, "r1"), interval("r1", "r2"), interval("r2")]);
  assert.deepEqual(check("exp((1/x)^0)=exp(1)").solutionCells, [interval(undefined, "r1"), interval("r1")]);
  assert.deepEqual(check("sqrt(x^2)=1/(1/x)").solutionCells, [interval("r1")]);
});

test("IDs detect drift; open labels and empty domains stay unresolved", () => {
  const spec = problem("ln(t)>0", { variables: ["t"], assumptions: ["t<3"], obligations: ["Check model"] });
  const r = check(spec.claim, spec, "incomplete");
  assert.deepEqual(r.unresolved, ["Check model"]);
  assert.equal(r.variable, "t");
  assert.ok(check("sqrt(log(x))=0", { obligations: spec.obligations }, "unsupported").unresolved.includes("Check model"));
  assert.deepEqual(elementarySolve({ problem: spec, problemId: r.problemId }), r);
  for (const change of [{ claim: "ln(t)>=0" }, { assumptions: ["t<4"] }, { obligations: [] }]) {
    assert.throws(() => elementarySolve({ problem: { ...spec, ...change }, problemId: r.problemId }), /problemId/);
  }
  for (const assumptions of [["x<0"], ["x=1", "x=2"]]) {
    const result = check("sqrt(x)=1", { assumptions }, "incomplete");
    assert.equal(result.emptyDomain, true);
    assert.equal(result.eligibleCellCount, 0);
    assert.ok(result.unresolved.length);
  }
  assert.equal(check("sqrt(x)=-1").emptyDomain, false);
  for (const extra of [{ variables: ["x", "y"] }, { domain: "integer" }, { quantifier: "exists" }]) {
    check("sqrt(x)=1", extra, "unsupported");
  }
});

test("reject nested, composite, malformed and out-of-budget inputs without parsing calls as products", () => {
  for (const claim of [
    "x=0", "sqrt(sqrt(x))=0", "sqrt(x)+(1)=2", "2sqrt(x)=1", "sqrt(x)=x(2)", "sqrt(x)=xx",
    "sqrt(x)=(sqrt(x))", "sqrt(x)=f(x)", "sqrt(x)(x)=x", "sqrt()=1",
    "sqrt(x)-0=exp(x)", "log(x)=sqrt(x)+2",
    "sqrt(x)+1.0=x", "sqrt(x)+-1=x", "sqrt(x)--1=x",
    "sqrt(x)+1+2=x", "sqrt(x)+(1)+2=x", "sqrt(sqrt(x))+1=x", "sqrt(x)+1=log(x)+1",
    "sqrt(x)+=x", "sqrt(x)+1 2=x", "sqrt(x)+1=x^17", `sqrt(x)+${"0".repeat(33)}=x`,
    "log(exp(x))=0", "ln(x)=sqrt(1)", "log(x)=1", "log(x)=x-x", "exp(x)=2", "exp(x)=log(x)",
    "exp(x)=0=1", "exp(x)=1/0", "sqrt(0^0)=x", "sqrt(x)=x/2x", "sqrt(x)=y", "sqrt(x)=1.5",
    "sqrt(x)=globalThis()", "sqrt(x)=x;1", "sqrt(x)=x^33", "exp(x^25-1)=1", "sqrt(x)=x^17",
    "2^(x)=3^(x)", "1^(x)=1^(x)", "(1/0)^(x)=(1/0)^(x)", "(-2)^(x)=(-2)^(x)", "2^(x)+(1)=2^(1)",
  ]) check(claim, {}, "unsupported");
  for (const assumption of ["log(x)>0", "exp(x)=1", "sqrt(x)=1", "xx>0", "x(1)>0", "x/0=1"]) {
    check("exp(x)=1", { assumptions: [assumption] }, "unsupported");
  }
});

test("only bounded plain problem data and optional ID are accepted", () => {
  const spec = problem("sqrt(x)=1");
  for (const args of [
    null, {}, { problem: spec, exact: false }, { problem: spec, problemId: null }, { problem: spec, rechecked: true },
    { get problem() { assert.fail("getter invoked"); } }, { problem: { ...spec, get claim() { assert.fail("getter invoked"); } } },
    { problem: { ...spec, assumptions: new Array(1) } }, { problem: { ...spec, claim: "sqrt(x)" } },
    { problem: { ...spec, claim: spec.claim.padEnd(513) } }, { problem: { ...spec, assumptions: [null] } },
    { problem: { ...spec, assumptions: Array(9).fill("x>0") } }, { problem: { ...spec, obligations: ["a\nb"] } },
  ]) assert.throws(() => elementarySolve(args), error => error.code !== "ERR_ASSERTION");
  check(spec.claim.padEnd(512), { assumptions: Array(8).fill("x>0") });
});
