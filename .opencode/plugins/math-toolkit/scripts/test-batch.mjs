import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { batch } from "../lib/batch.js";
import { findExecutable } from "../lib/paths.js";

const script = fileURLToPath(new URL("./math_compute.py", import.meta.url));
const python = findExecutable("python") || findExecutable("python3");
const options = { encoding: "utf8", shell: false, timeout: 15000 };
const hasSympy = python && childProcess.spawnSync(python, ["-B", "-I", "-c", "import sympy"], options).status === 0;
const choose = (...values) => ({ operation: "choose", values });
const power = (...values) => ({ operation: "mod_pow", values });
const simplify = expression => ({ operation: "simplify", expression });
const run = items => batch({}, { items });

function withSpawn(replacement, check) {
  const original = childProcess.spawnSync;
  try {
    childProcess.spawnSync = replacement;
    syncBuiltinESMExports();
    check();
  } finally {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
  }
}

test("native-only jobs use exact decimal strings, deduplicate and start no worker", () => {
  withSpawn(() => assert.fail("Unexpected child process"), () => {
    const jobs = [power(-2, 3, 5), choose(0, 0), power(12, 0, 1), choose(1000, 500),
      power(-1000000, 1000000, 1000000), choose(1000, 1000), choose(0, 0)];
    const result = run(jobs);
    assert.equal(result.ok, true);
    assert.equal(result.workerCalls, 0);
    assert.equal(result.uniqueCount, 6);
    assert.deepEqual(result.results.map(row => row.operation), jobs.map(job => job.operation));
    let central = 1n;
    for (let i = 1n; i <= 500n; i++) central = central * (500n + i) / i;
    assert.deepEqual(result.results.map(row => row.result), ["2", "1", "0", String(central), "0", "1", "1"]);
    for (const row of result.results) {
      assert.equal(row.evidence.kind, "exact_arithmetic");
      assert.match(row.evidence.scope, /not a proof/);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
    assert.equal(run(Array(12).fill(choose(5, 2))).uniqueCount, 1);
  });
});

test("invalid envelopes and aggregate overflow fail before dispatch", () => {
  const items = [choose(4, 2)];
  for (const args of [null, {}, [], { items: [] }, { items: Array(13).fill(items[0]) }, { items: Array(1) },
    { items, operation: "batch" }, { items, report: "compact" }, { items, extra: true },
    ...[999, 120001, 1000.5, null, "1000", undefined].map(timeoutMs => ({ items, timeoutMs }))]) {
    assert.throws(() => batch({}, args), /Expected|timeoutMs/);
  }
  assert.throws(() => run(Array(12).fill(simplify("x".repeat(2000)))), /20000/);
});

test("invalid items never start a worker, get evidence or turn the batch into a success", () => {
  const invalid = [
    null, [], {}, { operation: "batch", items: [choose(4, 2)] }, { operation: "verify" },
    { operation: "check_samples", expression: "x", samples: [1] }, { operation: "__proto__" },
    { ...choose(5, 2), report: "compact" }, { ...power(1, 2, 3), timeoutMs: 1000 },
    choose(-1, 0), choose(1001, 1), choose(2, -1), choose(2, 3), choose(2, 0.5), choose(2, "1"),
    power(0, 0, 0), power(-1000001, 2, 4), power(1, -1, 5), power(2, 1000001, 5), power(1, 2, 1000001),
    power(1, 2), power(1, 2, 3, 4), power(NaN, 1, 2), { operation: "choose", values: Array(2) },
    simplify(" "), simplify("x".repeat(2001)), { ...simplify("x"), matrix: [[1]] },
    { operation: "diff", expression: "x", variable: "I" }, { operation: "series", expression: "x", order: 51 },
    { operation: "limit", expression: "x", point: Infinity }, { operation: "det", matrix: [[NaN]] },
    { operation: "det", matrix: [[1, 2]] }, { operation: "eigenvalues", matrix: Array(1) },
  ];
  withSpawn(() => assert.fail("Unexpected child process"), () => {
    for (let i = 0; i < invalid.length; i += 11) {
      const result = run([choose(3, 1), ...invalid.slice(i, i + 11)]);
      assert.equal(result.ok, false);
      assert.equal(result.results[0].result, "3");
      for (const row of result.results.slice(1)) {
        assert.equal(row.ok, false);
        assert.ok(row.error);
        assert.ok(!("evidence" in row || "result" in row));
      }
    }
  });
});

test("one isolated stdin call per batch, never a cross-call cache", { skip: !python }, () => {
  let calls = 0;
  const diff = { operation: "diff", expression: "x^2" };
  const items = [diff, choose(5, 2), simplify("x+x"), { variable: "x", expression: "x^2", operation: "diff" }];
  withSpawn((exe, argv, opts) => {
    calls++;
    assert.equal(exe, python);
    assert.deepEqual(argv, ["-B", "-I", script, "--batch-stdin"]);
    assert.equal(opts.shell, false);
    assert.equal(opts.timeout, 4321);
    assert.deepEqual(Object.keys(opts.env), process.platform === "win32" ? ["SystemRoot"] : []);
    assert.deepEqual(JSON.parse(opts.input), { items: [{ ...diff, variable: "x" }, simplify("x+x")] });
    return { status: 0, stdout: JSON.stringify([{ ok: true, result: "2*x" }, { ok: true, result: "2*x" }]) };
  }, () => {
    for (let i = 1; i <= 2; i++) {
      const result = batch({}, { items, timeoutMs: 4321 });
      assert.equal(calls, i);
      assert.equal(result.workerCalls, 1);
      assert.equal(result.uniqueCount, 3);
      assert.deepEqual(result.results.map(row => row.result), ["2*x", "10", "2*x", "2*x"]);
    }
  });
});

test("worker failures cannot yield success or discard native results", { skip: !python }, () => {
  for (const response of [
    { status: 1 }, { error: { code: "ETIMEDOUT" } }, { status: 0, stdout: "not JSON" },
    ...[[], [{ ok: true }], [{ ok: true, result: "x", error: "failed" }], [{ ok: true, result: "x".repeat(4097) }]]
      .map(rows => ({ status: 0, stdout: JSON.stringify(rows) })),
  ]) {
    withSpawn(() => response, () => {
      const result = run([simplify("x"), choose(5, 2)]);
      assert.equal(result.ok, false);
      assert.equal(result.results[0].ok, false);
      assert.equal(result.results[1].result, "10");
    });
  }
});

test("all symbolic operations use the existing parser and match individual worker results", { skip: !hasSympy }, () => {
  const items = [
    simplify("x+x"), { operation: "factor", expression: "x^2-1" }, { operation: "expand", expression: "(x+1)^2" },
    { operation: "diff", expression: "lambda^2", variable: "lambda" }, { operation: "solve", expression: "x^2+1" },
    { operation: "integrate", expression: "x" }, { operation: "limit", expression: "1/x", point: 0 },
    { operation: "series", expression: "sin(x)", order: 4 }, { operation: "evalf", expression: "pi" },
    { operation: "det", matrix: [[1, 2], [3, 4]] }, { operation: "eigenvalues", matrix: [[2]] },
  ];
  const { results, ok, workerCalls } = run(items);
  assert.equal(ok, true);
  assert.equal(workerCalls, 1);
  assert.deepEqual(results.map(row => row.result), ["2*x", "(x - 1)*(x + 1)", "x**2 + 2*x + 1", "2*lambda",
    "[-I, I]", "x**2/2", "oo", "x - x**3/6 + O(x**4)", "3.14159265358979", "-2", "{2: 1}"]);
  assert.match(results[4].evidence.scope, /complex.*original domain/);
  assert.match(results[6].evidence.scope, /right-sided/i);
  assert.equal(results[8].evidence.kind, "approximate");
  for (const [i, argv] of [[0, [script, JSON.stringify(items[0])]], [7, ["-B", "-I", script, "--stdin"]]]) {
    const child = childProcess.spawnSync(python, argv, { ...options, input: JSON.stringify(items[i]) });
    assert.deepEqual(JSON.parse(child.stdout), { ok: true, result: results[i].result });
  }
});

test("parser errors stay local and decimal inputs never imply exact results", { skip: !hasSympy }, () => {
  const invalid = ["__import__('os')", "x.__class__", "x[0]", "lambda x: x", "x+", "x^1001", "factorial(1001)"];
  const result = run([...invalid.map(simplify), simplify("2e-1*x"), { operation: "det", matrix: [[1.5]] },
    { operation: "limit", expression: "x", point: ".5" }, simplify("x+x")]);
  assert.equal(result.ok, false);
  assert.equal(result.workerCalls, 1);
  for (const row of result.results.slice(0, invalid.length)) assert.ok(!row.ok && row.error && !row.evidence);
  for (const row of result.results.slice(invalid.length, -1)) assert.equal(row.evidence.kind, "approximate");
  assert.equal(result.results.at(-1).evidence.kind, "symbolic");
});
