import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, compile, createCompiler } from "../lib/algebra.js";
import { arithmetic, term } from "../lib/polynomial.js";

test("implicit products, powers and case-sensitive variables expand exactly", () => {
  const amgm = compile("(a+b)^2≥4ab");
  assert.deepEqual(amgm.variables, ["a", "b"]);
  assert.equal(amgm.relation, ">=");
  assert.equal(amgm.normalized, "((a + b) ^ 2) >= ((4 * a) * b)");
  assert.deepEqual(amgm.polynomial, new Map([["aa", 1n], ["ab", -2n], ["bb", 1n]]));
  assert.deepEqual(amgm.evaluate({ a: [3, 2], b: [-1, 3] }), { n: 121n, d: 36n, holds: true });
  assert.deepEqual(compile("(a-b)(a+b)").polynomial, new Map([["aa", 1n], ["bb", -1n]]));
  assert.deepEqual(compile("2x+x(x-2)-x^2").polynomial, new Map());
  assert.deepEqual(compile("xy+A+a").variables, ["A", "a", "x", "y"]);
  assert.deepEqual(compile("b*a^2").polynomial, new Map([["aab", 1n]]));
  assert.deepEqual(compile("-x^2+(-x)^2+(-2)^3").polynomial, new Map([["", -8n]]));
  assert.deepEqual(compile("+x^0").evaluate({ x: [2, 1] }), { n: 1n, d: 1n, holds: null });
});

test("exact residuals preserve denominator signs and comparisons", () => {
  const scaled = compile("x/(-3) = 1/2");
  assert.equal(scaled.scale, 6n);
  assert.deepEqual(scaled.exclusions, []);
  assert.deepEqual(scaled.polynomial, new Map([["x", -2n], ["", -3n]]));
  assert.deepEqual(scaled.evaluate({ x: [-3, 2] }), { n: 0n, d: 1n, holds: true });
  assert.deepEqual(compile("9007199254740993x/3").evaluate({ x: [2, 3] }),
    { n: 6004799503160662n, d: 3n, holds: null });
  for (const [token, relation, holds] of [
    ["=", "=", false], ["!=", "!=", true], ["≠", "!=", true], ["<", "<", true],
    ["<=", "<=", true], ["≤", "<=", true], [">", ">", false], [">=", ">=", false],
    ["≥", ">=", false],
  ]) {
    const comparison = compile(`1/x ${token} 1`);
    assert.equal(comparison.relation, relation);
    assert.deepEqual(comparison.evaluate({ x: [-3, 2] }), { n: -5n, d: 3n, holds });
  }
  assert.deepEqual(compile("x^(-3)").evaluate({ x: [-2, 3] }), { n: -27n, d: 8n, holds: null });
  assert.deepEqual(compile("(x/2)x - x/2*x").numerator, new Map());
});

test("original nonzero guards survive cancellation, nested division and zero powers", () => {
  const identity = compile("(x^2-1)/(x-1)=x+1");
  assert.equal(identity.polynomial, null);
  assert.deepEqual(identity.numerator, new Map());
  assert.deepEqual(identity.denominator, new Map([["x", 1n], ["", -1n]]));
  assert.deepEqual(identity.exclusions, ["(x - 1) != 0"]);
  assert.equal(identity.evaluate({ x: [2, 2] }), null);
  assert.deepEqual(identity.evaluate({ x: [0, 1] }), { n: 0n, d: 1n, holds: true });
  const nested = compile("(1/((x-1)/(x+1)))^0");
  assert.deepEqual(nested.exclusions, [
    "(x + 1) != 0", "((x - 1) / (x + 1)) != 0", "(1 / ((x - 1) / (x + 1))) != 0",
  ]);
  assert.equal(nested.evaluate({ x: [1, 1] }), null);
  assert.equal(nested.evaluate({ x: [-1, 1] }), null);
  assert.equal(nested.evaluate({ x: [0, 1] }).n, 1n);
  for (const expression of ["1/(1/x)", "(x^-1)^0", "0*(x/x)", "x^0", "x^(-0)"]) {
    assert.equal(compile(expression).evaluate({ x: [0, 1] }), null, expression);
  }
});

