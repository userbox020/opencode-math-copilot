import { stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { clip } from "./format.js";
import { DEFAULT_AXIOMS } from "./verify.js";

const searches = new Set(["math_grep", "math_lean_search"]);
const checks = new Set(["math_lean_verify", "math_lean_check", "math_lean_build", "math_comparator"]);
export const OFFLOADED_TOOLS = new Set([...searches, ...checks, "math_compute", "math_doctor"]);

function failure(name, args, message) {
  const error = clip(`Math worker failed: ${message}`, 4000);
  if (name !== "math_lean_verify") return `Error: ${error}`;
  const { theorem, expectedType, docker, allowedAxioms } = args ?? {};
  return JSON.stringify({
    version: "math-lean-verify/v1",
    execution: { status: "error", mode: docker === true ? "docker" : "native", exitCode: null, durationMs: 0, error },
    compilation: { status: "not-run" },
    target: { theorem: typeof theorem === "string" ? theorem : null,
      expectedType: typeof expectedType === "string" ? expectedType : null, status: "not-requested" },
    proof: { status: "unverified", axioms: [], unauthorizedAxioms: [], sorryAx: false,
      allowedAxioms: Array.isArray(allowedAxioms) ? allowedAxioms.filter(a => typeof a === "string") : DEFAULT_AXIOMS },
    checker: { tool: "lake env lean" },
    note: "No reliable checker result was received. Informal correspondence is not assessed.",
  });
}

// These library caches live for the lifetime of a thread. Check only the files
// the next job can use, after any preceding job (including cleanup) has finished.
const indexes = new Map([
  ["math_lean_search", ["lean-index.json.gz"]],
  ["math_lean_build", ["math-index.json"]],
  ["math_doctor", ["math-index.json", "pdf-index.json.gz"]],
]);

async function revision(file) {
  try {
    const s = await stat(new URL(`../data/${file}`, import.meta.url), { bigint: true });
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch { return "unavailable"; }
}

// Skip coalescing, not execution, for unusually deep or large inputs. Even
// verification batches fit comfortably within this comparison budget.
function comparableCompute(args) {
  let remaining = 2048;
  function visit(value, depth) {
    if (depth > 8 || --remaining < 0) return false;
    if (value === null || typeof value !== "object") return true;
    if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
    const keys = Object.keys(value);
    return keys.length <= remaining && keys.every(key => visit(value[key], depth + 1));
  }
  return visit(args, 0);
}

function createLane() {
  const jobs = [];
  const versions = new Map();
  let worker, idle, pending;

  function retire() {
    const previous = worker;
    worker = undefined;
    versions.clear();
    return previous?.terminate();
  }

  function start() {
    const thread = new Worker(new URL("./offload-worker.mjs", import.meta.url), { env: SHARE_ENV, execArgv: [] });
    const fail = error => {
      if (worker !== thread) return;
      worker = undefined;
      versions.clear();
      pending?.reject(error);
    };
    thread.on("error", fail);
    thread.on("exit", code => fail(new Error(`unexpected exit (${code})`)));
    thread.on("messageerror", () => {
      fail(new Error("could not decode worker response"));
      void thread.terminate();
    });
    thread.on("message", response => {
      if (worker !== thread || !pending) return;
      if (typeof response?.result === "string") pending.resolve(response.result);
      else pending.reject(new Error(response?.error || "invalid worker response"));
    });
    return thread;
  }

  async function run({ name, args, roots }) {
    if (indexes.has(name)) {
      const version = (await Promise.all(indexes.get(name).map(revision))).join("|");
      if (versions.has(name) && versions.get(name) !== version) await retire();
      versions.set(name, version);
    }
    worker ??= start();
    worker.ref();
    pending = Promise.withResolvers();
    // Only searches can get stuck in an in-process fallback regex. Never
    // impose an outer timer on subprocess checks or their cleanup phases.
    const timeout = searches.has(name) && setTimeout(() => {
      pending.reject(new Error("search timed out after 120 seconds; narrow the query or use literal:true"));
      void retire();
    }, 120000);
    try {
      worker.postMessage({ name, args, roots });
      return await pending.promise;
    } finally {
      clearTimeout(timeout);
      pending = undefined;
    }
  }

  async function drain() {
    clearTimeout(idle);
    while (jobs.length) {
      const job = jobs[0];
      try { job.resolve(await run(job)); }
      catch (error) { job.resolve(failure(job.name, job.args, error.message)); }
      jobs.shift();
    }
    worker?.unref();
    idle = setTimeout(retire, 60000);
    idle.unref();
  }

  return (name, args, roots) => {
    if (searches.has(name) || (name === "math_compute" && jobs.length && comparableCompute(args))) {
      const match = jobs.find(job => job.name === name && isDeepStrictEqual(job.roots, roots) && isDeepStrictEqual(job.args, args));
      if (match) return match.promise;
    }
    if (jobs.length >= 16) return failure(name, args, "queue full (16 outstanding requests); retry later");
    const job = { name, roots, args: structuredClone(args), ...Promise.withResolvers() };
    jobs.push(job);
    if (jobs.length === 1) void drain();
    return job.promise;
  };
}

// Shared across plugin setups: one serial checker and one general worker.
// Roots travel with each request; only indexes, never results or source, persist.
const check = createLane();
const general = createLane();

export function createOffloader({ workspace, math }) {
  const roots = { workspace, math };
  return async (name, args = {}) => {
    if (!OFFLOADED_TOOLS.has(name)) return "Error: unsupported math worker tool.";
    try { return (checks.has(name) ? check : general)(name, args, roots); }
    catch { return failure(name, args, "could not enqueue request"); }
  };
}
