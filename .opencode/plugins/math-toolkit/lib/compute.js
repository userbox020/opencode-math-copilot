import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findExecutable } from "./paths.js";
import { verify } from "./verification.js";
import { calculationReport } from "./calculation-report.js";
import { isReasoningOperation, reasoning, reasoningField } from "./reasoning.js";

const script = fileURLToPath(new URL("../scripts/math_compute.py", import.meta.url));
const operations = new Set([
  "simplify", "factor", "expand", "solve", "diff", "integrate",
  "limit", "series", "evalf", "det", "eigenvalues", "check_samples",
]);

const discreteScript = fileURLToPath(new URL("../scripts/math_discrete.py", import.meta.url));
export const DISCRETE_OPERATIONS = Object.freeze([
  "mod_pow", "choose", "integer_search", "check_candidate", "check_rational",
]);
export const DISCRETE_VALUES_SCHEMA = {
  type: "array", minItems: 2, maxItems: 28,
  items: { type: "integer", minimum: -1000000, maximum: 1000000 },
  description: "mod_pow [base,exp>=0,mod>0]; choose [n,k] (0<=k<=n<=1000); integer_search [lo,hi,r,...P] (inclusive, <=10001 integers, <=128 hits); check_candidate [x,x,r,...P]; r=0,1,2,3,4,5 tests P vs 0 for =,<=,>=,!=,<,>. check_rational [x,N length,...N,...D] tests N/D=0 before cancellation. Each polynomial: 1-13 coefficients, highest degree first.",
};

function validDiscreteValues(operation, values) {
  if (!Array.isArray(values) || values.length < 2 || values.length > 28 ||
      Object.keys(values).length !== values.length) return false;
  for (let i = 0; i < values.length; i++) {
    if (!Object.hasOwn(values, i) || !Number.isInteger(values[i]) || Math.abs(values[i]) > 1000000) return false;
  }
  const [a, b, c] = values;
  switch (operation) {
    case "mod_pow": return values.length === 3 && b >= 0 && c > 0;
    case "choose": return values.length === 2 && b >= 0 && b <= a && a <= 1000;
    case "integer_search":
    case "check_candidate":
      return values.length >= 4 && values.length <= 16 && c >= 0 && c <= 5 &&
        (operation === "check_candidate" ? a === b : b >= a && b - a <= 10000);
    case "check_rational": {
      const denominatorLength = values.length - 2 - b;
      return b >= 1 && b <= 13 && denominatorLength >= 1 && denominatorLength <= 13;
    }
    default: return false;
  }
}

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validDiscreteOutput(output, operation, values) {
  if (!exactKeys(output, ["ok", "result"]) || output.ok !== true ||
      !exactKeys(output.result, ["operation", "result", "scope"])) return false;
  const { result, scope } = output.result;
  if (output.result.operation !== operation || typeof scope !== "string" || !scope.trim() || scope.length > 256) return false;
  switch (operation) {
    case "mod_pow":
      return typeof result === "string" && /^(?:0|[1-9]\d{0,5})$/.test(result) && Number(result) < values[2];
    case "choose":
      // C(1000, 500), the largest allowed result, has 300 decimal digits.
      return typeof result === "string" && /^[1-9]\d{0,299}$/.test(result);
    case "integer_search":
      return exactKeys(result, ["count", "values"]) && Array.isArray(result.values) &&
        result.count === result.values.length && result.count <= 128 &&
        result.values.every((x, i, hits) => Number.isInteger(x) && x >= values[0] && x <= values[1] &&
          (i === 0 || x > hits[i - 1]));
    case "check_candidate": return typeof result === "boolean";
    case "check_rational": return ["satisfied", "violated", "undefined"].includes(result);
    default: return false;
  }
}

function validNonzeroResidual(value) {
  // Fraction prints reduced integers or rationals; 3300 bits fit in 994 decimal digits.
  const match = typeof value === "string" && /^-?([1-9]\d{0,993})(?:\/([1-9]\d{0,993}))?$/.exec(value);
  if (!match || match[2] === "1") return false;
  let a = BigInt(match[1]), b = BigInt(match[2] ?? "1");
  if (a >= 1n << 3300n || b >= 1n << 3300n) return false;
  while (b) [a, b] = [b, a % b];
  return a === 1n;
}

export function validSampleOutput(output, args) {
  if (!exactKeys(output, ["ok", "result"]) || output.ok !== true ||
      !exactKeys(output.result, ["operation", "expression", "variable", "results", "potentialCounterexamples", "summary", "scope"])) return false;
  const { operation, expression, variable, results, potentialCounterexamples, summary, scope } = output.result;
  if (operation !== "check_samples" || expression !== args.expression || variable !== (args.variable ?? "x") ||
      scope !== "Samples of residual = 0 only; not proof. Check the original domain for each candidate." ||
      !Array.isArray(results) || results.length !== args.samples.length || !Array.isArray(potentialCounterexamples)) return false;

  const seen = new Map();
  let zeros = 0, hits = 0;
  for (const [i, row] of results.entries()) {
    if (!exactKeys(row, ["sample", "status", "residual"]) || row.sample !== args.samples[i]) return false;
    const { sample, status, residual } = row;
    const prior = seen.get(sample);
    if (prior && (prior.status !== status || prior.residual !== residual)) return false;
    seen.set(sample, row);
    if (status === "nonzero") {
      if (!validNonzeroResidual(residual) || potentialCounterexamples[hits++] !== sample) return false;
    } else if (status === "zero") {
      if (residual !== "0") return false;
      zeros++;
    } else if ((status !== "undefined" && status !== "unsupported") || residual !== null) return false;
  }
  const expected = hits ? "potential_counterexample" : zeros === results.length ? "all_zero" :
    zeros ? "partial" : "inconclusive";
  return hits === potentialCounterexamples.length && summary === expected;
}

