import assert from "node:assert/strict";
import test from "node:test";
import { compile } from "../lib/algebra.js";
import { compoundCompiler } from "../lib/compound-reduction.js";
import { compoundSolve } from "../lib/compound-solve.js";
import { crossingReplay, fourCrossing } from "../lib/four-crossing.js";
import { arithmetic, term } from "../lib/polynomial.js";
import { realPartition } from "../lib/real-audit.js";
import { signedResidual, signedResidualReplay } from "../lib/signed-residual.js";

const problem = (claim, extra) => ({ variables: ["x"], domain: "real", quantifier: "solve", claim, ...extra });
const points = report => report.solutionCells.map(cell => report.roots.find(r => r.id === cell.root).point);
const at = (report, n) => report.roots.find(r => r.point?.[0] === String(n) && r.point[1] === "1");
const interval = (lower = "-infinity", upper = "+infinity") => ({ kind: "interval", open: true, lower, upper });
const fourLinear = "sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)";
const fiveLinear = `${fourLinear}+sqrt(x+24)`;
const fiveCopies = Array(5).fill("sqrt(x)").join("+");
const fiveTarget = "(25*x-40)/(3*x-6)";
const tripleLinear = "sqrt(x)+sqrt(x+3)+sqrt(x+8)";
const tripleSplit = "sqrt(1)+sqrt(1+3*x)+sqrt(1+8*x)";
const fourSplit = `${tripleSplit}+sqrt(1+15*x)`;

function checkCrossing(r, expected, anchor = [1, 1]) {
  assert.equal(r.method, "sqrt_four_sum");
  assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
  const cuts = r.derivation.filter(s => s.rule === r.method);
  assert.equal(cuts.length, 1);
  const cut = compile(cuts[0].result);
  assert.deepEqual(cut.variables, [r.variable]);
  assert.equal(Math.max(...[...cut.numerator.keys()].map(k => k.length)), 1);
  assert.deepEqual([[0, 1], anchor, [2, 1]].map(p => cut.evaluate({ [r.variable]: p }).holds), expected);
}

function checkResidual(r) {
  assert.equal(r.derivation.filter(s => s.rule === "cross_term_sign").length, 3);
  assert.match(r.derivation.at(-1).reason, /Regroup F,H and G,I/);
}

function check(claim, extra, status = "solved") {
  const result = compoundSolve({ problem: problem(claim, extra) });
  const json = JSON.stringify(result);
  assert.ok(Buffer.byteLength(json) < 36000);
  assert.deepEqual(JSON.parse(json), result);
  assert.equal(result.status, status, `${claim}: ${result.reason ?? json}`);
  assert.equal(result.rechecked, status !== "unsupported");
  if (result.rechecked) {
    assert.ok(result.method);
    assert.ok(result.derivation.every(row => row.checked === true && row.rule && row.reason));
    if (["sqrt_triple_sum", "sqrt_four_sum", "sqrt_five_sum", "sqrt_signed_sum"].includes(result.method)) {
      assert.ok(result.derivation.some(row => row.rule === result.method));
      for (const { result: text } of result.derivation) if (text) assert.ok(compile(text, true).relation);
    }
    const replay = result.derivation.find(row => row.rule === "original_recheck");
    assert.equal(replay.checkedCells, result.cellCount);
    assert.equal(replay.checkedCells, result.roots.length * 2 + 1);
    assert.equal(replay.included, result.solutionCells.length);
    assert.equal(replay.omitted + replay.included, result.cellCount);
    for (const row of result.reductions) {
      assert.ok(compile(row.claim).relation);
      assert.deepEqual(row.assumptions, result.assumptions);
      assert.ok(result.derivation.some(step => step.rule === row.rule && step.result === row.claim));
    }
  } else {
    assert.deepEqual(result.solutionCells, []);
    assert.deepEqual(result.reductions, []);
    assert.ok(result.unresolved.length);
  }
  return result;
}

test("radical sums: domain, sign and candidate equation are separate checks in both orientations", () => {
  for (const claim of ["sqrt(x+1)+sqrt(x-2)=3", "3 = sqrt(x+1) + sqrt(x-2)"]) {
    const r = check(claim, { assumptions: ["x<4"] });
    assert.deepEqual(points(r), [["3", "1"]]);
    assert.ok(r.exclusions.includes("(x - 2) >= 0"));
    assert.ok(r.reductions.some(row => row.rule === "cross_term_sign"));
    assert.ok(r.reductions.some(row => row.rule === "sqrt_sum"));
    assert.equal(at(r, -1).claim, null);
    assert.equal(at(r, 2).claim, false);
  }
  for (const claim of ["sqrt(x+1)+sqrt(x-2)=-3", "sqrt(x)+sqrt(1)=0", "sqrt(x)+sqrt(4)=1"]) {
    const r = check(claim);
    assert.deepEqual(r.solutionCells, []);
    assert.ok(r.eligibleCellCount > 0);
  }
  assert.deepEqual(points(check("sqrt(x)+sqrt(x)=0")), [["0", "1"]]);
  assert.deepEqual(points(check("sqrt(x)+sqrt(0)=1/2")), [["1", "4"]]);
  assert.deepEqual(at(check("sqrt(x)+sqrt(0)=sqrt(x)"), 0).claim, true);
  assert.equal(at(check("sqrt(x)+sqrt(1)<2"), 1).claim, false);
});

test("ordinary sums, nested sums and differences compare in source order on intervals and exact boundaries", () => {
  const ops = {
    "=": [false, true, false], "!=": [true, false, true], "<": [true, false, false],
    "<=": [true, true, false], ">": [false, false, true], ">=": [false, true, true],
  };
  for (const [pair, target] of [
    ["sqrt(x)+sqrt(1)", "2"], ["sqrt(x)+sqrt(1)", "sqrt(4)"],
    ["sqrt(sqrt(x))+sqrt(x)", "2"], ["sqrt(x)+sqrt(sqrt(x))", "2"],
    ["sqrt(x)-sqrt(4)", "-1"], ["sqrt(x)-sqrt(1)", "0"], ["sqrt(x)-sqrt(0)", "1"],
  ]) {
    for (const [op, expected] of Object.entries(ops)) {
      for (const swap of [false, true]) {
        const claim = swap ? `${target}${op}${pair}` : `${pair}${op}${target}`;
        const r = check(claim);
        assert.equal(r.expression, claim);
        assert.equal(r.relation, op);
        const [below, equal, above] = swap ? [...expected].reverse() : expected;
        const chart = r.derivation.at(-2).truth.map(row => row[0]);
        const start = r.roots.indexOf(at(r, 0)) * 2 + 1;
        const endpoint = r.roots.indexOf(at(r, 1)) * 2 + 1;
        assert.ok(start >= 1 && endpoint > start, claim);
        if (r.method !== "sqrt_difference") assert.equal(start, 1);
        assert.equal(at(r, 0).claim, below);
        assert.ok(chart.slice(0, start).every(t => t === null), claim);
        assert.ok(chart.slice(start, endpoint).every(t => t === below), claim);
        assert.equal(chart[endpoint], equal);
        assert.ok(chart.slice(endpoint + 1).every(t => t === above), claim);
      }
    }
  }
});

test("sign branches dominate squared candidates but never override undefined inputs", () => {
  for (const claim of [
    "sqrt(x)+sqrt(1)>-2", "sqrt(x)+sqrt(1)>sqrt(0)", "sqrt(x)+sqrt(sqrt(x))>-2",
    "sqrt(sqrt(x))+sqrt(x)>0", "sqrt(1)+sqrt(4)>sqrt(1)", "sqrt(4)+sqrt(1)>sqrt(1)",
  ]) {
    const r = check(claim, { assumptions: ["x=1"] });
    assert.deepEqual(points(r), [["1", "1"]]);
  }
  for (const claim of ["sqrt(x)+sqrt(1)!=sqrt(-1)", "sqrt(sqrt(x))+sqrt(x)>-1", "sqrt(x)+sqrt(1)!=-2"]) {
    assert.equal(check(claim, { assumptions: ["x<0"] }, "incomplete").emptyDomain, true);
  }
  const invalid = check("sqrt(0)+sqrt(0)≠sqrt(x)");
  assert.deepEqual(invalid.derivation.at(-2).truth, [[null], [false], [true]]);
  assert.deepEqual(points(check("sqrt(sqrt(x))+sqrt(x)=0")), [["0", "1"]]);
  assert.deepEqual(points(check("sqrt(x)+sqrt(sqrt(x))=6")), [["16", "1"]]);
  assert.deepEqual(check("sqrt(x)+sqrt(sqrt(x))=-6").solutionCells, []);
  const irr = check("sqrt(sqrt(x))+sqrt(x)=1");
  assert.equal(irr.solutionCells.length, 1);
  assert.ok(irr.rootPolynomial && irr.roots.find(r => r.id === irr.solutionCells[0].root).lower);
});

test("signed denominators, hidden guards and assumption poles survive both comparisons and replay", () => {
  for (const claim of [
    "sqrt(-1/x)+sqrt(1)≤sqrt(-4/x)", "-2/x≥sqrt(sqrt(-1/x))+sqrt(-1/x)",
    "sqrt(-1/x)+sqrt(1)<=-2/x",
  ]) {
    const r = check(claim, { assumptions: ["(x+1)*(x+2)*(2*x+1)=0"] });
    assert.deepEqual(points(r), [["-1", "1"], ["-1", "2"]]);
    assert.equal(at(r, -2).claim, false);
    assert.equal(at(r, 0).claim, null);
  }
  for (const claim of [
    "sqrt(sqrt((1/x)^0))+sqrt(((1/x)^0))>-1", "sqrt(x^2)+sqrt((1/x)^0)>-1",
    "sqrt(1)+sqrt(1)>sqrt((1/x)^0)", "sqrt(sqrt(1))+sqrt(1)>(1/x)^0",
  ]) {
    const r = check(claim, { assumptions: ["1/(1/(x-1))>0"] });
    assert.ok(r.exclusions.includes("x != 0"));
    assert.equal(at(r, 0).claim, null);
    assert.deepEqual(at(r, 1).assumptions, [null]);
    let lower = at(r, 1).id;
    const cells = [];
    for (const { id } of r.roots.slice(r.roots.indexOf(at(r, 1)) + 1)) {
      cells.push(interval(lower, id), { kind: "root", root: id });
      lower = id;
    }
    assert.deepEqual(r.solutionCells, [...cells, interval(lower)]);
  }
});

test("IDs normalize Unicode and grouping, not relation, orientation, summands or unreduced arguments", () => {
  for (const [unicode, ascii] of [["≤", "<="], ["≥", ">="], ["≠", "!="]]) {
    const claim = `  sqrt ( sqrt((x)) ) + sqrt(x) ${unicode} 2  `;
    const r = check(claim);
    assert.equal(r.expression, claim);
    assert.equal(r.relation, ascii);
    const repeat = text => compoundSolve({ problem: problem(text), problemId: r.problemId });
    assert.equal(repeat(`sqrt(sqrt(x))+sqrt(x)${ascii}2`).problemId, r.problemId);
    for (const text of [
      `sqrt(x)+sqrt(sqrt(x))${ascii}2`, `2${ascii}sqrt(sqrt(x))+sqrt(x)`, "sqrt(sqrt(x))+sqrt(x)=2",
      `sqrt(sqrt(x))+sqrt(x)${ascii}4/2`, `sqrt(sqrt(x+0))+sqrt(x+0)${ascii}2`,
    ]) assert.throws(() => repeat(text), /problemId/);
  }
});

test("three through five principal roots preserve every comparison and both orientations on exact cells", () => {
  for (const [sum, target, method, guards, domainEnd] of [
    ["sqrt(x)+sqrt(1)+sqrt(1)", "3", "sqrt_triple_sum", 3],
    ["sqrt(x)+sqrt(1)+sqrt(1)", "sqrt(9)", "sqrt_triple_sum", 4],
    ["sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)", "4", "sqrt_four_sum", 4],
    ["sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)", "sqrt(16)", "sqrt_four_sum", 5],
    [fourLinear, "11-x", "sqrt_four_sum", 4],
    [fourLinear, "sqrt(101-x)", "sqrt_four_sum", 5, 101],
    [fourLinear, "20/(x+1)", "sqrt_four_sum", 4],
    [fourLinear, "(13+7*x)/(x+1)", "sqrt_four_sum", 4],
    [fourLinear, "sqrt(200/(x+1))", "sqrt_four_sum", 5],
    [fiveLinear, "16-x", "sqrt_five_sum", 5],
    [fiveLinear, "sqrt(226-x)", "sqrt_five_sum", 6, 226],
  ]) {
    for (const [op, expected] of Object.entries({
      "=": [false, true, false], "!=": [true, false, true], "<": [true, false, false],
      "<=": [true, true, false], ">": [false, false, true], ">=": [false, true, true],
    })) {
      for (const swap of [false, true]) {
        const claim = swap ? `${target}${op}${sum}` : `${sum}${op}${target}`;
        const r = check(claim);
        assert.equal(r.method, method);
        assert.equal(r.relation, op);
        assert.equal(r.expression, claim);
        const [below, equal, above] = swap ? [...expected].reverse() : expected;
        const start = 2 * r.roots.indexOf(at(r, 0)) + 1, end = 2 * r.roots.indexOf(at(r, 1)) + 1;
        assert.ok(start > 0 && end > start);
        const truth = r.derivation.at(-2).truth.map(row => row[0]);
        const last = domainEnd ? 2 * r.roots.indexOf(at(r, domainEnd)) + 1 : truth.length - 1;
        assert.ok(last > end);
        assert.ok(truth.every((t, i) => t === (i < start || i > last ? null : i < end ? below : i === end ? equal : above)), claim);
        if (sum === fourLinear) {
          for (const x of [-15, -8, -3]) assert.equal(at(r, x).claim, null);
          if (target === "11-x") assert.equal(at(r, 11).claim, above);
          if (target.includes("/")) assert.equal(at(r, -1).claim, null);
          checkCrossing(r, [below, equal, above]);
        }
        const domains = r.derivation.filter(s => s.rule.startsWith("domain_"));
        assert.equal(new Set(domains.map(s => s.rule)).size, guards);
        if (sum === fiveLinear) {
          assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
          assert.equal(r.derivation.filter(s => s.rule === method).length, 1);
          assert.equal(compile(domains.find(s => s.rule === "domain_k").result).evaluate({ x: [-24, 1] }).n, 0n);
          if (domainEnd) assert.equal(compile(domains.find(s => s.rule === "domain_j").result).evaluate({ x: [226, 1] }).n, 0n);
          else assert.ok(!domains.some(s => s.rule === "domain_j"));
        }
      }
    }
  }
  for (const claim of ["sqrt(x^2)+sqrt(1)+sqrt(1)=x+2", "sqrt(9*x)=sqrt(x)+sqrt(x)+sqrt(x)"]) {
    const r = check(claim);
    const zero = r.roots.indexOf(at(r, 0));
    assert.ok(zero >= 0);
    assert.ok(r.derivation.at(-2).truth.every(([t], i) => (t === true) === (i >= 2 * zero + 1)));
  }
  assert.deepEqual(check("sqrt(x)+sqrt(0)+sqrt(0)≠sqrt(x)").solutionCells, []);
  assert.deepEqual(points(check("sqrt(x)+sqrt(x)+sqrt(x)=0")), [["0", "1"]]);
  const irrational = check("sqrt(x^2)+sqrt(1)+sqrt(1)=sqrt(10)");
  assert.ok(irrational.rootPolynomial && irrational.solutionCells.length === 2);
  assert.ok(irrational.solutionCells.every(c => irrational.roots.find(r => r.id === c.root).lower));
});

