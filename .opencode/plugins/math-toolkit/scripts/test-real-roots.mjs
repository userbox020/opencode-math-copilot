import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../lib/algebra.js";
import { createChartMemo, reduceFraction, signChart, signChartWithAuxiliary } from "../lib/real-roots.js";

const poly = text => compile(/^-?\d+$/.test(text) ? `x-x+(${text})` : text).numerator;
const less = ([a, b], [c, d]) => BigInt(a) * BigInt(d) < BigInt(c) * BigInt(b);

test("fraction reduction keeps relative contents, multiplicities and signs", () => {
  for (const [a, b, numerator, denominator, factor] of [
    ["6x+6", "-10x-10", "3", "-5", "2x+2"],
    ["-15(2x-1)^2", "9(2x-1)", "-5(2x-1)", "3", "3(2x-1)"],
    ["4(t-2)^3*(t+1)", "-6(t-2)^2*(t-3)", "2(t-2)*(t+1)", "-3(t-3)", "2(t-2)^2"],
    ["-12Z^9", "-18Z^5", "-2Z^4", "-3", "6Z^5"],
    ["-6", "-15", "-2", "-5", "3"],
    ["4", "-6x-12", "2", "-3x-6", "2"],
    ["-x-1", "1-x", "-x-1", "1-x", "1"],
    ["2x", "-1", "2x", "-1", "1"],
    ["x-x", "-3x-6", "0", "1", "-3x-6"],
    ["x-x", "1", "0", "1", "1"],
  ]) {
    assert.deepEqual(reduceFraction(poly(a), poly(b)), {
      numerator: poly(numerator), denominator: poly(denominator), factor: poly(factor),
    }, `${a} / ${b}`);
  }
});

test("fraction witnesses reconstruct both raw inputs without mutating or aliasing them", () => {
  function product(a, b) {
    const result = new Map();
    for (const [x, m] of a) for (const [y, n] of b) {
      const value = (result.get(x + y) ?? 0n) + m * n;
      if (value) result.set(x + y, value);
      else result.delete(x + y);
    }
    return result;
  }
  const numerators = ["0", "1", "-3x", "8x^2-2", "-6(x+2)^3", "x^32"].map(poly);
  const denominators = ["1", "-6", "x^2", "4x+2", "9(x+2)^2", "x^3-x"].map(poly);
  for (const a of numerators) for (const b of denominators) {
    const originals = [new Map(a), new Map(b)];
    const { numerator, denominator, factor } = reduceFraction(a, b);
    assert.ok(denominator.size && factor.size);
    assert.deepEqual([product(factor, numerator), product(factor, denominator)], originals);
    numerator.clear();
    denominator.clear();
    factor.clear();
    assert.deepEqual([a, b], originals);
  }
});

test("content gcd preserves exact and nearly exact quotient runs across integer boundaries", () => {
  const constant = n => new Map([["", n]]);
  for (const d of [(1n << 53n) - 1n, 1n << 64n, (1n << 229n) + 37n]) {
    const a = 89n * d, b = 55n * d;
    // Perturb by the preceding Fibonacci pair: 89*34 - 55*55 = 1
    // forces the new gcd to be one.
    for (const [x, y, factor] of [[a, b, d], [a + 55n, b + 34n, 1n]]) {
      assert.deepEqual(reduceFraction(constant(y), constant(-x)), {
        numerator: constant(y / factor), denominator: constant(-x / factor), factor: constant(factor),
      });
    }
  }
});

test("nonmonic pseudo-division rescales prefix content until the divisor reaches it", () => {
  for (const shift of [347, 463]) {
    const common = `(${7 * shift}x-11)`;
    const a = `((x-${shift})^8+3x^3+2)`, b = `(15x^2+6x-1)`;
    for (const sign of ["", "-"]) {
      assert.deepEqual(reduceFraction(poly(`${common}*${a}`), poly(`${sign}${common}*${b}`)), {
        numerator: poly(a), denominator: poly(`${sign}${b}`), factor: poly(common),
      });
    }
  }
});

