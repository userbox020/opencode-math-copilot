import assert from "node:assert/strict";
import test from "node:test";
import { analyze, compile, createCompiler } from "../lib/algebra.js";
import { branches } from "../lib/branches.js";
import { prepareProblem } from "../lib/problem.js";
import { realAudit, realPartition, realPartitionWithAuxiliary } from "../lib/real-audit.js";

test("constant parsing is explicit, including cache hits and map callbacks", () => {
  const cached = createCompiler();
  for (const parse of [compile, cached]) {
    assert.throws(() => parse("1=1"), /variable/);
    const item = parse("1=1", true);
    assert.deepEqual(item.variables, []);
    assert.equal(item.normalized, "1 = 1");
    assert.throws(() => parse("1=1"), /variable/);
    assert.throws(() => ["x=x", "1=1"].map(parse), /variable/);
  }
  assert.equal(cached("x=x", true), cached("x=x"));
  assert.throws(() => analyze({ expression: "1=1" }), /variable/);
  const problem = { variables: ["x"], domain: "real", quantifier: "solve", claim: "1=1" };
  assert.throws(() => prepareProblem(problem, undefined, cached), /variable/);
});

test("constant steps, assumptions and cases use the original token and character budgets", () => {
  const sum = "1+".repeat(94) + "1=95"; // 191 tokens; unary plus uses the last token.
  const full = "1" + " ".repeat(509) + "=1";
  const steps = ["x=x", sum, "+" + sum, full];
  assert.equal(realAudit({ steps, assumptions: [full] }).status, "exact_equivalence");
  const problem = { variables: ["x"], domain: "real", quantifier: "solve", claim: steps[0] };
  assert.equal(branches({ problem, split: "1".padEnd(512), branches: [{ when: full, steps }] }).status, "checked");
  assert.throws(() => compile(full + " ", true), /512 characters/);
  assert.throws(() => compile("1+" + sum, true), /192 tokens/);
  for (const text of ["1=", "1=1+", "1=1/", "1=1^", "1=1 2", "1=1=1"]) {
    assert.equal(realAudit({ steps: ["x=x", text] }).status, "unsupported");
    assert.throws(() => branches({ problem, branches: [{ when: text }] }));
  }
});