test("G161: signed chains keep input order, signs, normalized syntax and original IDs", () => {
  for (let n = 3; n <= 5; n++) {
    for (let mask = 0; mask < 2 ** n; mask++) {
      const signs = Array.from({ length: n }, (_, i) => mask & (1 << i) ? -1 : 1);
      const sum = signs.map((s, i) => `${s < 0 ? "-" : i ? "+" : ""}sqrt(x+${i})`).join("");
      const parsed = compoundCompiler()(`-1≤${sum}`);
      assert.deepEqual(parsed.rootSigns, mask ? signs : undefined);
      assert.deepEqual(parsed.operands.map(o => o.source), [...signs.map((_, i) => `x+${i}`), "-1"]);
      assert.equal(parsed.pairOnRight, true);
    }
  }
  const claim = " - sqrt ((x)) - sqrt(1) - sqrt(4) ≥ -3 ";
  const parsed = compoundCompiler()(claim);
  assert.equal(parsed.normalized, "-sqrt(x) - sqrt(1) - sqrt(4) >= (-3)");
  const r = check(claim);
  assert.equal(r.expression, claim);
  const repeat = text => compoundSolve({ problem: problem(text), problemId: r.problemId });
  assert.equal(repeat("-sqrt(x)-sqrt(1)-sqrt(4)>=-3").problemId, r.problemId);
  for (const text of [
    "-sqrt(x)+sqrt(1)-sqrt(4)>=-3", "-sqrt(1)-sqrt(x)-sqrt(4)>=-3", "-3<=-sqrt(x)-sqrt(1)-sqrt(4)",
    "sqrt(x)+sqrt(1)+sqrt(4)<=3", "-sqrt(x)-sqrt(1)-sqrt(4)>-3", "-sqrt(x)-sqrt(1)-sqrt(4)>=-6/2",
  ]) assert.throws(() => repeat(text), /problemId/);
  const grouped = compoundCompiler()(`- (${tripleLinear}) ≠ -6`);
  assert.deepEqual(grouped.rootSigns, [-1, -1, -1]);
  assert.equal(grouped.normalized, "-(sqrt(x) + sqrt((x + 3)) + sqrt((x + 8))) != (-6)");
});

test("G161: negated sums reverse order only privately, including residuals, poles and missing zeros", () => {
  for (const [sum, target, method] of [
    [tripleLinear, "6", "sqrt_triple_sum"], [fourLinear, "10-x", "sqrt_four_sum"],
    [fiveLinear, "16-x", "sqrt_five_sum"], [fiveCopies, fiveTarget, "sqrt_five_sum"],
  ]) {
    const flat = "-" + sum.replaceAll("+sqrt", "-sqrt");
    for (const [op, reversed] of [["=", "="], ["≠", "!="], ["<", ">"], ["≤", ">="], [">", "<"], ["≥", "<="]]) {
      const unsigned = check(`${sum}${reversed}${target}`);
      for (const claim of [`-(${sum})${op}-(${target})`, `-(${target})${reversed}${flat}`]) {
        const r = check(claim);
        assert.equal(r.method, method);
        assert.equal(r.expression, claim);
        assert.deepEqual(r.derivation.at(-2).truth, unsigned.derivation.at(-2).truth);
        assert.deepEqual(r.solutionCells, unsigned.solutionCells);
        assert.deepEqual(r.roots, unsigned.roots);
        assert.match(r.derivation.find(s => s.rule === "radical_sign").reason, /Negate both sides.*reverse/);
      }
    }
  }
  const high = "-(sqrt(x^18)+sqrt(1)+sqrt(4))";
  const pruned = check(`${high}<x^2*(1/x)^0`, { assumptions: ["x>1"] });
  assert.equal(at(pruned, 0).claim, null);
  assert.equal(at(pruned, 1).claim, true);
  assert.deepEqual(pruned.solutionCells, [interval(at(pruned, 1).id)]);
  assert.match(check(`${high}<x^2`, { assumptions: ["x>1"] }, "unsupported").reason, /degree exceeds 32/);
  assert.deepEqual(points(check(`-(${fiveCopies})=0`)), [["0", "1"]]);
  assert.deepEqual(check(`-(${fiveCopies})=-5*(x-1)/(x-1)`).solutionCells, []);
});

test("G161: signed crossings compare the true order, including negative targets and reflected domains", () => {
  for (const [chain, target, direction] of [
    ["sqrt(x)-sqrt(5-x)-sqrt(10-x)", -4, 1],
    ["-sqrt(x)+sqrt(5-x)-sqrt(x+8)+sqrt(17-x)", 2, -1],
    ["sqrt(x)-sqrt(5-x)+sqrt(x+8)-sqrt(17-x)-sqrt(26-x)", -7, 1],
  ]) {
    for (const [op, ascii, holds] of [
      ["=", "=", s => !s], ["≠", "!=", s => s !== 0], ["<", "<", s => s < 0],
      ["≤", "<=", s => s <= 0], [">", ">", s => s > 0], ["≥", ">=", s => s >= 0],
    ]) {
      for (const swap of [false, true]) {
        const claim = swap ? `${target}${op}${chain}` : `${chain}${op}${target}`;
        const r = check(claim);
        assert.equal(r.method, "sqrt_signed_sum");
        assert.equal(r.relation, ascii);
        assert.equal(r.derivation.some(s => s.rule === "radical_sign"), false);
        const index = n => 2 * r.roots.indexOf(at(r, n)) + 1;
        const start = index(0), contact = index(1), end = index(5);
        assert.ok(start > 0 && start < contact && contact < end);
        const expected = sign => holds(sign * direction * (swap ? -1 : 1));
        const cut = compile(r.derivation.find(s => s.rule === r.method).result);
        for (const x of [0, 1, 2]) assert.equal(cut.evaluate({ x: [x, 1] }).holds, expected(x - 1));
        assert.deepEqual(r.derivation.at(-2).truth, Array.from({ length: r.cellCount }, (_, i) =>
          [i < start || i > end ? null : expected(i - contact)]));
      }
    }
  }
  assert.deepEqual(points(check("sqrt(-x)-sqrt(5+x)-sqrt(10+x)=-4")), [["-1", "1"]]);
  assert.deepEqual(points(check("sqrt(x)-sqrt(1-x)+sqrt(x+4)≤1")), [["0", "1"]]);
  const ratio = check("2/x-6>=sqrt(x)-sqrt(5-x)-sqrt(10-x)");
  assert.equal(at(ratio, 0).claim, null);
  const zero = ratio.roots.find(row => row.point?.join("/") === "1/3");
  assert.equal(zero.claim, true);
  assert.deepEqual(ratio.solutionCells, [
    interval(at(ratio, 0).id, zero.id), { kind: "root", root: zero.id },
    interval(zero.id, at(ratio, 1).id), { kind: "root", root: at(ratio, 1).id },
  ]);
});

test("G161: mixed crossing replay keeps raw holes and ineligible cells; unsupported cases stay open", () => {
  const chain = "sqrt(x*(x-2)/(x-2))-sqrt(5-x)-sqrt(10-x)";
  const claim = `${chain}>=-4*(1/(x-3))^0`;
  const extra = { assumptions: ["x>1", "1/(x-4)!=0"] };
  const r = check(claim, extra);
  assert.deepEqual([at(r, 1).claim, ...at(r, 1).assumptions], [true, false, true]);
  for (const n of [2, 3]) assert.equal(at(r, n).claim, null);
  assert.deepEqual([at(r, 4).claim, ...at(r, 4).assumptions], [true, true, null]);
  assert.deepEqual(r.solutionCells, [1, 2, 3, 4].map(n => interval(at(r, n).id, at(r, n + 1).id))
    .concat({ kind: "root", root: at(r, 5).id }));
  for (const spec of [problem(claim), problem(`${chain}>=-4`, extra), problem(claim.replace("*(x-2)/(x-2)", ""), extra)]) {
    assert.throws(() => compoundSolve({ problem: spec, problemId: r.problemId }), /problemId/);
  }
  const removed = check(`${chain}=-4*(x-1)/(x-1)`);
  assert.equal(at(removed, 1).claim, null);
  assert.deepEqual(removed.solutionCells, []);
  const uncertified = check("sqrt(x^3)-sqrt(1)+sqrt(4)=-1", { assumptions: ["x>0"] }, "unsupported");
  assert.match(uncertified.reason, /signed-root crossing/);
  for (const text of [
    "-sqrt(x)-sqrt(1)=0", "-(sqrt(x)+sqrt(1))=0", "-(sqrt(x)+sqrt(1))+sqrt(4)=0",
    "-(sqrt(x)+sqrt(1)+sqrt(4))*(1)=0", "-(sqrt(x)+sqrt(1)+sqrt(4))=sqrt(9)",
    "sqrt(x)-sqrt(sqrt(1))+sqrt(4)=0", "sqrt(x)-sqrt(1)+sqrt(4)=sqrt(1)+sqrt(4)",
    "sqrt(x)-sqrt(1)+sqrt(4)=1/2x", "-sqrt(x)+sqrt(1)-sqrt(4)+sqrt(9)+sqrt(16)-sqrt(25)=0",
  ]) check(text, {}, "unsupported");
});

const signedTriple = "sqrt(x)+sqrt(x+1)-sqrt(4-x)";

test("G165: both residual paths reject corrupt sign vectors and operand shapes before building cuts", () => {
  const { operands, rootSigns } = compoundCompiler()("sqrt(x)-sqrt(4-x)+sqrt(1)=0");
  const [a, b, c, w] = operands;
  for (const build of [signedResidual, signedResidualReplay]) {
    const cuts = [];
    const read = build(operands, rootSigns, "x", arithmetic(), numerator =>
      cuts.push({ variables: ["x"], numerator, denominator: term(1n), guardPolynomials: [] }) - 1);
    const atTwo = realPartition([...cuts, compile("x=2")]).find(row => row.truth.at(-1));
    assert.equal(read(atTwo.signs), 1); // Omitting sqrt(1) would incorrectly give equality.
    const reject = (raw, signs) => assert.throws(
      () => build(raw, signs, "x", arithmetic(), () => assert.fail("Unexpected cut")),
      /bounded signed residual/);
    for (const signs of [[1, -1], [1, -1, 1, 1], [1, -1, 0], [1, -1, 2], [1, -1, "1"], [1, , 1], [1, 1, 1]]) {
      reject(operands, signs);
    }
    reject([a, b, w], [1, -1]);
    for (const raw of [[a, b, w, w], [a, b, c, c], [a, b, { ...c, nested: true }, w], [a, b, , w], [a, b, null, w]]) {
      reject(raw, rootSigns);
    }
    const huge = "2^32*2^32*2^24";
    for (const text of [`sqrt(x/(${huge}))-sqrt(4-x)+sqrt(1)=0`, `sqrt(x)-sqrt(4-x)+sqrt(1)=1/(x+${huge})`]) {
      reject(compoundCompiler()(text).operands, rootSigns);
    }
  }
});

test("G165: the conjugate norm cuts both roots but only the smaller one is equality", () => {
  for (const reflected of [false, true]) {
    const sum = reflected ? signedTriple.replaceAll("x", "(-x)") : signedTriple;
    for (const [op, holds] of [
      ["=", s => !s], ["≠", s => s !== 0], ["<", s => s < 0],
      ["≤", s => s <= 0], [">", s => s > 0], ["≥", s => s >= 0],
    ]) for (const swap of [false, true]) {
      const r = check(swap ? `0${op}${sum}` : `${sum}${op}0`);
      assert.equal(r.method, "sqrt_signed_sum");
      const step = r.derivation.find(s => s.rule === r.method);
      assert.match(step.reason, /^Signed residual:.*not sufficient/);
      assert.equal(step.result, reflected ? "5*x^2+22*x+9=0" : "5*x^2-22*x+9=0");
      assert.equal(r.roots.filter(t => !t.point).length, 2);
      // Roots in increasing x: -1, 0, (11-2sqrt(19))/5, (11+2sqrt(19))/5, 4.
      const order = [null, null, null, -1, -1, 0, 1, 1, 1, 1, null];
      if (reflected) order.reverse();
      assert.deepEqual(r.derivation.at(-2).truth, order.map(s => [s === null ? null : holds(swap ? -s : s)]));
    }
  }
});

test("G165: rational slopes and targets, repeated roots and square constants preserve principal order", () => {
  for (const [claim, lo, hi] of [
    [`${signedTriple}=-1/2`, 0, 1], [`${signedTriple}=1`, 1, 2],
    [`${signedTriple}=2-x`, 1, 2], [`${signedTriple}=1/(x+1)`, 0, 1],
    ["sqrt(-x/(-2))+sqrt((x+1)/3)-sqrt((4-x)/5)=0", 0, 1],
    [`${signedTriple}-sqrt(6-x)=0`, 2, 3],
    [`${signedTriple}-sqrt(6-x)+sqrt(x+2)=0`, 0, 1],
    [`${signedTriple}-sqrt(4-x)+sqrt(1)=1`, 1, 2],
    [`${signedTriple}+sqrt(9/4)-sqrt(1)=1/2`, 0, 1],
  ]) {
    const r = check(claim, { assumptions: [`x>${lo}`, `x<${hi}`] });
    const contacts = r.roots.filter(t => t.claim);
    assert.equal(contacts.length, 1, claim);
    assert.ok(contacts[0].lower && contacts[0].upper);
    assert.deepEqual(r.solutionCells, [{ kind: "root", root: contacts[0].id }]);
  }
});

test("G165: cancellation cannot fill irrational holes, hidden guards or assumption poles", () => {
  const factor = "(5*x^2-22*x+9)";
  for (const claim of [
    `${signedTriple}=0/${factor}`, `${signedTriple.replace("(x)", `(x*${factor}/${factor})`)}=0`,
  ]) {
    const r = check(claim);
    assert.deepEqual(r.roots.filter(t => !t.point).map(t => t.claim), [null, null]);
    assert.deepEqual(r.solutionCells, []);
  }
  const guarded = "sqrt(x*(2-x)/(2-x))+sqrt(x+1)-sqrt(4-x)>=0*(1/(x-3))^0";
  const r = check(guarded, { assumptions: ["x>1", "1/(x-1)!=0"] });
  assert.equal(at(r, 2).claim, null);
  assert.equal(at(r, 3).claim, null);
  assert.deepEqual([at(r, 1).claim, ...at(r, 1).assumptions], [true, false, null]);
  assert.deepEqual(r.roots.find(t => !t.point).assumptions, [false, true]);
  assert.equal(r.roots.find(t => !t.point).claim, true);
});

test("G166: independent irrational crossings either side of a pole, including the excluded branch", () => {
  const anchored = check("sqrt(x)+sqrt(x)-sqrt(5-x)=2+2/(x-2)");
  assert.deepEqual(points(anchored), [["1", "1"], ["4", "1"]]);
  assert.equal(at(anchored, 2).claim, null);
  assert.doesNotMatch(anchored.derivation.find(s => s.rule === anchored.method).reason, /^Signed residual:/);
  for (const reflected of [false, true]) {
    const orient = text => reflected ? text.replaceAll("x", "(-x)") : text;
    const spec = { assumptions: [orient("x<2")] };
    const eq = check(orient(`${signedTriple}=1/(x-2)`), spec);
    const hits = eq.roots.filter(t => t.claim);
    assert.equal(hits.length, 2);
    assert.ok(hits.every(t => t.lower && t.upper));
    assert.deepEqual(hits.map(t => t.assumptions[0]), [!reflected, reflected]);
    assert.deepEqual(eq.solutionCells, [{ kind: "root", root: hits[Number(reflected)].id }]);
    const r = check(orient("(-1)/(2-x)<=" + signedTriple), spec);
    const index = t => 2 * eq.roots.indexOf(t) + 1;
    const pole = index(at(eq, reflected ? -2 : 2));
    const [a, b] = hits.map(index);
    assert.ok(a < pole && pole < b);
    const start = index(at(eq, reflected ? -4 : 0)), end = index(at(eq, reflected ? 0 : 4));
    assert.deepEqual(r.derivation.at(-2).truth.map(t => t[0]), Array.from({ length: r.cellCount }, (_, i) =>
      i < start || i > end || i === pole ? null : reflected ? i <= a || (i > pole && i <= b) : (i >= a && i < pole) || i >= b));
  }
});