test("fraction reduction enforces input and output bounds even on shortcuts", () => {
  const one = poly("1"), zero = new Map();
  assert.throws(() => reduceFraction(zero, zero), /nonzero/);
  assert.throws(() => reduceFraction(one, new Map([["x", 0n]])), /nonzero/);
  assert.throws(() => reduceFraction(poly("x"), poly("y")), /common/);
  assert.throws(() => reduceFraction(new Map([["x".repeat(33), 1n]]), one), /degree exceeds 32/);
  assert.throws(() => reduceFraction(zero, new Map([["", 1n << 256n]])), /coefficient exceeds 256 bits/);
  const m = (1n << 256n) - 1n;
  // Q = m*x^2 + (m+1)*x + 1 exceeds the cap, though both products fit.
  const a = new Map([["xxx", m], ["xx", 1n], ["x", -m], ["", -1n]]); // Q*(x-1)
  const b = new Map([["xxxx", m], ["xxx", 1n], ["x", m], ["", 1n]]); // Q*(x^2-x+1)
  const line = poly("x-1");
  for (const [n, d] of [[a, line], [line, a], [a, b]]) {
    assert.throws(() => reduceFraction(n, d), /coefficient exceeds 256 bits/);
  }
});

function checkPair(pair) {
  assert.equal(pair.length, 2);
  assert.match(pair[0], /^(?:0|-?[1-9]\d*)$/);
  assert.match(pair[1], /^[1-9]\d*$/);
}

function chart(...expressions) {
  const cells = signChart(expressions.map(poly));
  assert.equal(cells.length % 2, 1);
  for (const [i, cell] of cells.entries()) {
    assert.equal(cell.signs.length, expressions.length);
    if (i % 2 === 0) {
      assert.equal(cell.kind, "interval");
      checkPair(cell.sample);
      continue;
    }
    assert.equal(cell.kind, "root");
    checkPair(cell.lower);
    checkPair(cell.upper);
    assert.ok(less(cells[i - 1].sample, cell.lower));
    assert.ok(less(cell.lower, cell.upper));
    assert.ok(less(cell.upper, cells[i + 1].sample));
    if (cell.point) {
      checkPair(cell.point);
      assert.ok(less(cell.lower, cell.point));
      assert.ok(less(cell.point, cell.upper));
    }
  }
  return cells;
}

test("zero, constants and polynomials without real roots give one cell", () => {
  assert.deepEqual(signChart([]), [{ kind: "interval", sample: ["0", "1"], signs: [] }]);
  assert.deepEqual(chart("x-x", "x-x-7", "x^0", "-x^4-1"), [
    { kind: "interval", sample: ["0", "1"], signs: [0, -1, 1, -1] },
  ]);
  assert.deepEqual(signChart([new Map([["", 0n]]), new Map([["", 3n]])])[0].signs, [0, 1]);
});

test("coincident primitive lines preserve signed columns and exact isolation endpoints", () => {
  assert.deepEqual(chart("-7x", "x", "2x", "x-x", "x-x-3"), [
    { kind: "interval", sample: ["-2", "1"], signs: [1, -1, -1, 0, -1] },
    { kind: "root", lower: ["-1", "1"], upper: ["1", "1"], polynomial: ["1", "0"],
      signs: [0, 0, 0, 0, -1], point: ["0", "1"] },
    { kind: "interval", sample: ["2", "1"], signs: [-1, 1, 1, 0, -1] },
  ]);
});

test("shared isolation cuts preserve signs for both the union and its proper factors", () => {
  const cells = chart("x^3-x", "x", "x-1", "x+1", "1-x", "(x+1)^2");
  assert.deepEqual(cells.map(c => c.signs), [
    [-1, -1, -1, -1, 1, 1], [0, -1, -1, 0, 1, 0], [1, -1, -1, 1, 1, 1],
    [0, 0, -1, 1, 1, 1], [-1, 1, -1, 1, 1, 1], [0, 1, 0, 1, 0, 1], [1, 1, 1, 1, -1, 1],
  ]);
  assert.deepEqual(cells.filter(c => c.kind === "root").map(c => c.point),
    [["-1", "1"], ["0", "1"], ["1", "1"]]);
});