test("unit transfers keep guard snapshots, numerator and denominator independent", () => {
  const sum = compile("1+1/x");
  assert.deepEqual([...sum.numerator], [["x", 1n], ["", 1n]]);
  assert.deepEqual([...sum.denominator], [["x", 1n]]);
  assert.deepEqual(compile("1/x+1/(x-1)").evaluate({ x: [2, 1] }), { n: 3n, d: 2n, holds: null });
  const nested = compile("1/(1/(x-4))+2");
  assert.deepEqual([...nested.numerator], [["x", 1n], ["", -2n]]);
  assert.deepEqual([...nested.guardPolynomials[0]], [["x", 1n], ["", -4n]]);
  assert.equal(nested.evaluate({ x: [4, 1] }), null);
  assert.deepEqual(nested.evaluate({ x: [2, 1] }), { n: 0n, d: 1n, holds: null });
  for (const item of [sum, nested, compile("x^-1"), compile("(1/x)^0"), compile("1", true)]) {
    const maps = [item.numerator, item.denominator, ...item.guardPolynomials];
    assert.equal(new Set(maps).size, maps.length);
  }
});

test("fresh power and reciprocal compilations own every map and preserve duplicate guard order", () => {
  const text = "x^(-02)/(x-00347)+x^0/(x-347)";
  const a = createCompiler()(text), b = createCompiler()(text);
  assert.equal(a.normalized, "(((x ^ -2) / (x - 347)) + ((x ^ 0) / (x - 347)))");
  assert.deepEqual(a.exclusions, ["x != 0", "(x - 347) != 0"]);
  const maps = item => [item.numerator, item.denominator, ...item.guardPolynomials];
  assert.equal(new Set([...maps(a), ...maps(b)]).size, 8);
  for (const p of maps(a)) p.clear();
  assert.equal(b.evaluate({ x: [0, 1] }), null);
  assert.equal(b.evaluate({ x: [347, 1] }), null);
  assert.deepEqual(b.evaluate({ x: [1, 1] }), { n: -1n, d: 173n, holds: null });
  assert.deepEqual(compile("x/(-00347)+1/(-(-347))").exclusions, ["(-(-347)) != 0"]);
  for (const n of [1, 2, 3, 5, 16, 31, 32]) {
    for (const sign of ["", "-"]) {
      const power = compile(`x^(${sign}${n})`);
      assert.deepEqual(sign ? power.denominator : power.numerator, term(1n, "x".repeat(n)));
    }
  }
});

test("zero powers require a nonzero base and constant undefined operations fail early", () => {
  const expression = "((x-1)/(x+1))^0";
  const result = analyze({ expression });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(result.exclusions, ["(x + 1) != 0", "((x - 1) / (x + 1)) != 0"]);
  const { evaluate } = compile(expression);
  assert.equal(evaluate({ x: [1, 1] }), null);
  assert.equal(evaluate({ x: [-1, 1] }), null);
  assert.deepEqual(evaluate({ x: [0, 1] }), { n: 1n, d: 1n, holds: null });
  for (const input of ["x/0", "x/(2-2)", "x/(x-x)", "(x/0)^0", "0^-1+x", "1/(0/x)"]) {
    assert.throws(() => compile(input), /division by zero/i);
  }
  for (const input of ["0^0+x", "(x-x)^0", "x+(0^(-0))"]) {
    assert.throws(() => analyze({ expression: input }), /0\^0/);
  }
});

test("only own exact data bindings are read", () => {
  const { evaluate } = compile("x");
  const getter = Object.defineProperty({}, "x", { get() { assert.fail("getter invoked"); } });
  const sparse = Array(2);
  for (const bindings of [null, {}, getter, Object.create({ x: [1, 1] }), { x: sparse },
    ...[[1, 0], [1, -1], [1.5, 2], ["1", 1], [1, 2, 3], [2 ** 53, 1], [0, Infinity]].map(x => ({ x }))]) {
    assert.throws(() => evaluate(bindings), /binding/i);
  }
  assert.deepEqual(evaluate({ x: [Number.MAX_SAFE_INTEGER, 1] }),
    { n: 9007199254740991n, d: 1n, holds: null });
});

test("ambiguous notation, malformed input and unsupported syntax are rejected", () => {
  for (const expression of [null, 1, "", " ", "1", "x+y+z+a+b", "x++y", "x--y", "x+-y",
    "x/2x", "x/y(z)", "x/2 x", "x**2", "x^2^3", "x^^2", "x^y", "x^(2+3)", "x^1.5",
    "x // y", "x<=y<z", "x==1", "x <> y", "x => y", "x=", "(x=2)", "x+()", "(x", "x)",
    "x2", "2 3x", "1e-2x", "sin(x)", "log(x)", "ln(x)", "sqrt(x)", "foo", "foo(x)",
    "x.constructor", "x;throw 1", "`x`", "x[0]", "x /*x*/", "x, y", "x +"]) {
    assert.throws(() => compile(expression), Error, String(expression));
  }
});