const shiftedRoot = "sqrt(x)+sqrt(4)-sqrt(1)";
const tripleContact = "(4*x+4)/(x+3)";
const arch = "sqrt(x)+sqrt(5-x)-sqrt(1)";
const tangent = "(3*x+5)/(x+3)";

test("G169/G170: three crossings, a triple crossing and a touch keep their own signs in both orientations", () => {
  // With t=sqrt(x), clearing the positive denominators gives (t-1)(t-2)(t-3)
  // and (t-1)^3. The third comparison instead stays negative on both sides.
  for (const [sum, target, contacts, order] of [
    [shiftedRoot, "(7*x+17)/(x+11)", [1, 4, 9], [-1, -1, 0, 1, 0, -1, 0, 1]],
    [shiftedRoot, tripleContact, [1], [-1, -1, 0, 1]],
    [arch, tangent, [1], [-1, -1, 0, -1, -1, null]],
  ]) {
    for (const reflected of [false, true]) for (const swap of [false, true]) {
      for (const [op, holds] of [
        ["=", s => !s], ["≠", s => s !== 0], ["<", s => s < 0],
        ["≤", s => s <= 0], [">", s => s > 0], ["≥", s => s >= 0],
      ]) {
        const claim = swap ? `${target}${op}${sum}` : `${sum}${op}${target}`;
        const r = check(reflected ? claim.replaceAll("x", "(-x)") : claim);
        const step = r.derivation.find(s => s.rule === "sqrt_signed_sum");
        assert.match(step.reason, /^Signed residual:.*necessary for equality, not sufficient.*repeated norm zeros.*sign flip/);
        const signs = [null, null, null, null, null, ...order]; // pole, target zero, then x=0
        if (reflected) signs.reverse();
        assert.deepEqual(r.derivation.at(-2).truth, signs.map(s => [s === null ? null : holds(swap ? -s : s)]));
        if (op === "=") {
          const roots = reflected ? contacts.map(x => -x).reverse() : contacts;
          assert.deepEqual(points(r), roots.map(x => [String(x), "1"]));
          if (target === tripleContact && !reflected) assert.equal(step.result, "-x^3+3*x^2-3*x+1=0");
        }
      }
    }
  }
});

test("G169: opposed slopes give two irrational crossings, but conjugate equality alone gives none", () => {
  const sum = "sqrt(x)+sqrt(4-x)-sqrt(1)";
  for (const [chain, target] of [
    [sum, "3/2"], ["sqrt(x)+sqrt(4-x)+sqrt(1)-sqrt(4)", "3/2"],
    ["sqrt(x)+sqrt(x)+sqrt(4-x)+sqrt(4-x)-sqrt(4)", "3"],
  ]) {
    const r = check(`${chain}=${target}`);
    assert.equal(r.derivation.find(s => s.rule === "sqrt_signed_sum").result, "64*x^2-256*x+81=0");
    const roots = r.roots.filter(t => !t.point);
    assert.equal(roots.length, 2);
    assert.deepEqual(r.solutionCells, roots.map(t => ({ kind: "root", root: t.id })));
    assert.deepEqual(check(`${chain}>${target}`).solutionCells, [interval(roots[0].id, roots[1].id)]);
  }
  const extra = check(`${sum}=-1`);
  assert.equal(at(extra, 2).claim, false);
  assert.deepEqual(extra.solutionCells, []);
  assert.deepEqual(check("sqrt(x)+sqrt(4-x)-sqrt(2-x)=0").solutionCells, []);
  assert.deepEqual(check(`${signedTriple}=1/(2-x)`).solutionCells, []);
  const affine = check(`${signedTriple}=x`, { assumptions: ["x>3", "x<4"] });
  assert.equal(affine.solutionCells.length, 1);
  assert.ok(affine.roots.find(t => t.claim).lower);
});

test("G169: dependent fields with a nonzero norm reject the conjugate at 1/18", () => {
  const r = check("sqrt(8*x)-sqrt(2*x)+sqrt(1)=2");
  assert.equal(r.derivation.find(s => s.rule === "sqrt_signed_sum").result, "36*x^2-20*x+1=0");
  assert.equal(r.roots.find(t => t.point?.join("/") === "1/18").claim, false);
  assert.deepEqual(points(r), [["1", "2"]]);
});

test("G170: repeated contacts cannot fill assumption poles or removable holes", () => {
  for (const [sum, target] of [[shiftedRoot, tripleContact], [arch, tangent]]) {
    const excluded = check(`${sum}=${target}`, { assumptions: ["1/(x-1)!=0"] });
    assert.deepEqual([at(excluded, 1).claim, ...at(excluded, 1).assumptions], [true, null]);
    assert.deepEqual(excluded.solutionCells, []);
    for (const claim of [
      `${sum.replace("(x)", "(x*(x-1)/(x-1))")}=${target}`, `${sum}=${target}*(x-1)/(x-1)`,
    ]) {
      const r = check(claim);
      assert.equal(at(r, 1).claim, null);
      assert.deepEqual(r.solutionCells, []);
    }
  }
});

test("G170: only 7+4sqrt(3) touches, and the order changes at the pole, not the touch", () => {
  const sum = "sqrt(x)-sqrt(27)+sqrt(1)", target = "(x-19)/(x-3)", factor = "(x^2-14*x+1)";
  const extra = { assumptions: [`${factor}=0`, "x>3"] };
  const eq = check(`${sum}=${target}`, extra);
  const pair = eq.roots.filter(t => t.assumptions[0]);
  assert.deepEqual(pair.map(t => [t.claim, t.assumptions[1]]), [[false, false], [true, true]]);
  assert.deepEqual(eq.solutionCells, [{ kind: "root", root: pair[1].id }]);
  const index = t => 2 * eq.roots.indexOf(t) + 1;
  const zero = index(at(eq, 0)), pole = index(at(eq, 3)), touch = index(pair[1]);
  assert.ok(zero < pole && pole < touch);
  const above = check(`${sum}>${target}`, extra);
  assert.deepEqual(above.derivation.at(-2).truth.map(t => t[0]), Array.from({ length: eq.cellCount }, (_, i) =>
    i < zero || i === pole ? null : i > pole && i !== touch));
  const removed = check(`${sum}=${target}*${factor}/${factor}`, extra, "incomplete");
  assert.equal(removed.emptyDomain, true);
  assert.deepEqual(removed.roots.filter(t => t.assumptions[0]).map(t => t.claim), [null, null]);
  assert.deepEqual(removed.solutionCells, []);
});

test("G165/G169: a residual never bypasses nonemptiness, reduced shape or chart limits", () => {
  for (const text of [
    "sqrt(x)+sqrt(1)-sqrt(-1-x)=0",
    "sqrt(x)+sqrt(1)-sqrt(-1)=0", "sqrt(1)+sqrt(3)-sqrt(2)=x",
    "sqrt(x/(x+1))+sqrt(x+1)-sqrt(4-x)=0",
    `${signedTriple}=x^3`, `${signedTriple}=1/(x^2-2)`, `${signedTriple}=2^32*2^32*2^24`,
    "sqrt(2^32*2^32*2^24*x)+sqrt(x+1)-sqrt(4-x)=0",
  ]) check(text, { assumptions: ["x>0"] }, "unsupported");
  assert.match(check(`${signedTriple}=0`, { assumptions: ["x^25!=2"] }, "unsupported").reason, /union degree exceeds 24/);
});

test("G174: negative constant divisors preserve both absolute-value touches in either orientation", () => {
  const sum = "sqrt((-x^2)/(-4))+sqrt(4)-sqrt(1)", target = "(-x^2-5)/(-4)";
  // S-W = -(|x|-1)^2/4, including the crease at zero.
  for (const swap of [false, true]) for (const [op, holds] of [
    ["=", s => !s], ["≠", s => s !== 0], ["<", s => s < 0],
    ["≤", s => s <= 0], [">", s => s > 0], ["≥", s => s >= 0],
  ]) {
    const r = check(swap ? `${target}${op}${sum}` : `${sum}${op}${target}`);
    const step = r.derivation.find(t => t.rule === "sqrt_signed_sum");
    assert.match(step.reason, /^Signed residual:/);
    assert.equal(step.result, "4*x^4-8*x^2+4=0");
    assert.deepEqual(r.roots.map(t => t.point), [["-1", "1"], ["0", "1"], ["1", "1"]]);
    assert.deepEqual(r.derivation.at(-2).truth, [-1, 0, -1, -1, -1, 0, -1].map(s => [holds(swap ? -s : s)]));
  }
});

test("G174: exact quadratic domains retain isolated points and both disconnected components", () => {
  const isolated = "sqrt(x^2-2)+sqrt(2-x^2)-sqrt(1)=-1";
  const pair = check(isolated, { assumptions: ["x>0"] });
  assert.deepEqual(pair.roots.filter(t => !t.point).map(t => [t.claim, ...t.assumptions]), [[true, false], [true, true]]);
  assert.deepEqual(pair.solutionCells, [{ kind: "root", root: pair.roots.at(-1).id }]);
  const excluded = check("sqrt(-(x-1)^2)+sqrt(4)-sqrt(1)=1", { assumptions: ["x!=1"] }, "incomplete");
  assert.deepEqual(excluded.derivation.at(-2).truth, [[null, true], [true, false], [null, true]]);
  for (const suffix of ["=2", "-sqrt(1)=1", "+sqrt(1)-sqrt(1)=2"]) {
    const r = check(`sqrt(x^2-1)+sqrt(9-x^2)-sqrt(1)${suffix}`);
    assert.deepEqual(r.derivation.at(-2).truth.map(t => t[0]),
      [null, false, false, true, false, true, false, false, null, false, false, true, false, true, false, false, null]);
    assert.equal(r.solutionCells.length, 4);
    assert.ok(r.roots.filter(t => t.claim).every(t => t.lower && t.upper));
  }
});

test("G174: affine, fractional and quadratic targets reject conjugates even off the eligible domain", () => {
  const inactive = checkSignedChart("Affine", "sqrt(x^2)-sqrt(1)+sqrt(4)=-1", { assumptions: ["x>0"] },
    [0], (i, zero) => [false, i > zero]);
  for (const n of [-2, 2]) assert.equal(at(inactive, n), undefined);
  assert.deepEqual(inactive.solutionCells, []);
  const fake = check("sqrt((3*x^2+4)/4)-sqrt(1)+sqrt(4)=-1", { assumptions: ["x>0"] });
  assert.match(fake.derivation.find(s => s.rule === fake.method).reason, /^Signed residual:/);
  assert.deepEqual([-2, 2].map(n => [at(fake, n).claim, ...at(fake, n).assumptions]), [[false, false], [false, true]]);
  assert.deepEqual(fake.solutionCells, []);
  const pole = check("sqrt(x^2)+sqrt(1)-sqrt(1)=1/x");
  assert.match(pole.derivation.find(s => s.rule === pole.method).reason, /^Signed residual:/);
  assert.deepEqual([-1, 0, 1].map(n => at(pole, n).claim), [false, null, true]);
  assert.deepEqual(points(pole), [["1", "1"]]);
  const affine = checkSignedChart("Affine", "sqrt((t-2)^2)+sqrt(1)-sqrt(1)=2*t", { variables: ["t"] },
    ["2/3"], (i, hit) => [i === hit]);
  assert.deepEqual(points(affine), [["2", "3"]]);
  const quadratic = check(`${signedTriple}=x^2`, { assumptions: ["x>0"] });
  assert.equal(quadratic.roots.filter(t => !t.point && t.claim === false).length, 4);
  assert.deepEqual(quadratic.solutionCells, []);
});

test("G174: reduction keeps canceled quadratic holes, hidden guards and assumption poles distinct", () => {
  const sum = "sqrt(x^2*(x-1)/(x-1)*(1/(x-2))^0)+sqrt(4)-sqrt(1)";
  const r = check(`${sum}=(x^2+1)*(x+1)/(x+1)`, { assumptions: ["1/x!=0"] });
  assert.deepEqual([-1, 0, 1, 2].map(n => [at(r, n).claim, ...at(r, n).assumptions]),
    [[null, true], [true, null], [null, true], [null, true]]);
  assert.deepEqual(r.solutionCells, []);
  const held = check("sqrt(-(x-1)^2)+sqrt(4)-sqrt(1)=1*(1/(x-1))^0", {}, "incomplete");
  assert.deepEqual(held.derivation.at(-2).truth, [[null], [null], [null]]);
});

test("G174: an overlong norm can lose positive content only within the existing parser and chart limits", () => {
  const scaled = d => `sqrt((x^2+x+1)/${d*d})+sqrt((x^2-x+3)/${d*d})-sqrt((x^2+x+5)/${d*d})>=(x^2+x+1)/${d}`;
  const base = check(scaled(1)), large = check(scaled(10001));
  const norm = r => r.derivation.find(t => t.rule === "sqrt_signed_sum").result;
  assert.equal(norm(large), norm(base));
  assert.deepEqual(large.derivation.at(-2).truth, base.derivation.at(-2).truth);
  assert.deepEqual(large.solutionCells, base.solutionCells);
  assert.match(check(scaled(10000), {}, "unsupported").reason, /192 tokens/);
  assert.match(check("sqrt(x^2+x+1)+sqrt(x^2-x+3)-sqrt(x^2+x+5)=(x^2+x+1)/100000", {}, "unsupported").reason,
    /512 characters/);
  assert.match(check("sqrt(x^2+1)+sqrt(x^2+2)-sqrt(x^2+3)+sqrt(x^2+4)-sqrt(x^2+5)=0", {}, "unsupported").reason,
    /union degree exceeds 24/);
});

test("G174: both paths enforce the reduced 88-bit, degree, variation and common-domain conditions", () => {
  const huge = "2^32*2^32*2^24";
  assert.deepEqual(points(check(`sqrt((${huge}-1)*x^2)+sqrt(1)-sqrt(1)=0`)), [["0", "1"]]);
  for (const text of [
    `sqrt(${huge}*x^2)+sqrt(1)-sqrt(1)=0`, `sqrt(x^2)+sqrt(1)-sqrt(1)=${huge}*x^2`,
    `sqrt(x^2/(${huge}))+sqrt(1)-sqrt(1)=1`, `sqrt(x^2)+sqrt(1)-sqrt(1)=x^2/(${huge})`,
    "sqrt(x^2/(x+1))+sqrt(1)-sqrt(1)=0", "sqrt(1/(x^2+1))+sqrt(1)-sqrt(1)=0",
    "sqrt(x^2)+sqrt(1)-sqrt(1)=(x^2+1)/(x+1)", "sqrt(x^2)+sqrt(1)-sqrt(1)=1/(x^2+1)",
    "sqrt(1)+sqrt(2)-sqrt(3)=x^2",
    "sqrt(x^2-2)+sqrt(1-x^2)-sqrt(1)=0", "sqrt(-x^2-1)+sqrt(4)-sqrt(1)=0",
  ]) {
    assert.match(check(text, { assumptions: ["x>0"] }, "unsupported").reason, /bounded signed residual/);
    const { operands, rootSigns } = compoundCompiler()(text);
    for (const build of [signedResidual, signedResidualReplay]) {
      assert.throws(() => build(operands, rootSigns, "x", arithmetic(), () => 0), /bounded signed residual/);
    }
  }
});