test("linear cuts and full Sturm counts give identical boxes, samples and auxiliary signs", () => {
  // In this order each new factor contributes at most one line, including
  // the overlapping quadratic. Putting the cubic first forces full counts.
  const inputs = ["x", "x*(3x-2)", "-2x-2", "2-3x", "(x+1)^2", "x*(3x-2)*(x+1)",
    "x^2-1", "7x-2"].map(poly);
  const aux = new Set([6, 7]);
  for (const indices of [undefined, aux]) {
    const run = a => indices ? signChartWithAuxiliary(a, indices) : signChart(a);
    const cells = run(inputs);
    const swapped = inputs.slice();
    [swapped[0], swapped[5]] = [swapped[5], swapped[0]];
    const reference = run(swapped);
    for (const { signs } of reference) [signs[0], signs[5]] = [signs[5], signs[0]];
    assert.deepEqual(cells, reference);
  }
});

test("coefficient memo is opaque and accidental arguments do not supply arithmetic", () => {
  const input = [poly("(x-43)^6-3"), poly("(x-43)^2-3")];
  const expected = signChart(input), memo = createChartMemo();
  assert.ok(Object.isFrozen(memo));
  assert.deepEqual(Reflect.ownKeys(memo), []);
  const fake = new Proxy({}, { get() { throw new Error("unexpected property read"); } });
  for (const token of [null, 1, {}, fake, Object.create(memo), new Proxy(memo, {}), memo]) {
    assert.deepEqual(signChart(input, token), expected);
    assert.deepEqual(signChartWithAuxiliary(input, new Set([1]), token),
      signChartWithAuxiliary(input, new Set([1])));
  }
  assert.deepEqual([input, input].map(signChart), [expected, expected]);
});

test("warm coefficients preserve new line order, normalization, shifts and independent results", () => {
  const memo = createChartMemo();
  const lines = Array.from({ length: 7 }, (_, i) => `x-${41 + i}`);
  const product = lines.map(s => `(${s})`).join("*");
  const inputs = [...lines, product].map(poly);
  const first = signChart(inputs, memo);
  assert.deepEqual(first, signChart(inputs));
  first[1].polynomial.fill("0");
  first[1].signs.fill(0);
  first[1].point[0] = "0";
  inputs.at(-1).clear();
  for (const order of [[product, ...lines], [...lines, product], [`-7*${product}`, product, ...lines]]) {
    const next = order.map(poly);
    assert.deepEqual(signChart(next, memo), signChart(next));
  }
  for (const shift of [41, 42, 41]) {
    const t = `(x-${shift})`;
    const polys = [`${t}^4-4`, `${t}^2-2`, `-3*(${t}^2-2)^3`, `${t}^6-5`, `${t}^4-4`].map(poly);
    for (const aux of [new Set([1, 2, 3]), new Set([0, 3, 4]), new Set([3, 2, 1])]) {
      assert.deepEqual(signChartWithAuxiliary(polys, aux, memo), signChartWithAuxiliary(polys, aux));
    }
  }
});

test("coefficient memo saturation leaves later charts and earlier keys unchanged", () => {
  const memo = createChartMemo();
  for (const shift of [...Array.from({ length: 10 }, (_, i) => i + 35), 35]) {
    const t = `(x-${shift})`;
    const inputs = [22, 21, 20, 19].map((d, i) =>
      poly(`${t}^${d}+${t}^${Math.floor(d / 2)}+${t}-${3 + i}`));
    const aux = new Set([1, 2, 3]);
    assert.deepEqual(signChartWithAuxiliary(inputs, aux, memo), signChartWithAuxiliary(inputs, aux));
  }
});

test("Sturm rows agree with exact line counts through cancellation and binary64 overflow", () => {
  const near = m => ["x+1", "x", "x-1", `${m}x-${m + 1n}`];
  for (const lines of [
    near(3n), near((1n << 53n) - 1n), near(1n << 53n),
    // Distinguishing the last near pair requires cuts with q^11 > 2^1024.
    [...near((1n << 99n) - 1n), "x+3", "x-2", "x-3", "x-4", "x+2", "x-5", "x+4"],
    // Large intermediate contents and severe cancellation near the cluster.
    Array.from({ length: 10 }, (_, i) => {
      const q = 16381 + i * 17;
      return `${q}x-${(41 + i) * q + 1}`;
    }),
  ]) {
    const product = poly(lines.map(s => `(${s})`).join("*"));
    const factors = lines.map(poly);
    const reference = signChart([...factors, product]);
    for (const { signs } of reference) signs.unshift(signs.pop());
    assert.deepEqual(signChart([product, ...factors]), reference);
  }
});