test("a lost branch outside small probes has an exact witness and a one-based failing step", () => {
  const steps = ["(x-37)^2=0", "(37-x)^4=0", "1=0", "x=x"];
  const result = realAudit({ steps }, createCompiler());
  assert.equal(result.status, "refuted");
  assert.equal(result.evidence, "real_cells");
  assert.deepEqual(result.firstFailure, { from: 2, to: 3 });
  assert.deepEqual(result.firstIssue, { from: 2, to: 3, status: "refuted", cellIndex: 1 });
  assert.deepEqual(result.solutionSets, [[1], [1], [], [0, 1, 2]]);
  const [first, failed, last] = result.transitions;
  assert.equal(first.status, "exact_equivalence");
  assert.equal(failed.lostCount, 1);
  assert.equal(failed.witness.kind, "lost");
  assert.deepEqual(failed.witness.cell.point, ["37", "1"]);
  assert.deepEqual(failed.witness.cell, result.chart[failed.witness.cellIndex].cell);
  assert.equal(last.gainedCount, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("shared and repeated irrational roots are singleton cells, not samples", () => {
  const steps = ["x^2=2", "(x^2-2)^2=0", "x^2<2"];
  const result = realAudit({ steps, assumptions: ["x>0"] });
  assert.equal(result.cellCount, 7);
  assert.equal(result.eligibleCellCount, 3);
  assert.deepEqual(result.solutionSets, [[5], [5], [4]]);
  assert.deepEqual(result.chart[4].signs, [-1, 1, -1, 1]);
  assert.deepEqual(result.chart[5].truth, [true, true, false, true]);
  const [same, changed] = result.transitions;
  assert.equal(same.status, "exact_equivalence");
  assert.deepEqual([changed.lostCount, changed.gainedCount], [1, 1]);
  const { cell } = changed.witness;
  assert.equal(cell.kind, "root");
  assert.equal(cell.point, undefined);
  assert.ok(cell.polynomial.every(v => typeof v === "string"));
  const [a, b] = cell.lower.map(BigInt), [c, d] = cell.upper.map(BigInt);
  assert.ok(a >= 0n && a*a < 2n*b*b && c*c > 2n*d*d);
});

test("forward implication permits gains but not losses; restrictions apply to all steps", () => {
  const steps = ["3t=17", "9t^2=289"];
  const forward = realAudit({ variable: "t", steps, direction: "implies" });
  assert.equal(forward.status, "exact_implication");
  assert.equal(forward.firstFailure, null);
  assert.equal(forward.firstIssue, null);
  assert.equal(forward.transitions[0].gainedCount, 1);
  assert.deepEqual(forward.transitions[0].witness.cell.point, ["-17", "3"]);
  assert.equal(realAudit({ variable: "t", steps }).status, "refuted");
  assert.equal(realAudit({ variable: "t", steps: steps.toReversed(), direction: "implies" }).status, "refuted");
  assert.equal(realAudit({ variable: "t", steps, assumptions: ["1/t>0", "1<2"] }).status, "exact_equivalence");
});

test("first issue is ordered and references the retained chart under the requested direction", () => {
  const steps = ["(x^2-1)/(x-1)=0", "x+1=0", "x=1"];
  const result = realAudit({ steps });
  assert.equal(result.status, "refuted");
  assert.deepEqual(result.firstFailure, { from: 2, to: 3 });
  assert.deepEqual(result.firstIssue, { from: 1, to: 2, status: "domain_changed", cellIndex: 3 });
  assert.deepEqual(result.chart[result.firstIssue.cellIndex].truth, [null, false, true]);
  const guarded = realAudit({ steps, assumptions: ["x!=1"] });
  assert.equal(guarded.firstIssue.from, 2);
  const forward = realAudit({ steps: ["x=2", "x^2=4", "x=2"], direction: "implies" });
  assert.deepEqual(forward.firstIssue, { from: 2, to: 3, status: "refuted", cellIndex: 1 });
  const gained = ["x/x=2", "x=x"];
  const domain = realAudit({ steps: gained, direction: "implies" });
  assert.deepEqual(domain.firstIssue, { from: 1, to: 2, status: "domain_changed", cellIndex: 1 });
  assert.equal(realAudit({ steps: gained }).firstIssue.status, "refuted");
});

test("undefined-only and empty checks are issues, not logical refutations", () => {
  const steps = ["x/x=1", "1/x=0", "x=0"];
  const holes = realAudit({ steps, assumptions: ["x=0"] });
  assert.deepEqual(holes.firstIssue, { from: 1, to: 2, status: "undefined_only", cellIndex: 1 });
  assert.deepEqual(holes.firstFailure, { from: 2, to: 3 });
  const empty = realAudit({ steps, assumptions: ["x=0", "x!=0"] });
  assert.deepEqual(empty.firstIssue, { from: 1, to: 2, status: "no_eligible_cells" });
  assert.equal(empty.firstFailure, null);
});

test("witness selection keeps the first changed hole or first loss even after earlier gains", () => {
  const steps = ["(x-143)/(x-143)=2", "x<=144", "x>145", "x<=144"];
  const result = realAudit({ steps, direction: "implies" });
  const [changed, , lost] = result.transitions;
  assert.deepEqual([changed.status, changed.gainedCount, changed.domainChangeCount], ["domain_changed", 4, 1]);
  assert.deepEqual(changed.witness, { cell: result.chart[1].cell, cellIndex: 1, kind: "gained", before: null, after: true });
  assert.deepEqual([lost.status, lost.gainedCount, lost.lostCount], ["refuted", 4, 1]);
  assert.deepEqual(lost.witness, { cell: result.chart[6].cell, cellIndex: 6, kind: "lost", before: true, after: false });
  assert.equal(realAudit({ steps }).transitions[0].witness.cellIndex, 0);
});

test("unsupported suffix diagnostics reuse compiled prefixes without returning partial charts", () => {
  const mixed = ["(x^2-1)/(x-1)=0", "x+1=0", "x=1"];
  for (const suffix of [["sin(x)=0"], ["x^25=1"], ["x^25=1", "sin(x)=0"]]) {
    const steps = [...mixed, ...suffix];
    let calls = 0;
    const result = realAudit({ steps }, (...args) => { calls++; return compile(...args); });
    assert.equal(calls, steps.length);
    assert.equal(result.status, "unsupported");
    assert.equal(result.scope, "Not evaluated.");
    if (suffix.at(-1) === "sin(x)=0") assert.equal(result.firstFailure.step, steps.length);
    else assert.equal(result.firstFailure, null);
    assert.deepEqual(result.firstIssue, { from: 1, to: 2, status: "domain_changed", checkedTransitions: 2 });
    assert.deepEqual([result.cellCount, result.eligibleCellCount, result.chart, result.transitions, result.solutionSets],
      [0, 0, [], [], []]);
  }
  const steps = ["x=1", "x^2=1", "sin(x)=0"];
  assert.deepEqual(realAudit({ steps }).firstIssue, { from: 1, to: 2, status: "refuted", checkedTransitions: 1 });
  assert.deepEqual(realAudit({ steps, direction: "implies" }).firstIssue,
    { from: 2, to: 3, step: 3, status: "unsupported", checkedTransitions: 1 });
  assert.deepEqual(realAudit({ steps }, createCompiler(), { checkPrefix: false }).firstIssue,
    { from: 2, to: 3, step: 3, status: "unsupported", checkedTransitions: 0 });
  assert.deepEqual(realAudit({ steps, assumptions: ["y=1"] }).firstIssue,
    { assumption: 1, status: "unsupported", checkedTransitions: 0 });
});

test("inequality reversal, negative denominators and both tails have signed cells", () => {
  const result = realAudit({ steps: ["x<3", "-x>-3", "-x<-3"] });
  assert.deepEqual(result.chart.map(row => row.cell.kind), ["interval", "root", "interval"]);
  assert.deepEqual(result.chart.map(row => row.signs), [[-1, 1, 1], [0, 0, 0], [1, -1, -1]]);
  assert.deepEqual(result.solutionSets, [[0], [0], [2]]);
  assert.deepEqual(result.firstFailure, { from: 2, to: 3 });
  assert.equal(result.transitions[1].witness.cell.kind, "interval");
  const fraction = realAudit({ steps: ["1/x<=0", "x<0"], assumptions: ["x!=0"] });
  assert.equal(fraction.status, "exact_equivalence");
  assert.deepEqual(fraction.chart.map(row => row.signs[0]), [-1, null, 1]);
  assert.equal(realAudit({ steps: ["1=1", "2>=1"] }).cellCount, 1);
});

test("the reusable partition preserves expression order, bare signs and hidden guards", () => {
  const compiled = ["x", "x/x=1", "x^0", "1/(1/x)", "1/x>0", "(-x)/x"].map(compile);
  const rows = realPartition(compiled);
  assert.deepEqual(rows.map(row => row.signs), [
    [-1, 0, 1, -1, -1, -1], Array(6).fill(null).with(0, 0), [1, 0, 1, 1, 1, -1],
  ]);
  assert.deepEqual(rows[0].truth, [null, true, null, null, false, null]);
  assert.deepEqual(rows[1].truth, Array(6).fill(null));
  assert.ok(rows.every(row => !Object.hasOwn(row.cell, "signs")));
  assert.throws(() => realPartition([compile("x=0"), compile("y=0")]), /variable/);
  // More than 64 raw inputs, but only three distinct sparse maps.
  const repeated = Array.from({ length: 30 }, (_, i) => compile(i % 2 ? "1/(x+1)" : "1/(1+x)"));
  assert.equal(realPartition(repeated).length, 3);
});

test("partition keys separate zero, signed constants and monomials alongside identity duplicates", () => {
  const line = compile("x<0");
  const rows = realPartition([line, compile("0=0", true), compile("-1<0", true),
    compile("x^2>0"), compile("-x<0"), compile("1/x>0"), line]);
  assert.deepEqual(rows.map(row => row.signs), [
    [-1, 0, -1, 1, 1, -1, -1], [0, 0, -1, 0, 0, null, 0], [1, 0, -1, 1, -1, 1, 1],
  ]);
  assert.deepEqual(rows[1].truth, [false, true, true, false, false, null, false]);
  // Same term count, support and coefficient sum, but opposite signs.
  assert.deepEqual(realPartition([compile("x-1"), compile("1-x")]).map(r => r.signs),
    [[-1, 1], [0, 0], [1, -1]]);
  // Matching constant terms and differing insertion orders are not enough.
  const common = ["x-152", "2*x-152", "-152+x", "1/(2*x-152)"].map(compile);
  assert.deepEqual(realPartition(common).filter(r => r.cell.point).map(r => r.signs),
    [[-1, 0, -1, null], [0, 1, 0, 1]]);
});

test("sparse auxiliary duplicates preserve exact coefficients, primary cuts and guards in either order", () => {
  const sparse = Array.from({ length: 66 }, (_, i) => compile(i % 2
    ? "x^2-9007199254740993+9007199254740992*x^4<0" : "9007199254740992*x^4+x^2-9007199254740993=0"));
  const auxiliary = [...sparse, ...["9007199254740993*x^4+x^2-9007199254740993>0",
    "2+x<=0", "x-7>0", "x-1=0", "x-5=0"].map(compile)];
  const items = [...auxiliary, ...["1/(x+2)>0", "(x-7)^0=1", "x=1"].map(compile)];
  const rows = realPartitionWithAuxiliary(items, new Set(auxiliary));
  assert.deepEqual(rows.filter(r => r.cell.kind === "root").map(r => r.cell.point),
    [["-2", "1"], ["1", "1"], ["7", "1"]]);
  assert.equal(rows[1].signs.at(-3), null);
  assert.equal(rows[5].truth.at(-2), null);
  assert.deepEqual(rows[3].truth.slice(0, sparse.length), sparse.map((_, i) => i % 2 === 0));
  assert.equal(rows[3].signs[sparse.length], 1);
  const reversed = realPartitionWithAuxiliary(items.toReversed(), new Set(auxiliary));
  assert.deepEqual(reversed, rows.map(({ cell, truth, signs }) =>
    ({ cell, truth: truth.toReversed(), signs: signs.toReversed() })));
});

test("repeated partitions of the same compiled chain own all their result data", () => {
  const parse = createCompiler();
  const items = ["(x^2-1)/(x-1)=0", "x+1=0", "(x^2-1)/(x-1)=0", "x!=1"].map(s => parse(s));
  const rows = realPartition(items);
  const expected = structuredClone(rows);
  rows[0].cell.sample[0] = "changed";
  rows[1].cell.polynomial.length = 0;
  rows[1].cell.point[0] = "changed";
  rows[2].truth.fill(null);
  rows[3].signs.fill(1);
  assert.deepEqual(realPartition(items), expected);
});

test("radical comparison cuts give fresh, byte-stable partitions in either column order", () => {
  for (const tests of [
    ["(x+2)^2-(x+3)-(2*x+1)>=0", "4*(x+3)*(2*x+1)<=((x+2)^2-(x+3)-(2*x+1))^2", "2*x+1>=0"],
    ["(x+2)^2-(x+3)>=0", "(x+3)*(4*(x+2)+1)<=((x+2)^2-(x+3))^2"],
  ]) {
    const items = [...tests, "x+2>=0", "x+3>=0", "1/(x+2)"].map(compile);
    const rows = realPartition(items);
    const bytes = JSON.stringify(rows);
    const reversed = realPartition(items.toReversed());
    assert.ok(rows.length > 5);
    for (const [i, row] of reversed.entries()) {
      assert.notEqual(row.cell, rows[i].cell);
      assert.equal(JSON.stringify(row.cell), JSON.stringify(rows[i].cell));
      assert.deepEqual(row.signs, rows[i].signs.toReversed());
      assert.deepEqual(row.truth, rows[i].truth.toReversed());
    }
    rows[1].cell.polynomial.length = 0;
    rows[0].signs.fill(null);
    assert.ok(JSON.stringify(realPartition(items)) === bytes);
  }
});

test("holes distinguish gains, guard-only losses, domain changes and undefined-only comparisons", () => {
  const steps = ["(x^2-1)/(x-1)=2", "x+1=2"];
  const [t] = realAudit({ steps }).transitions;
  assert.deepEqual([t.undefinedCount, t.domainChangeCount, t.gainedCount], [1, 1, 1]);
  assert.deepEqual([t.witness.kind, t.witness.before, t.witness.after], ["gained", null, true]);
  assert.equal(realAudit({ steps, direction: "implies" }).status, "domain_changed");
  assert.equal(realAudit({ steps, assumptions: ["1/(x-1)!=0"] }).status, "exact_equivalence");
  const changed = realAudit({ steps: ["x/x=2", "1=2"] });
  assert.equal(changed.status, "domain_changed");
  assert.equal(changed.transitions[0].witness.kind, "domain_change");
  for (const guarded of ["x^0=1", "(1/x)^0=1", "1/(1/x)=x"]) {
    const result = realAudit({ steps: ["1=1", guarded], direction: "implies" });
    assert.equal(result.status, "refuted");
    assert.deepEqual(result.transitions[0].witness.cell.point, ["0", "1"]);
    assert.equal(result.transitions[0].witness.after, null);
  }
  const holes = ["x^0=1", "1/x=0"];
  assert.equal(realAudit({ steps: holes, assumptions: ["x=0"] }).status, "undefined_only");
  assert.equal(realAudit({ steps: holes, assumptions: ["x=0", "1/x>0"] }).status, "no_eligible_cells");
  assert.equal(realAudit({ steps: holes, assumptions: ["0=1"] }).status, "no_eligible_cells");
});

test("strict inputs, unsupported comparisons and isolation limits never produce sampled evidence", () => {
  const steps = ["x=0", "x^2=0"];
  for (const fields of [
    { steps: ["x=1"] }, { steps: Array(11).fill("x=0") }, { steps: Array(2) }, { steps: [0, "x=1"] },
    { steps: [" ", "1=0"] }, { steps: ["x".repeat(513), "1=1"] }, { assumptions: Array(9).fill("x>0") },
    { variable: "xy" }, { direction: "iff" }, { samples: [] }, { range: [1, 2] }, { [Symbol()]: true },
  ]) assert.throws(() => realAudit({ steps, ...fields }));
  let accessed = false;
  assert.throws(() => realAudit({ get steps() { accessed = true; return steps; } }));
  assert.equal(accessed, false);
  for (const text of ["1=", "x+y=0", "x+1", "sin(x)=0", "1/0=1"]) {
    const result = realAudit({ steps: [...steps, text] });
    assert.equal(result.status, "unsupported");
    assert.equal(result.firstFailure.step, 3);
  }
  assert.equal(realAudit({ steps, assumptions: ["y=1"] }).firstFailure.assumption, 1);
  const large = realAudit({ steps: ["x^25=1", "x=1"] });
  assert.equal(large.status, "unsupported");
  assert.deepEqual(large.firstIssue, { status: "unsupported", checkedTransitions: 0 });
  assert.match(large.reason, /degree/i);
  assert.deepEqual(large.chart, []);
});

test("complex signed charts fit the JSON cap or fail explicitly without a partial chart", () => {
  const scale = 10n ** 22n;
  const comparisons = Array.from({ length: 15 }, (_, i) => `${scale}x<${BigInt(i + 1)*scale + 1n}`);
  const result = realAudit({ steps: comparisons.slice(0, 10), assumptions: comparisons.slice(10) });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 56000);
  assert.equal(result.status, "unsupported");
  assert.match(result.reason, /limit|exceeds/);
  assert.deepEqual(result.chart, []);
});

test("large decimal cells use the exact byte limit even with only 19 rows", () => {
  function audit(scale) {
    return realAudit({ steps: Array.from({ length: 9 }, (_, i) => `${scale}x<${BigInt(i + 1)*scale + 1n}`) });
  }
  const fits = audit(10n ** 28n);
  assert.equal(fits.status, "refuted");
  const size = Buffer.byteLength(JSON.stringify(fits));
  assert.ok(size > 54000 && size < 56000);
  const large = audit(10n ** 30n);
  assert.equal(large.status, "unsupported");
  assert.match(large.reason, /output exceeds the size limit/);
  assert.deepEqual(large.chart, []);
});