test("G178: finite signed orders use the original Möbius denominator in both orientations", () => {
  const y = "(x-2605)", target = `(5*${y}-1)/${y}`;
  const sum = `sqrt(${y}^2-1)-sqrt(1-${y}^2)+sqrt(6+3*${y})-sqrt(11+5*${y})+sqrt(18+7*${y})`;
  // At -1 the sum is below 6; at +1 it is 3-4+5 = 4. No interval is defined.
  for (const swap of [false, true]) for (const [op, below, equal, above] of [
    ["=", false, true, false], ["!=", true, false, true], ["<", true, false, false],
    ["<=", true, true, false], [">", false, false, true], [">=", false, true, true],
  ]) {
    const r = check(swap ? `${target}${op}${sum}` : `${sum}${op}${target}`);
    const expected = [swap ? above : below, equal];
    assert.equal(r.eligibleCellCount, 2);
    assert.deepEqual([2604, 2606].map(n => at(r, n).claim), expected);
    assert.deepEqual(r.derivation.at(-2).truth.map(row => row[0]).filter(v => v !== null), expected);
    assert.deepEqual(points(r), [["2604", "1"], ["2606", "1"]].filter((_, i) => expected[i]));
  }
});

test("G178: a quadratic target separates irrational conjugates even when the tie is excluded", () => {
  const y = "(x-2611)";
  const sum = `sqrt(${y}^2-2)-sqrt(2-${y}^2)+sqrt((${y}+1)^2)-sqrt(2*(${y}+1)^2)`;
  // (1-sqrt(2))*|1+y| equals -1 only for y=+sqrt(2).
  const r = check(`${y}^2/(-2)=${sum}`, { assumptions: ["x<2611"] });
  const pair = r.roots.filter(t => t.claim !== null);
  assert.ok(r.rootPolynomial && pair.every(t => !t.point && t.lower && t.upper));
  assert.deepEqual(pair.map(t => [t.claim, ...t.assumptions]), [[false, true], [true, false]]);
  assert.equal(r.eligibleCellCount, 1);
  assert.deepEqual(r.solutionCells, []);
});

test("G178: a tangency and original holes leave only the defined singleton", () => {
  const y = "(x-2617)";
  const single = check(`sqrt(-${y}^2)+sqrt(9+${y})-sqrt(4-${y})=${y}^2+1`);
  assert.equal(single.eligibleCellCount, 1);
  assert.deepEqual(points(single), [["2617", "1"]]);
  const target = `(2*${y}+1)/${y}`, hole = "(x-2616)";
  for (const [factor, guard] of [[`*${hole}/${hole}`, ""], ["", `*(1/${hole})^0`]]) {
    const r = check(`sqrt((${y}^2-1)${factor})-sqrt(1-${y}^2)+sqrt(5+4*${y})=${target}${guard}`);
    assert.equal(at(r, 2616).claim, null);
    assert.equal(r.eligibleCellCount, 1);
    assert.deepEqual(points(r), [["2618", "1"]]);
  }
});

test("G179: duplicate cancellation preserves the finite domain and principal order despite a zero norm", () => {
  const f = "(x-2621)*(x-2627)", y = "(x-2624)";
  const sum = `sqrt(${f})-sqrt(${f})+sqrt(-${f})-sqrt(-${f})+sqrt(${y}^2)`;
  const r = check(`${sum}=${y}`);
  assert.match(r.derivation.find(s => s.rule === r.method).reason, /^Finite signed domain:/);
  assert.deepEqual([2621, 2627].map(n => at(r, n).claim), [false, true]);
  assert.deepEqual(points(r), [["2627", "1"]]);
  const excluded = check(`${sum}=${y}`, { assumptions: ["1/(x-2627)>0"] }, "incomplete");
  assert.deepEqual([2621, 2627].map(n => [at(excluded, n).claim, ...at(excluded, n).assumptions]),
    [[false, false], [true, null]]);
  assert.equal(excluded.emptyDomain, true);
  assert.equal(excluded.eligibleCellCount, 0);
  assert.deepEqual(excluded.solutionCells, []);
});

test("G179: assumptions cannot bypass reduced shape limits", () => {
  const y = "(x-2631)", pair = `sqrt(${y}^2-1)-sqrt(1-${y}^2)`;
  for (const claim of [
    `${pair}+sqrt(1/${y})=1`, `${pair}+sqrt(${y}^3)=1`,
    `${pair}+sqrt(${y}^2)=${y}^3`, `${pair}+sqrt(${y}^2)=2^32*2^32*2^24`,
  ]) check(claim, { assumptions: ["x=2632"] }, "unsupported");
});

// Locate semantic boundaries independently of incidental domain or elimination cuts.
function checkSignedChart(route, claim, extra, boundaries, expected) {
  const r = check(claim, extra);
  assert.equal(r.method, "sqrt_signed_sum");
  const steps = r.derivation.filter(s => s.rule === r.method);
  assert.equal(steps.length, 1);
  const { pairOnRight, relation } = compoundCompiler()(claim);
  const reverse = { "=": "=", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };
  const compare = pairOnRight ? reverse[relation] : relation;
  assert.ok(steps[0].reason.startsWith(`${route} signed chart: S ${compare} W=N/D${route === "Affine" ? "." : ""}`));
  assert.ok(!("result" in steps[0]) && !r.reductions.some(s => s.rule === r.method));
  const cuts = boundaries.map(n => {
    const root = typeof n === "string" ? r.roots.find(t => t.point?.join("/") === n) : at(r, n);
    assert.ok(root, `Missing boundary ${n}`);
    return 2 * r.roots.indexOf(root) + 1;
  });
  const truth = Array.from({ length: r.cellCount }, (_, i) => expected(i, ...cuts));
  assert.deepEqual(r.derivation.at(-2).truth, truth);
  assert.deepEqual(r.roots.map(t => [t.claim, ...t.assumptions]), truth.filter((_, i) => i % 2));
  assert.deepEqual(r.solutionCells, truth.flatMap((row, i) => !row.every(v => v === true) ? [] : i % 2
    ? [{ kind: "root", root: r.roots[(i - 1) / 2].id }]
    : [interval(r.roots[i / 2 - 1]?.id, r.roots[i / 2]?.id)]));
  return r;
}

test("G182: zero norms need complete charts even when assumptions select a singleton", () => {
  const proportional = "sqrt(2*x)-sqrt(8*x)-sqrt(18*x)=0";
  const absolute = "sqrt(x^2)+sqrt(4)-sqrt(1)=x+1";
  const y = "(x-2631)", disconnected = `sqrt(${y}^2-1)-sqrt(${y}^2-1)+sqrt(${y}^2)=${y}`;
  for (const text of [proportional, absolute, disconnected]) {
    const { operands, rootSigns } = compoundCompiler()(text);
    for (const build of [signedResidual, signedResidualReplay]) {
      assert.throws(() => build(operands, rootSigns, "x", arithmetic(), () => 0), /bounded signed residual/);
    }
  }
  checkSignedChart("Complete", proportional, {}, [0], (i, zero) => [i < zero ? null : i === zero]);
  checkSignedChart("Affine", absolute, { assumptions: ["x>0"] }, [0], (i, zero) => [i >= zero, i > zero]);
  checkSignedChart("Complete", disconnected, { assumptions: ["x=2632"] }, [2630, 2632],
    (i, left, right) => [i <= left ? false : i < right ? null : true, i === right]);
});

const signedKink = "sqrt((x+2)^2)+sqrt((x-3)^2)-sqrt((2*x+2)^2)";
test("G182: a zero norm has an equality ray and an interior crossing away from any radicand zero", () => {
  // S-3 vanishes on x<=-2, is positive until 0, then negative.
  for (const swap of [false, true]) for (const [op, holds] of [
    ["=", s => !s], ["!=", s => s !== 0], ["<", s => s < 0],
    ["<=", s => s <= 0], [">", s => s > 0], [">=", s => s >= 0],
  ]) {
    checkSignedChart("Affine", swap ? `3${op}${signedKink}` : `${signedKink}${op}3`, {}, [-2, 0], (i, end, zero) => {
      const sign = i <= end ? 0 : Math.sign(zero - i);
      return [holds(swap ? -sign : sign)];
    });
  }
  // Three radicand zeros and the assumption fit; the internal crossing cannot be dropped.
  assert.match(check(`${signedKink}=3`, { assumptions: ["x^21!=2"] }, "unsupported").reason, /union degree exceeds 24/);
});

test("G182: four and five signed roots keep canceled holes, hidden guards and assumption poles", () => {
  const sum = "sqrt(x^2*(x-1)/(x-1))+sqrt(4)-sqrt(1)";
  for (const [route, suffix, target] of [
    ["Affine", "+sqrt(1)", "x+2"], ["Complete", "+sqrt(x^2+1)-sqrt(x^2+1)", "x+1"],
  ]) {
    const r = checkSignedChart(route, `${sum}${suffix}=(${target})*(1/(x-2))^0`, { assumptions: ["1/(x-3)!=0"] },
      [0, 1, 2, 3], (i, zero, hole, hidden, pole) => [i === hole || i === hidden ? null : i >= zero, i === pole ? null : true]);
    for (const n of [1, 2]) assert.ok(r.exclusions.includes(`(x - ${n}) != 0`));
  }
});

test("G186: expanded rational squares and coincident kinks retain closed identity intervals", () => {
  // 4(S-W) = |3x-2| + 3x-2, including the zero constant and a negative divisor.
  checkSignedChart("Affine", "sqrt((-9*x^2+12*x-4)/(-16))+sqrt(1/4)-sqrt(0)=(3*x-4)/(-4)",
    {}, ["2/3"], (i, end) => [i <= end]);

  // Off the two raw holes, |x+2| + |x-3| = 5 exactly on [-2,3].
  const sum = "sqrt((2*x+4)^2)-sqrt((x+2)^2)+sqrt((x-3)^2)-sqrt((x-1)/(x-1))";
  const r = checkSignedChart("Affine", `${sum}=4*(x+1)/(x+1)`, { assumptions: ["x!=0", "1/(x-2)!=0"] },
    [-2, -1, 0, 1, 2, 3], (i, left, target, omitted, hole, pole, right) =>
      [i === target || i === hole ? null : i >= left && i <= right, i !== omitted, i === pole ? null : true]);
  for (const guard of ["(x - 1) != 0", "(x + 1) != 0"]) assert.ok(r.exclusions.includes(guard));
});

test("G186: five distinct varying squares cut only active crossings against an affine target", () => {
  // For t=|x|, S is 6+t, 12-t, t on the pieces split by 3 and 6.
  // Each of the six branches meets W once; formal elimination has degree 32.
  const sum = "sqrt((x+6)^2)-sqrt((x+3)^2)+sqrt(x^2)-sqrt((x-3)^2)+sqrt((x-6)^2)";
  const hits = ["-45/7", "-27/5", "-9/7", "9/5", "27/7", "9/1"];
  const r = checkSignedChart("Affine", `${sum}<=(x+45)/6`, {}, hits, (i, a, b, c, d, e, f) =>
    [(a <= i && i <= b) || (c <= i && i <= d) || (e <= i && i <= f)]);
  assert.deepEqual(r.roots.map(t => t.point.join("/")), [
    "-45/1", hits[0], "-6/1", hits[1], "-3/1", hits[2], "0/1", hits[3], "3/1", hits[4], "6/1", hits[5],
  ]);
});

test("G186: irrational slopes, near-squares and non-affine targets stay on the residual path", () => {
  function residual(radicand, target) {
    const r = check(`sqrt(${radicand})+sqrt(1)-sqrt(1)=${target}`);
    const step = r.derivation.find(s => s.rule === "sqrt_signed_sum");
    assert.match(step.reason, /^Signed residual:/);
    assert.ok(step.result);
    return r;
  }
  const irrational = residual("2*x^2", "2");
  const pair = irrational.roots.filter(t => !t.point);
  assert.equal(pair.length, 2);
  assert.ok(pair.every(t => t.lower && t.upper && t.claim));
  assert.deepEqual(irrational.solutionCells, pair.map(t => ({ kind: "root", root: t.id })));
  assert.deepEqual(points(residual("x^2+x+1", "1")), [["-1", "1"], ["0", "1"]]);
  assert.deepEqual(points(residual("x^2", "x^2")), [["-1", "1"], ["0", "1"], ["1", "1"]]);
});

test("G186: the affine shortcut applies only after reduction and the 88-bit field check", () => {
  const huge = "2^32*2^32*2^24", sum = "sqrt(x^2)+sqrt(1)-sqrt(1)";
  checkSignedChart("Affine", `sqrt(${huge}*x^2/4)+sqrt(1)-sqrt(1)=2^32*2^11*x`, {},
    [0], (i, zero) => [i >= zero]);
  for (const target of [`${huge}*x`, `x/(${huge})`]) {
    assert.match(check(`${sum}=${target}`, {}, "unsupported").reason, /bounded signed residual/);
  }
});

test("G186: the extra affine kink yields to the complete chart at the 64-polynomial cap", () => {
  const claim = "sqrt(x^2)+sqrt(4*x^2)-sqrt(9*x^2)=0";
  function guards(count) {
    const factors = Array.from({ length: count }, (_, i) => `(${i + 2}*x)^0`);
    return { assumptions: Array.from({ length: 8 }, (_, i) => factors.slice(8 * i, 8 * i + 8).join("*") + "=1") };
  }
  for (const [count, route] of [[58, "Affine"], [59, "Complete"]]) {
    const r = checkSignedChart(route, claim, guards(count), [0],
      (i, zero) => [true, ...Array(8).fill(i === zero ? null : true)]);
    assert.deepEqual(r.solutionCells, [interval(undefined, "r1"), interval("r1")]);
  }
  assert.match(check(claim, guards(60), "unsupported").reason, /at most 64 polynomials/);
});

const pivot = "(17*x-47)";
for (const [name, sum, target, crossing, start = "0/1", end] of [
  ["shared triple denominator", "sqrt(2*x/16106127360)+sqrt(3*x/16106127360)+sqrt(5*x/16106127360)", "1"],
  ["large unreduced share", "sqrt(32768^17*x/32768^17)+sqrt(x)+sqrt(x)+sqrt(x)", "sqrt(8)", "1/2"],
  ["fractional pivot without a pole", [1, 3, 5, 6].map((r, i) => `sqrt((${i + 1}*${pivot}+${r ** 2})/100)`).join("+"),
    `sqrt((225-${pivot})/100)`, "47/17", "46/17", "16/1"],
]) {
  test(`G151 retention: ${name} preserves the crossing and original domain`, () => {
    for (const [claim, below, equal, above] of [
      [`${sum}=${target}`, false, true, false],
      [`${target}>=${sum}`, true, true, false],
      [`${target}<${sum}`, false, false, true],
    ]) {
      const r = check(claim);
      const index = point => r.roots.findIndex(root => root.point?.join("/") === point);
      // The triple meets 1 at 16106127360/(sqrt(2)+sqrt(3)+sqrt(5))^2, not a conjugate.
      const cut = crossing ? index(crossing) : r.roots.findIndex(({ lower, upper }) =>
        lower && upper && BigInt(lower[0]) > 500000000n * BigInt(lower[1]) && BigInt(upper[0]) < 600000000n * BigInt(upper[1]));
      const first = index(start), last = end ? index(end) : r.roots.length;
      assert.ok(first >= 0 && first < cut && cut < last, claim);
      const truth = Array.from({ length: r.cellCount }, (_, i) => i < 2 * first + 1 || i > 2 * last + 1
        ? null : i < 2 * cut + 1 ? below : i === 2 * cut + 1 ? equal : above);
      assert.deepEqual(r.derivation.at(-2).truth, truth.map(t => [t]), claim);
      assert.deepEqual(r.solutionCells, truth.flatMap((t, i) => !t ? [] : i % 2
        ? [{ kind: "root", root: r.roots[(i - 1) / 2].id }]
        : [interval(r.roots[i / 2 - 1]?.id, r.roots[i / 2]?.id)]), claim);
    }
  });
}

