import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findExecutable } from "../lib/paths.js";

const modulePath = fileURLToPath(new URL("./math_discrete.py", import.meta.url));
const options = { shell: false, encoding: "utf8", timeout: 15000, maxBuffer: 8 * 1024 * 1024 };
const flags = ["-B", "-I"];
const python = ["python3", "python"].map(name => findExecutable(name)).find(path =>
  path && spawnSync(path, [...flags, "-c", "import math; assert hasattr(math, 'comb')"], options).status === 0
);
const skip = python ? false : "Python 3.8+ is not installed.";
const driver = `
import importlib.util
import json
import sys

spec = importlib.util.spec_from_file_location("math_discrete", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
outputs = []
for request in json.load(sys.stdin):
    try:
        outputs.append(module.run_discrete(request))
    except ValueError:
        outputs.append("ValueError")
json.dump(outputs, sys.stdout, allow_nan=False)
`;

function run(requests) {
  const child = spawnSync(python, [...flags, "-c", driver, modulePath], {
    ...options, input: JSON.stringify(requests),
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr);
  const outputs = JSON.parse(child.stdout);
  assert.equal(outputs.length, requests.length);
  return outputs;
}

function check(cases) {
  const requests = cases.map(([operation, values]) => ({ operation, values }));
  run(requests).forEach((output, i) => {
    const [operation, , result] = cases[i];
    assert.deepEqual(output, { operation, result, scope: output?.scope }, JSON.stringify(requests[i]));
    assert.match(output.scope, /not a proof/i);
    assert.match(output.scope, /supplied/i);
    if (typeof result !== "string" || operation === "check_rational") {
      assert.match(output.scope, /polynomial/i);
    }
  });
}

test("modular powers and binomial coefficients agree with direct powers and Pascal rows", { skip }, () => {
  const cases = [["mod_pow", [-1_000_000, 1_000_000, 1_000_000], "0"]];
  for (let b = -6; b <= 6; b++) {
    for (let e = 0; e <= 10; e++) {
      for (let m = 1; m <= 9; m++) {
        const remainder = b ** e % m;
        cases.push(["mod_pow", [b, e, m], String((remainder + m) % m)]);
      }
    }
  }
  let row = [1n];
  for (let n = 0; n <= 1000; n++) {
    if (n <= 32 || n === 1000) {
      row.forEach((value, k) => cases.push(["choose", [n, k], String(value)]));
    }
    row = [1n, ...row.slice(1).map((value, k) => value + row[k]), 1n];
  }
  check(cases);
});

function polynomials(maxLength) {
  let terms = [[]];
  const all = [];
  for (let size = 1; size <= maxLength; size++) {
    terms = terms.flatMap(prefix => [-1, 0, 1].map(c => [...prefix, c]));
    all.push(...terms);
  }
  return all;
}

// Sum monomials directly, clearing denominators to obtain q^degree * P(x/q).
function evaluate(coefficients, x, q = 1) {
  return coefficients.reduce((sum, c, i) =>
    sum + BigInt(c) * BigInt(x) ** BigInt(coefficients.length - i - 1) * BigInt(q) ** BigInt(i), 0n);
}

test("all six relations, candidates and inclusive subintervals of [-2, 2] for small polynomials", { skip }, () => {
  const cases = [];
  const domain = [-2, -1, 0, 1, 2];
  const relations = [v => v === 0n, v => v <= 0n, v => v >= 0n, v => v !== 0n, v => v < 0n, v => v > 0n];
  for (const coefficients of polynomials(3)) {
    relations.forEach((relation, code) => {
      const matches = domain.filter(x => relation(evaluate(coefficients, x)));
      for (const lo of domain) {
        cases.push(["check_candidate", [lo, lo, code, ...coefficients], matches.includes(lo)]);
        for (const hi of domain.filter(x => x >= lo)) {
          const values = matches.filter(x => lo <= x && x <= hi);
          cases.push(["integer_search", [lo, hi, code, ...coefficients], { count: values.length, values }]);
        }
      }
    });
  }
  check(cases);
});

test("all small constant and linear rational pairs preserve poles, including removable holes", { skip }, () => {
  const cases = [];
  const terms = polynomials(2);
  for (const numerator of terms) {
    for (const denominator of terms) {
      for (let x = -2; x <= 2; x++) {
        const result = evaluate(denominator, x) === 0n ? "undefined"
          : evaluate(numerator, x) === 0n ? "satisfied" : "violated";
        cases.push(["check_rational", [x, numerator.length, ...numerator, ...denominator], result]);
      }
    }
  }
  check(cases);
});

test("rational candidates preserve exact zeros, nonzeros and original denominator holes", { skip }, () => {
  const repeatedRoot = [4096, -24576, 67584, -112640, 126720, -101376, 59136,
    -25344, 7920, -1760, 264, -24, 1]; // (2t - 1)^12
  const cases = [
    [1, 2, [2, -1], [1]],
    [6, 12, [2, -1], [1]],
    [-4, 6, [3, 2], [3, 2]],
    [-2, 3, [1], [3, 2]],
    [-2, 3, [3, 2], [3, -2]],
    [0, 7, [1, 0], [1]],
    [4, 1, [1, -4], [2]],
    [1, 49, [49, -1], [1]],
    [500_000, 1_000_000, repeatedRoot, repeatedRoot],
    [500_001, 1_000_000, repeatedRoot, repeatedRoot],
  ];
  const requests = cases.map(([x, candidateDenominator, n, d]) => ({
    operation: "check_rational", values: [x, n.length, ...n, ...d], candidateDenominator,
  }));
  run(requests).forEach((output, i) => {
    const [x, q, n, d] = cases[i];
    const result = evaluate(d, x, q) === 0n ? "undefined"
      : evaluate(n, x, q) === 0n ? "satisfied" : "violated";
    assert.deepEqual(output, { operation: "check_rational", result, scope: output?.scope }, JSON.stringify(requests[i]));
    assert.match(output.scope, /original denominator/i);
    assert.match(output.scope, /supplied rational candidate only/i);
    assert.match(output.scope, /not a proof/i);
  });
  const [legacy] = run([{ operation: "check_rational", values: [4, 2, 1, -4, 2] }]);
  assert.equal(legacy.scope, "Polynomial numerator and original denominator only, at the supplied integer candidate "
    + "only; a zero denominator is undefined. Not a proof.");
});

test("candidateDenominator rejects invalid inputs before pole checks and is exclusive to check_rational", { skip }, () => {
  const pole = { operation: "check_rational", values: [1, 1, 0, 0] };
  const invalid = [0, -1, 1_000_001, true, false, 1.5, "2", null, [], {}]
    .map(candidateDenominator => ({ ...pole, candidateDenominator }));
  invalid.push({ ...pole, candidateDenominator: 2, extra: 1 },
    { ...pole, candidateDenominator: 2, values: [1_000_001, 1, 0, 0] });
  for (const [operation, values] of Object.entries({
    choose: [2, 1], mod_pow: [1, 2, 3], integer_search: [0, 0, 0, 1], check_candidate: [0, 0, 0, 1],
  })) invalid.push({ operation, values, candidateDenominator: 1 });
  run(invalid).forEach((output, i) => assert.equal(output, "ValueError", JSON.stringify(invalid[i])));
});

test("maximum interval, complete output limit and degree-12 exact cancellation", { skip }, () => {
  const values = Array.from({ length: 128 }, (_, i) => i - 64);
  const x = -1_000_000;
  const zero = [1, 1_000_000, ...Array(11).fill(0)];
  const one = [...zero.slice(0, -1), 1];
  check([
    ["integer_search", [-5000, 5000, 0, 1, 0, -25_000], { count: 0, values: [] }],
    ["integer_search", [-5000, 5000, 0, 1, -5000], { count: 1, values: [5000] }],
    ["integer_search", [-64, 63, 0, 0], { count: 128, values }],
    ["check_candidate", [x, x, 5, ...Array(13).fill(1_000_000)], true],
    ["check_candidate", [x, x, 5, ...one], true],
    ["check_rational", [x, 13, ...zero, ...one], "satisfied"],
    ["check_rational", [x, 13, ...one, ...zero], "undefined"],
    ["check_rational", [x, 13, ...one, ...one], "violated"],
  ]);
});

test("malformed requests, out-of-bounds inputs and a 129th match raise ValueError", { skip }, () => {
  const invalid = [
    null, [], {}, { operation: "choose" }, { values: [2, 1] }, { operation: [], values: [] },
    { operation: "choose", values: [2, 1], extra: 1 }, { operation: "choose", values: "21" },
  ];
  const tooMany = Array(14).fill(0);
  for (const [operation, inputs] of Object.entries({
    unknown: [[]],
    mod_pow: [[1, 2], [1, 2, 3, 4], [1, -1, 3], [1, 2, 0], [1, 2, -3], [1, 1_000_001, 2],
      [-1_000_001, 2, 3], [1, 2, 1_000_001], [true, 2, 3], [1, false, 3], [1, 2, 1.5]],
    choose: [[], [1, 0, 1], [-1, 0], [1, -1], [1, 2], [1001, 1], [1, null], [1, "1"], [1, {}]],
    integer_search: [[0, 0, 0], [1, 0, 0, 0], [0, 10001, 0, 1], [0, 128, 0, 0],
      [0, 0, -1, 1], [0, 0, 6, 1], [0, 0, 0, ...tooMany], [0, 0, 0, -1_000_001]],
    check_candidate: [[0, 1, 0, 1], [0, 0, true, 1], [0, 0, 0, "x"], [0, 0, 0, []]],
    check_rational: [[0, 1, 1], [0, 0, 1, 1], [0, -1, 1, 1], [0, 2, 1, 1], [0, 3, 1, 1],
      [0, 14, ...tooMany, 1], [0, 1, 1, ...tooMany], [0, 14, ...tooMany, ...tooMany]],
  })) {
    for (const values of inputs) invalid.push({ operation, values });
  }
  run(invalid).forEach((output, i) => assert.equal(output, "ValueError", JSON.stringify(invalid[i])));
});

function runCli(input) {
  const child = spawnSync(python, [...flags, modulePath, "--stdin"], { ...options, input });
  if (child.error) throw child.error;
  assert.equal(child.status, 0);
  assert.equal(child.stderr, "");
  return JSON.parse(child.stdout);
}

test("discrete CLI returns the worker result for a request up to 4096 bytes", { skip }, () => {
  const request = { operation: "choose", values: [10, 3] };
  const expected = { ok: true, result: run([request])[0] };
  const input = JSON.stringify(request);
  assert.deepEqual(runCli(input), expected);
  assert.deepEqual(runCli(input.padEnd(4096)), expected);
});

test("discrete CLI rejects invalid and oversized input without echoing it", { skip }, () => {
  const input = '{"operation":"choose","values":[10,3]}';
  for (const invalid of [
    "", "[]", "{", input + "{}", input.padEnd(4097), Buffer.from([0xff]),
    '{"operation":"hidden","operation":"choose","values":[10,3]}',
    '{"operation":"choose","values":[1,2]}',
    "[".repeat(1500) + "]".repeat(1500),
  ]) {
    assert.deepEqual(runCli(invalid), { ok: false, error: "Invalid discrete request." });
  }
});
