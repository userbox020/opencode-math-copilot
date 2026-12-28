import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { grepCorpus } from "../lib/corpus.js";

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "math-offload-"));
const math = path.join(workspace, "math");
const lib = path.join(workspace, "lib");
const data = path.join(workspace, "data");
const environment = {
  PATH: "", MATH_TOOLKIT_DISABLE_EXTRAS: "1", MATH_TOOLKIT_DISABLE_RG: "1",
  MATH_TOOLKIT_MATH_ROOT: "", MATH_TOOLKIT_TOOLSET: "full", MATH_TOOLKIT_DISABLE: "0",
  MATH_TOOLKIT_PDF_CACHE: path.join(workspace, "pdf-cache"),
};
const saved = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));

async function measure(fn) {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  const start = performance.now();
  try {
    const result = await fn();
    return { result, ticks, ms: Math.round(performance.now() - start) };
  } finally { clearInterval(timer); }
}

function workerFailure(text, reason) {
  const receipt = JSON.parse(text);
  assert.equal(receipt.version, "math-lean-verify/v1");
  assert.equal(receipt.execution.status, "error");
  assert.match(receipt.execution.error, reason);
  assert.equal(receipt.compilation.status, "not-run");
  assert.equal(receipt.proof.status, "unverified");
  assert.equal(receipt.target.theorem, "answer");
}

async function testCompute(run, createOffloader) {
  const count = () => fs.statSync(path.join(workspace, "computes")).size;
  const compute = args => run("math_compute", args);
  const factor = { operation: "factor", expression: "x^2-1", timeoutMs: 1000 };
  const errors = await Promise.all(Array.from({ length: 32 }, (_, i) =>
    compute(i % 2 ? factor : { timeoutMs: 1000, expression: "x^2-1", operation: "factor" })));
  assert.ok(errors.every(text => /Python is missing/.test(text)));
  assert.equal(count(), 1, "identical outstanding SymPy requests share one worker execution");
  assert.equal(await compute(factor), errors[0]);
  assert.equal(count(), 2, "returned errors are not cached");

  const otherMath = createOffloader({ workspace, math: path.join(workspace, "missing") });
  const otherWorkspace = createOffloader({ workspace: path.join(workspace, "other"), math });
  await Promise.all([
    compute(factor), compute({ ...factor, expression: "x^2-2" }), compute({ ...factor, timeoutMs: 2000 }),
    compute({ ...factor, report: "compact" }), compute({ ...factor, report: "evidence" }),
    otherMath("math_compute", factor), otherWorkspace("math_compute", factor),
  ]);
  assert.equal(count(), 9, "arguments, timeout, evidence format and both roots distinguish requests");

  const choose = { operation: "choose", values: [5, 2] };
  const check = { operation: "verify", verification: {
    mode: "candidates", constraints: [{ numerator: [1, -2], relation: "=" }], candidates: [[2, 1]],
  } };
  const results = await Promise.all([
    compute(choose), compute(structuredClone(choose)), compute(check), compute(structuredClone(check)),
    compute({ ...check, verification: { ...check.verification, candidates: [[3, 1]] } }),
  ]);
  assert.equal(count(), 12, "discrete and verification jobs compare nested arguments");
  assert.equal(results[0], results[1]);
  assert.equal(results[2], results[3]);
  assert.equal(JSON.parse(results[2]).status, "accepted");
  assert.equal(JSON.parse(results[4]).status, "rejected");
  assert.equal(await compute(check), results[2]);
  assert.equal(count(), 13, "completed successes are not cached");

  let malformed = 0;
  for (let i = 0; i < 64; i++) malformed = [malformed];
  const invalid = { operation: "verify", verification: malformed };
  for (const text of await Promise.all([compute(invalid), compute(invalid)])) {
    assert.match(text, /Verification error:/, "deep malformed arguments still reach worker validation");
  }
}