test("low-degree cuts and refinement separate near roots and recover odd denominators", () => {
  const q = (1n << 77n) - 1n, n = 67n * q + 1n;
  const pair = `(x-67)*(${q}x-${n})`;
  const memo = createChartMemo();
  for (const product of [pair, `${pair}*(x-68)`]) {
    // Supply no individual lines: both isolation and refinement use the product.
    const inputs = [product, `-3*${product}`].map(poly);
    const cells = signChart(inputs, memo);
    const points = [["67", "1"], [String(n), String(q)]];
    if (product !== pair) points.push(["68", "1"]);
    assert.deepEqual(cells.filter(c => c.kind === "root").map(c => c.point), points);
    assert.deepEqual(signChart(inputs, memo), cells);
  }
});

test("translated Sturm filters and aligned dyadic retries agree with independent line cuts", () => {
  const q = (1n << 79n) - 1n;
  for (const shift of [512n, -512n]) {
    const lines = [0n, 1n, 2n, 4n, 8n].map(k => `(x-(${shift + k}))`);
    lines.push(`(${q}x-(${q * shift + 1n}))`);
    const product = poly(lines.join("*")), factors = lines.map(poly);
    const expected = signChartWithAuxiliary([...factors, product], new Set());
    for (const { signs } of expected) signs.unshift(signs.pop());
    const memo = createChartMemo();
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(signChartWithAuxiliary([product, ...factors], new Set(), memo), expected);
    }
    assert.deepEqual(signChart([product]).filter(c => c.kind === "root").map(c => c.point),
      expected.filter(c => c.kind === "root").map(c => c.point));
  }
});

test("separated boxes and high multiplicities preserve the signed gaps and both tails", () => {
  const cells = chart("(x+9)*(x+8)", "(x-8)*(x-9)", "-(x-8)^26", "1-x", "x-x");
  assert.deepEqual(cells.map(c => c.signs), [
    [1, 1, -1, 1, 0], [0, 1, -1, 1, 0], [-1, 1, -1, 1, 0], [0, 1, -1, 1, 0],
    [1, 1, -1, 1, 0], [1, 1, -1, 0, 0], [1, 1, -1, -1, 0], [1, 0, 0, -1, 0],
    [1, -1, -1, -1, 0], [1, 0, -1, -1, 0], [1, 1, -1, -1, 0],
  ]);
});

test("integer points including ±37, multiplicities and negative leading signs", () => {
  const cells = chart("-3(x+37)^2*x^3*(x-1)*(x-37)", "(x-37)^4", "1-x", "x-x");
  assert.deepEqual(cells.filter(c => c.kind === "root").map(c => c.point),
    [["-37", "1"], ["0", "1"], ["1", "1"], ["37", "1"]]);
  assert.deepEqual(cells.map(c => c.signs), [
    [1, 1, 1, 0], [0, 1, 1, 0], [1, 1, 1, 0], [0, 1, 1, 0],
    [-1, 1, 1, 0], [0, 1, 0, 0], [1, 1, -1, 0], [0, 0, -1, 0], [-1, 1, -1, 0],
  ]);
  for (const cell of cells.filter(c => c.kind === "root")) {
    assert.deepEqual(cell.polynomial, ["1", "-1", "-1369", "1369", "0"]);
  }
});

test("shared irrational roots use squarefree membership, not original sign flips", () => {
  const cells = chart("-(t^2-2)^2", "(t^2-2)^3*t", "t", "2-t^2");
  assert.deepEqual(cells.map(c => c.signs), [
    [-1, -1, -1, -1], [0, 0, -1, 0], [-1, 1, -1, 1], [-1, 0, 0, 1],
    [-1, -1, 1, 1], [0, 0, 1, 0], [-1, 1, 1, -1],
  ]);
  assert.deepEqual(cells[1].polynomial, ["1", "0", "-2", "0"]);
  assert.equal(cells[1].point, undefined);
  assert.equal(cells[5].point, undefined);
  assert.deepEqual(cells[3].point, ["0", "1"]);
});