test("G153: two crossings separated by a pole give the exact order for every relation and orientation", () => {
  // In u (x or -x) both sums rise, meeting the target at 0 and 1.
  // The target zero lies between 0 and the pole; negative J is undefined, unlike negative W.
  for (const [sum, target, zero, decreasing] of [
    [fourSplit, "7+3/(2*x-1)", "2/7", false],
    [fourSplit, "sqrt(58+42/(2*x-1))", "4/29", true],
    [tripleSplit, "(9*x-3)/(2*x-1)", "1/3", true],
    [tripleSplit, "sqrt((45*x-9)/(2*x-1))", "1/5", false],
  ]) {
    const four = sum === fourSplit, radical = target.startsWith("sqrt");
    const roots = ["-1/3", "-1/8", ...(four ? ["-1/15"] : []), "0/1", zero, "1/2", "1/1"];
    const order = [...Array(four ? 5 : 3).fill(null), -1, -1, 0, 1, 1, radical ? null : 1, null, -1, 0, 1];
    if (decreasing) {
      roots.reverse();
      order.reverse();
    }
    for (const [op, holds] of Object.entries({
      "=": n => n === 0, "!=": n => n !== 0, "<": n => n < 0,
      "<=": n => n <= 0, ">": n => n > 0, ">=": n => n >= 0,
    })) {
      for (const swap of [false, true]) {
        const text = swap ? `${target}${op}${sum}` : `${sum}${op}${target}`;
        const r = check(decreasing ? text.replaceAll("x", "(-x)") : text);
        assert.equal(r.method, four ? "sqrt_four_sum" : "sqrt_triple_sum");
        assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
        assert.equal(r.derivation.filter(s => s.rule.startsWith("domain_")).length, (four ? 4 : 3) + Number(radical));
        assert.deepEqual(r.roots.map(({ point: [p, q] }) => `${decreasing ? -p : p}/${q}`), roots);
        const truth = order.map(n => n === null ? null : holds(swap ? -n : n));
        assert.deepEqual(r.derivation.at(-2).truth, truth.map(t => [t]), text);
        assert.deepEqual(r.roots.map(root => root.claim), truth.filter((_, i) => i % 2));
        assert.deepEqual(r.solutionCells, truth.flatMap((t, i) => !t ? [] : i % 2
          ? [{ kind: "root", root: r.roots[(i - 1) / 2].id }]
          : [interval(r.roots[i / 2 - 1]?.id, r.roots[i / 2]?.id)]));
        const cut = compile(r.derivation.find(s => s.rule === r.method).result);
        for (const [p, q, sign] of [[-1, 16, -1], [0, 1, 0], [1, 8, 1], [3, 4, -1], [1, 1, 0], [2, 1, 1]]) {
          assert.equal(cut.evaluate({ x: [decreasing ? -p : p, q] }).holds, holds(swap ? -sign : sign), text);
        }
      }
    }
  }
});

test("G153: a strict left branch and one right anchor survive assumption exclusions", () => {
  for (const [sum, target, zero] of [
    [fourLinear, "8+1/(x-1/2)", "3/8"],
    [tripleLinear, "5+1/(2*x-1)", "2/5"],
    [fourLinear, "sqrt(60+20/(x-1/2))", "1/6"],
    [tripleLinear, "sqrt(26+10/(2*x-1))", "4/13"],
  ]) {
    const r = check(`${sum}<=${target}`, { assumptions: ["x>1/2", "1/(4*x-3)!=0"] });
    assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
    const start = r.roots.indexOf(at(r, 0));
    assert.deepEqual(r.roots.slice(start).map(row => row.point.join("/")), ["0/1", zero, "1/2", "3/4", "1/1"]);
    assert.deepEqual(r.derivation.at(-2).truth.slice(2 * start + 1), [
      [false, false, true], [false, false, true], [false, false, true],
      [target.startsWith("sqrt") ? null : false, false, true], [null, false, true],
      [true, true, true], [true, true, null], [true, true, true], [true, true, true], [false, true, true],
    ]);
    const [, , pole, excluded, one] = r.roots.slice(start);
    assert.deepEqual(r.solutionCells, [
      interval(pole.id, excluded.id), interval(excluded.id, one.id), { kind: "root", root: one.id },
    ]);
  }
});

test("G153: signed cancellation in both a radicand and W cannot fill original holes", () => {
  const sum = tripleSplit.replace("1+3*x", "(-3*x^2+2*x+1)/(1-x)");
  const target = "(3-9*x)*(4*x-3)/((1-2*x)*(4*x-3))";
  const r = check(`${sum}<=${target}`, { assumptions: ["x!=0"] });
  assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
  assert.deepEqual([at(r, 0).claim, ...at(r, 0).assumptions], [true, false]);
  const [pole, hole, one] = r.roots.slice(-3);
  assert.deepEqual([pole, hole, one].map(row => [row.point.join("/"), row.claim]), [["1/2", null], ["3/4", null], ["1/1", null]]);
  const edge = r.roots.find(row => row.point.join("/") === "-1/8");
  assert.deepEqual(r.solutionCells, [
    { kind: "root", root: edge.id }, interval(edge.id, at(r, 0).id), interval(pole.id, hole.id), interval(hole.id, one.id),
  ]);
  for (const claim of [`${tripleSplit}<=${target}`, `${sum}<=(9*x-3)/(2*x-1)`]) {
    assert.throws(() => compoundSolve({ problem: problem(claim, { assumptions: ["x!=0"] }), problemId: r.problemId }), /problemId/);
  }
});

test("G153: a removed zero makes W strictly negative on the original domain, even outside assumptions", () => {
  for (const sum of [tripleLinear, fourLinear]) {
    const r = check(`${sum}>-x*x/(x*(x+1))`, { assumptions: ["x>1"] });
    assert.match(r.derivation.at(-1).reason, /Check W<0/);
    assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
    assert.equal(at(r, -1).claim, null);
    assert.deepEqual(r.derivation.at(-2).truth.slice(-4), [[null, false], [true, false], [true, false], [true, true]]);
    assert.deepEqual(r.solutionCells, [interval(at(r, 1).id)]);
  }
});

test("G153: triple ratios use a certified anchor, including rational shares of an irrational target", () => {
  for (const target of ["(4*x+8)/(x+1)", "sqrt(72/(x+1))"]) {
    const r = check(`${target}>=${tripleLinear}`);
    assert.equal(r.derivation.some(s => s.rule === "cross_term_sign"), false);
    assert.equal(at(r, -1).claim, null);
    const zero = at(r, 0).id, one = at(r, 1).id;
    assert.deepEqual(r.solutionCells, [{ kind: "root", root: zero }, interval(zero, one), { kind: "root", root: one }]);
  }
  // At x=1 these are 1/6, 1/3 and 1/2 of sqrt(72), not rational roots.
  const shared = check("sqrt(1+x)+sqrt(4+4*x)+sqrt(9+9*x)=sqrt(144/(x+1))");
  assert.equal(shared.derivation.some(s => s.rule === "cross_term_sign"), false);
  assert.equal(at(shared, -1).claim, null);
  assert.deepEqual(points(shared), [["1", "1"]]);
});

test("G153: ratio fallback rejects conjugates and keeps sign boundaries for an identically zero residual", () => {
  // At x=1 only the conjugate -1+2+3 equals 5-x. The principal crossing is irrational.
  const r = check(`${tripleLinear}=(5-x)*(2-x)/(2-x)`, { assumptions: ["x<1"] });
  assert.equal(r.derivation.filter(s => s.rule === "cross_term_sign").length, 2);
  const residual = compile(r.derivation.find(s => s.rule === r.method).result);
  assert.equal(residual.evaluate({ x: [1, 1] }).holds, true);
  assert.equal(at(r, 1).claim, false);
  assert.equal(at(r, 2).claim, null);
  assert.equal(r.solutionCells.length, 1);
  assert.ok(r.roots.find(row => row.id === r.solutionCells[0].root).lower);
  const identity = check("sqrt(x^2)+sqrt(1)+sqrt(1)=(x+2)*(1-x)/(1-x)");
  assert.equal(compile(identity.derivation.find(s => s.rule === identity.method).result, true).numerator.size, 0);
  assert.deepEqual(identity.roots.map(row => [row.point.join("/"), row.claim]), [
    ["-2/1", false], ["-1/2", false], ["0/1", true], ["1/1", null],
  ]);
  const start = at(identity, 0).id, hole = at(identity, 1).id;
  assert.deepEqual(identity.solutionCells, [{ kind: "root", root: start }, interval(start, hole), interval(hole)]);
});

test("G153: a shared triple denominator keeps just the residual roots and both poles", () => {
  const d = "((x-1)*(x+2))";
  const sum = `sqrt(1/(x-1)^2)+sqrt(9/(x+2)^2)+sqrt(4/${d}^2)`;
  // |x+2|+3|x-1|+2 <= 6; only sqrt(J) is nonnegative between the poles.
  for (const target of [`6/${d}`, `sqrt(36/${d}^2)`]) {
    const r = check(`${sum}<=${target}`);
    assert.equal(r.derivation.filter(s => s.rule === "cross_term_sign").length, 2);
    assert.deepEqual(r.roots.map(row => row.point.join("/")), [
      "-2/1", "-7/4", "-3/2", "-3/4", "1/2", "1/1", "5/4", "9/4", "9/2", "13/2",
    ]);
    assert.equal(at(r, -2).claim, null);
    assert.equal(at(r, 1).claim, null);
    assert.deepEqual(r.solutionCells, [
      ...(target.startsWith("sqrt") ? [{ kind: "root", root: "r5" }, interval("r5", "r6")] : []),
      interval("r6", "r7"), { kind: "root", root: "r7" },
    ]);
  }
});

test("triple sum sign branches reject extraneous squares without overriding any original domain", () => {
  for (const [sum, target] of [
    ["sqrt(1)+sqrt(1)+sqrt(1)", "-3"], ["sqrt(1)+sqrt(1)+sqrt(9)", "1"],
    ["sqrt(9)+sqrt(1)+sqrt(1)", "1"], ["sqrt(1)+sqrt(9)+sqrt(1)", "1"],
    ["sqrt(1)+sqrt(1)+sqrt(1)", "sqrt(1)"], ["sqrt(0)+sqrt(1)+sqrt(1)", "sqrt(2)"],
  ]) {
    assert.deepEqual(check(`${sum}=${target}`).solutionCells, []);
    assert.deepEqual(check(`${target}<${sum}`).solutionCells, [interval()]);
  }
  for (const claim of [
    "sqrt(-1)+sqrt(1)+sqrt(1)>-1", "sqrt(1)+sqrt(-1)+sqrt(1)>-1",
    "sqrt(1)+sqrt(1)+sqrt(-1)>-1", "sqrt(1)+sqrt(1)+sqrt(1)≠sqrt(-1)",
  ]) assert.equal(check(claim, {}, "incomplete").emptyDomain, true);
  const r = check("sqrt(x)+sqrt(1)+sqrt(1)=3", { assumptions: ["x<0"], obligations: ["open"] }, "incomplete");
  assert.ok(r.emptyDomain && r.unresolved.includes("open"));
});

test("triple sum raw fractions retain signed scales, reciprocal guards, zero powers and assumption holes", () => {
  for (const claim of [
    "sqrt(-1/x)+sqrt(1)+sqrt(1)≤-3/x", "sqrt(-9/x)≥sqrt(1)+sqrt(1)+sqrt(-1/x)",
    "sqrt(1)+sqrt(-1/x)+sqrt(1)<=sqrt(-9/x)", "sqrt(-9/x)≥sqrt(1)+sqrt(1)+sqrt(1)",
  ]) {
    const r = check(claim, { assumptions: ["(x+1)*(x+2)*(2*x+1)=0"] });
    assert.deepEqual(points(r), [["-1", "1"], ["-1", "2"]]);
    assert.equal(at(r, -2).claim, false);
    assert.equal(at(r, 0).claim, null);
  }
  const plateau = check("sqrt(-1/x)+sqrt(-1/x)+sqrt(-1/x)=sqrt(-9/x)");
  assert.deepEqual(plateau.derivation.at(-2).truth, [[true], [null], [null]]);
  const holes = check("sqrt((1/x)^0)+sqrt((x-1)^0)+sqrt(1/(1/(x-2)^2))≠sqrt((x-3)^0)",
    { assumptions: ["1/(x-4)>0"] });
  for (const n of [0, 1, 2, 3]) assert.equal(at(holes, n).claim, null);
  assert.deepEqual(at(holes, 4).assumptions, [null]);
  assert.ok(holes.exclusions.includes("(1 / ((x - 2) ^ 2)) != 0"));
  const pole = check("sqrt(1)+sqrt(1)+sqrt(1)>(1/x)^0");
  assert.equal(at(pole, 0).claim, null);
  assert.deepEqual(pole.solutionCells, [interval(undefined, "r1"), interval("r1")]);
});

test("triple cuts reuse repeated signed denominators and the square of a rational target denominator", () => {
  const signed = check("sqrt(-1/x^5)+sqrt(4/(-x^5))+sqrt(-9/x^5)=sqrt(-36/x^5)");
  assert.deepEqual(signed.derivation.at(-2).truth, [[true], [null], [null]]);
  const claim = "6/(t-1)^3=sqrt(1/(t-1)^6)+sqrt(4/(1-t)^6)+sqrt(9/((t-1)^3)^2)";
  const r = check(claim, { variables: ["t"] });
  assert.deepEqual(r.derivation.at(-2).truth, [[false], [null], [true]]);
  assert.throws(() => compoundSolve({ problem: problem(claim.replace("1-t", "t-1"), { variables: ["t"] }),
    problemId: r.problemId }), /problemId/);
  const mixed = check("sqrt(1/x^6)+sqrt(1/x^3)+sqrt(1/x^6)=3/x^3");
  assert.deepEqual(points(mixed), [["1", "1"]]);
  assert.equal(at(mixed, 0).claim, null);
  const rational = check("sqrt(1/10000000000)+sqrt(1/10000000000)+sqrt(1/10000000000)>3/10000000000");
  assert.deepEqual(rational.solutionCells, [interval()]);
  const guards = check("sqrt((1/(x-2))^0/x^4)+sqrt(4/x^4)+sqrt(9/x^4)=6*(1/(x-3))^0/x^2");
  for (const n of [0, 2, 3]) assert.equal(at(guards, n).claim, null);
  assert.equal(guards.solutionCells.length, 4);
});

test("a new signed denominator scales its numerator by the entire previous product", () => {
  const claim = "sqrt(-1/p)+sqrt(-3/p)+sqrt(-6/p)<sqrt(1/(p+2))";
  for (const assumptions of [[], ["p!=3"], ["(50*p+99)*(p+1)=0"]]) {
    const r = check(claim, { variables: ["p"], assumptions });
    const e = compile(r.reductions.find(row => row.rule === "cross_term_sign").claim);
    // At -99/50 the target squared is 50 and F+G+H is 500/99.
    assert.deepEqual(e.evaluate({ p: [-99, 50] }), { n: 4450n, d: 99n, holds: true });
    if (assumptions[0]?.endsWith("=0")) {
      // The three roots sum to less than 1+2+2 < sqrt(50); at -1 the target is 1.
      assert.deepEqual(points(r), [["-99", "50"]]);
      assert.equal(at(r, -1).claim, false);
    }
  }
});