function computeDiscrete(args, report) {
  const { operation, values } = args;
  const hasTimeout = Object.hasOwn(args, "timeoutMs");
  const timeoutMs = hasTimeout ? args.timeoutMs : 30000;
  const keys = hasTimeout ? ["operation", "values", "timeoutMs"] : ["operation", "values"];
  const hasDenominator = operation === "check_rational" && Object.hasOwn(args, "candidateDenominator");
  const candidateDenominator = hasDenominator ? args.candidateDenominator : undefined;
  if (hasDenominator) {
    keys.push("candidateDenominator");
    if (!Number.isInteger(candidateDenominator) || candidateDenominator < 1 || candidateDenominator > 1000000) {
      return "Discrete error: candidateDenominator must be an integer from 1 to 1000000.";
    }
  }
  if (!exactKeys(args, keys) || !validDiscreteValues(operation, values)) {
    return "Discrete error: Expected valid integer values and only fields allowed for this operation.";
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) {
    return "Discrete error: timeoutMs must be an integer from 1000 to 120000.";
  }
  const python = findExecutable("python") || findExecutable("python3");
  if (!python) return "Discrete error: Python 3 is missing from PATH.";
  // JSON omits the optional denominator for legacy integer requests.
  const input = JSON.stringify({ operation, values: [...values], candidateDenominator });
  if (input.length > 512) return "Discrete error: Request too large.";
  const child = spawnSync(python, ["-B", "-I", discreteScript, "--stdin"], {
    shell: false, cwd: path.dirname(discreteScript), input, encoding: "utf8",
    env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    timeout: timeoutMs, maxBuffer: 4096, windowsHide: true,
  });
  if (child.error || child.status !== 0) return "Discrete error: Computation failed.";
  let output;
  try {
    output = JSON.parse(child.stdout);
  } catch {
    return "Discrete error: Invalid worker response.";
  }
  if (!validDiscreteOutput(output, operation, values)) return "Discrete error: Computation failed or returned an invalid result.";
  return report ? calculationReport(args, output.result, report) : JSON.stringify(output.result);
}

export function sympyVersion() {
  const python = findExecutable("python") || findExecutable("python3");
  if (!python) return null;
  const result = spawnSync(python, ["-c", "import sympy; print(sympy.__version__)"], {
    shell: false,
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
    maxBuffer: 64 * 1024,
  });
  return result.status === 0 ? (result.stdout || "").trim() || null : null;
}

export function compute(roots, args, { benchmark = false } = {}) {
  if (isReasoningOperation(args?.operation)) return reasoning(roots, args, benchmark);
  if (!args || !Object.hasOwn(args, "report")) return dispatch(roots, args, benchmark);
  if (benchmark) return "Report error: report is not available in benchmark mode.";
  const { report, ...request } = args;
  if (report !== "evidence" && report !== "compact") {
    return "Report error: report must be evidence or compact.";
  }
  return dispatch(roots, request, benchmark, report);
}