test("repeated primitive parts keep independent signs, gaps and exact isolators", () => {
  const a = "(x^2-3)^2*(x+8)";
  const cells = chart(a, "-3x+6", `-5*${a}`, `2*${a}`, "x-2", "(x-9)^2");
  const reference = chart(a, "x-2", "(x-9)^2");
  for (const cell of reference) {
    const [s, t, u] = cell.signs;
    cell.signs = [s, t ? -t : 0, s ? -s : 0, s, t, u];
  }
  assert.deepEqual(cells, reference);
});

test("nonmonic factors recover reduced rational points, including negative fractions", () => {
  const cells = chart("(-6Z-4)^2*(5Z-7)", "9Z+6", "5Z-7");
  assert.deepEqual(cells[1].point, ["-2", "3"]);
  assert.deepEqual(cells[3].point, ["7", "5"]);
  assert.deepEqual(cells[1].polynomial, ["15", "-11", "-14"]);
  assert.deepEqual(cells.map(c => c.signs), [
    [-1, -1, -1], [0, 0, -1], [-1, 1, -1], [0, 1, 0], [1, 1, 1],
  ]);
  assert.deepEqual(chart("(3Z+2)(5Z-7)")[1].point, ["-2", "3"]);
});

test("distinct roots closer than binary64 spacing and a distant root stay ordered", () => {
  const cells = chart("x-1", "100000000000000000000x-100000000000000000001", "x+9007199254740993");
  assert.deepEqual(cells[1].point, ["-9007199254740993", "1"]);
  assert.deepEqual(cells[3].point, ["1", "1"]);
  assert.deepEqual(cells[5].point, ["100000000000000000001", "100000000000000000000"]);
  assert.deepEqual(cells[4].signs, [1, -1, 1]);
  assert.deepEqual(cells[5].signs, [1, 0, 1]);
});

test("mixed real and complex factors and a dense set of integer cuts", () => {
  const cells = chart("(x^2+1)*(x^2+3)*(x^2-9)", "x^2+1");
  assert.deepEqual(cells.map(c => c.signs), [[1, 1], [0, 1], [-1, 1], [0, 1], [1, 1]]);
  const lines = Array.from({ length: 24 }, (_, i) => `x-(${i - 12})`);
  const many = chart(...lines);
  assert.equal(many.length, 49);
  for (let i = 0; i < lines.length; i++) {
    assert.deepEqual(many[2 * i + 1].point, [String(i - 12), "1"]);
    assert.deepEqual(many[2 * i + 1].signs, lines.map((_, j) => i === j ? 0 : i > j ? 1 : -1));
  }
});

test("degree cap applies to the squarefree union, not the expanded product", () => {
  assert.equal(chart(...Array(64).fill("(x-1)^32")).length, 3);
  assert.throws(() => chart("x^24+1", "x"), /union degree exceeds 24/);
  assert.throws(() => signChart(Array(65).fill(new Map())), /at most 64/);
  assert.throws(() => signChart([new Map([["x".repeat(33), 1n]])]), /degree exceeds 32/);
  assert.throws(() => signChart([new Map([["", -(1n << 256n)]])]), /coefficient exceeds 256 bits/);
});

test("invalid maps and mixed variables fail explicitly", () => {
  assert.throws(() => signChart([null]), /Map/);
  assert.throws(() => signChart([new Map([["x", 1]])]), /bigint/);
  assert.throws(() => signChart([new Map([["1", 1n]])]), /single-letter/);
  assert.throws(() => chart("x", "X"), /common/);
  assert.throws(() => chart("xy"), /common/);
});

test("unresolved near-coincident roots fail at the depth limit rather than merging", () => {
  // x^16 - (2^120 x - 1)^2 has two roots very near 2^-120.
  const a = 1n << 120n;
  const p = new Map([["x".repeat(16), 1n], ["xx", -a * a], ["x", 2n * a], ["", -1n]]);
  assert.throws(() => signChart([p]), /depth limit/);
  // Even known rational roots must follow the same dyadic cuts and depth.
  const d = 1n << 192n;
  const lines = [poly("x"), new Map([["x", 1n], ["", d - 1n]]),
    ...[d - 1n, d].map(n => new Map([["x", n], ["", 1n - n]]))];
  assert.throws(() => signChart(lines), /depth limit/);
  assert.throws(() => signChartWithAuxiliary(lines, new Set([0])), /depth limit/);
});

