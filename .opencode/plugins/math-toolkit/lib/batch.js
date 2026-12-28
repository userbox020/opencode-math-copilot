import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { calculationReport } from "./calculation-report.js";
import { findExecutable } from "./paths.js";

const worker = fileURLToPath(new URL("../scripts/math_compute.py", import.meta.url));
const fields = new Map([
  ["choose", ["values"]], ["mod_pow", ["values"]],
  ["det", ["matrix"]], ["eigenvalues", ["matrix"]],
  ...["simplify", "factor", "expand", "evalf"].map(op => [op, ["expression"]]),
  ...["solve", "diff", "integrate"].map(op => [op, ["expression", "variable"]]),
  ["limit", ["expression", "variable", "point"]],
  ["series", ["expression", "variable", "point", "order"]],
]);

function record(value) {
  return value !== null && typeof value === "object" &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).every(key => typeof key === "string" &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), "value"));
}

function dense(array, min, max) {
  if (!Array.isArray(array) || array.length < min || array.length > max ||
      Reflect.ownKeys(array).length !== array.length + 1) return false;
  for (let i = 0; i < array.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(array, i);
    if (!descriptor || !Object.hasOwn(descriptor, "value")) return false;
  }
  return true;
}

function validExpression(value) {
  return typeof value === "string" && value.length <= 2000 && value.trim() !== "";
}

// Rebuild in a fixed order, including defaults, before deduplication or transport.
function normalize(item, operation) {
  const allowed = fields.get(operation);
  if (!allowed || Reflect.ownKeys(item).some(key => key !== "operation" && !allowed.includes(key))) return null;
  if (allowed.includes("values")) {
    const size = operation === "choose" ? 2 : 3;
    if (!dense(item.values, size, size)) return null;
    const values = Array.from(item.values);
    if (!values.every(n => Number.isInteger(n) && Math.abs(n) <= 1000000)) return null;
    const [a, b, c] = values;
    if (b < 0 || (operation === "choose" ? b > a || a > 1000 : c <= 0)) return null;
    return { operation, values };
  }
  if (allowed.includes("matrix")) {
    const { matrix } = item;
    if (!dense(matrix, 1, 10) ||
        !matrix.every(row => dense(row, matrix.length, matrix.length) && row.every(Number.isFinite))) return null;
    return { operation, matrix: matrix.map(row => Array.from(row)) };
  }
  if (!validExpression(item.expression)) return null;
  const job = { operation, expression: item.expression };
  if (allowed.includes("variable")) {
    job.variable = Object.hasOwn(item, "variable") ? item.variable : "x";
    if (typeof job.variable !== "string" || !/^(?:[a-zA-DF-HJ-Z]|alpha|beta|gamma|theta|phi|lambda|mu|nu)$/.test(job.variable)) return null;
  }
  if (allowed.includes("point")) {
    job.point = Object.hasOwn(item, "point") ? item.point : 0;
    if (!Number.isFinite(job.point) && !validExpression(job.point)) return null;
  }
  if (allowed.includes("order")) {
    job.order = Object.hasOwn(item, "order") ? item.order : 6;
    if (!Number.isInteger(job.order) || job.order < 1 || job.order > 50) return null;
  }
  return job;
}

function nativeResult({ operation, values }) {
  let [a, b, modulus] = values.map(BigInt);
  let result = 1n;
  if (operation === "choose") {
    if (b > a - b) b = a - b;
    for (let i = 1n; i <= b; i++) result = result * (a - i + 1n) / i;
  } else {
    a = (a % modulus + modulus) % modulus;
    result %= modulus;
    while (b) {
      if (b & 1n) result = result * a % modulus;
      a = a * a % modulus;
      b >>= 1n;
    }
  }
  return String(result);
}

function validResponse(row) {
  if (!record(row) || Object.keys(row).length !== 2) return false;
  if (row.ok === false) return typeof row.error === "string" && row.error.length <= 300 && !!row.error.trim();
  return row.ok === true && typeof row.result === "string" && !!row.result.trim() &&
    Buffer.byteLength(JSON.stringify(row.result)) <= 4096;
}

function symbolicResults(items, timeout) {
  const fail = (error, workerCalls) => ({ workerCalls, rows: items.map(() => ({ ok: false, error })) });
  const python = findExecutable("python") || findExecutable("python3");
  if (!python) return fail("Python 3 is missing from PATH.", 0);
  const child = spawnSync(python, ["-B", "-I", worker, "--batch-stdin"], {
    input: JSON.stringify({ items }), shell: false, cwd: path.dirname(worker), encoding: "utf8",
    env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    timeout, maxBuffer: 65536, windowsHide: true,
  });
  if (child.error || child.status !== 0) {
    return fail(child.error?.code === "ETIMEDOUT" ? "SymPy timed out." : "SymPy worker failed.", 1);
  }
  try {
    const rows = JSON.parse(child.stdout);
    if (Array.isArray(rows) && rows.length === items.length && rows.every(validResponse)) return { workerCalls: 1, rows };
  } catch { /* Never forward worker diagnostics or partial output. */ }
  return fail("Invalid SymPy worker response.", 1);
}

export function batch(roots, args) {
  if (!record(args) || Reflect.ownKeys(args).some(key => key !== "items" && key !== "timeoutMs") ||
      !Object.hasOwn(args, "items") || !dense(args.items, 1, 12)) {
    throw new Error("Expected 1 to 12 batch items and optional timeoutMs only.");
  }
  const timeout = Object.hasOwn(args, "timeoutMs") ? args.timeoutMs : 30000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 120000) {
    throw new Error("timeoutMs must be an integer from 1000 to 120000.");
  }
  const unique = new Map();
  const ordered = args.items.map(item => {
    const operation = record(item) && Object.hasOwn(item, "operation") && fields.has(item.operation) ? item.operation : null;
    const job = normalize(item, operation);
    if (!job) return { row: { operation, ok: false, error: "Invalid batch item or unsupported operation." } };
    const key = JSON.stringify(job);
    if (!unique.has(key)) unique.set(key, { job });
    return unique.get(key);
  });
  if (Buffer.byteLength(JSON.stringify({ items: ordered.map(entry => entry.job) })) > 20000) {
    throw new Error("Batch request exceeds 20000 bytes.");
  }
  const symbolic = [...unique.values()].filter(entry => !entry.job.values);
  const { workerCalls, rows } = symbolic.length
    ? symbolicResults(symbolic.map(entry => entry.job), timeout) : { workerCalls: 0, rows: [] };
  let index = 0;
  for (const entry of unique.values()) {
    const { job } = entry;
    const row = job.values ? { ok: true, result: nativeResult(job) } : rows[index++];
    // Use the same evidence classifications and caveats as individual calculations.
    entry.row = row.ok ? { ok: true, ...JSON.parse(calculationReport(job, row.result, "compact")) }
      : { operation: job.operation, ...row };
  }
  const results = ordered.map(entry => entry.row);
  return { operation: "batch", ok: results.every(row => row.ok), results, uniqueCount: unique.size, workerCalls };
}
