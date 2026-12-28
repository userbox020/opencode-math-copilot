import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { dockerTransportFailure, leanRequestError, leanSetupFailure, runLeanSource } from "./lean.js";
import { safePath, slash } from "./paths.js";

export const DEFAULT_AXIOMS = ["propext", "Quot.sound", "Classical.choice"];
const NAME = /^[\p{L}_][\p{L}\p{N}_']*(?:\.[\p{L}_][\p{L}\p{N}_']*)*$/u;
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Keep plain header imports in place, never hoist commands from the body.
function splitHeader(source) {
  source = source.replace(/^\uFEFF/, "");
  const unsupported = "Usage error: unsupported Lean header. Supply a plain declaration body and put trusted module names in the imports array.";
  let pos = 0, end = 0, doc = false;
  while (pos < source.length) {
    const trivia = /^(?:\s+|--[^\n]*)/.exec(source.slice(pos));
    if (trivia) { pos += trivia[0].length; continue; }
    if (source.startsWith("/-", pos)) {
      // Documentation comments are commands, not import whitespace.
      doc ||= /^\/-[-!]/.test(source.slice(pos));
      pos += 2;
      let depth = 1;
      while (depth && pos < source.length) {
        if (source.startsWith("/-", pos)) { depth++; pos += 2; }
        else if (source.startsWith("-/", pos)) { depth--; pos += 2; }
        else pos++;
      }
      if (depth) throw new Error(unsupported);
      continue;
    }
    const rest = source.slice(pos);
    if (!/^(?:module|prelude|(?:(?:public|private|meta)\s+)*import)\b/.test(rest)) break;
    const line = /^import[ \t]+([^\s]+)[ \t]*(?:--[^\n]*)?(?:\r?\n|$)/.exec(rest);
    if (doc || !line || !NAME.test(line[1]) || line[1] === "all") throw new Error(unsupported);
    pos += line[0].length;
    end = pos;
  }
  return [source.slice(0, end), source.slice(end)];
}

// Fail closed on absent, duplicate, malformed, or unfamiliar Lean diagnostics.
function readAxioms(output, theorem) {
  const name = escapeRegex(theorem);
  const lines = output.split(/\r?\n/);
  // Count candidates before recognizing their format: a malformed second report
  // must not disappear merely because the first report was valid.
  const candidates = lines.flatMap((line, index) => line.startsWith(`'${theorem}`) || line.startsWith(theorem) ? [index] : []);
  if (candidates.length !== 1) return null;
  const report = lines.slice(candidates[0]).join("\n").match(new RegExp(`^'${name}' (?:depends on axioms:\\s*\\[([^\\]]*)\\]|does not depend on any axioms)\\s*$`));
  if (!report) return null;
  const axioms = report[1] === undefined || !report[1].trim() ? [] : report[1].split(",").map(name => name.trim());
  if (!axioms.every(name => NAME.test(name))) return null;
  return [...new Set(axioms)];
}