function dispatch(roots, args, benchmark, report) {
  if (args?.operation === "verify") {
    if (benchmark) return "Verification error: verify is not available in benchmark mode.";
    if (!exactKeys(args, ["operation", "verification"])) {
      return "Verification error: Expected only operation and verification.";
    }
    try {
      const result = verify(args.verification);
      return report ? calculationReport(args, result, report) : JSON.stringify(result);
    } catch (error) {
      return `Verification error: ${error.message.slice(0, 240).split(/[\r\n]/, 1)[0]}`;
    }
  }
  if (DISCRETE_OPERATIONS.includes(args?.operation)) return computeDiscrete(args, report);
  if (args && Object.hasOwn(args, "candidateDenominator")) {
    return "SymPy error: candidateDenominator is only allowed for check_rational.";
  }
  if (args && Object.hasOwn(args, "verification")) {
    return "SymPy error: verification is only allowed for verify.";
  }
  const misplaced = args && reasoningField(args);
  if (misplaced) return `SymPy error: ${misplaced} is not allowed for this operation.`;
  const python = findExecutable("python") || findExecutable("python3");
  if (!python) return "Python is missing. Install Python 3 and SymPy (`python -m pip install sympy`), then put python or python3 on PATH.";
  if (!args || !operations.has(args.operation)) return "SymPy error: Unsupported operation.";
  const timeout = args.timeoutMs ?? 30000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 120000) {
    return "SymPy error: timeoutMs must be an integer from 1000 to 120000.";
  }
  if (args.order !== undefined && (!Number.isInteger(args.order) || args.order < 1 || args.order > 50)) {
    return "SymPy error: order must be an integer from 1 to 50.";
  }
  const matrixOperation = args.operation === "det" || args.operation === "eigenvalues";
  if (matrixOperation) {
    const matrix = args.matrix;
    if (!Array.isArray(matrix) || matrix.length < 1 || matrix.length > 10 ||
        matrix.some(row => !Array.isArray(row) || row.length !== matrix.length ||
          row.some(value => typeof value !== "number" || !Number.isFinite(value)))) {
      return "SymPy error: matrix must be a square array of finite numbers, size 1 to 10.";
    }
  } else if (typeof args.expression !== "string" || !args.expression.trim() || args.expression.length > 2000) {
    return "SymPy error: expression must contain 1 to 2000 characters.";
  }
  if (args.variable !== undefined && typeof args.variable !== "string") {
    return "SymPy error: variable must be a symbol name.";
  }
  const sampling = args.operation === "check_samples";
  if (sampling) {
    if (!/^(?:[a-zA-Z]|alpha|beta|gamma|theta|phi|lambda|mu|nu)$/.test(args.variable ?? "x") ||
        args.variable === "E" || args.variable === "I") {
      return "SymPy error: variable must be an allowed nonconstant symbol.";
    }
    if (!Array.isArray(args.samples) || args.samples.length < 1 || args.samples.length > 32 ||
        [...args.samples].some(value => !Number.isInteger(value) || Math.abs(value) > 10000)) {
      return "SymPy error: samples must contain 1 to 32 integers from -10000 to 10000.";
    }
  }
  if (args.point !== undefined && !(typeof args.point === "string" && args.point.length <= 2000) &&
      !(typeof args.point === "number" && Number.isFinite(args.point))) {
    return "SymPy error: point must be a bounded expression string or a finite number.";
  }
  // Both transports send only these fixed fields, never shell source.
  const payload = JSON.stringify({
    operation: args.operation,
    expression: matrixOperation ? undefined : args.expression,
    matrix: matrixOperation ? args.matrix : undefined,
    variable: args.variable,
    samples: sampling ? args.samples : undefined,
    point: args.point,
    order: args.order,
  });
  const argv = benchmark ? ["-B", "-I", script, "--stdin"] : [script, payload];
  const child = spawnSync(python, argv, {
    shell: false,
    cwd: benchmark ? path.dirname(script) : roots?.workspace || path.dirname(script),
    ...(benchmark && {
      input: payload,
      env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    }),
    encoding: "utf8",
    timeout,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  if (child.error || child.status !== 0) {
    if (benchmark) return "SymPy error: Computation failed.";
    const reason = child.error?.code === "ETIMEDOUT" ? "timed out" : "process failed";
    const tail = (child.stderr || "").trim().slice(-2000);
    return `SymPy ${reason}: ${tail || child.error?.code || `exit ${child.status}`}`;
  }
  let output;
  try {
    output = JSON.parse(child.stdout);
  } catch {
    return "SymPy error: Python returned invalid JSON.";
  }
  if (output?.ok === false) return benchmark ? "SymPy error: Computation failed." : `SymPy error: ${output.error || "Computation failed."}`;
  if (sampling) {
    if (!validSampleOutput(output, args)) return "SymPy error: Python returned an invalid result.";
    return report ? calculationReport(args, output.result, report) : JSON.stringify(output.result);
  }
  if (output?.ok !== true || typeof output.result !== "string") return "SymPy error: Python returned an invalid result.";
  if (report) return calculationReport(args, output.result, report);
  const input = matrixOperation ? JSON.stringify(args.matrix) : args.expression;
  const context = [];
  if (["solve", "diff", "integrate", "limit", "series"].includes(args.operation)) {
    context.push(`Variable: ${args.variable ?? "x"}`);
  }
  if (args.operation === "limit" || args.operation === "series") {
    context.push(`Point: ${args.point ?? 0}`);
  }
  if (args.operation === "series") context.push(`Order: ${args.order ?? 6}`);
  if (args.operation === "evalf") context.push("Precision: 15 digits (approximate)");
  const content = [`Input: ${input}`, ...context, `Result: ${output.result}`].join("\n");
  const fence = "`".repeat(Math.max(3, ...Array.from(content.matchAll(/`+/g), match => match[0].length + 1)));
  const notes = ["Scope: computation only; not proof verification. Original-domain restrictions are not tracked."];
  if (args.operation === "solve") {
    notes.push("Solve: expression = 0 with unconstrained symbols; complex roots are possible. Filter candidates using the original domain.");
  }
  if (args.operation === "limit") {
    notes.push("Limit: SymPy defaults to right-sided at finite points, not a two-sided check; at infinity, it approaches the specified infinity.");
  }
  return `### SymPy: ${args.operation}\n\n${fence}text\n${content}\n${fence}\n\n${notes.join("\n")}`;
}