test("nondividing and partly shared denominators compare exact rational roots in every position", () => {
  const ops = {
    "=": n => n === 0, "!=": n => n !== 0, "<": n => n < 0,
    "<=": n => n <= 0, ">": n => n > 0, ">=": n => n >= 0,
  };
  // Each [n,d,r] gives x=n/d and sqrt(base)=d/r exactly. The other
  // principal root is d/|n+d|. Compare directly after clearing r*|n+d|/d.
  for (const [base, probes] of [
    ["-1/x", [[-9, 1, 3], [-4, 1, 2], [-1, 4, 2]]],
    ["1/(x-1)^2", [[-2, 1, 3], [2, 1, 1], [4, 1, 3], [9, 1, 8]]],
    ["1/((x-1)*(x+1))", [[-5, 3, 4], [5, 3, 4], [17, 8, 15], [25, 7, 24]]],
  ]) {
    const assumptions = [probes.map(([n, d]) => `(${d}*x${n < 0 ? "+" : "-"}${Math.abs(n)})`).join("*") + "=0"];
    for (let position = 0; position < 4; position++) {
      const roots = [`sqrt(${base})`, `sqrt(4*(${base}))`];
      if (position === 3) roots.push(`sqrt(9*(${base}))`);
      else roots.splice(position, 0, "sqrt(1/(x+1)^2)");
      for (const target of ["6/(x+1)", "sqrt(36/(x+1)^2)"]) {
        for (const [op, holds] of Object.entries(ops)) {
          const claim = `${roots.join("+")}${op}${target}`;
          const report = check(claim, { assumptions });
          for (const [n, d, r] of probes) {
            const lhs = position === 3 ? 6 * Math.abs(n + d) : 3 * Math.abs(n + d) + r;
            const rhs = target.startsWith("sqrt") || n + d > 0 ? 6 * r : -6 * r;
            const root = report.roots.find(row => row.point?.join("/") === `${n}/${d}`);
            assert.equal(root?.claim, holds(lhs - rhs), `${claim} at ${n}/${d}`);
          }
        }
      }
    }
  }
});

test("triple comparisons keep both sign boundaries, the exact endpoint and ineligible claim truth", () => {
  const r = check("sqrt(x)<sqrt(1)+sqrt(1)+sqrt(4)", { assumptions: ["x>=16"] });
  for (const n of [0, 6, 12]) assert.equal(at(r, n).claim, true);
  assert.equal(at(r, 16).claim, false);
  assert.deepEqual(r.solutionCells, []);
  const variable = check("sqrt(x^2)+sqrt(1)+sqrt(1)>x+3", { assumptions: ["x<-4"] });
  assert.equal(at(variable, -4).claim, true);
  assert.equal(at(variable, 0).claim, false);
  assert.equal(variable.roots.find(root => root.point?.join("/") === "-1/2").claim, false);
  const huge = check("sqrt(1000000000000000000)+sqrt(4)+sqrt(1)=1000000003");
  assert.deepEqual(huge.solutionCells, [interval()]);
  const factored = check("sqrt((x+1000000)^3)+sqrt(1)+sqrt(1)=3");
  assert.deepEqual(points(factored), [["-999999", "1"]]);
});

test("strictly negative targets prune high-degree magnitude cuts only on the full defined domain", () => {
  const sum = "sqrt(x^18)+sqrt(4)+sqrt(9)";
  for (const claim of [
    `${sum}>-1/2`, `-1/(x-2)^2<${sum}`, "sqrt(x^18)+sqrt(1)+sqrt(x-1)!=-x",
    "sqrt(x^18)+sqrt((1/(x^2-2))^0)+sqrt(1)>=-(x^2-2)^2",
  ]) {
    const r = check(claim);
    assert.equal(r.solutionCells.length, r.eligibleCellCount);
    assert.ok(!r.derivation.some(s => s.rule === "cross_term_sign"));
    if (claim.includes("x-2")) assert.equal(at(r, 2).claim, null);
    if (claim.includes("x^2-2")) assert.equal(r.roots.filter(root => root.claim === null).length, 2);
  }
  assert.deepEqual(check(`${sum}<=-x^2-1`).solutionCells, []);
  for (const target of ["-x^2", "-(x^2-2)^2", "x"]) {
    const r = check(`${sum}>${target}`, { assumptions: ["x<-2"] }, "unsupported");
    assert.match(r.reason, /degree exceeds 32/);
  }
});

test("triple grammar binds original argument order, target kind, relation and side without relaxing limits", () => {
  for (const [unicode, ascii] of [["≤", "<="], ["≥", ">="], ["≠", "!="]]) {
    const claim = ` sqrt ((x)) + sqrt(1) + sqrt(4) ${unicode} sqrt(16) `;
    const parsed = compoundCompiler()(claim);
    assert.ok(parsed.triple && parsed.kind === "sqrt" && parsed.op === "+");
    assert.deepEqual(parsed.operands.map(o => o.value.normalized), ["x", "1", "4", "16"]);
    const { problemId } = check(claim);
    const repeat = text => compoundSolve({ problem: problem(text), problemId });
    assert.equal(repeat(`sqrt(x)+sqrt(1)+sqrt(4)${ascii}sqrt(16)`).problemId, problemId);
    for (const text of [
      `sqrt(x)+sqrt(4)+sqrt(1)${ascii}sqrt(16)`, `sqrt(16)${ascii}sqrt(x)+sqrt(1)+sqrt(4)`,
      `sqrt(x)+sqrt(1)+sqrt(4)${ascii}4`, `sqrt(x+0)+sqrt(1)+sqrt(4)${ascii}sqrt(16)`,
      "sqrt(x)+sqrt(1)+sqrt(4)=sqrt(16)",
    ]) assert.throws(() => repeat(text), /problemId/);
  }
  for (const claim of [
    "sqrt(x)-sqrt(1)+sqrt(1)=sqrt(9)", "sqrt(x)+sqrt(1)-sqrt(1)=sqrt(9)", "sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)+sqrt(1)+sqrt(1)=6",
    "sqrt(x)+sqrt(1)+log(1)=2", "sqrt(x)+exp(1)+sqrt(1)=3", "log(x)+ln(1)+log(1)=0",
    "sqrt(sqrt(x))+sqrt(x)+sqrt(1)=3", "sqrt(x)+sqrt(sqrt(x))+sqrt(1)=3", "sqrt(x)+sqrt(1)+sqrt(sqrt(x))=3",
    "sqrt(x)+sqrt(1)+sqrt(1)=sqrt(sqrt(x))", "sqrt(x)+sqrt(1)+sqrt(1)=sqrt(1)+sqrt(x)",
    "sqrt(x)+sqrt(1)+sqrt(1)=exp(1)", "sqrt(x)+sqrt(1)+sqrt(y)=3", "sqrt(x)+sqrt(1)+sqrt(1)*2=4",
  ]) check(claim, {}, "unsupported");
  for (const [radicand, limit] of [
    ["x^9", /degree exceeds 32/], ["x^7", /union degree exceeds 24/],
    ["x^33", /Exponent magnitude exceeds 32/], ["100000000000000000000", /coefficient exceeds 256 bits/],
    [`${"x+".repeat(96)}x`, /192 tokens/], [`${"x+".repeat(95)}x`, /192 tokens/],
  ]) assert.match(check(`sqrt(${radicand})+sqrt(1)+sqrt(1)=3`, {}, "unsupported").reason, limit);
  for (const radicand of [`${"x+".repeat(40)}x`, `x${" ".repeat(200)}+1`]) {
    check(`sqrt(${radicand})+sqrt(1)+sqrt(1)=3`);
  }
  const dense = Array.from({ length: 8 }, (_, i) => `1000000000000000*x^${i + 1}`).join("+");
  assert.match(check(`sqrt(${dense})+sqrt(2*(${dense}))+sqrt(1)=3`, {}, "unsupported").reason, /512 characters/);
  const large = check("sqrt(x)+sqrt(x)+sqrt(x)=x", { assumptions: Array(8).fill("x>=0".padEnd(512)) }, "unsupported");
  assert.match(large.reason, /report limit/);
  const claim = "sqrt(x)+sqrt(1)+sqrt(1)=3";
  check(claim.padEnd(512));
  assert.throws(() => compoundSolve({ problem: problem(claim.padEnd(513)) }), /512/);
});

test("four distinct linear radicands include the exact endpoint; variable targets retain sign branches", () => {
  const sum = fourLinear;
  const linear = check(`${sum}<=10`);
  checkCrossing(linear, [true, true, false]);
  const zero = at(linear, 0).id, one = at(linear, 1).id;
  assert.deepEqual(linear.solutionCells, [
    { kind: "root", root: zero }, interval(zero, one), { kind: "root", root: one },
  ]);
  assert.deepEqual(points(check(`sqrt(100)=${sum}`)), [["1", "1"]]);
  const constant = "sqrt(1)+sqrt(1)+sqrt(1)+sqrt(1)";
  const variable = check(`x>=${constant}`, { assumptions: ["x<0"] });
  assert.deepEqual(variable.solutionCells, []);
  assert.equal(at(variable, -4).claim, false);
  assert.equal(at(variable, 4).claim, true);
  const radical = check(`${constant}≠sqrt(x)`);
  assert.equal(at(radical, 16).claim, false);
  assert.equal(at(radical, 0).claim, true);
  assert.equal(radical.derivation.at(-2).truth[0][0], null);
  assert.deepEqual(points(check("sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)=0")), [["0", "1"]]);
  assert.deepEqual(check("sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)≠sqrt(16*x)").solutionCells, []);
});

test("four-root residual cuts retain irrational endpoints and reject conjugates even on excluded cells", () => {
  const r = check(`${fourLinear}<=10-x`);
  checkResidual(r);
  const zero = at(r, 0), end = r.roots[r.roots.indexOf(zero) + 1];
  assert.ok(r.rootPolynomial && end.lower && end.upper && !end.point);
  assert.deepEqual(r.solutionCells, [
    { kind: "root", root: zero.id }, interval(zero.id, end.id), { kind: "root", root: end.id },
  ]);
  assert.equal(end.claim, true);
  assert.ok(r.derivation.at(-2).truth.slice(2 * r.roots.indexOf(end) + 2).every(([t]) => t === false));

  // At 1, -1+2+3+4 = 9-1, whereas the original sum is 10.
  for (const assumptions of [[], ["x<2/3"]]) {
    const conjugate = check(`${fourLinear}=9-x`, { assumptions });
    checkResidual(conjugate);
    const one = at(conjugate, 1);
    assert.equal(one.claim, false);
    assert.deepEqual(one.assumptions, assumptions.map(() => false));
    const residual = conjugate.reductions.find(s => s.rule === "sqrt_four_sum");
    assert.equal(compile(residual.claim).evaluate({ x: [1, 1] }).holds, true);
    assert.equal(conjugate.solutionCells.length, 1);
    assert.ok(conjugate.roots.find(root => root.id === conjugate.solutionCells[0].root).lower);
  }

  // R is identically zero: E=6(x+1) must still cut the negative half-line.
  const identity = check("sqrt(x^2)+sqrt(1)+sqrt(1)+sqrt(1)=x+3");
  assert.equal(at(identity, -1).claim, false);
  const start = 2 * identity.roots.indexOf(at(identity, 0)) + 1;
  assert.ok(identity.derivation.at(-2).truth.every(([t], i) => t === (i >= start)));
});

function replayOrders(operands, certificate) {
  const columns = operands.map(o => o.value);
  const column = numerator => columns.push({ variables: ["x"], numerator, denominator: term(1n), guardPolynomials: [] }) - 1;
  const read = crossingReplay(operands, certificate, arithmetic(), column);
  return realPartition(columns).filter(({ signs }) => operands.every(({ kind }, i) =>
    signs[i] !== null && (kind !== "sqrt" || signs[i] >= 0))).map(({ signs }) => read(signs));
}

test("G153: crossing replay rejects forged pole, branch, order and strict edge certificates", () => {
  const operands = compoundCompiler()(`${tripleSplit}=(9*x-3)/(2*x-1)`).operands;
  const cert = fourCrossing(operands);
  assert.deepEqual(replayOrders(operands, cert), [-1, -1, 0, 1, 1, 1, -1, 0, 1]);
  for (const change of [
    { pole: [1n, 3n] }, { left: undefined }, { test: "x-1" }, { dir: -1n },
    { left: { ...cert.left, roots: [[0n, 1n], [1n, 1n], [2n, 1n]] } },
  ]) assert.throws(() => replayOrders(operands, { ...cert, ...change }), /crossing certificate/i);
  const raw = compoundCompiler()(`${fourLinear}=8+1/(x-1/2)`).operands;
  const strict = fourCrossing(raw);
  assert.deepEqual(replayOrders(raw, strict), [1, 1, 1, 1, -1, 0, 1]);
  // The integer floors sum to exactly W(0)=6, not a strict bound.
  for (const bounds of [[0n, 1n, 2n, 3n], [0n, 2n, 3n, 4n]]) {
    const left = { ...strict.left, bounds: bounds.map(n => [n, 1n]) };
    assert.throws(() => replayOrders(raw, { ...strict, left }), /crossing certificate/i);
  }
});

test("four-root replay rejects wrong principal values and anchors on defined cells even with a missing endpoint", () => {
  const operandsFor = target => compoundCompiler()(`${fourLinear}=${target}`).operands;
  for (const [target, raw] of [
    ["20/(x+1)", "-20*(x-1)/((1-x)*(x+1))"],
    ["sqrt(101-x)", "sqrt((101-x)*(x-1)/(x-1))"],
  ]) {
    const crossing = fourCrossing(operandsFor(target));
    assert.deepEqual(crossing.point, [1n, 1n]);
    assert.deepEqual(crossing.roots, [1n, 2n, 3n, 4n].map(n => [n, 1n]));
    const operands = operandsFor(raw);
    const replay = certificate => replayOrders(operands, certificate);
    assert.deepEqual([...new Set(replay(crossing))], [-1, 1]);
    // Swapping two principal values leaves their sum (and the target) unchanged.
    const [a, b, c, d] = crossing.roots;
    for (const change of [{ roots: [b, a, c, d] }, { roots: [a, b, c, [5n, 1n]] }, { point: [2n, 1n] }]) {
      assert.throws(() => replay({ ...crossing, ...change }), /crossing certificate/i);
    }
  }
  for (const target of ["10-x", "sqrt(100-x)", "9-x", "9+x", "11+1/(x-2)"]) {
    assert.equal(fourCrossing(operandsFor(target)), null, target);
  }
});

test("four-root cancellation keeps the irrational residual and does not turn conjugates into solutions", () => {
  for (const target of ["(10-x)*(x-2)/(x-2)", "sqrt(100-x)"]) {
    const r = check(`${fourLinear}=${target}`);
    checkResidual(r);
    assert.equal(r.solutionCells.length, 1);
    const end = r.roots[r.roots.indexOf(at(r, 0)) + 1];
    assert.ok(end.lower && end.upper && !end.point);
    assert.deepEqual(r.solutionCells, [{ kind: "root", root: end.id }]);
    if (target.startsWith("sqrt")) assert.equal(at(r, 100).claim, false);
    else assert.equal(at(r, 2).claim, null);
  }
  const conjugate = check(`${fourLinear}=(9-x)*(2-x)/(2-x)`);
  checkResidual(conjugate);
  assert.equal(at(conjugate, 1).claim, false);
  assert.equal(at(conjugate, 2).claim, null);
  assert.equal(conjugate.solutionCells.length, 1);
  assert.ok(conjugate.roots.find(r => r.id === conjugate.solutionCells[0].root).lower);
});

test("an increasing target or an interior pole can give another crossing beyond the rational one", () => {
  for (const [sum, target] of [[fourLinear, "9+x"], ["sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)", "6+2/(x-2)"]]) {
    const r = check(`${sum}=${target}`);
    checkResidual(r);
    assert.equal(at(r, 1).claim, true);
    if (target.includes("/")) assert.equal(at(r, 2).claim, null);
    assert.equal(r.solutionCells.length, 2);
    assert.deepEqual(r.solutionCells[0], { kind: "root", root: at(r, 1).id });
    assert.ok(r.roots.find(root => root.id === r.solutionCells[1].root).lower);
  }
});

