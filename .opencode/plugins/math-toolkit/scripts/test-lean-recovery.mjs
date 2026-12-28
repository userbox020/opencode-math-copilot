import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { checkerReadiness, comparator, leanBuild, leanCheck, runDocker, runLake, runLeanSource } from "../lib/lean.js";
import { leanVerify } from "../lib/verify.js";

// All process execution is injected. No Lean, Docker, corpus, or network needed.
const inheritedCache = process.env.MATH_TOOLKIT_LEAN_CACHE_DIR;
delete process.env.MATH_TOOLKIT_LEAN_CACHE_DIR;
after(() => { if (inheritedCache !== undefined) process.env.MATH_TOOLKIT_LEAN_CACHE_DIR = inheritedCache; });
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "math-toolkit-recovery-test-"));
const roots = { math: fixture, workspace: fixture };
fs.mkdirSync(path.join(fixture, "lean", "ComparatorChallenges"), { recursive: true });
fs.writeFileSync(path.join(fixture, "lean", "ComparatorChallenges", "Sample.json"), "{}");
fs.writeFileSync(path.join(fixture, "lean", "Sample.lean"), "example : True := True.intro\n");
after(() => fs.rmSync(fixture, { recursive: true, force: true }));
const badPath = "error: invalid path 'AINTLIB/2026-07-16T07:39:08Z/Basic.lean'";
const cacheError = "Check.lean:1:0: error: object file '.lake/packages/mathlib/.lake/build/lib/lean/Mathlib.olean' of module Mathlib does not exist";
const request = { code: "theorem demo : True := True.intro", theorem: "demo", expectedType: "True" };
const failed = stderr => ({ status: 1, stdout: "", stderr });

function host(result, platform = "win32") {
  const calls = [];
  return {
    calls, platform,
    findExecutable(name) { assert.equal(name, "lake", "Native checks must not probe Docker"); return "lake.exe"; },
    spawnSync(executable, args, options) {
      calls.push(args);
      assert.equal(executable, "lake.exe");
      assert.equal(options.shell, false);
      assert.equal(options.timeout, 60000);
      return result;
    },
  };
}
const verify = (runners, args = request) => JSON.parse(leanVerify(roots, args, (r, source, options) => runLeanSource(r, source, options, runners)));
function recovery(text) {
  assert.match(text, /Windows Lean environment\/setup failure/);
  assert.match(text, /not a proof verdict/);
  assert.match(text, /docker:true/);
  assert.match(text, /WSL.*Linux filesystem/);
  assert.match(text, /docker build -f docker\/lean.Dockerfile/);
  assert.match(text, /docker volume create opencode-math-lean/);
  assert.match(text, /docker run --rm -e SKIP_BUILD=1 .*verify-lean.sh/);
  assert.match(text, /No automatic retry or pin change/);
}

test("Windows NTFS-invalid dependency path: original error plus explicit recovery; no retry", () => {
  for (const input of [{ code: "example : True := True.intro" }, { file: "Sample.lean" }]) {
    const runners = host(failed(badPath));
    const output = leanCheck(roots, input, runners);
    assert.match(output, /\*\*FAIL\*\*.*exit code: 1/);
    assert(output.includes(badPath));
    recovery(output);
    assert.equal(runners.calls.length, 1);
  }
});

test("Windows dependency cache failure is an execution failure, not a proof verdict", () => {
  const runners = host(failed(cacheError));
  const receipt = verify(runners);
  assert.equal(receipt.version, "math-lean-verify/v1");
  assert.equal(receipt.execution.mode, "native");
  assert.equal(receipt.execution.status, "error");
  assert.equal(receipt.execution.exitCode, 1);
  assert.equal(receipt.compilation.status, "not-run");
  assert.equal(receipt.proof.status, "unverified");
  assert(receipt.compilation.diagnostics.includes(cacheError));
  recovery(receipt.compilation.diagnostics);
  assert.equal(runners.calls.length, 1);
});

test("missing Lake gives Windows guidance, missing-tool/not-run, and no process", () => {
  const runners = { platform: "win32", findExecutable: () => null, spawnSync: () => assert.fail("Must not execute") };
  recovery(leanCheck(roots, { code: "example : True := True.intro" }, runners));
  const receipt = verify(runners);
  assert.equal(receipt.execution.status, "missing-tool");
  assert.equal(receipt.compilation.status, "not-run");
  assert.equal(receipt.proof.status, "unverified");
  recovery(receipt.execution.error);
  assert.match(receipt.execution.error, /lake was not found on PATH/);
});

test("missing executable race preserves ENOENT; missing Lean toolchain gets recovery", () => {
  const result = { status: null, error: Object.assign(new Error("spawnSync lake.exe ENOENT"), { code: "ENOENT" }) };
  const runners = host(result);
  const raw = runLeanSource(roots, request.code, {}, runners);
  assert.equal(raw.error.code, "ENOENT");
  assert.equal(raw.error.message, result.error.message);
  recovery(raw.stderr);
  const receipt = verify(runners);
  assert.equal(receipt.execution.status, "missing-tool");
  assert.equal(receipt.compilation.status, "not-run");
  assert.equal(receipt.proof.status, "unverified");
  recovery(leanCheck(roots, { code: request.code }, host(failed("error: toolchain 'leanprover/lean4:v4.34.1' is not installed"))));
});