async function testReindex() {
  // Keep import.meta.url (and thus the shared index and builder) inside the fixture.
  const main = path.join(workspace, "main.js");
  const source = fs.readFileSync(new URL("../main.js", import.meta.url), "utf8");
  fs.writeFileSync(main, source.replace('"@opencode/plugin"', JSON.stringify(import.meta.resolve("@opencode/plugin"))));
  fs.mkdirSync(path.join(workspace, "scripts"));
  fs.copyFileSync(new URL("./build-index.mjs", import.meta.url), path.join(workspace, "scripts", "build-index.mjs"));
  const { default: plugin } = await import(pathToFileURL(main));
  async function setup(directory) {
    const tools = new Map();
    await plugin.setup({
      location: { directory },
      tool: { transform: edit => edit({ add: tool => tools.set(tool.name, tool) }) },
    });
    return async (name, args) => (await tools.get(name).execute(args)).content;
  }

  const other = path.join(workspace, "other");
  fs.mkdirSync(other);
  const a = await setup(workspace);
  const b = await setup(other);
  const search = run => run("math_search", { query: "Fixture" });
  assert.match(await search(b), /Math index unavailable/);
  process.env.PATH = path.dirname(process.execPath);
  try {
    for (const title of ["Fixture original", "Fixture replacement"]) {
      fs.writeFileSync(path.join(math, "CONTENTS.md"), `<td>**001. Sample**</td><td>[${title}](preprints/sample.pdf)</td>`);
      assert.match(await a("math_reindex"), /Reindex PASS[\s\S]*will reload lazily/);
      assert.match(await search(a), new RegExp(title));
      assert.match(await search(b), new RegExp(title), "refresh cached errors and warm searches across setups");
    }
    // B has no CONTENTS.md. Neither external removal nor a failed build invalidates a warm search.
    fs.unlinkSync(path.join(data, "math-index.json"));
    const failure = await b("math_reindex");
    assert.match(failure, /Reindex FAIL/);
    assert.doesNotMatch(failure, /will reload lazily/);
    assert.match(await search(a), /Fixture replacement/);
    assert.match(await search(b), /Fixture replacement/);
  } finally { process.env.PATH = environment.PATH; }
  console.log("PASS: cross-setup manuscript refresh, cached read recovery and failed reindex.");
}