test("G153: an anchor on the eligible side alone cannot certify the other side of an interior pole", () => {
  // With y=sqrt(x), both equalities reduce to (y-1)(y^2-2y-4)=0 off x=2.
  for (const [sum, target, signs] of [
    ["sqrt(x)+sqrt(1)+sqrt(1)", "5+2/(x-2)", 2],
    ["sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)", "6+2/(x-2)", 3],
  ]) {
    const claim = `${sum}=${target}`;
    assert.equal(fourCrossing(compoundCompiler()(claim).operands), null);
    const r = check(claim, { assumptions: ["x<2"] });
    assert.equal(r.derivation.filter(s => s.rule === "cross_term_sign").length, signs);
    assert.deepEqual(points(r), [["1", "1"]]);
    assert.equal(at(r, 2).claim, null);
    const actual = r.roots.filter(row => row.claim);
    assert.equal(actual.length, 2);
    assert.ok(actual[1].lower && actual[1].upper);
    assert.deepEqual(actual[1].assumptions, [false]);
  }
});

test("falling four-root targets retain interior and endpoint holes separately from assumption poles", () => {
  for (const [claim, endpoint] of [
    [`${fourLinear}<=(11-x)*(2*x-1)^0`, false],
    [`(11-x)*(x-1)^0>=${fourLinear}`, true],
    [`${fourLinear.replace("sqrt(x)", "sqrt(x*(1/(2*x-1))^0)")}<=11-x`, false],
    [`${fourLinear}<=11-x+0*(1/(1/(x-1)))`, true],
    [`${fourLinear}<=(11-x)*(2*x-1)/(2*x-1)`, false],
    [`sqrt((101-x)*(x-1)/(x-1))>=${fourLinear}`, true],
    [`${fourLinear.replace("sqrt(x)", "sqrt((x^2-x)/(x-1))")}<=11-x`, true],
  ]) {
    const r = check(claim);
    checkCrossing(r, [true, true, false]);
    const zero = at(r, 0).id, one = at(r, 1);
    assert.equal(one.claim, endpoint ? null : true);
    const hole = endpoint ? one : r.roots.find(root => root.point?.join("/") === "1/2");
    assert.equal(hole.claim, null);
    assert.deepEqual(r.solutionCells, [
      { kind: "root", root: zero }, interval(zero, hole.id),
      ...(endpoint ? [] : [interval(hole.id, one.id), { kind: "root", root: one.id }]),
    ]);
    assert.throws(() => compoundSolve({ problem: problem(`${fourLinear}<=11-x`), problemId: r.problemId }), /problemId/);
  }
  const claim = `${fourLinear}<=11-x`;
  const restricted = check(claim, { assumptions: ["1/(2*x-1)!=0", "(x-1)^0=1"] });
  const zero = at(restricted, 0), half = restricted.roots.find(root => root.point?.join("/") === "1/2"), one = at(restricted, 1);
  assert.deepEqual([half.claim, ...half.assumptions], [true, null, true]);
  assert.deepEqual([one.claim, ...one.assumptions], [true, true, null]);
  assert.deepEqual(restricted.solutionCells, [{ kind: "root", root: zero.id }, interval(zero.id, half.id), interval(half.id, one.id)]);
  assert.equal(check(claim, { assumptions: ["x<0"] }, "incomplete").emptyDomain, true);
  assert.match(check(claim, { assumptions: ["1/(x^25-2)!=0"] }, "unsupported").reason, /union degree exceeds 24/);
});

test("four-root crossings retain signed and scaled holes, including a partial GCD and a separate assumption pole", () => {
  for (const target of [
    "(11-x)*(x-2)/(x-2)", "(22-2*x)*(2-x)/(4-2*x)", "(11-x)*(1/(x-2))^0",
    "11-x+0*(1/(1/(x-2)))",
  ]) {
    const r = check(`${fourLinear}>=${target}`);
    checkCrossing(r, [false, true, true]);
    const one = at(r, 1), hole = at(r, 2), zero = at(r, 11);
    assert.equal(hole.claim, null);
    assert.deepEqual(r.solutionCells, [
      { kind: "root", root: one.id }, interval(one.id, hole.id), interval(hole.id, zero.id),
      { kind: "root", root: zero.id }, interval(zero.id),
    ]);
  }
  // (7x+13)(2x-1) / ((x+1)(2x-1)), with the common factor expanded away.
  const target = "(14*x^2+19*x-13)/(2*x^2+x-1)";
  const assumptions = ["1/(3*x-1)!=0"];
  const r = check(`${target}>=${fourLinear}`, { assumptions });
  checkCrossing(r, [true, true, false]);
  const pole = r.roots.find(root => root.point?.join("/") === "1/3");
  const hole = r.roots.find(root => root.point?.join("/") === "1/2");
  assert.deepEqual([pole.claim, ...pole.assumptions], [true, null]);
  assert.deepEqual([hole.claim, ...hole.assumptions], [null, true]);
  assert.equal(at(r, -1).claim, null);
  assert.equal(r.roots.find(root => root.point?.join("/") === "-13/7").claim, null);
  const zero = at(r, 0).id, one = at(r, 1).id;
  assert.deepEqual(r.solutionCells, [
    { kind: "root", root: zero }, interval(zero, pole.id), interval(pole.id, hole.id),
    interval(hole.id, one), { kind: "root", root: one },
  ]);
  const simpler = problem(`(7*x+13)/(x+1)>=${fourLinear}`, { assumptions });
  assert.throws(() => compoundSolve({ problem: simpler, problemId: r.problemId }), /problemId/);
});

test("four-root cancellation in a radicand retains the original hole and a noninteger crossing in t", () => {
  const sum = "sqrt((4*t-4*t^2)/(2-2*t))+sqrt(2*t+3)+sqrt(2*t+8)+sqrt(2*t+15)";
  const r = check(`${sum}=20/(2*t+1)`, { variables: ["t"] });
  checkCrossing(r, [false, true, false], [1, 2]);
  assert.deepEqual(points(r), [["1", "2"]]);
  assert.equal(at(r, 1).claim, null);
});

test("four roots reject conjugate equalities at each sign cut and never bypass an undefined root", () => {
  const sum = "sqrt(1)+sqrt(4)+sqrt(9)+sqrt(16)";
  for (const [i, target] of ["-10", "4", "6", "8"].entries()) {
    const r = check(`${sum}=${target}`);
    assert.deepEqual(r.solutionCells, []);
    assert.deepEqual(check(`${target}<${sum}`).solutionCells, [interval()]);
    if (i) {
      const signs = r.derivation.filter(s => s.rule === "cross_term_sign");
      assert.equal(signs.findIndex(s => !compile(s.result, true).evaluate({}).holds), i - 1);
      assert.equal(compile(r.derivation.find(s => s.rule === r.method).result, true).evaluate({}).holds, true);
    }
  }
  for (const n of [1, 4, 9, 16]) {
    check(`${sum.replace(`(${n})`, "(-1)")}>-1`, {}, "incomplete");
  }
  check(`${sum}≠sqrt(-1)`, {}, "incomplete");
});

test("four-root signed scales reuse shared powers and preserve original holes and assumption poles", () => {
  const signed = check("sqrt(-1/x^5)+sqrt(4/(-x^5))+sqrt(-9/x^5)+sqrt(-16/x^5)=sqrt(-100/x^5)");
  assert.deepEqual(signed.derivation.at(-2).truth, [[true], [null], [null]]);
  const rational = check("10/(t-1)^3=sqrt(1/(t-1)^6)+sqrt(4/(1-t)^6)+sqrt(9/((t-1)^3)^2)+sqrt(16/(t-1)^6)",
    { variables: ["t"] });
  assert.deepEqual(rational.derivation.at(-2).truth, [[false], [null], [true]]);
  const holes = check("sqrt((1/x)^0)+sqrt((x-1)^0)+sqrt(1/(1/(x-2)^2))+sqrt((x-3)^0)>=(1/(x-4))^0",
    { assumptions: ["1/(x-5)>0"] });
  for (const n of [0, 1, 2, 3, 4]) assert.equal(at(holes, n).claim, null);
  assert.deepEqual(at(holes, 5).assumptions, [null]);
  assert.ok(holes.exclusions.includes("(1 / ((x - 2) ^ 2)) != 0"));
});

test("four roots prune only strictly negative rational targets on the original domain", () => {
  const sum = "sqrt(x^18)+sqrt(1)+sqrt(4)+sqrt(9)";
  for (const claim of [
    `${sum}>-1/2`, `-1/(x-2)^2<${sum}`, "sqrt(x^18)+sqrt(1)+sqrt(4)+sqrt(x-1)>-x",
    "sqrt(x^18)+sqrt(1)+sqrt(4)+sqrt((1/(x^2-2))^0)>=-(x^2-2)^2",
  ]) {
    const r = check(claim);
    assert.equal(r.solutionCells.length, r.eligibleCellCount);
    assert.ok(!r.derivation.some(s => s.rule === "cross_term_sign"));
    if (claim.includes("x-2")) assert.equal(at(r, 2).claim, null);
    if (claim.includes("x^2-2")) assert.equal(r.roots.filter(root => root.claim === null).length, 2);
  }
  for (const target of ["0", "-x^2", "-(x^2-2)^2", "x"]) {
    assert.match(check(`${sum}>${target}`, { assumptions: ["x<-2"] }, "unsupported").reason, /degree exceeds 32/);
  }
});

test("four-root grammar preserves original IDs and rejects extra terms, mixed forms and over-budget cuts", () => {
  const sum = "sqrt(x)+sqrt(1)+sqrt(4)+sqrt(9)";
  for (const [unicode, ascii] of [["≤", "<="], ["≥", ">="], ["≠", "!="]]) {
    const claim = ` sqrt ((x)) + sqrt(1) + sqrt(4) + sqrt(9) ${unicode} sqrt(49) `;
    const parsed = compoundCompiler()(claim);
    assert.equal(parsed.four, true);
    assert.equal(parsed.triple, undefined);
    assert.deepEqual(parsed.operands.map(o => o.value.normalized), ["x", "1", "4", "9", "49"]);
    const { problemId } = check(claim);
    const repeat = text => compoundSolve({ problem: problem(text), problemId });
    assert.equal(repeat(`${sum}${ascii}sqrt(49)`).problemId, problemId);
    for (const text of [
      `sqrt(x)+sqrt(1)+sqrt(9)+sqrt(4)${ascii}sqrt(49)`, `sqrt(49)${ascii}${sum}`,
      `${sum}${ascii}7`, `${sum.replace("(x)", "(x+0)")}${ascii}sqrt(49)`, `${sum}=sqrt(49)`,
    ]) assert.throws(() => repeat(text), /problemId/);
  }
  for (const claim of [
    `${sum}+sqrt(1)+sqrt(1)=9`, `${sum}=sqrt(1)+sqrt(x)`, `${sum}=sqrt(sqrt(x))`, `${sum}=exp(1)`,
    `${sum.replace("+sqrt(9)", "-sqrt(9)")}=sqrt(49)`, `${sum.replace("sqrt(9)", "log(9)")}=7`,
    `${sum.replace("sqrt(4)", "sqrt(sqrt(4))")}=7`, `${sum.replace("sqrt(9)", "sqrt(sqrt(9))")}=7`,
    `${sum.replace("sqrt(x)", "sqrt(sqrt(x))")}=7`, `${sum.replace("sqrt(1)", "sqrt(sqrt(1))")}=7`,
  ]) check(claim, {}, "unsupported");
  for (const [base, limit] of [
    ["x^5", /degree exceeds 32/],
    ["1000000000000", /coefficient exceeds 256 bits/], [`${"x+".repeat(96)}x`, /192 tokens/],
  ]) assert.match(check(`sqrt(${base})+sqrt(1)+sqrt(1)+sqrt(1)=4`, {}, "unsupported").reason, limit);
  assert.deepEqual(points(check("sqrt(x^4)+sqrt(1)+sqrt(1)+sqrt(1)=4")), [["-1", "1"], ["1", "1"]]);
  // Seven different conjugate magnitudes contribute seven coprime quartics.
  assert.match(check("sqrt(x^4)+sqrt(1)+sqrt(4)+sqrt(9)=7", {}, "unsupported").reason, /union degree exceeds 24/);
  assert.throws(() => compoundSolve({ problem: problem(`${sum}=7`.padEnd(513)) }), /512/);
});

test("G158: five-root grammar binds all five arguments, the target kind and the unreduced source", () => {
  const parsed = compoundCompiler()(`${fiveLinear}≤sqrt(225)`);
  assert.equal(parsed.five, true);
  assert.equal(parsed.four, undefined);
  assert.equal(parsed.triple, undefined);
  assert.deepEqual(parsed.operands.map(o => o.value.normalized), ["x", "(x + 3)", "(x + 8)", "(x + 15)", "(x + 24)", "225"]);
  const { problemId } = check(`${fiveLinear}≤sqrt(225)`);
  const repeat = claim => compoundSolve({ problem: problem(claim), problemId });
  assert.equal(repeat(`${fiveLinear} <= sqrt((225))`).problemId, problemId);
  for (const claim of [
    `${fiveLinear}<sqrt(225)`, `sqrt(225)>=${fiveLinear}`, `${fiveLinear}<=15`,
    `${fiveLinear.replace("x+24", "x+24+0")}<=sqrt(225)`, `${fourLinear}+sqrt(x+24)<=sqrt(226-x)`,
  ]) assert.throws(() => repeat(claim), /problemId/);
  for (const claim of ["sqrt(x)+sqrt(1)+sqrt(1)+sqrt(1)+sqrt(1)=5", "sqrt(x)+sqrt(1)+sqrt(4)+sqrt(9)+sqrt(1)=8"]) {
    assert.deepEqual(points(check(claim)), [["1", "1"]]);
  }
  const last = check("sqrt(1)+sqrt(1)+sqrt(1)+sqrt(1)+sqrt(x)<=5");
  assert.deepEqual(last.derivation.at(-2).truth, [[null], [true], [true], [true], [false]]);
  for (const claim of [
    `${fiveLinear}=15-x`, `${fiveLinear}=14+x`, `${fourLinear}+sqrt(2-x)=11`,
    `${fiveCopies}=7+2/(x-2)`, `${fiveLinear}+sqrt(1)=16`, `${fiveLinear}=sqrt(1)+sqrt(196)`,
    `${fourLinear}-sqrt(x+24)=sqrt(25)`, `${fourLinear}+log(1)=10`, `${fourLinear}+sqrt(sqrt(x))=11`,
    `${fiveLinear}=sqrt(sqrt(50625))`, `${fiveLinear}=15=15`, `${fiveLinear}=1/2x`,
  ]) check(claim, { assumptions: ["x=1"] }, "unsupported");
});

test("G158: reflected pole-separated anchors survive only if defined, independent of assumptions", () => {
  for (const reflected of [false, true]) {
    const raw = text => reflected ? text.replaceAll("x", "(-x)") : text;
    const r = check(raw(`${fiveCopies}=${fiveTarget}`));
    assert.equal(r.method, "sqrt_five_sum");
    assert.deepEqual(points(r), reflected ? [["-4", "1"], ["-1", "1"]] : [["1", "1"], ["4", "1"]]);
    const claim = raw(`${fiveCopies}=(25*x-40)*(x-1)/((3*x-6)*(x-1))`);
    const held = check(claim);
    assert.deepEqual(points(held), [[reflected ? "-4" : "4", "1"]]);
    assert.equal(at(held, reflected ? -1 : 1).claim, null);
    assert.equal(at(held, reflected ? -2 : 2).claim, null);
    assert.throws(() => compoundSolve({ problem: problem(r.expression), problemId: held.problemId }), /problemId/);
    const restricted = check(raw(`${fiveCopies}<=${fiveTarget}`), { assumptions: [raw("x>2"), raw("1/(x-3)!=0")] });
    const truth = [
      [null, false, true], [true, false, true], [true, false, true], [true, false, true],
      [false, false, true], [false, false, true], [false, false, true], [null, false, true],
      [true, true, true], [true, true, null], [true, true, true], [true, true, true], [false, true, true],
    ];
    assert.deepEqual(restricted.derivation.at(-2).truth, reflected ? truth.reverse() : truth);
  }
});