test("lexical fast paths preserve token boundaries, normalization and first errors", () => {
  const item = compile("\uFEFF0005\u2003Za\t≠\n000");
  assert.equal(item.normalized, "((5 * Z) * a) != 0");
  assert.deepEqual(item.variables, ["Z", "a"]);
  for (const [text, error] of [
    ["aB \t(x)", /Unsupported word/], ["x+Pi", /Unsupported word/],
    ["x\u00a0! 0", /position 3/], ["ab😀", /position 3/],
    ["x)@", /Unmatched closing/], ["x<1>=@", /top-level comparison/],
    ["x+".repeat(95) + "xy+", /192 tokens/],
  ]) assert.throws(() => compile(text), error);
});

test("bounded work includes intermediates and the entire expression", () => {
  for (const [expression, error] of [
    [" ".repeat(513) + "x", /characters/],
    ["x+".repeat(96) + "x", /tokens/],
    ["(".repeat(25) + "x" + ")".repeat(25), /depth/],
    ["9".repeat(33) + "x", /digits/],
    ["x^99999999999999999999", /exponent/i],
    ["((x^17)^2)^0", /degree/],
    ["((9999999999x)^10)^0", /coefficient/],
    ["(a+b+c+d)^8", /terms/],
    [Array(12).fill("(a+b+c+d)^7").join("+"), /operation/],
  ]) assert.throws(() => compile(expression), error);
});

test("parser unit products and powers charge the exact operation boundary", () => {
  // Nine 886-operation expansions and eight 481-operation sums, then
  // 11 constant sums, a first power on both maps and a 120+1 term product.
  const base = Array(9).fill("(a+b+c+d)^7").join("+");
  const expression = sign => `(${base})*(1^1${"+1".repeat(10)}+(${sign}1))`;
  assert.equal(compile(expression("")).numerator.size, 120);
  assert.throws(() => compile(expression("-")), /Polynomial operation limit exceeded/);
  // Both cubes cost 6 in total, and each addition of zero still costs 3.
  const cube = sign => `(${base})*(${sign}a^3${"+0".repeat(17)})`;
  assert.equal(compile(cube("")).numerator.size, 120);
  assert.throws(() => compile(cube("-")), /Polynomial operation limit exceeded/);
});

test("scalar products are independent and charge every term, including multiplication by one", () => {
  const p = new Map(Array.from({ length: 100 }, (_, i) => [String.fromCharCode(65 + i), BigInt(i + 1)]));
  const one = term(1n), { multiply } = arithmetic();
  for (let i = 0; i < 120; i++) {
    const q = i % 2 ? multiply(one, p) : multiply(p, one);
    assert.deepEqual(q, p);
    q.clear();
    assert.equal(p.size, 100);
  }
  assert.throws(() => multiply(one, one), /operation limit/);
  assert.throws(() => arithmetic().multiply(one, term(1n, "x".repeat(33))), /degree/);
});

test("products preserve factor order, UTF-16 degree and exact intermediate limits", () => {
  const { multiply } = arithmetic();
  const p = new Map([["ab", 1n], ["ac", -1n]]);
  assert.deepEqual(multiply(p, new Map([["c", 1n], ["b", 1n]])), new Map([["abb", 1n], ["acc", -1n]]));
  assert.deepEqual(multiply(term(-2n, "a𝑧"), term(3n, "b𝑥")), term(-6n, "ab𝑥𝑧"));
  assert.throws(() => multiply(term(1n, "𝑥".repeat(16)), term(1n, "x")), /degree/);
  const half = 1n << 255n, max = 2n * half - 1n;
  assert.deepEqual(multiply(term(-1n), term(max, "x")), term(-max, "x"));
  assert.throws(() => multiply(term(-half, "x"), term(2n)), /coefficient/);
  assert.throws(() => multiply(term(1n), term(max + 1n)), /coefficient/);
  const linear = n => new Map([["", n], ["x", 1n]]);
  assert.throws(() => multiply(linear(max), linear(1n)), /coefficient/);
  // The overflowing product would fit after adding the existing -x.
  assert.throws(() => multiply(new Map([["", -1n], ["x", 2n]]), linear(half)), /coefficient/);
});

test("univariate products preserve cancellation, reinsertion order and independent maps", () => {
  const { multiply } = arithmetic();
  const key = i => "Q".repeat(5 * i);
  const a = new Map([0, 1, 2, 3].map(i => [key(i), 1n]));
  const b = new Map(a).set(key(1), -1n);
  const product = multiply(a, b);
  // Powers 1 and 2 cancel in the second row, then power 2 reappears after 4.
  assert.deepEqual([...product], [[0, 1n], [3, 2n], [4, 1n], [2, 1n], [5, 2n], [6, 1n]]
    .map(([i, n]) => [key(i), n]));
  product.clear();
  assert.equal(a.size, 4);
  assert.equal(b.size, 4);
  b.set(key(1), 1n);
  assert.deepEqual([...multiply(a, b)], [...multiply(a, a)]);
});