test("dense squarefree reductions share a bounded arithmetic budget", () => {
  const p = new Map(Array.from({ length: 25 }, (_, i) => ["x".repeat(i), BigInt(i + 2) ** 16n]));
  assert.throws(() => signChart(Array(64).fill(p)), /operation limit/);
});

test("batched gcds, coincident lines and repeated auxiliary factors retain the exact work boundary", () => {
  // Consecutive Fibonacci coefficients require a long run of unit quotients.
  // The nearby auxiliary roots force repeated local Sturm refinements.
  // Base + duplicate lines + Fibonacci line + refinements:
  // 338 + 14 * 46 + 370 + 34 * 29372 = 10^6.
  let a = 1n, b = 1n;
  for (let i = 0; i < 220; i++) [a, b] = [b, a + b];
  const fibonacci = new Map([["", a], ["x", b]]);
  const m = 1n << 222n;
  const near = new Map([["x".repeat(16), 1n], ["xx", m], ["", -2n * m]]);
  const inputs = [...Array(15).fill(poly("x-1")), poly("x^2-2"), fibonacci, ...Array(34).fill(near)];
  const aux = new Set(Array.from({ length: 35 }, (_, i) => i + 16));
  const memo = createChartMemo(), exact = signChartWithAuxiliary(inputs, aux);
  assert.equal(exact.length, 7);
  assert.deepEqual(signChartWithAuxiliary(inputs, aux, memo), exact);
  assert.deepEqual(signChartWithAuxiliary(inputs, aux, memo), exact);
  inputs[1] = poly("2x-2"); // Same primitive line; one extra content gcd iteration.
  assert.throws(() => signChartWithAuxiliary(inputs, aux), /operation limit/);
  assert.throws(() => signChartWithAuxiliary(inputs, aux, memo), /operation limit/);
  inputs[1] = poly("x-1");
  assert.deepEqual(signChartWithAuxiliary(inputs, aux, memo), exact);
});

test("large Sturm intermediates retain the bit limit before the operation limit", () => {
  const lines = Array.from({ length: 12 }, (_, i) => new Map([
    ["x", (1n << 254n) + BigInt(i)], ["", -(1n << 250n) * BigInt(i + 1) - 7n],
  ]));
  assert.throws(() => signChart(lines), /intermediate exceeds 32768 bits/);
  const memo = createChartMemo();
  for (let i = 0; i < 2; i++) {
    assert.throws(() => signChart(lines, memo), /intermediate exceeds 32768 bits/);
  }
});

test("auxiliary signs use the actual samples and rational roots, not adjacent signs", () => {
  const cells = signChartWithAuxiliary(["x-2", "x", "x+1", "x^2"].map(poly), new Set([3, 0, 2]));
  assert.deepEqual(cells.map(c => c.signs), [[-1, -1, -1, 1], [-1, 0, 1, 0], [0, 1, 1, 1]]);
  assert.deepEqual(cells[1].point, ["0", "1"]);
  const fractional = signChartWithAuxiliary(["3x+2", "-(3x+2)^2", "2x+1"].map(poly), new Set([1, 2]));
  assert.deepEqual(fractional[1].point, ["-2", "3"]);
  assert.deepEqual(fractional[1].signs, [0, 0, -1]);
  for (const primary of ["x^2+1", "x-x"]) {
    assert.deepEqual(signChartWithAuxiliary([primary, "x-3", "x"].map(poly), new Set([1, 2])),
      [{ kind: "interval", sample: ["0", "1"], signs: [primary === "x-x" ? 0 : 1, -1, 0] }]);
  }
});

test("two nearby auxiliary roots bracket sqrt(2) without changing the primary boxes", () => {
  const bracket = "(10000000000000000x-14142135623730950)*(10000000000000000x-14142135623730951)";
  const inputs = ["x^2-2", bracket, "x-1", "2-x", "-(x^2-2)^2", "-(x-1)^2", "x-x"].map(poly);
  const cells = signChartWithAuxiliary(inputs, new Set([1, 2, 3, 4, 5, 6]));
  assert.deepEqual(cells.map(c => ({ ...c, signs: c.signs.slice(0, 1) })), signChart([inputs[0]]));
  assert.deepEqual(cells[3].lower, ["1", "1"]);
  assert.deepEqual(cells[3].upper, ["2", "1"]);
  assert.deepEqual(cells[1].signs, [0, 1, -1, 1, 0, -1, 0]);
  assert.deepEqual(cells[3].signs, [0, -1, 1, 1, 0, -1, 0]);
});

