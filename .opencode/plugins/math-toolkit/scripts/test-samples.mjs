import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compute, sympyVersion } from "../lib/compute.js";
import { findExecutable } from "../lib/paths.js";

const version = sympyVersion();
if (!version) {
  console.log("SKIP: Python with SymPy is unavailable.");
  process.exit(0);
}

const run = args => compute({}, { operation: "check_samples", expression: "x", ...args });
function check(expression, samples, variable) {
  const output = run({ expression, samples, variable });
  assert.doesNotMatch(output, /^SymPy /);
  const report = JSON.parse(output);
  assert.equal(report.expression, expression);
  assert.equal(report.variable, variable ?? "x");
  assert.match(report.scope, /not proof/i);
  assert.match(report.scope, /check the original domain/i);
  assert.deepEqual(report.results.map(row => row.sample), samples);
  return report;
}

const roots = check("x^2 - 4", [-2, 2]);
assert.equal(roots.summary, "all_zero");
assert.deepEqual(roots.potentialCounterexamples, []);
assert.deepEqual(roots.results, [
  { sample: -2, status: "zero", residual: "0" },
  { sample: 2, status: "zero", residual: "0" },
]);

for (const expression of ["x * * 2 - 4", "x ^ * 2", "x\t*\t*2", "lambda2 - 4", "lambda x"]) {
  const variable = expression.startsWith("lambda") ? "lambda" : "x";
  assert.match(run({ expression, variable, samples: [2] }), /^SymPy error:/, expression);
}
assert.equal(check("(\n  lambda ^ +2\n  - lambda ** -1\n)", [2], "lambda").results[0].residual, "7/2");
assert.equal(check("x - 9007199254740993 + 9007199254740992", [1]).summary, "all_zero");

const simplify = expression => compute({}, { operation: "simplify", expression });
assert.match(simplify("x * * 2"), /^SymPy error:/);
for (const expression of ["1e-400*x", "-.1E-99999999999999999999*x"]) {
  assert.match(simplify(expression), /^SymPy error: .*underflow/i, expression);
}
assert.match(simplify("0.0E-400*x"), /Result: 0(?:\.0+)?\n/);
assert.match(simplify("1.25e-2 * 80"), /Result: 1(?:\.0+)?\n/);
assert.match(simplify("5e-324*x"), /Result: [1-9][^\n]*e-324\*x\n/);

const mixed = check("lambda**-1 - 1/3", [3, -2, 0, 3], "lambda");
assert.equal(mixed.summary, "potential_counterexample");
assert.deepEqual(mixed.potentialCounterexamples, [-2]);
assert.deepEqual(mixed.results, [
  { sample: 3, status: "zero", residual: "0" },
  { sample: -2, status: "nonzero", residual: "-5/6" },
  { sample: 0, status: "undefined", residual: null },
  { sample: 3, status: "zero", residual: "0" },
]);

const hole = check("(x^2 - 1)/(x - 1) - (x + 1)", [1, 2]);
assert.equal(hole.summary, "partial");
assert.deepEqual(hole.results, [
  { sample: 1, status: "undefined", residual: null },
  { sample: 2, status: "zero", residual: "0" },
]);
for (const expression of ["x^0 - 1", "0 * (1/x)", "(1/x)^0", "x/x - 1"]) {
  const report = check(expression, [0]);
  assert.equal(report.summary, "inconclusive");
  assert.deepEqual(report.results, [{ sample: 0, status: "undefined", residual: null }]);
  assert.deepEqual(report.potentialCounterexamples, []);
}
const capped = check("(x^16)^16", [10000, 0]);
assert.deepEqual(capped.results, [
  { sample: 10000, status: "unsupported", residual: null },
  { sample: 0, status: "zero", residual: "0" },
]);
assert.equal(check("x - x", [-10000, ...Array(31).fill(10000)]).summary, "all_zero");
for (const samples of [undefined, null, 1, [], Array(33).fill(1), Array(1), [-10001], [10001],
  [1.5], ["1"], [false], [NaN], [Infinity]]) {
  assert.match(run({ samples }), /^SymPy error: samples must/);
}
for (const variable of ["pi", "E", "I", "oo", "xy", "", 1]) {
  assert.match(run({ variable, samples: [0] }), /^SymPy error: variable must/);
}
for (const expression of ["x + y", "pi*x", "x + 1.0", "1e3", "sin(x)", "x(1)", "x // 2",
  "x % 2", "x^x", "x^(1/2)", "x^17", "x^-17", "1/0 + (x == x)", "__import__('os')",
  "9".repeat(101), "-".repeat(51) + "x"]) {
  assert.match(run({ expression, samples: [0] }), /^SymPy error:/, expression);
}
assert.match(run({ samples: [0], timeoutMs: 999 }), /^SymPy error: timeoutMs/);
// A non-JSON value in an unrelated field must never reach the worker payload.
assert.match(compute({}, { operation: "simplify", expression: "1+1", samples: [1n] }), /Result: 2\n/);

const python = findExecutable("python") || findExecutable("python3");
const worker = fileURLToPath(new URL("./math_compute.py", import.meta.url));
for (const override of [{ samples: [] }, { samples: [true] }, { samples: [10001] },
  { samples: Array(33).fill(0) }, { variable: "pi" }]) {
  const args = { operation: "check_samples", expression: "x", samples: [0], ...override };
  const child = spawnSync(python, [worker, JSON.stringify(args)], {
    shell: false, encoding: "utf8", timeout: 30000, windowsHide: true,
  });
  assert.equal(child.status, 0);
  assert.equal(JSON.parse(child.stdout).ok, false);
}
console.log(`PASS: check_samples (SymPy ${version})`);