test("syntax/type/unknown module failures are not mislabeled as Windows setup failures", () => {
  for (const error of ["Check.lean:3:4: error: unexpected token 'end'", "Check.lean:3:4: error: Type mismatch", "Check.lean:1:0: error: unknown module prefix 'MyMissingModule'", "error: invalid path 'my-own-invalid-path'"]) {
    const receipt = verify(host(failed(error)));
    assert.equal(receipt.execution.status, "completed");
    assert.equal(receipt.compilation.status, "failed");
    assert.equal(receipt.proof.status, "unverified");
    assert.equal(receipt.compilation.diagnostics, error);
    assert.doesNotMatch(receipt.compilation.diagnostics, /Windows|docker:true/);
  }
});

test("strict target mismatch and timeout remain failures with original error codes", () => {
  const runners = host(failed(""));
  runners.spawnSync = (_exe, args, options) => {
    const source = fs.readFileSync(path.resolve(options.cwd, args.at(-1)), "utf8");
    const line = source.split("\n").findIndex(text => text.startsWith("theorem _root_.math_verify_")) + 1;
    return failed(`Check.lean:${line}:26: error: Type mismatch\n  demo\nhas type\n  False\nbut is expected to have type\n  True`);
  };
  const mismatch = verify(runners);
  assert.equal(mismatch.target.status, "mismatch");
  assert.equal(mismatch.proof.status, "unverified");
  const timeout = verify(host({ status: null, signal: "SIGTERM", error: Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" }), stderr: "original timeout output" }));
  assert.equal(timeout.execution.status, "timeout");
  assert.equal(timeout.execution.error, "spawnSync ETIMEDOUT");
  assert.equal(timeout.compilation.diagnostics, "original timeout output");
  assert.equal(timeout.proof.status, "unverified");
});

test("Linux diagnostics are unchanged and successful raw output is not rewritten", () => {
  for (const stderr of [badPath, cacheError]) {
    const result = runLeanSource(roots, request.code, {}, host(failed(stderr), "linux"));
    assert.equal(result.stderr, stderr);
  }
  const absent = leanCheck(roots, { code: request.code }, { platform: "linux", findExecutable: () => null });
  assert.match(absent, /Install elan\/Lean/);
  assert.doesNotMatch(absent, /Windows|Docker|docker:true/);
  const success = { status: 0, stdout: badPath, stderr: "" };
  assert.equal(runLeanSource(roots, request.code, {}, host(success)), success);
});

test("failure diagnostics are bounded and common credential forms are redacted", () => {
  const secret = "fixture-only-credential";
  const stderr = "x".repeat(20000) + `\nhttps://user:${secret}@example.invalid/repo?token=${secret}\nAuthorization: Bearer ${secret}\nAPI_KEY=${secret}\n` + badPath;
  const receipt = verify(host({ status: 1, stdout: "y".repeat(20000), stderr, error: new Error(`password=${secret}`) }));
  const text = JSON.stringify(receipt);
  assert(!text.includes(secret));
  assert.match(text, /REDACTED/);
  assert.match(text, /earlier output truncated/);
  assert(receipt.compilation.diagnostics.length <= 8000);
  assert(receipt.execution.error.length < 2100);
  assert(receipt.compilation.diagnostics.includes(badPath));
  recovery(receipt.compilation.diagnostics);
});

test("reject invalid source, import lists and execution options before any tool or path lookup", () => {
  const noWork = { get math() { assert.fail("unexpected path lookup"); } };
  const runners = { findExecutable: () => assert.fail("unexpected executable lookup") };
  const invalidOptions = (min, max) => [
    ...[null, false, "10000", {}, [], NaN, Infinity, min - 1, min + 0.5, max + 1].map(timeoutMs => ({ timeoutMs })),
    ...[null, 0, 1, "false", [], {}].map(docker => ({ docker })),
  ];
  for (const args of [null, [], "invalid", ...[
    ...invalidOptions(1000, 120000),
    ...[null, 42, ["code"], {}].map(code => ({ code })),
    ...[null, 42, ["Sample.lean"], "", "Sample.txt"].map(file => ({ code: undefined, file })),
    ...[null, 42, "Mathlib", {}, [null], [["Mathlib"]], Array(1), ["Mathlib; exit"]].map(imports => ({ imports })),
    { code: undefined, file: "Sample.lean", imports: false },
  ].map(values => ({ ...request, ...values }))]) {
    assert.match(leanCheck(noWork, args, runners), /^Usage error/);
    const receipt = JSON.parse(leanVerify(noWork, args, () => assert.fail("unexpected verification")));
    assert.equal(receipt.version, "math-lean-verify/v1");
    assert.match(receipt.execution.error, /^Usage error/);
    assert.equal(receipt.compilation.status, "not-run");
    assert.equal(receipt.proof.status, "not-requested");
  }
  for (const args of [null, [], "invalid", ...invalidOptions(10000, 1800000).map(values => ({ challenge: "Sample", ...values }))]) {
    assert.match(leanBuild(null, noWork, args, runners), /^Usage error/);
    assert.match(comparator(noWork, args, runners), /^Usage error/);
  }
  assert.match(leanBuild(null, noWork, { target: ["OAI.Analysis"] }, runners), /^Usage error/);
  assert.match(comparator(noWork, { challenge: ["Sample"] }, runners), /^Usage error/);
  for (const timeoutMs of [10000, 1800000]) {
    const build = leanBuild({ lean: { libraries: ["OAI.Analysis"] } }, roots, { timeoutMs }, {
      findExecutable: () => "lake", spawnSync: (_exe, _args, options) => {
        assert.equal(options.timeout, timeoutMs);
        return ok;
      },
    });
    assert.match(build, /\*\*PASS\*\*/);
    assert.match(comparator(roots, { challenge: "Sample", timeoutMs }, {
      runLake: (_roots, _args, timeout) => { assert.equal(timeout, timeoutMs); return "fixture"; },
    }), /fixture/);
  }
});

function dockerRunner(respond) {
  const calls = [];
  return {
    calls, platform: "win32",
    findExecutable(name) { assert.equal(name, "docker", "Explicit Docker must not probe native Lake"); return "docker.exe"; },
    spawnSync(_exe, args, options) {
      calls.push(args);
      assert.equal(options.shell, false);
      return respond(args, options);
    },
  };
}
const ok = { status: 0, stdout: "", stderr: "" };
const json = value => ({ ...ok, stdout: JSON.stringify(value) });
const imageId = `sha256:${"a".repeat(64)}`;
const free = 8 * 1024 ** 3;
const gitIdentity = (path, head) => ({
  path, head, status: "", diff_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", untracked: {},
});
const mathlib = {
  name: "mathlib", manifest_rev: "b".repeat(40), ...gitIdentity("/work/math/lean/.lake/packages/mathlib", "b".repeat(40)),
};
const docGen = {
  name: "«doc-gen4»", manifest_rev: "c".repeat(40), ...gitIdentity("/work/math/lean/.lake/packages/doc-gen4", "c".repeat(40)),
  status: " M lakefile.lean\n?? Local/Extra.lean\n", diff_sha256: "d".repeat(64), untracked: { "Local/Extra.lean": "e".repeat(64) },
};
const pinned = {
  blockers: [], uid: 65534, memory_available: free, disk_free: free, toolchain: "leanprover/lean4:v4.34.1",
  lean: "/usr/local/lean/bin/lean", lake: "/usr/local/lean/bin/lake", lean_version: "Lean (version 4.34.1, x86_64-unknown-linux-gnu, Release)",
  toolchain_sha256: "1".repeat(64), manifest_sha256: "2".repeat(64), mathlib_olean_sha256: "3".repeat(64),
  project: gitIdentity("/work/math", "a".repeat(40)), package_count: 2, dependencies: [mathlib, docGen],
};
const timedOut = { status: null, error: Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" }) };
const dockerRequest = { ...request, docker: true };

// Model both checker invocations, with independently injectable client and
// daemon evidence. The source result uses the live randomized receipt marker.
function checker({ probe, source, state, override = {}, elapsed = {} } = {}) {
  let clock = 0, active, removed, exitCode;
  const steps = [];
  const runners = dockerRunner((args, options) => {
    const stage = (step, response) => {
      steps.push({ step, timeout: options.timeout });
      clock += elapsed[step] ?? 0;
      return override[step] ?? response;
    };
    switch (args[0]) {
      case "info": return stage("info", json({ os: "linux", cpus: 4, memory: free }));
      case "stats": return stage("stats", json("2.0%"));
      case "image": return stage("image", json({ os: "linux", id: imageId }));
      case "volume": return stage("volume", json({ name: args.at(-1) }));
      case "run": {
        const mount = args.find(arg => arg.endsWith(",dst=/check,readonly"));
        active = mount ? "source" : "probe";
        removed = false;
        let response = json({ ...pinned, ...probe });
        if (mount) {
          const directory = mount.slice("type=bind,src=".length, -",dst=/check,readonly".length);
          const text = fs.readFileSync(path.join(directory, "Check.lean"), "utf8");
          const marker = text.match(/"(math_verify_\w+)_begin"/)?.[1];
          response = { ...ok, stdout: `unexpected EOF\nerror waiting for container\n${marker}_begin\n'${marker}_checked' does not depend on any axioms\n${marker}_end`, ...source };
        }
        const result = stage(active, response);
        exitCode = result.status;
        return result;
      }
      case "container":
        if (args[1] === "rm") {
          removed = true;
          return stage(`${active}:rm`, ok);
        }
        if (removed) return stage(`${active}:confirm`, failed(`Error: No such container: ${args.at(-1)}`));
        return stage(`${active}:inspect`, json({
          id: "b".repeat(64),
          state: { Status: "exited", Running: false, ExitCode: exitCode, OOMKilled: false, Dead: false, Error: "", ...(active === "source" ? state : {}) },
        }));
      default: assert.fail(`Unexpected command ${args[0]}`);
    }
  });
  return { ...runners, steps, now: () => clock, hostResources: () => ({ freeMemory: free, diskFree: free }) };
}

test("Docker missing image has build guidance, preserves error, and never runs a container", () => {
  const runners = dockerRunner(args => args[0] === "image" ? failed("No such image: fixture") : ok);
  const output = runDocker(["lake", "--version"], 60000, {}, runners);
  assert.match(output, /docker build -f docker\/lean.Dockerfile/);
  assert.match(output, /No such image: fixture/);
  assert.deepEqual(runners.calls.map(args => args[0]), ["image", "info"]);
  const missing = checker({ override: { image: failed("No such image: fixture") } });
  const receipt = verify(missing, dockerRequest);
  assert.deepEqual(missing.calls.map(args => args[0]), ["info", "stats", "image"]);
  assert.equal(receipt.execution.mode, "docker");
  assert.equal(receipt.execution.status, "error");
  assert.equal(receipt.compilation.status, "not-run");
  assert.equal(receipt.proof.status, "unverified");
  assert.match(receipt.execution.error, /docker build/);
  assert.match(receipt.compilation.diagnostics, /No such image/);
  const missingComparator = comparator(roots, { docker: true, challenge: "Sample" }, runners);
  assert.match(missingComparator, /docker build -f docker\/comparator\.Dockerfile/);
  assert.match(missingComparator, /Comparator v4\.34\.0 is rebuilt with the corpus Lean 4\.34\.1 toolchain/);
});

test("Docker daemon failure preserves spawn error plus actionable guidance", () => {
  const runners = dockerRunner(() => ({ status: null, error: Object.assign(new Error("x".repeat(20000) + " connect ECONNREFUSED"), { code: "ECONNREFUSED" }), stderr: "Cannot connect to the Docker daemon" }));
  const receipt = verify(runners, { ...request, docker: true });
  assert.equal(receipt.compilation.status, "not-run");
  assert.equal(receipt.proof.status, "unverified");
  assert.match(receipt.execution.error, /Start Docker Desktop.*docker info/);
  assert.match(receipt.execution.error, /connect ECONNREFUSED/);
  assert(receipt.execution.error.length < 2600);
  assert.match(receipt.compilation.diagnostics, /Cannot connect to the Docker daemon/);
  assert.deepEqual(runners.calls.map(args => args[0]), ["info"]);
});

test("Docker missing volume gives bounded cache-only setup guidance without creating it", () => {
  const runners = dockerRunner(args => args[0] === "volume" ? failed("No such volume: fixture") : ok);
  const output = runDocker(["lake", "--version"], 60000, {}, runners);
  assert.match(output, /docker volume create/);
  assert.match(output, /docker run --rm -e SKIP_BUILD=1 .*verify-lean.sh/);
  assert.match(output, /No such volume: fixture/);
  assert.deepEqual(runners.calls.map(args => args.slice(0, 2)), [["image", "inspect"], ["volume", "inspect"]]);
});

test("explicit Docker probes then checks once, preserves genuine Lean errors, and cleans temp source", () => {
  const runners = checker({ source: failed("Check.lean:3:4: error: Type mismatch") });
  const receipt = verify(runners, { ...request, docker: true });
  assert.equal(receipt.execution.status, "completed");
  assert.equal(receipt.execution.exitCode, 1);
  assert.equal(receipt.compilation.status, "failed");
  assert.equal(receipt.proof.status, "unverified");
  assert.equal(receipt.compilation.diagnostics, "Check.lean:3:4: error: Type mismatch");
  const runs = runners.calls.filter(args => args[0] === "run");
  assert.equal(runs.length, 2);
  assert.notEqual(runs[0][2], runs[1][2]);
  for (const args of runs) {
    assert(args.includes(imageId));
    assert(!args.includes("--rm"));
    for (const flag of ["--user=65534:65534", "--network=none", "--read-only", "--pull=never", "--cap-drop=ALL", "--memory=4g", "--cpus=2", "--pids-limit=128"]) assert(args.includes(flag));
    assert(args.some(arg => arg.endsWith(",dst=/work,readonly")));
    assert.deepEqual(runners.calls.filter(call => call[0] === "container" && call.at(-1) === args[2]).map(call => call[1]), ["inspect", "rm", "inspect"]);
  }
  assert.match(runs[0].at(-1), /subprocess\.run\(\[result\["lean"\], "--version"\]/);
  assert.match(runs[0].at(-1), /result\["package_count"\] = len\(manifest\["packages"\]\)/);
  assert.doesNotMatch(runs[0].at(-1), /lake update|elan install|cache get/);
  assert.deepEqual(runs[1].slice(-5), [pinned.lake, imageId, "env", pinned.lean, "/check/Check.lean"]);
  const mount = runs[1].find(arg => arg.endsWith(",dst=/check,readonly"));
  assert(mount);
  assert.equal(fs.existsSync(mount.slice("type=bind,src=".length, -",dst=/check,readonly".length)), false);
});

test("only the Docker source run trusts the exact probed Git directories", () => {
  const runners = checker();
  verify(runners, dockerRequest);
  const runs = runners.calls.filter(args => args[0] === "run");
  assert.equal(runs.length, 2);
  const env = args => args.filter((_, i) => args[i - 1] === "--env");
  assert.deepEqual(env(runs[0]), []);
  assert.deepEqual(env(runs[1]), [
    "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1",
    "GIT_CONFIG_COUNT=3",
    ...[pinned.project.path, mathlib.path, docGen.path].flatMap((dir, i) => [
      `GIT_CONFIG_KEY_${i}=safe.directory`, `GIT_CONFIG_VALUE_${i}=${dir}`,
    ]),
  ]);
});

test("Docker Lake read-only and missing native implementation errors are checker setup failures", () => {
  for (const stderr of [
    "info: mathlib: URL has changed; deleting '/work/math/lean/.lake/packages/mathlib' and cloning again\nerror: read-only file system (error code: 30)\n  file: /work/math/lean/.lake/packages/mathlib/Counterexamples/HomogeneousPrimeNotPrime.lean",
    "/check/Check.lean:1:0: error: Could not find native implementation of external declaration 'Lean.registerTagAttributeExtra' (symbols 'lp_batteries_Lean_registerTagAttributeExtra___boxed' or 'lp_batteries_Lean_registerTagAttributeExtra').",
  ]) {
    const receipt = verify(checker({ source: failed(stderr) }), dockerRequest);
    assert.equal(receipt.execution.status, "error", stderr);
    assert.equal(receipt.compilation.status, "not-run");
    assert.equal(receipt.proof.status, "unverified");
    assert(receipt.compilation.diagnostics.includes(stderr));
    assert.equal(receipt.execution.docker.cleanupConfirmed, true);
  }
});

test("short and boundary timeouts share one work deadline; inspected user stdout is not a transport error", () => {
  for (const timeoutMs of [1000, 30000, 120000]) {
    const runners = checker({ elapsed: { info: 100, probe: 300, "probe:rm": 50 } });
    const receipt = verify(runners, { ...dockerRequest, timeoutMs });
    assert.equal(receipt.proof.status, "verified", JSON.stringify(receipt));
    assert.equal(receipt.execution.docker.cleanupConfirmed, true);
    assert.equal(runners.steps.find(item => item.step === "probe").timeout, Math.min(timeoutMs - 100, 60000));
    assert.equal(runners.steps.find(item => item.step === "source").timeout, timeoutMs - 450);
  }
  const output = leanCheck(roots, { file: "Sample.lean", docker: true, timeoutMs: 1000 }, checker());
  assert.match(output, /\*\*PASS\*\*/);
});

test("timeouts during readiness, stats, source, inspection, and removal cannot certify or skip cleanup", () => {
  const internalTimeout = verify(checker({ probe: { timed_out: true } }), dockerRequest);
  assert.equal(internalTimeout.execution.status, "timeout");
  assert.equal(internalTimeout.compilation.status, "not-run");
  for (const step of ["info", "stats", "image", "volume", "probe", "probe:inspect", "probe:rm", "probe:confirm", "source", "source:inspect", "source:rm", "source:confirm"]) {
    const runners = checker({ override: { [step]: timedOut } });
    const receipt = verify(runners, dockerRequest);
    assert.equal(receipt.execution.status, "timeout", step);
    assert.match(receipt.execution.error, /ETIMEDOUT/);
    assert.equal(receipt.compilation.status, "not-run");
    assert.equal(receipt.proof.status, "unverified");
    if (step.startsWith("probe") || step.startsWith("source")) {
      assert.equal(runners.steps.at(-1).step, `${step.split(":")[0]}:confirm`);
    }
  }
  for (const step of ["probe", "probe:rm", "source"]) {
    const runners = checker({ elapsed: { [step]: 1001 } });
    const receipt = verify(runners, { ...dockerRequest, timeoutMs: 1000 });
    assert.equal(receipt.execution.status, "timeout");
    assert.equal(receipt.proof.status, "unverified");
    assert.equal(runners.steps.at(-1).step, `${step.split(":")[0]}:confirm`);
    assert.equal(runners.steps.at(-1).timeout, 10000);
  }
});

test("readiness requires measured headroom, exact uid, pinned executable and version", () => {
  for (const probe of [
    { uid: 0 }, { uid: 1000 }, { uid: undefined }, { uid: "65534" }, { lean: undefined }, { lake: null },
    { toolchain: "leanprover/lean4:v4.34.0" }, { lean_version: undefined }, { lean_version: "Lean (version 4.34.10, Release)" },
    { memory_available: 1 }, { disk_free: 0 }, { blockers: ["Mathlib.olean missing"] },
  ]) {
    const runners = checker({ probe });
    const receipt = verify(runners, dockerRequest);
    assert.equal(receipt.execution.status, "error");
    assert.equal(receipt.compilation.status, "not-run");
    assert.equal(receipt.proof.status, "unverified");
    assert.equal(runners.steps.at(-1).step, "probe:confirm");
  }
  for (const override of [{ stats: json("201%") }, { stats: json("unknown") }, { info: json({ os: "linux" }) }, { volume: json({ name: "wrong" }) }]) {
    const runners = checker({ override });
    assert.equal(checkerReadiness(runners).ready, false);
    assert(!runners.calls.some(args => args[0] === "run"));
  }
  assert.equal(checkerReadiness({ ...checker(), hostResources: () => ({ freeMemory: 0, diskFree: free }) }).ready, false);
});

test("readiness preserves project and escaped Lake package patches and untracked hashes", () => {
  const project = { ...pinned.project, status: " M lean/lakefile.lean\n", diff_sha256: "f".repeat(64) };
  const runners = checker({ probe: { project } });
  const result = checkerReadiness(runners);
  assert.equal(result.ready, true, result.blockers.join("; "));
  assert.deepEqual(result.dependencies, { ...pinned, project });
  assert(!("cache" in result));
  assert(!runners.calls.flat().some(arg => arg.startsWith("type=bind,")));
});

function cacheFixture(t) {
  const directory = path.join(fs.mkdtempSync(path.join(fixture, "cache-parent-")), "trusted cache");
  fs.mkdirSync(directory);
  const manifest = {
    schema: "math-checker-cache/v1", mathlib_olean_sha256: pinned.mathlib_olean_sha256,
    packages: [
      { name: "mathlib", head: mathlib.head, files: 100000, bytes: 9000000000 },
      { name: "doc-gen4", head: docGen.head, files: 1, bytes: 200 },
    ],
  };
  for (const pkg of manifest.packages) fs.mkdirSync(path.join(directory, pkg.name));
  fs.writeFileSync(path.join(directory, "mathlib", "Mathlib.olean"), "fixture");
  const filename = path.join(directory, "manifest.json");
  fs.writeFileSync(filename, JSON.stringify(manifest));
  process.env.MATH_TOOLKIT_LEAN_CACHE_DIR = directory;
  t.after(() => { delete process.env.MATH_TOOLKIT_LEAN_CACHE_DIR; });
  return { directory, filename, manifest };
}

test("trusted cache binds the same readonly package directories and digest to probe and source", t => {
  const { directory, filename, manifest } = cacheFixture(t);
  const hash = createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
  const runners = checker({ elapsed: { probe: 100 } });
  const spawn = runners.spawnSync;
  runners.spawnSync = (exe, args, options) => {
    const response = spawn(exe, args, options);
    if (args[0] === "run") process.env.MATH_TOOLKIT_LEAN_CACHE_DIR = "must-not-be-resolved-again";
    return response;
  };
  const receipt = verify(runners, dockerRequest);
  assert.equal(receipt.proof.status, "verified", JSON.stringify(receipt));
  const { readiness, docker } = receipt.execution;
  assert.deepEqual(readiness.cache, { ...manifest, manifest_sha256: hash });
  assert.equal(readiness.probe.cacheManifestSha256, hash);
  assert.equal(docker.cacheManifestSha256, hash);
  assert(!JSON.stringify(receipt).includes(path.basename(directory)));
  assert.equal(runners.steps.find(step => step.step === "source").timeout, 59900);
  const runs = runners.calls.filter(args => args[0] === "run");
  assert.equal(runs.length, 2);
  for (const args of runs) {
    for (const flag of ["--read-only", "--network=none", "--user=65534:65534", "--security-opt=no-new-privileges", "--pull=never"]) assert(args.includes(flag));
    const mounts = args.filter((_, i) => args[i - 1] === "--mount");
    assert.equal(mounts[0], `type=volume,src=${readiness.volume},dst=/work,readonly`);
    assert.deepEqual(mounts.filter(m => m.includes("dst=/work/")), manifest.packages.map(({ name }) =>
      `type=bind,src=${path.join(directory, name)},dst=/work/math/lean/.lake/packages/${name}/.lake/build/lib/lean,readonly`));
    assert(mounts.every(m => m.endsWith(",readonly")));
  }
  assert.equal(fs.readFileSync(filename, "utf8"), JSON.stringify(manifest));
});

test("a batteries overlay requires readable AttributeExtra IR and signature before Docker", t => {
  const { directory, filename, manifest } = cacheFixture(t);
  const batteries = {
    name: "batteries", manifest_rev: "d".repeat(40), ...gitIdentity("/work/math/lean/.lake/packages/batteries", "d".repeat(40)),
  };
  manifest.packages.push({ name: batteries.name, head: batteries.head, files: 2, bytes: 14 });
  fs.writeFileSync(filename, JSON.stringify(manifest));
  const lean = path.join(directory, "batteries", "Batteries", "Lean");
  fs.mkdirSync(lean, { recursive: true });
  const files = ["AttributeExtra.ir", "AttributeExtra.ir.sig"].map(file => path.join(lean, file));
  for (const file of files) fs.writeFileSync(file, "fixture");
  const probe = { package_count: 3, dependencies: [...pinned.dependencies, batteries] };
  assert.equal(verify(checker({ probe }), dockerRequest).proof.status, "verified");
  const reject = () => {
    const runners = checker({ probe });
    const receipt = verify(runners, dockerRequest);
    assert.equal(receipt.execution.status, "error");
    assert.equal(receipt.compilation.status, "not-run");
    assert.equal(receipt.proof.status, "unverified");
    assert.match(receipt.execution.error, /MATH_TOOLKIT_LEAN_CACHE_DIR.*Batteries\/Lean/);
    assert(!receipt.execution.error.includes(directory));
    assert.equal(runners.calls.length, 0);
  };
  for (const file of files) {
    fs.unlinkSync(file);
    reject();
    fs.writeFileSync(file, "");
    reject();
    fs.writeFileSync(file, "fixture");
  }
  fs.renameSync(lean, `${lean}-real`);
  fs.symlinkSync(`${lean}-real`, lean, process.platform === "win32" ? "junction" : "dir");
  reject();
});

test("bad cache manifest, counts, directory names or missing files block before Docker", t => {
  const { directory, filename, manifest } = cacheFixture(t);
  const [lib, doc] = manifest.packages;
  const reject = () => {
    const runners = checker();
    const receipt = verify(runners, dockerRequest);
    assert.equal(receipt.execution.status, "error");
    assert.equal(receipt.compilation.status, "not-run");
    assert.match(receipt.execution.error, /MATH_TOOLKIT_LEAN_CACHE_DIR/);
    assert(!receipt.execution.error.includes(path.basename(directory)));
    assert.equal(runners.calls.length, 0);
  };
  for (const bad of ["relative", `${directory},readonly`, `${directory}"`, `${directory}${path.sep}..${path.sep}${path.basename(directory)}`]) {
    process.env.MATH_TOOLKIT_LEAN_CACHE_DIR = bad;
    reject();
  }
  process.env.MATH_TOOLKIT_LEAN_CACHE_DIR = directory;
  for (const change of [
    { schema: "wrong" }, { mathlib_olean_sha256: "A".repeat(64) }, { packages: null }, { packages: [] },
    { packages: [doc] }, { packages: [lib, lib] }, { packages: [lib, { ...lib, name: "Mathlib" }] },
    ...["../other", "a/b", "a\\b", "«doc-gen4»", "doc-gen4,rw", "missing", "", "NUL"].map(name => ({ packages: [lib, { ...doc, name }] })),
    ...[{ files: 0 }, { files: 2.5 }, { files: 10000001 }, { bytes: -1 }, { bytes: "2" }, { bytes: 2 ** 41 }, { head: "z".repeat(40) }]
      .map(change => ({ packages: [{ ...lib, ...change }] })),
  ]) {
    fs.writeFileSync(filename, JSON.stringify({ ...manifest, ...change }));
    reject();
  }
  for (const data of ["{", " ".repeat(65537) + JSON.stringify(manifest)]) {
    fs.writeFileSync(filename, data);
    reject();
  }
  fs.writeFileSync(filename, JSON.stringify(manifest));
  fs.unlinkSync(path.join(directory, "mathlib", "Mathlib.olean"));
  reject();
  fs.unlinkSync(filename);
  reject();
});

test("cache refuses symlinks or junctions in ancestors, roots and package mount sources", t => {
  const { directory } = cacheFixture(t);
  const link = (source, target) => fs.symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
  const alias = path.join(fixture, "alias");
  link(directory, alias);
  const parentAlias = path.join(fixture, "parent-alias");
  link(path.dirname(directory), parentAlias);
  try {
    for (const candidate of [alias, path.join(parentAlias, path.basename(directory)), directory]) {
      if (candidate === directory) {
        fs.rmdirSync(path.join(directory, "doc-gen4"));
        link(path.join(directory, "mathlib"), path.join(directory, "doc-gen4"));
      }
      process.env.MATH_TOOLKIT_LEAN_CACHE_DIR = candidate;
      const runners = checker();
      assert.equal(checkerReadiness(runners).ready, false);
      assert.equal(runners.calls.length, 0);
    }
  } finally {
    fs.unlinkSync(parentAlias);
    fs.unlinkSync(alias);
  }
});

test("cache heads and visible Mathlib hash must match the live dependency probe before source runs", t => {
  cacheFixture(t);
  const other = "d".repeat(40);
  for (const probe of [
    { mathlib_olean_sha256: "f".repeat(64) },
    { dependencies: [mathlib], package_count: 1 },
    { dependencies: [mathlib, { ...docGen, manifest_rev: other, head: other }] },
  ]) {
    const runners = checker({ probe });
    const receipt = verify(runners, dockerRequest);
    assert.equal(receipt.execution.status, "error");
    assert.equal(receipt.compilation.status, "not-run");
    assert.equal(receipt.proof.status, "unverified");
    assert.match(receipt.execution.error, /cache/i);
    assert.equal(runners.steps.at(-1).step, "probe:confirm");
  }
  const detached = JSON.parse(JSON.stringify(checkerReadiness(checker())));
  const runners = checker();
  const receipt = verify({ ...runners, checkerReadiness: () => detached }, dockerRequest);
  assert.equal(receipt.compilation.status, "not-run");
  assert.match(receipt.execution.error, /Missing resolved checker cache mounts/);
  assert.equal(runners.calls.length, 0);
});

test("cache configuration never adds binds to writable Docker routes", t => {
  cacheFixture(t);
  const runners = dockerRunner(() => ok);
  runDocker(["lake", "--version"], 60000, {}, runners);
  const run = runners.calls.find(args => args[0] === "run");
  assert(run.includes("-v") && !run.includes("--mount"));
});

test("readiness rejects missing or malformed hashes and Git identities even without probe blockers", () => {
  const reject = probe => {
    const result = checkerReadiness(checker({ probe }));
    assert.equal(result.ready, false, JSON.stringify(probe));
    assert(result.blockers.length);
  };
  for (const field of ["toolchain_sha256", "manifest_sha256", "mathlib_olean_sha256"]) {
    for (const value of [undefined, "a".repeat(63), "g".repeat(64), ["a".repeat(64)]]) reject({ [field]: value });
  }
  reject({ project: undefined });
  for (const changes of [
    ...["path", "head", "status", "diff_sha256", "untracked"].map(field => ({ [field]: undefined })),
    { path: "/work/math/lean" }, { head: "abc" }, { head: ["a".repeat(40)] }, { status: [] }, { status: "unknown" },
    { diff_sha256: "bad" }, { untracked: null }, { untracked: [] }, { untracked: { "Extra.lean": "bad" } },
    { untracked: { "../Extra.lean": "d".repeat(64) } }, { error: "identity unavailable" },
  ]) {
    reject({ project: { ...pinned.project, ...changes } });
    reject({ dependencies: [mathlib, { ...docGen, ...changes }] });
  }
});

test("incomplete package lists, duplicate names and revision mismatches block source execution", () => {
  for (const probe of [
    { package_count: undefined }, { package_count: "2" }, { package_count: 1 }, { dependencies: undefined },
    { dependencies: {} }, { dependencies: [], package_count: 0 }, { dependencies: [mathlib] },
    { dependencies: [docGen], package_count: 1 }, { dependencies: [mathlib, null] },
    { dependencies: [mathlib, mathlib] }, { dependencies: [mathlib, { ...mathlib, name: "«mathlib»" }] },
    ...[
      { name: undefined }, { name: "" }, { name: "../doc-gen4", path: "/work/math/lean/.lake/packages/../doc-gen4" },
      ...["*", "doc\tgen4"].map(name => ({ name, path: `/work/math/lean/.lake/packages/${name}` })),
      { path: "/work/math/lean/.lake/packages/«doc-gen4»" }, { manifest_rev: undefined }, { manifest_rev: null },
      { manifest_rev: "a".repeat(40) }, { head: "z".repeat(40), manifest_rev: "z".repeat(40) },
    ].map(changes => ({ dependencies: [mathlib, { ...docGen, ...changes }] })),
  ]) {
    const runners = checker({ probe });
    const receipt = verify(runners, dockerRequest);
    assert.equal(receipt.execution.status, "error", JSON.stringify(probe));
    assert.equal(receipt.compilation.status, "not-run");
    assert.equal(receipt.proof.status, "unverified");
    assert.equal(runners.steps.at(-1).step, "probe:confirm");
  }
});

test("client errors, missing or contradictory state and failed cleanup override valid axiom output", () => {
  for (const options of [
    ...[{ ExitCode: 1 }, { Running: true }, { Status: "created" }, { OOMKilled: true }, { Dead: true }, { Error: "start failed" }].map(state => ({ state })),
    ...[{ status: 125 }, { status: 137 }, { signal: "SIGTERM" }, { stderr: "error waiting for container: unexpected EOF" }].map(source => ({ source })),
    ...[
      { "source:inspect": failed("unexpected EOF") }, { "source:inspect": ok }, { "source:inspect": { ...ok, signal: "SIGTERM" } },
      { "source:rm": failed("remove failed") }, { "source:rm": { ...ok, signal: "SIGTERM" } },
      { "source:confirm": failed("No such container: wrong-name") }, { "source:confirm": ok },
    ].map(override => ({ override })),
  ]) {
    const runners = checker(options);
    const receipt = verify(runners, dockerRequest);
    assert.equal(receipt.execution.status, "error", JSON.stringify(options));
    assert.equal(receipt.compilation.status, "not-run");
    assert.equal(receipt.proof.status, "unverified");
    assert.equal(runners.steps.at(-1).step, "source:confirm");
  }
});

test("toolchain startup, cache, and NTFS failures do not classify proof diagnostics", () => {
  for (const error of [badPath, cacheError, "error: toolchain 'leanprover/lean4:v4.34.1' is not installed", "error: failed to execute lean: No such file or directory", "error: .lake/lakefile.olean.lock: Read-only file system"]) {
    const failure = failed(`${error}\nsorryAx`);
    for (const receipt of [verify(host(failure)), verify(checker({ source: failure }), dockerRequest)]) {
      assert.equal(receipt.execution.status, "error");
      assert.equal(receipt.compilation.status, "not-run");
      assert.equal(receipt.proof.status, "unverified");
      assert.equal(receipt.proof.sorryAx, false);
    }
  }
});

test("missing Docker and rejected native batch shim do not execute", () => {
  const receipt = verify({ findExecutable: () => null, spawnSync: () => assert.fail("Must not execute") }, { ...request, docker: true });
  assert.equal(receipt.execution.status, "missing-tool");
  assert.equal(receipt.compilation.status, "not-run");
  assert.match(receipt.execution.error, /Install Docker Desktop/);
  const output = runLake(roots, ["env", "lean"], 60000, 8000, {}, { platform: "win32", findExecutable: () => "lake.cmd", spawnSync: () => assert.fail("Must not execute") });
  assert.match(output, /batch shims cannot run safely/);
  recovery(output);
});