test("linear products preserve all four insertion orders, cancellation and overflow", () => {
  const { multiply, add } = arithmetic();
  const x = new Map([["x", 1n], ["", 347n]]), c = new Map([...x].reverse());
  for (const [a, b, keys] of [
    [x, x, ["xx", "x", ""]], [x, c, ["x", "xx", ""]],
    [c, x, ["x", "", "xx"]], [c, c, ["", "x", "xx"]],
  ]) {
    const p = multiply(a, b);
    assert.deepEqual([...p.keys()], keys);
    assert.deepEqual(p, new Map([["xx", 1n], ["x", 694n], ["", 347n ** 2n]]));
    add(p, a, -1n).clear();
    assert.equal(p.size, 3);
  }
  assert.deepEqual([...multiply(c, new Map(x).set("", -347n))], [["", -(347n ** 2n)], ["xx", 1n]]);
  const large = new Map(x).set("", 1n << 128n);
  assert.throws(() => multiply(large, large), /coefficient/);
  assert.throws(() => multiply(term(-1n), term(-(1n << 256n))), /coefficient/);
  assert.throws(() => multiply(new Map(x).set("", 0n), c), RangeError);
  assert.deepEqual(multiply(x, new Map(c).set("", 0n)), new Map([["xx", 1n], ["x", 347n]]));
});

test("a fresh square charges both the pair products and the final unit product", () => {
  const { multiply, power } = arithmetic();
  const p = new Map([["x", 1n], ["", -347n]]);
  // 1714 * (4 + 3) = 11998, leaving exactly one two-term scalar product.
  for (let i = 0; i < 1714; i++) power(p, 2).clear();
  assert.deepEqual([...multiply(p, term(1n))], [["x", 1n], ["", -347n]]);
  assert.throws(() => power(term(1n), 2), /operation limit/);
});

test("univariate products retain invalid input, intermediate and work limits", () => {
  const { multiply } = arithmetic();
  const poly = (...values) => new Map(values.map((n, i) => ["x".repeat(i), n]));
  const max = (1n << 256n) - 1n;
  const p = poly(1n, 1n, -1n, 1n);
  // The x^2 coefficient would return to max after overflowing at max + 1.
  assert.throws(() => multiply(p, poly(1n, 1n, max, -1n)), /coefficient/);
  // The product 2 * 2^255 overflows before adding the existing -x.
  assert.throws(() => multiply(poly(-1n, 2n, 1n, 1n), poly(1n << 255n, 1n, 1n, 1n)), /coefficient/);
  const invalid = poly(1n, 0n, 1n, 1n);
  assert.throws(() => multiply(invalid, p), RangeError);
  const sparse = new Map(invalid);
  sparse.delete("x");
  assert.deepEqual([...multiply(p, invalid)], [...multiply(p, sparse)]);
  const square = arithmetic();
  const q = new Map(p).set("x".repeat(16), (1n << 125n) - 1n);
  for (let i = 0; i < 480; i++) square.multiply(q, q);
  assert.throws(() => square.multiply(term(1n), term(1n)), /operation limit/);
});

test("analysis distinguishes normalized assumptions from original exclusions", () => {
  const result = analyze({ expression: "x^2/3 ≤ 2", domain: "integer", assumptions: ["1/y ≠ x"] });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.equal(result.domain, "integer");
  assert.deepEqual(result.variables, ["x", "y"]);
  assert.equal(result.normalized, "((x ^ 2) / 3) <= 2");
  assert.deepEqual(result.assumptions, ["(1 / y) != x"]);
  assert.deepEqual(result.exclusions, ["y != 0"]);
  assert.deepEqual(result.numerator, [
    { monomial: "xx", coefficient: "1" }, { monomial: "", coefficient: "-6" },
  ]);
  assert.deepEqual(result.denominator, [{ monomial: "", coefficient: "3" }]);
  assert.match(result.scope, /no solving.*proof/);
  assert.equal(analyze({ expression: "x" }).domain, "real");
});

test("analysis rejects surplus fields, malformed assumptions and oversized variable unions", () => {
  for (const args of [null, {}, [], { expression: 1 }, { expression: "x", operation: "analyze" },
    { expression: "x", report: "compact" }, { expression: "x", values: [] },
    { expression: "x", domain: "complex" }, { expression: "x", domain: undefined },
    ...[null, "x>0", ["x"], [false], Array(1), Array(9).fill("x=1"), ["a+b+c+d=1"]]
      .map(assumptions => ({ expression: "x", assumptions }))]) {
    assert.throws(() => analyze(args));
  }
});