export function leanVerify(roots, args = {}, runner = runLeanSource) {
  const started = performance.now();
  const validRequest = args !== null && typeof args === "object" && !Array.isArray(args);
  const { code, file, theorem, expectedType, imports = ["Mathlib"], allowedAxioms = DEFAULT_AXIOMS, docker = false, timeoutMs = 60000 } = validRequest ? args : {};
  const receipt = {
    version: "math-lean-verify/v1",
    execution: { status: "error", mode: docker === true ? "docker" : "native", exitCode: null, durationMs: 0 },
    compilation: { status: "not-run" },
    target: { theorem: theorem ?? null, expectedType: expectedType ?? null, status: "not-requested" },
    proof: { status: "not-requested", axioms: [], allowedAxioms, unauthorizedAxioms: [], sorryAx: false },
    checker: { tool: "lake env lean" },
    note: "Informal correspondence is not assessed. This checks a submitted declaration against the supplied trusted proposition. Source and imports must be trusted; this is not an isolated evaluator.",
  };
  try {
    const error = leanRequestError(args);
    if (error) throw new Error(error);
    if (typeof theorem !== "string" || !NAME.test(theorem) || theorem.startsWith("_root_.")) throw new Error("Usage error: theorem must be a fully qualified Lean name (without _root_.).");
    if (typeof expectedType !== "string" || !expectedType.trim()) throw new Error("Usage error: expectedType must be a nonempty trusted Lean type.");
    if (!Array.isArray(allowedAxioms) || Array.from(allowedAxioms).some(name => typeof name !== "string" || !NAME.test(name))) {
      throw new Error("Usage error: allowedAxioms must contain Lean names, not source code or paths.");
    }
    let userSource = code;
    if (file !== undefined) {
      const filename = safePath(safePath(roots.math, "lean"), slash(file).replace(/^(?:math\/)?lean\//i, ""));
      userSource = fs.readFileSync(filename, "utf8");
    }
    const [header, body] = splitHeader(userSource);
    receipt.proof.status = "unverified";
    const marker = `math_verify_${randomUUID().replaceAll("-", "")}`;
    const checkedName = `${marker}_checked`;
    const expectedName = `${marker}_expected`;
    const modules = [...new Set([...imports, "Lean"])].map(name => `import ${name}`).join("\n");
    // Resolve the proposition in the trusted import environment, before any
    // submission-local notation, open namespaces, instances or declarations.
    const preexisting = `Target '${theorem}' already exists before submission`;
    const imported = `Target '${theorem}' is imported, not declared by the submission`;
    const prefix = `${modules}
${header}
run_cmd do
  let env ← Lean.getEnv
  if env.contains "${theorem}".toName then
    throwError "${preexisting}"

private abbrev ${expectedName} : Prop := (${expectedType})

${body}

run_cmd do
  let env ← Lean.getEnv
  let target := "${theorem}".toName
  if (env.find? target).isNone then
    throwError "Unknown declaration '${theorem}'"
  if (env.getModuleIdxFor? target).isSome then
    throwError "${imported}"

#eval IO.println "${marker}_begin"
`;
    // Audit the elaborated application, including synthesized instances,
    // implicit arguments and coercions, rather than just the original theorem.
    const checked = `theorem _root_.${checkedName} : _root_.${expectedName} := _root_.${theorem}\n`;
    const checkedStart = prefix.split("\n").length;
    const checkedEnd = checkedStart + checked.split("\n").length - 2;
    const source = prefix + checked + `#print axioms _root_.${checkedName}\n#eval IO.println "${marker}_end"\n`;
    const result = runner(roots, source, { docker, timeoutMs });
    const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
    const timedOut = result.error?.code === "ETIMEDOUT" || result.timedOut === true;
    const missingTool = result.missingTool === true || result.error?.code === "ENOENT";
    const unreliable = result.notRun || (docker && dockerTransportFailure(result)) || leanSetupFailure(result);
    receipt.execution.status = timedOut ? "timeout" : missingTool ? "missing-tool" : unreliable || result.error || result.signal || result.status == null ? "error" : "completed";
    receipt.execution.exitCode = result.status ?? null;
    if (result.docker) receipt.execution.docker = result.docker;
    if (result.readiness) receipt.execution.readiness = result.readiness;
    if (result.error || result.signal) receipt.execution.error = result.error?.message || `Terminated by ${result.signal}`;
    else if (unreliable) receipt.execution.error = "Checker execution or prerequisites failed; no reliable Lean compilation outcome.";
    const compiled = !unreliable && receipt.execution.status === "completed" && result.status === 0 && !/^.*\berror:/m.test(output);
    receipt.compilation.status = unreliable || missingTool ? "not-run" : compiled ? "compiled" : "failed";
    if (receipt.execution.status === "completed") {
    receipt.proof.sorryAx = /\bsorryAx\b/.test(output);
    const begin = `${marker}_begin`;
    const end = `${marker}_end`;
    const lines = output.split(/\r?\n/);
    const first = lines.indexOf(begin);
    const last = lines.indexOf(end);
    const complete = first >= 0 && last > first && lines.lastIndexOf(begin) === first && lines.lastIndexOf(end) === last;
    const axioms = complete ? readAxioms(lines.slice(first + 1, last).join("\n"), checkedName) : null;
    if (axioms !== null) {
      receipt.target.status = "identified";
      receipt.proof.axioms = axioms;
      receipt.proof.unauthorizedAxioms = axioms.filter(name => !allowedAxioms.includes(name));
    }
    // Lean diagnostics are version-dependent. Only classify known target errors;
    // all other failures remain unverified, never inferred successful.
    const targetError = new RegExp(`(?:unknown (?:identifier|constant)|unknown declaration)[^\\n]*['\u0060](?:_root_\\.)?${escapeRegex(theorem)}['\u0060]`, "i");
    if (targetError.test(output)) receipt.target.status = "missing";
    const diagnostics = [...output.matchAll(/:(\d+):\d+: error:([^]*?)(?=\n[^\n]*:\d+:\d+: (?:error|warning):|$)/g)];
    if (diagnostics.some(match => Number(match[1]) >= checkedStart && Number(match[1]) <= checkedEnd && /type mismatch|has type[\s\S]*expected|is expected to have type/i.test(match[2]))) receipt.target.status = "mismatch";
    if (output.includes(preexisting) || output.includes(imported)) {
      receipt.target.status = "missing";
      receipt.proof.reason = "The target already exists in the imports; the submission must declare its own solution.";
    }
    if (receipt.proof.sorryAx) receipt.proof.status = "incomplete";
    else if (receipt.proof.unauthorizedAxioms.length) receipt.proof.status = "rejected";
    else if (receipt.compilation.status === "compiled" && complete && axioms !== null && receipt.target.status === "identified") receipt.proof.status = "verified";
    if (compiled && (!complete || axioms === null)) receipt.proof.reason = "Missing, ambiguous, or unrecognized axiom/checker output; no proof certified.";
    }
    if (!compiled && output) receipt.compilation.diagnostics = output.slice(-8000);
  } catch (error) {
    receipt.execution.status = error.code === "ETIMEDOUT" ? "timeout" : "error";
    receipt.execution.error = error.message;
  }
  receipt.execution.durationMs = Math.round(performance.now() - started);
  return JSON.stringify(receipt);
}