test("auxiliary filters retain cancellation at odd denominators and repeated-factor signs", () => {
  const q = (1n << 65n) - 1n, n = (q + 1n) / 2n;
  const line = `(${q}m-${n})`;
  const inputs = [`${line}*(m^2-2)`, `${line}^2+1`, `${line}^2-1`, `-${line}^2`,
    "-(m^2-2)^2*(m+2)", "(m^2-3)^2*(m-1)"].map(poly);
  const memo = createChartMemo();
  for (const order of [[1, 2, 3, 4, 5], [5, 4, 3, 2, 1]]) {
    const roots = signChartWithAuxiliary(inputs, new Set(order), memo).filter(c => c.kind === "root");
    assert.deepEqual(roots[1].point, [String(n), String(q)]);
    assert.deepEqual(roots.map(c => c.signs), [
      [0, 1, 1, -1, 0, -1], [0, 1, -1, 0, -1, -1], [0, 1, 1, -1, 0, 1],
    ]);
  }
});

test("compact four-root charts agree with full-union roots and exact sample evaluations", () => {
  for (const d of [2, 3, 5, 7]) {
    const inputs = [`(x^2-${d})*(x-1)^2`, `x^2-${d}`, "x^2-4", "x^2-x-1",
      "2x+3", "1-x^4", `-(x^2-${d})^2`].map(poly);
    const cells = signChartWithAuxiliary(inputs, new Set([0, 3, 4, 5, 6]));
    const full = signChart(inputs).filter(c => c.kind === "root" && (!c.signs[1] || !c.signs[2]));
    assert.equal(cells.length, 9);
    assert.deepEqual(cells.filter(c => c.kind === "root").map(c => c.signs), full.map(c => c.signs));
    for (const cell of cells.filter(c => c.kind === "interval")) {
      const [x, q] = cell.sample.map(BigInt);
      assert.deepEqual(cell.signs, inputs.map(a => {
        let value = 0n;
        for (const [key, n] of a) value += n * x ** BigInt(key.length) * q ** BigInt(4 - key.length);
        return value < 0n ? -1 : value > 0n ? 1 : 0;
      }));
    }
  }
});

test("only compact charts tighten a large Cauchy bound and omit high-degree auxiliary roots", () => {
  const p = new Map([["x".repeat(16), 1n], ["", -(1n << 62n)]]);
  const a = new Map([["x".repeat(32), 1n], ["", -(1n << 250n)]]);
  const cells = signChartWithAuxiliary([a, p], new Set([0]));
  assert.deepEqual(cells[3].lower, ["14", "1"]);
  assert.deepEqual(cells[3].upper, ["15", "1"]);
  assert.deepEqual(cells[3].signs, [-1, 0]);
  assert.notDeepEqual(signChart([p])[3].upper, cells[3].upper);
  assert.throws(() => signChart([a, p]), /union degree exceeds 24/);
});

test("auxiliary validation and local refinement retain chart limits", () => {
  const aux = new Set([1]);
  assert.throws(() => signChartWithAuxiliary([poly("x")], aux), /index/);
  assert.throws(() => signChartWithAuxiliary([poly("x")], [0]), /Set/);
  assert.throws(() => signChartWithAuxiliary(Array(65).fill(new Map()), aux), /at most 64/);
  assert.throws(() => signChartWithAuxiliary([poly("x"), poly("y")], aux), /common/);
  assert.throws(() => signChartWithAuxiliary([poly("x"), new Map([["x".repeat(33), 1n]])], aux), /degree exceeds 32/);
  assert.throws(() => signChartWithAuxiliary([poly("x"), new Map([["", 1n << 256n]])], aux), /coefficient exceeds 256 bits/);
  // The auxiliary roots differ from ±sqrt(2)/2^120 by about 2^-840.
  // Starting a fresh depth counter after rational detection would miss the cap.
  const p = new Map([["xx", 1n << 240n], ["", -2n]]);
  assert.throws(() => signChartWithAuxiliary([p, new Map([...p, ["xxxxxx", 1n]])], aux), /depth limit/);
});