test("G158: raw five-root replay checks both anchors and each irrational share, including the fifth", () => {
  const operands = text => compoundCompiler()(text).operands;
  const cert = fourCrossing(operands(`${fiveCopies}=${fiveTarget}`));
  const punctured = operands(`${"sqrt(x)+".repeat(4)}sqrt((x^2-x)/(x-1))=${fiveTarget}`);
  assert.deepEqual(replayOrders(punctured, cert), [-1, -1, 1, 1, 1, -1, 0, 1]);
  for (const change of [
    { pole: [3n, 1n] }, { left: undefined }, { roots: cert.roots.slice(0, 4) },
    { left: { ...cert.left, roots: [...cert.left.roots.slice(0, 4), [2n, 1n]] } },
  ]) assert.throws(() => replayOrders(punctured, { ...cert, ...change }), /crossing certificate/i);

  const claim = "sqrt(2*x)+sqrt(8*x)+sqrt(18*x)+sqrt(32*x)+sqrt(50*x)=sqrt(450)";
  assert.deepEqual(points(check(claim)), [["1", "1"]]);
  const fields = operands(claim), shares = fourCrossing(fields);
  assert.equal(shares.shares, true);
  assert.deepEqual(shares.roots, [[1n, 15n], [2n, 15n], [1n, 5n], [4n, 15n], [1n, 3n]]);
  assert.deepEqual(replayOrders(fields, shares), [-1, -1, 0, 1]);
  const [a, b, c, d, e] = shares.roots;
  for (const change of [{ roots: [e, b, c, d, a] }, { shares: undefined }, { point: [2n, 1n] }]) {
    assert.throws(() => replayOrders(fields, { ...shares, ...change }), /crossing certificate/i);
  }
});

test("G157: signed rational differences replay both sides of a pole, even on excluded cells", () => {
  // Subtracting W leaves -2/(x-2)-1 below the pole and -1 above it.
  const pair = "sqrt(1/(x-2)^2)-sqrt(1)", target = "1/(x-2)";
  const assumptions = ["x>0", "1/(x-1)!=0"];
  for (const [op, negative, equal, positive] of [
    ["=", false, true, false], ["!=", true, false, true], ["<", true, false, false],
    ["<=", true, true, false], [">", false, false, true], [">=", false, true, true],
  ]) {
    for (const swap of [false, true]) {
      const claim = swap ? `${target}${op}${pair}` : `${pair}${op}${target}`;
      const r = check(claim, { assumptions });
      assert.equal(r.method, "sqrt_difference");
      assert.equal(r.relation, op);
      const index = n => 2 * r.roots.indexOf(at(r, n)) + 1;
      const zero = index(0), excluded = index(1), pole = index(2);
      assert.ok(0 < zero && zero < excluded && excluded < pole);
      const [outside, inside] = swap ? [positive, negative] : [negative, positive];
      const truth = Array.from({ length: r.cellCount }, (_, i) => [
        i === pole ? null : i === zero ? equal : i < zero || i > pole ? outside : inside,
        i > zero, i === excluded ? null : true,
      ]);
      assert.deepEqual(r.derivation.at(-2).truth, truth, claim);
      assert.deepEqual(r.solutionCells, truth.flatMap((row, i) => !row.every(Boolean) ? [] : i % 2
        ? [{ kind: "root", root: r.roots[(i - 1) / 2].id }]
        : [interval(r.roots[i / 2 - 1]?.id, r.roots[i / 2]?.id)]));
    }
  }
});

test("G157: zero signs, squared impostors and hidden guards do not change the principal difference", () => {
  for (const claim of ["sqrt(x)-sqrt(x)≤0", "0>=sqrt(x)-sqrt(x)", "sqrt(x)-sqrt(x)=0"]) {
    assert.deepEqual(check(claim).derivation.at(-2).truth, [[null], [true], [true]]);
  }
  const signed = check("sqrt(-1/x)-sqrt(4/(-x))>=1/x", { assumptions: ["(x+2)*(x+1)*(2*x+1)=0"] });
  assert.deepEqual(points(signed), [["-1", "1"], ["-1", "2"]]);
  assert.equal(at(signed, 0).claim, null);
  assert.equal(signed.derivation.at(-2).truth.at(-1)[0], null);
  // Opposite signs and the sum conjugate can both pass the squared residual.
  for (const [target, root, other] of [["-1", 1, 9], ["1", 9, 1], ["3", 25, 1]]) {
    const claim = `sqrt(x)-sqrt(4)=${target}`;
    const r = check(claim);
    assert.deepEqual(points(r), [[String(root), "1"]]);
    assert.equal(at(r, other).claim, false);
    assert.equal(compile(r.reductions.find(s => s.rule === "sqrt_difference").claim).evaluate({ x: [other, 1] }).holds, true);
    assert.equal(at(check(claim.replace("=", "!=")), other).claim, true);
  }
  const r = check("sqrt(x*(1/(x-1))^0)-sqrt((x-2)^0)≠(1/(x-3))^0", { assumptions: ["x<=4"] });
  assert.equal(r.derivation.at(-2).truth[0][0], null);
  for (const n of [1, 2, 3]) assert.equal(at(r, n).claim, null);
  assert.equal(at(r, 0).claim, true);
  assert.equal(at(r, 4).claim, false);
  assert.equal(check("sqrt(x)-sqrt(-x-1)!=-1", {}, "incomplete").emptyDomain, true);
  const { problemId } = check("sqrt(x)-sqrt(1)≤2");
  const repeat = claim => compoundSolve({ problem: problem(claim), problemId });
  assert.equal(repeat("sqrt((x)) - sqrt(1) <= 2").problemId, problemId);
  for (const claim of ["sqrt(x)-sqrt(1)<2", "2>=sqrt(x)-sqrt(1)", "sqrt(1)-sqrt(x)<=2", "sqrt(x)+sqrt(1)<=2"]) {
    assert.throws(() => repeat(claim), /problemId/);
  }
});

test("radical differences preserve both signs, zeros, intervals and irrational roots", () => {
  assert.deepEqual(points(check("sqrt(x+1)-sqrt(x-2)=1")), [["3", "1"]]);
  assert.deepEqual(points(check("-1=sqrt(x-2)-sqrt(x+1)")), [["3", "1"]]);
  assert.deepEqual(check("sqrt(x+1)-sqrt(x-2)=-1").solutionCells, []);
  assert.deepEqual(check("sqrt(1)-sqrt(1)=2").solutionCells, []);
  assert.deepEqual(points(check("sqrt(x)-sqrt(1)=0")), [["1", "1"]]);
  assert.deepEqual(points(check("sqrt(0)-sqrt(x)=-2")), [["4", "1"]]);
  assert.deepEqual(check("sqrt(x^2)-sqrt(0)=x").solutionCells,
    [{ kind: "root", root: "r1" }, interval("r1")]);
  const irr = check("sqrt(x^2)-sqrt(2)=0");
  assert.equal(irr.solutionCells.length, 2);
  assert.ok(irr.rootPolynomial && irr.solutionCells.every(cell => {
    const root = irr.roots.find(r => r.id === cell.root);
    return root.lower && root.upper && !root.point;
  }));
});

test("logs do not accept negative factors even when the product or quotient is positive", () => {
  for (const claim of ["log(x-1)+log(x+1)=log(8)", "ln(8)=ln(x-1)+log(x+1)"]) {
    const r = check(claim);
    assert.deepEqual(points(r), [["3", "1"]]);
    assert.equal(at(r, -3).claim, null);
    assert.ok(r.exclusions.includes("(x - 1) > 0"));
    assert.ok(r.reductions.some(row => row.rule === "log_sum"));
  }
  assert.deepEqual(points(check("0=log(x)+ln(x)")), [["1", "1"]]);
  assert.deepEqual(points(check("log(2)=ln(x+1)-ln(x-1)")), [["3", "1"]]);
  assert.deepEqual(check("ln(x)-log(x)=0").solutionCells, [interval("r1")]);
  assert.deepEqual(check("log(x)-log(x)=log(x^2)").solutionCells,
    [{ kind: "root", root: "r3" }]);
  for (const claim of ["log(-x)+ln(x)=0", "ln(x)-log(0)=0", "log(x)+log(1)=ln(-1)"]) {
    assert.equal(check(claim, {}, "incomplete").emptyDomain, true);
  }
});

test("exponential products and quotients are exact without evaluating exp", () => {
  for (const claim of ["exp(x)*exp(x+1)=exp(3)", "exp(3)=exp(x)*exp(x+1)"]) {
    const r = check(claim);
    assert.deepEqual(points(r), [["1", "1"]]);
    assert.equal(r.reductions.length, 1);
  }
  assert.deepEqual(points(check("1=exp(2*x)/exp(x+2)")), [["2", "1"]]);
  assert.deepEqual(points(check("exp(x)/exp(1000000)=exp(1)")), [["1000001", "1"]]);
  assert.deepEqual(check("exp(x)*exp(-x)=1").solutionCells, [interval()]);
  assert.deepEqual(check("exp(x)/exp(x)=exp(1)").solutionCells, []);
});

test("denominator signs, zero powers and canceled reciprocals keep original holes and assumption poles", () => {
  const r = check("sqrt(1/x^2)+sqrt(0)=1/x");
  assert.deepEqual(r.solutionCells, [interval("r1")]);
  assert.equal(at(r, 0).claim, null);
  assert.deepEqual(points(check("sqrt(1/x^2)-sqrt(1)=1/x-1", { assumptions: ["x^2=4"] })), [["2", "1"]]);
  assert.deepEqual(points(check("log(1/x)+log(1/x)=0")), [["1", "1"]]);
  assert.deepEqual(check("exp(1/(1/x))/exp(x)=1").solutionCells, [interval(undefined, "r1"), interval("r1")]);
  const holes = check("1=exp((1/(x-2))^0)/exp(1)", { assumptions: ["1/(1/x)>0"] });
  assert.equal(at(holes, 2).claim, null);
  assert.deepEqual(at(holes, 0).assumptions, [null]);
  assert.ok(holes.exclusions.includes("(x - 2) != 0") && holes.exclusions.includes("x != 0"));
  assert.deepEqual(holes.solutionCells, [interval("r1", "r2"), interval("r2")]);
  assert.deepEqual(check("sqrt(1)+sqrt(0)=(1/x)^0").solutionCells, [interval(undefined, "r1"), interval("r1")]);
});

test("normalized IDs bind labels, assumptions, orientation and operator; empty domains are not successes", () => {
  const spec = problem("ln(t)+ln(t)=0", { variables: ["t"], assumptions: ["t<3"], obligations: ["open label"] });
  const r = check(spec.claim, spec, "incomplete");
  assert.deepEqual(r.unresolved, spec.obligations);
  assert.equal(r.variable, "t");
  assert.deepEqual(points(r), [["1", "1"]]);
  const solve = changes => compoundSolve({ problem: { ...spec, ...changes }, problemId: r.problemId });
  assert.equal(solve({ claim: "ln (t) + ln((t)) = 0" }).problemId, r.problemId);
  for (const change of [{ claim: "ln(t)-ln(t)=0" }, { claim: "0=ln(t)+ln(t)" }, { obligations: [] }, { assumptions: [] }]) {
    assert.throws(() => solve(change), /problemId/);
  }
  for (const assumptions of [["x<0"], ["x=1", "x=2"]]) {
    const result = check("sqrt(x)-sqrt(x)=0", { assumptions }, "incomplete");
    assert.equal(result.eligibleCellCount, 0);
    assert.equal(result.emptyDomain, true);
    assert.ok(result.unresolved.length);
  }
});

test("anchored grammar rejects nested, ambiguous, unsupported or over-budget problems without fallback", () => {
  for (const claim of [
    "sqrt(x)-sqrt(0)=sqrt(x)", "sqrt(sqrt(x))+sqrt(1)=2", "sqrt(x)+sqrt(1)=x(1)", "sqrt(x)+sqrt(x)=xx",
    "sqrt(x)+sqrt(1)=1/2x", "sqrt(x)+sqrt(1)=1/0", "sqrt(x)+sqrt(1)=y", "sqrt(x)-sqrt(1)<sqrt(4)",
    "sqrt(4)>=sqrt(x)-sqrt(1)", "sqrt(sqrt(x))-sqrt(x)<2", "sqrt(x)-sqrt(1)≠1/2x", "sqrt(x)-log(1)>2",
    "sqrt(sqrt(x))+sqrt(x+0)≤1", "sqrt(sqrt(x))+sqrt(1/(1/x))=2", "sqrt(sqrt(x))+sqrt(x)=sqrt(4)",
    "sqrt(sqrt(x))+sqrt(sqrt(x))=2", "sqrt(sqrt(sqrt(x)))+sqrt(x)=2", "sqrt(sqrt(x)+1)+sqrt(x)=2",
    "sqrt(x)+sqrt(1)=sqrt(sqrt(x))", "sqrt(x)-sqrt(sqrt(x))=2", "sqrt(x)+sqrt(1)<sqrt(1)+sqrt(0)",
    "sqrt(x)+sqrt(1)≤2<3", "sqrt(x)+sqrt(x)≠sqrt(x=1)", "sqrt(log(x))+sqrt(x)>2",
    "log(x)+log(1)≥0", "1!=exp(x)/exp(1)", "sqrt(x^25)+sqrt(1)<2", "sqrt(sqrt(x^25))+sqrt(x^25)≥2",
    "2sqrt(x)+sqrt(1)=2", "(sqrt(x)+sqrt(1))=2", "sqrt(x)+sqrt(1)+1=2", "sqrt(x)+sqrt(1)=2=2",
    "log(x)+ln(x)=x-x", "ln(x)+exp(1)=0", "log(x)+log(1)=log(1)(x)", "ln(x)++ln(1)=0",
    "log(x)+ln(1)=ln(x)+ln(1)", "exp(x)exp(1)=1", "exp(x)*exp(1)=0", "exp(x)+exp(1)=1",
    "exp(x)*exp(1)=exp(ln(x))", "exp(x)*exp(1)=exp(2);x", "exp(x^25-1)*exp(0)=1", "x=0",
  ]) assert.ok(check(claim, { obligations: ["open"] }, "unsupported").unresolved.includes("open"));
  for (const extra of [{ variables: ["x", "y"] }, { quantifier: "exists" }, { domain: "integer" },
    { assumptions: ["ln(x)>0"] }, { assumptions: ["x(1)=1"] }, { assumptions: ["y=1"] }]) {
    check("exp(x)/exp(x)=1", extra, "unsupported");
  }
});

test("request data must be plain, bounded and accessor-free", () => {
  const spec = problem("sqrt(x)+sqrt(x)=2");
  for (const args of [
    null, {}, { problem: spec, problemId: null }, { problem: spec, method: "fake" },
    { get problem() { assert.fail("getter invoked"); } }, { problem: { ...spec, get claim() { assert.fail("getter invoked"); } } },
    { problem: { ...spec, claim: spec.claim.padEnd(513) } }, { problem: { ...spec, assumptions: new Array(1) } },
    { problem: { ...spec, obligations: ["a\nb"] } },
  ]) assert.throws(() => compoundSolve(args), error => error.code !== "ERR_ASSERTION");
  check(spec.claim.padEnd(512), { assumptions: Array(8).fill("x>0") });
});