try {
  Object.assign(process.env, environment);
  for (const directory of [data, lib, path.join(math, "lean"), path.join(math, "preprints")]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  // Private module copy: synthetic indexes and worker startup faults must
  // never touch installed plugin files or require a corpus or executables.
  fs.writeFileSync(path.join(workspace, "package.json"), '{"type":"module"}');
  const source = new URL("../lib/", import.meta.url);
  for (const file of fs.readdirSync(source)) {
    if (file.endsWith(".js") || file === "offload-worker.mjs") fs.copyFileSync(new URL(file, source), path.join(lib, file));
  }
  await testReindex();
  const entry = path.join(lib, "offload-worker.mjs");
  const moduleURL = pathToFileURL(path.join(lib, "offload.js"));
  const { createOffloader, OFFLOADED_TOOLS } = await import(moduleURL);
  const run = createOffloader({ workspace, math });
  assert.equal(OFFLOADED_TOOLS.size, 8);
  assert.match(await run("constructor"), /unsupported/i);
  const verify = { code: "", theorem: "answer", expectedType: "True" };
  fs.renameSync(entry, path.join(lib, "actual.mjs"));
  workerFailure(await run("math_lean_verify", verify), /worker failed/i);
  fs.writeFileSync(entry, `
    import { parentPort } from "node:worker_threads";
    parentPort.once("message", () => process.exit(0));
  `);
  const exits = await Promise.all([run("math_lean_verify", verify), run("math_lean_check", { code: "" })]);
  workerFailure(exits[0], /unexpected exit/);
  assert.match(exits[1], /unexpected exit/);
  // Count at dispatch in the fixture copy; a separate listener could consume
  // the first message before the worker finishes loading.
  const actual = path.join(lib, "actual.mjs");
  const worker = fs.readFileSync(actual, "utf8");
  const dispatch = 'case "math_compute":';
  assert.ok(worker.includes(dispatch));
  fs.writeFileSync(actual, `import { appendFileSync } from "node:fs";\n` + worker.replace(dispatch,
    `${dispatch} appendFileSync(new URL("../computes", import.meta.url), "1");`));
  fs.writeFileSync(entry, `
    import fs from "node:fs";
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (String(file).endsWith("lean-index.json.gz")) fs.appendFileSync(new URL("../reads", import.meta.url), "1");
      return read.call(this, file, ...args);
    };
    await import("./actual.mjs");
  `);
  assert.equal(JSON.parse(await run("math_lean_verify", null)).proof.status, "not-requested");
  assert.match(await run("math_lean_check", { code: "" }), /lake was not found/i);
  assert.match(await run("math_comparator", { challenge: "absent" }), /does not exist/i);
  await testCompute(run, createOffloader);
  assert.match(await run("math_grep", { query: "hi", path: "../" }), /traversal/i);
  assert.match(await run("math_lean_build", { target: "--help" }), /index unavailable/i);
  for (const id of [1, 222]) {
    const index = { lean: { libraries: [`Fixture${id}`] }, counts: { manuscripts: id } };
    fs.writeFileSync(path.join(data, "math-index.json"), JSON.stringify(index));
    assert.match(await run("math_lean_build", { target: "--help" }), new RegExp(`Fixture${id}`));
    assert.match(await run("math_doctor"), new RegExp(`"manuscripts":${id}`));
  }

  for (const name of ["first", "replacement"]) {
    const file = "lean/Fixture.lean";
    fs.writeFileSync(path.join(math, file), `theorem ${name} : True := by trivial\n`);
    const index = { version: 1, files: [{ path: file, declarations: [{ kind: "theorem", name, line: 1 }] }] };
    fs.writeFileSync(path.join(data, "lean-index.json.gz"), gzipSync(JSON.stringify(index)));
    const result = await run("math_lean_search", { query: name });
    assert.match(result, /Precomputed Lean index/);
    assert.ok(result.includes(`theorem ${name}`));
    assert.equal(await run("math_lean_search", { query: name }), result);
  }
  assert.equal(fs.readFileSync(path.join(workspace, "reads"), "utf8"), "11", "one read per Lean index version");

  const file = path.join(math, "preprints", "sample.tex");
  const search = { query: "needle", literal: true };
  fs.writeFileSync(file, "needle\n");
  const other = createOffloader({ workspace, math: path.join(workspace, "missing") });
  const matches = await Promise.all([...Array.from({ length: 32 }, (_, i) =>
    run("math_grep", i % 2 ? search : { literal: true, query: "needle" })), other("math_grep", search)]);
  assert.match(matches.pop(), /does not exist/, "concurrent searches never cross workspace roots");
  assert.ok(matches.every(value => value.includes("sample.tex:1: needle")), "concurrent identical searches share a slot");
  fs.writeFileSync(file, "safe filler line\n".repeat(110000));
  for (let i = 0; i < 3; i++) fs.copyFileSync(file, path.join(math, "preprints", `filler${i}.tex`));
  const direct = await measure(() => grepCorpus({ workspace, math }, search));
  const offloaded = await measure(() => run("math_grep", search));
  assert.match(direct.result, /No matches/);
  assert.equal(offloaded.result, direct.result, "no result or source cache");
  assert.equal(direct.ticks, 0);
  assert.ok(offloaded.ticks > 0, "the host timer runs during a warm search");
  console.log(`Literal grep: sync ${direct.ms} ms/${direct.ticks} ticks; worker ${offloaded.ms} ms/${offloaded.ticks} ticks.`);

  const requests = Array.from({ length: 17 }, () => run("math_lean_verify", verify));
  const receipts = await Promise.all(requests);
  workerFailure(receipts.pop(), /queue full/);
  for (const text of receipts) assert.equal(JSON.parse(text).execution.status, "missing-tool");
  assert.equal(JSON.parse(await run("math_lean_verify", verify)).execution.status, "missing-tool");
  console.log("PASS: bounded offload, worker recovery, index refresh, search and compute deduplication and verifier receipts.");
} finally {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(workspace, { recursive: true, force: true });
}
