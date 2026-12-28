import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fence } from "./format.js";
import { findExecutable, safePath, slash } from "./paths.js";

const SETUP = "Install elan/Lean, ensure `lake` is on PATH, then run `lake exe cache get` from `math/lean`.";
const COMPARATOR = "`comparator`, `landrun`, and `lean4export` must be on PATH.";
const WINDOWS_RECOVERY = "Windows Lean environment/setup failure; this is not a proof verdict. The pinned AINTLIB timestamp path is invalid on NTFS. Prefer Docker (Linux containers) and explicitly retry with `docker:true`, or use WSL with the corpus on its Linux filesystem (not /mnt/c). No automatic retry or pin change was made.\nFrom the plugin repo, default-name setup (downloads/cache may take time and disk):\n`docker build -f docker/lean.Dockerfile -t opencode-math-lean .`\n`docker volume create opencode-math-lean`\n`docker run --rm -e SKIP_BUILD=1 -v opencode-math-lean:/work opencode-math-lean verify-lean.sh`\nFor configured image/volume names, see docs/troubleshooting.md.";

// Redact common credential forms before clipping, so clipping cannot expose a
// partial URL credential/token. This is not a sanitizer for arbitrary Lean IO.
function diagnostic(text, limit = 8000) {
  const safe = String(text ?? "")
    .replace(/(https?:\/\/)[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, "$1 [REDACTED]")
    .replace(/(\b(?:[\w-]{0,80}(?:token|password|passwd|secret|api[_-]?key)|authorization)\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&;,]+)/gi, "$1[REDACTED]");
  return safe.length > limit ? "[earlier output truncated]\n" + safe.slice(-limit) : safe;
}

function failedResult(result, guidance = "") {
  if (result.status === 0 && !result.error && !result.signal) return result;
  const error = result.error && Object.assign(new Error(diagnostic(result.error.message, 1000)), result.error);
  if (error) error.message = diagnostic(result.error.message, 1000);
  return { ...result, ...(error ? { error } : {}), stdout: diagnostic(result.stdout, 3000), stderr: [diagnostic(result.stderr, 3000), guidance].filter(Boolean).join("\n") };
}

export function leanSetupFailure(result) {
  if (result.status === 0 && !result.error && !result.signal) return false;
  const output = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join("\n");
  const invalidPath = /(?:error|fatal):[^\n]*(?:invalid path|filename, directory name, or volume label syntax is incorrect)[^\n]*(?:AINTLIB|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/i.test(output);
  const dependencyCache = /(?:error|fatal):[^\n]*(?:object file|no such file|does not exist|cannot find)[^\n]*[.]lake[\\/]packages[\\/][^\n]*[.]olean\b/i.test(output)
    || /(?:error|fatal):[^\n]*[.]lake[\\/]packages[\\/][^\n]*[.]olean[^\n]*(?:does not exist|no such file|cannot find)/i.test(output);
  const missingLean = result.error?.code === "ENOENT"
    || /(?:error|fatal):[^\n]*(?:toolchain[^\n]*(?:not installed|unavailable|not found|does not have)|no default toolchain|no such release)/i.test(output)
    || /(?:error|fatal):[^\n]*(?:could not|failed to|cannot|unable to) (?:execute|start|spawn|run)[^\n]*\b(?:lean|lake)\b/i.test(output)
    || /(?:error|fatal):[^\n]*(?:could not|failed to|cannot|unable to) (?:download|find|load|read)[^\n]*\b(?:toolchain|manifest)\b/i.test(output)
    || /(?:error|fatal):[^\n]*\b(?:lean|lake)(?:\.exe)?\b[^\n]*(?:not found|permission denied|no such file)/i.test(output)
    || /^(?:lean|lake)(?:\.exe)?: (?:error while loading shared libraries|command not found|permission denied)/im.test(output);
  const missingCache = /error:[^\n]*(?:unknown module prefix ['`"]Mathlib['`"]|object file [^\n]*Mathlib\.olean[^\n]*does not exist)/i.test(output)
    || /^\/check\/Check\.lean:1:0: error: Could not find native implementation of external declaration '[^'\r\n]{1,256}' \(symbols '/m.test(output)
    || /(?:read-only file system[^\n]*\.lake\b|\.lake\b[^\n]*read-only file system)/i.test(output)
    || /^error: read-only file system[^\n]*\n\s*file: \/work\/math\/lean\/\.lake\//im.test(output);
  return invalidPath || dependencyCache || missingLean || missingCache;
}

const hostSetup = runners => (runners.platform ?? process.platform) === "win32" ? `${SETUP}\n${WINDOWS_RECOVERY}` : SETUP;

function dockerResult(result, tailSize = 10000) {
  const tail = diagnostic([result.stdout, result.stderr].filter(Boolean).join("\n"), tailSize);
  return `[docker] **${successful(result) && !result.notRun ? "PASS" : "FAIL"}** — exit code: ${result.status ?? "none"}${result.signal ? `; signal: ${result.signal}` : ""}${result.error ? `\nExecution error: ${diagnostic(result.error.message, 1000)}` : ""}\n${fence(tail || "(no output)")}`;
}

function executionFailure(message, missingTool = false, result = {}) {
  const error = Object.assign(new Error(), result.error);
  error.message = [diagnostic(message, 1500), result.error && diagnostic(result.error.message, 1000)].filter(Boolean).join("\n");
  return { ...failedResult(result), status: result.status ?? null, error, missingTool, notRun: true };
}

export function dockerTransportFailure(result) {
  if (result.docker) {
    const { state, containerId, cleanupConfirmed, removal } = result.docker;
    if (!cleanupConfirmed || removal?.exitCode !== 0 || !/^[a-f0-9]{64}$/.test(containerId)
      || state?.Status !== "exited" || state.Running !== false || state.ExitCode !== result.status
      || state.OOMKilled !== false || state.Dead !== false || state.Error !== "") return true;
  }
  // Lean stdout is user-controlled, including strings like "unexpected EOF".
  return result.status == null || result.status >= 125 || Boolean(result.error || result.signal || result.timedOut || result.transportFailure)
    || /^(?:docker:|error response from daemon:|error waiting for container|cannot connect to the docker daemon|error during connect|.*dockerDesktopLinuxEngine|.*open \/\/\.\/pipe\/)/im.test(result.stderr ?? "")
    || (!result.docker?.state && /^unexpected EOF\s*$/im.test(result.stderr ?? ""));
}

const successful = result => result.status === 0 && !result.error && !result.signal && !result.timedOut;
const deadlineError = () => Object.assign(new Error("Checker deadline reached (ETIMEDOUT)."), { code: "ETIMEDOUT" });

function checkerRunner(docker, runners, deadline) {
  const now = runners.now || Date.now;
  return (args, limit = 15000, cleanup = false) => {
    // Inspection/removal/confirmation each get at most 10s even if the work
    // deadline expired. Never reserve that time from the caller's work budget.
    const remaining = cleanup ? limit : Math.min(limit, deadline - now());
    if (remaining <= 0) return { status: null, error: deadlineError(), skipped: true };
    let result;
    try {
      result = (runners.spawnSync || spawnSync)(docker, args,
        { shell: false, encoding: "utf8", timeout: remaining, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    } catch (error) { return { status: null, error }; }
    if (result.timedOut || (!cleanup && now() >= deadline && !result.error)) {
      return { ...result, error: deadlineError() };
    }
    return result;
  };
}

const CHECKER_MEMORY = 4 * 1024 ** 3;
const CHECKER_HEADROOM = 5 * 1024 ** 3;
const CHECKER_DISK = 2 * 1024 ** 3;
const checkerFlags = [
  "--pull=never", "--network=none", "--read-only", "--cpus=2", "--memory=4g",
  "--memory-swap=4g", "--pids-limit=128", "--cap-drop=ALL",
  "--security-opt=no-new-privileges", "--user=65534:65534",
  "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777",
];

// No --rm: inspect this invocation before removing it, then confirm absence.
// A lost Docker client is not evidence that the container has stopped.
function ownedChecker(run, readiness, args, timeout, checkDirectory) {
  const { imageId, volume, cache } = readiness;
  const name = `math-toolkit-check-${randomUUID()}`;
  const mounts = ["--mount", `type=volume,src=${volume},dst=/work,readonly`];
  if (cache) {
    const binds = cacheMounts.get(cache);
    if (!binds) return executionFailure("[docker] Missing resolved checker cache mounts.");
    mounts.push(...binds);
  }
  if (checkDirectory) {
    // Lake invokes Git as the checker UID. Match the probe's exact directory
    // trust, without which Lake can mistake inaccessible remotes for URL changes.
    const deps = readiness.dependencies;
    if (!validGitIdentity(deps?.project, "/work/math") || !validPackages(deps)) {
      return executionFailure("[docker] Missing verified Lake dependency paths.");
    }
    const dirs = [deps.project.path, ...deps.dependencies.map(item => item.path)];
    mounts.push("--mount", `type=bind,src=${checkDirectory},dst=/check,readonly`,
      "--env", "GIT_OPTIONAL_LOCKS=0", "--env", "GIT_TERMINAL_PROMPT=0",
      "--env", "GIT_CONFIG_GLOBAL=/dev/null", "--env", "GIT_CONFIG_NOSYSTEM=1",
      "--env", `GIT_CONFIG_COUNT=${dirs.length}`);
    dirs.forEach((dir, i) => mounts.push("--env", `GIT_CONFIG_KEY_${i}=safe.directory`,
      "--env", `GIT_CONFIG_VALUE_${i}=${dir}`));
  }
  const result = run(["run", "--name", name, ...checkerFlags, ...mounts,
    "-w", "/work/math/lean", "--entrypoint", args[0], imageId, ...args.slice(1)], timeout);
  if (result.skipped) return executionFailure("[docker] No checker work time remaining.", false, result);
  const inspect = () => run(["container", "inspect", "--format", '{"id":{{json .Id}},"state":{{json .State}}}', name], 10000, true);
  const absent = result => result.status === 1 && !result.error && !result.signal
    && new RegExp(`no such (?:container|object): ${name}\\s*$`, "i").test(result.stderr ?? "");
  const observed = inspect();
  let state = null;
  try { if (successful(observed)) state = JSON.parse(observed.stdout); } catch { /* unknown is not clean */ }
  let cleanupConfirmed = absent(observed);
  let removal = null;
  let confirmed = observed;
  if (!cleanupConfirmed) {
    removal = run(["container", "rm", "--force", name], 10000, true);
    confirmed = inspect();
    cleanupConfirmed = absent(confirmed);
  }
  const metadata = {
    containerName: name, containerId: state?.id ?? null, imageId,
    ...(cache && { cacheManifestSha256: cache.manifest_sha256 }),
    state: state?.state ?? null, cleanupConfirmed,
    inspection: { exitCode: observed.status ?? null, diagnostics: diagnostic(observed.stderr, 2000) },
    removal: removal && { exitCode: removal.status ?? null, diagnostics: diagnostic(removal.stderr, 2000) },
    confirmation: { exitCode: confirmed.status ?? null, diagnostics: diagnostic(confirmed.stderr, 2000) },
  };
  const transportFailure = dockerTransportFailure({ ...result, docker: metadata });
  const timedOut = [result, observed, removal, confirmed].find(step => step?.error?.code === "ETIMEDOUT");
  const unreliable = timedOut || transportFailure || !removal || !successful(removal);
  if (unreliable) return executionFailure(
    !cleanupConfirmed ? "[docker] Checker cleanup is unconfirmed; readiness is blocked."
      : "[docker] Checker startup/transport or container-state failure; no reliable Lean compilation outcome.",
    false, { ...result, docker: metadata, transportFailure, error: timedOut?.error ?? result.error ?? observed.error ?? removal?.error ?? confirmed.error });
  return { ...failedResult(result), docker: metadata };
}

// Readiness uses the very same nonroot/read-only constraints as source checks.
// Only probe the installed compiler, never an elan shim, lake or init script.
const CHECKER_PIN = "leanprover/lean4:v4.34.1";
const CHECKER_BIN = "/usr/local/lean/bin";
const CHECKER_PROBE = String.raw`
import hashlib, json, os, pathlib, shutil, subprocess
root = pathlib.Path("/work/math/lean")
def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()
def git(p, *args):
    r = subprocess.run(["git", "-c", "safe.directory="+str(p), "-C", str(p), *args], capture_output=True, timeout=15, env={**os.environ, "GIT_OPTIONAL_LOCKS":"0"})
    if r.returncode: raise RuntimeError("git identity unavailable: "+str(p)+": "+r.stderr.decode(errors="replace")[:500])
    return r.stdout
def identity(p, scope=None):
    suffix = ["--", *scope] if scope else []
    status = git(p, "status", "--porcelain=v1", "--untracked-files=all", *suffix)
    changes = git(p, "diff", "--binary", "HEAD", *suffix)
    untracked = git(p, "ls-files", "--others", "--exclude-standard", "-z", *suffix).split(b"\0")
    return {"path":str(p), "head":git(p, "rev-parse", "HEAD").decode().strip(),
      "status":status.decode(errors="replace"), "diff_sha256":hashlib.sha256(changes).hexdigest(),
      "untracked":{os.fsdecode(n):digest(p/os.fsdecode(n)) for n in untracked if n and (p/os.fsdecode(n)).is_file()}}
def package_directory(name):
    # Lake serializes escaped Lean names with guillemets, not literal directory names.
    value = name[1:-1] if name.startswith("«") and name.endswith("»") else name
    if not value or "/" in value or "\\" in value or "*" in value or not value.isprintable() or value in [".",".."]: raise RuntimeError("invalid dependency name")
    return value
result = {"uid":os.getuid(), "memory_available":None, "disk_free":shutil.disk_usage("/work").free, "blockers":[]}
for line in pathlib.Path("/proc/meminfo").read_text().splitlines():
    if line.startswith("MemAvailable:"): result["memory_available"] = int(line.split()[1])*1024
try:
    if result["uid"] != 65534: raise RuntimeError("checker requires uid 65534")
    result["toolchain"] = (root/"lean-toolchain").read_text().strip()
    if result["toolchain"] != "${CHECKER_PIN}": raise RuntimeError("unexpected Lean toolchain pin")
    # Bypass elan entirely: its proxies can attempt to install a missing pin.
    bindir = pathlib.Path("${CHECKER_BIN}")
    for name in ["lean", "lake"]:
        binary = bindir/name
        if not binary.is_file() or not os.access(binary, os.X_OK): raise RuntimeError("installed pinned executable inaccessible to uid 65534: "+str(binary))
        result[name] = str(binary)
    version = subprocess.run([result["lean"], "--version"], capture_output=True, text=True, timeout=10, check=True)
    result["lean_version"] = version.stdout.strip()
    result["toolchain_sha256"] = digest(root/"lean-toolchain")
    result["manifest_sha256"] = digest(root/"lake-manifest.json")
    manifest = json.loads((root/"lake-manifest.json").read_text())
    result["package_count"] = len(manifest["packages"])
    result["project"] = identity(root.parent, ["lean/lean-toolchain","lean/lake-manifest.json","lean/lakefile.lean","lean/lakefile.toml"])
    result["dependencies"] = []
    for package in manifest["packages"]:
        name = package["name"]
        p = root/".lake/packages"/package_directory(name)
        try:
            item = {"name":name, "manifest_rev":package.get("rev"), **identity(p)}
            if package.get("rev") and item["head"] != package["rev"]: result["blockers"].append("dependency revision mismatch: "+name)
        except subprocess.TimeoutExpired:
            raise
        except Exception as e:
            item = {"name":name, "manifest_rev":package.get("rev"), "error":str(e)}
            result["blockers"].append(str(e))
        result["dependencies"].append(item)
    mathlib = root/".lake/packages/mathlib/.lake/build/lib/lean/Mathlib.olean"
    if not mathlib.is_file() or not os.access(mathlib, os.R_OK): result["blockers"].append("Mathlib.olean missing or unreadable in existing readonly cache")
    else: result["mathlib_olean_sha256"] = digest(mathlib)
except subprocess.TimeoutExpired as e:
    result["timed_out"] = True
    result["blockers"].append(str(e))
except Exception as e:
    result["blockers"].append(str(e))
print(json.dumps(result))
`;

// Check the probe's internal consistency, not provenance against an external baseline.
const sha256 = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

// Keep host paths out of serialized receipts. Only the live binding used by the
// probe can supply mounts to the source container, not a replayed JSON receipt.
const cacheMounts = new WeakMap();

function checkerCache(directory) {
  const windows = process.platform === "win32";
  const root = path.parse(directory).root;
  const parts = directory.slice(root.length).split(windows ? /[\\/]/ : "/").filter(Boolean);
  if (!path.isAbsolute(directory) || !parts.length || directory.length > 512
    || (windows ? !/^[a-z]:[\\/]$/i.test(root) : directory.startsWith("//"))
    || parts.some(part => /[\\,":*?<>|\x00-\x1f]|[. ]$/.test(part))) {
    throw new Error("Expected a simple absolute local cache directory without traversal, quotes or commas.");
  }
  // lstat each component, including ancestors: do not follow links or junctions.
  let base = root;
  for (const part of parts) {
    base = path.join(base, part);
    if (!fs.lstatSync(base).isDirectory()) throw new Error("Cache path must contain only real directories.");
  }
  const filename = path.join(base, "manifest.json");
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || !stat.size || stat.size > 65536) throw new Error("Invalid cache manifest file or size.");
  const data = fs.readFileSync(filename);
  if (data.length !== stat.size) throw new Error("Cache manifest changed during read.");
  const manifest = JSON.parse(data.toString("utf8"));
  if (manifest?.schema !== "math-checker-cache/v1" || !sha256(manifest.mathlib_olean_sha256)
    || !Array.isArray(manifest.packages) || !manifest.packages.length || manifest.packages.length > 32) {
    throw new Error("Invalid cache manifest schema, Mathlib hash or package count.");
  }
  const names = new Set();
  const mounts = [];
  const packages = manifest.packages.map(({ name, head, files, bytes }) => {
    if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)
      || /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(name) || names.has(name.toLowerCase())
      || typeof head !== "string" || !/^[a-f0-9]{40}$/.test(head)
      || !Number.isSafeInteger(files) || files < 1 || files > 10000000
      || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 2 ** 40) {
      throw new Error("Invalid or duplicate cache package, revision or counts.");
    }
    names.add(name.toLowerCase());
    const source = path.join(base, name);
    if (!fs.lstatSync(source).isDirectory()) throw new Error("Cache package must be a real directory.");
    if (name === "batteries") {
      // Lean 4.34.1 skips IR without its signature. Check one sentinel, not the whole tree.
      const batteries = path.join(source, "Batteries");
      const lean = path.join(batteries, "Lean");
      if (!fs.lstatSync(batteries).isDirectory() || !fs.lstatSync(lean).isDirectory()) {
        throw new Error("Batteries/Lean must contain only real directory components.");
      }
      for (const file of ["AttributeExtra.ir", "AttributeExtra.ir.sig"]) {
        const target = path.join(lean, file);
        try {
          const info = fs.lstatSync(target);
          if (!info.isFile() || !info.size) throw new Error();
          fs.closeSync(fs.openSync(target, "r"));
        } catch {
          throw new Error(`Cache requires a readable, nonempty regular batteries/Batteries/Lean/${file}.`);
        }
      }
    }
    mounts.push("--mount", `type=bind,src=${source},dst=/work/math/lean/.lake/packages/${name}/.lake/build/lib/lean,readonly`);
    return { name, head, files, bytes };
  });
  if (!packages.some(item => item.name === "mathlib") || !fs.lstatSync(path.join(base, "mathlib", "Mathlib.olean")).isFile()) {
    throw new Error("Cache must include mathlib with a regular Mathlib.olean.");
  }
  const cache = { schema: manifest.schema, manifest_sha256: createHash("sha256").update(data).digest("hex"),
    packages, mathlib_olean_sha256: manifest.mathlib_olean_sha256 };
  cacheMounts.set(cache, mounts);
  return cache;
}

function validGitIdentity(item, expectedPath) {
  if (item?.path !== expectedPath || Object.hasOwn(item, "error")
    || typeof item.head !== "string" || !/^[a-f0-9]{40}$/.test(item.head)
    || !sha256(item.diff_sha256) || typeof item.status !== "string") return false;
  // Porcelain v1 may contain both tracked patches and untracked files.
  if (item.status && !item.status.replace(/\n$/, "").split("\n").every(line =>
    /^(?:\?\?|[ MADRCUT][ MADRCUT]) [^\0\r\n]+$/.test(line) && !line.startsWith("  "))) return false;
  const files = item.untracked;
  return files !== null && typeof files === "object" && !Array.isArray(files)
    && Object.entries(files).every(([name, hash]) => sha256(hash) && !name.includes("\0")
      && name.split("/").every(part => part && part !== "." && part !== ".."));
}

function validPackages({ package_count, dependencies }) {
  if (!Array.isArray(dependencies) || !dependencies.length || dependencies.length !== package_count) return false;
  const directories = new Set();
  for (const item of dependencies) {
    const name = item?.name;
    if (typeof name !== "string") return false;
    const directory = name.startsWith("«") && name.endsWith("»") ? name.slice(1, -1) : name;
    if (!directory.trim() || directory === "." || directory === ".." || /[«»/\\*\x00-\x1f\x7f]/.test(directory)
      || directories.has(directory) || !validGitIdentity(item, `/work/math/lean/.lake/packages/${directory}`)
      || item.manifest_rev !== item.head) return false;
    directories.add(directory);
  }
  return dependencies.some(item => item.name === "mathlib");
}

export function checkerReadiness(runners = {}) {
  const metadata = { ready: false, blockers: [], imageId: null };
  const docker = (runners.findExecutable || findExecutable)("docker");
  if (!docker || /\.(cmd|bat)$/i.test(docker)) {
    return { ...metadata, blockers: ["Native docker executable unavailable. Install Docker Desktop (Linux containers) or Docker Engine."], missingTool: true };
  }
  const now = runners.now || Date.now;
  const deadline = runners.deadline ?? now() + 120000;
  const run = checkerRunner(docker, runners, deadline);
  const image = process.env.MATH_TOOLKIT_LEAN_IMAGE || "opencode-math-lean";
  const volume = process.env.MATH_TOOLKIT_LEAN_VOLUME || "opencode-math-lean";
  metadata.volume = volume;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(volume)) return { ...metadata, blockers: ["Invalid named dependency volume."] };
  const cacheDir = process.env.MATH_TOOLKIT_LEAN_CACHE_DIR;
  if (cacheDir !== undefined) {
    try { metadata.cache = checkerCache(cacheDir); }
    catch (error) {
      // Filesystem and parser errors can contain host paths or manifest text.
      const reason = error.constructor === Error && !error.code ? error.message : "Unreadable or malformed cache layout/manifest.";
      return { ...metadata, blockers: [`MATH_TOOLKIT_LEAN_CACHE_DIR: ${reason}`] };
    }
  }
  const query = (args, label) => {
    const result = run(args);
    if (!successful(result)) {
      metadata.blockers.push(`${label}: ${diagnostic([result.stderr, result.error?.message].filter(Boolean).join("\n"), 2000) || "unavailable"}`);
      metadata.failure = { ...failedResult(result), notRun: true };
      return null;
    }
    try { return JSON.parse(result.stdout); } catch { metadata.blockers.push(`${label}: malformed metadata`); return null; }
  };
  metadata.server = query(["info", "--format", '{"os":{{json .OSType}},"cpus":{{json .NCPU}},"memory":{{json .MemTotal}},"version":{{json .ServerVersion}}}'], "Docker server");
  if (!metadata.server) {
    metadata.blockers.push("Start Docker Desktop (Linux containers) or Docker Engine and check docker info.");
    return metadata;
  }
  if (metadata.server.os !== "linux" || !Number.isInteger(metadata.server.cpus) || metadata.server.cpus < 2
    || !Number.isFinite(metadata.server.memory) || metadata.server.memory < CHECKER_HEADROOM) {
    return { ...metadata, blockers: ["Linux Docker server with >=2 CPUs and >=5 GiB memory is required."] };
  }
  const stats = run(["stats", "--no-stream", "--format", "{{json .CPUPerc}}"]);
  try {
    if (!successful(stats)) {
      metadata.failure = { ...failedResult(stats), notRun: true };
      throw new Error("Docker CPU utilization unavailable");
    }
    metadata.cpuPercent = String(stats.stdout).trim().split(/\r?\n/).filter(Boolean).map(line => {
      const value = JSON.parse(line);
      if (!/^\d+(?:\.\d+)?%$/.test(value)) throw new Error("Malformed Docker CPU utilization");
      return Number(value.slice(0, -1));
    }).reduce((sum, value) => sum + value, 0);
    if (metadata.cpuPercent > (metadata.server.cpus - 2) * 100) metadata.blockers.push("Measured Docker CPU headroom is below 2 CPUs.");
  } catch (error) { metadata.blockers.push(error.message); }
  if (metadata.blockers.length) return metadata;
  metadata.host = (runners.hostResources || (() => ({
    freeMemory: os.freemem(), diskFree: (() => { const stat = fs.statfsSync(os.tmpdir()); return stat.bavail * stat.bsize; })(),
  })))();
  if (metadata.host.freeMemory < CHECKER_HEADROOM || metadata.host.diskFree < CHECKER_DISK
    || !Number.isFinite(metadata.host.freeMemory) || !Number.isFinite(metadata.host.diskFree)) {
    return { ...metadata, blockers: ["Insufficient measured host headroom: require 5 GiB free memory and 2 GiB free staging disk."] };
  }
  const inspected = query(["image", "inspect", "--format", '{"id":{{json .Id}},"os":{{json .Os}}}', image], "Existing image");
  if (!inspected || !/^sha256:[a-f0-9]{64}$/.test(inspected.id) || inspected.os !== "linux") {
    metadata.blockers.push(`A full local Linux image ID could not be pinned; no pull/build attempted. Check docker build -f docker/lean.Dockerfile -t ${image} .`);
    return metadata;
  }
  metadata.imageId = inspected.id;
  if (query(["volume", "inspect", "--format", '{"name":{{json .Name}}}', volume], "Existing dependency volume")?.name !== volume) {
    metadata.blockers.push("Existing dependency volume not confirmed; no creation attempted.");
    return metadata;
  }
  const probe = ownedChecker(run, metadata, ["/usr/bin/python3", "-B", "-c", CHECKER_PROBE], 60000);
  metadata.probe = probe.docker;
  if (probe.notRun || probe.status !== 0) {
    metadata.failure = probe;
    metadata.blockers.push(probe.error?.message || diagnostic(probe.stderr) || "Read-only nonroot readiness probe failed.");
    return metadata;
  }
  try { metadata.dependencies = JSON.parse(probe.stdout); } catch { metadata.blockers.push("Malformed readiness probe output."); }
  if (metadata.dependencies && Array.isArray(metadata.dependencies.blockers)) {
    metadata.blockers.push(...metadata.dependencies.blockers);
    const { uid, lean, lake, toolchain, lean_version, memory_available, disk_free } = metadata.dependencies;
    if (uid !== 65534) metadata.blockers.push("Probe must run as uid 65534.");
    if (toolchain !== CHECKER_PIN || lean !== `${CHECKER_BIN}/lean` || lake !== `${CHECKER_BIN}/lake`
      || typeof lean_version !== "string" || !/^Lean \(version 4\.34\.1[,)]/.test(lean_version)) {
      metadata.blockers.push(`Operational pinned Lean/lake executables and Lean version ${CHECKER_PIN} not confirmed.`);
    }
    for (const field of ["toolchain_sha256", "manifest_sha256", "mathlib_olean_sha256"]) {
      if (!sha256(metadata.dependencies[field])) metadata.blockers.push(`Missing or invalid readiness ${field}.`);
    }
    if (!validGitIdentity(metadata.dependencies.project, "/work/math")) metadata.blockers.push("Missing or invalid project Git identity.");
    if (!validPackages(metadata.dependencies)) metadata.blockers.push("Incomplete or inconsistent manifest dependency identities or revisions.");
    else if (metadata.cache) {
      // validPackages checked exact paths, including Lake's unescaped directory names.
      const heads = new Map(metadata.dependencies.dependencies.map(item => [path.posix.basename(item.path), item.head]));
      for (const { name, head } of metadata.cache.packages) {
        if (heads.get(name) !== head) metadata.blockers.push(`Cache package missing or revision mismatch: ${name}`);
      }
      if (metadata.dependencies.mathlib_olean_sha256 !== metadata.cache.mathlib_olean_sha256) {
        metadata.blockers.push("Visible Mathlib.olean hash does not match the cache manifest.");
      }
    }
    if (!Number.isFinite(memory_available) || memory_available < CHECKER_HEADROOM) metadata.blockers.push("Docker VM MemAvailable is below 5 GiB or unmeasured.");
    if (!Number.isFinite(disk_free) || disk_free < CHECKER_DISK) metadata.blockers.push("Dependency filesystem free space is below 2 GiB or unmeasured.");
  } else metadata.blockers.push("Readiness probe omitted required dependency metadata.");
  if (metadata.dependencies?.timed_out || now() >= deadline) {
    metadata.failure = { error: deadlineError(), notRun: true };
    metadata.blockers.push(metadata.failure.error.message);
  }
  metadata.ready = metadata.blockers.length === 0;
  metadata.limits = { cpus: 2, memory: CHECKER_MEMORY, memorySwap: CHECKER_MEMORY, pids: 128 };
  return metadata;
}

function runCheckerDocker(args, timeout, checkDirectory, runners) {
  const deadline = (runners.now || Date.now)() + timeout;
  const readiness = (runners.checkerReadiness || checkerReadiness)({ ...runners, deadline });
  if (!readiness.ready) return executionFailure(
    `[docker] Checker readiness blocked: ${readiness.blockers.join("; ")}`, readiness.missingTool,
    { ...readiness.failure, readiness, docker: readiness.probe ?? null });
  const docker = (runners.findExecutable || findExecutable)("docker");
  const run = checkerRunner(docker, runners, deadline);
  const result = ownedChecker(run, readiness, args, timeout, checkDirectory);
  if (!result.notRun && leanSetupFailure(result)) return executionFailure("[docker] Lean toolchain or dependency cache unavailable.", false, { ...result, readiness });
  return { ...result, readiness };
}

export function runDocker(args, timeout, { comparatorImage = false, checkDirectory, challenge, raw = false } = {}, runners = {}) {
  if ((checkDirectory || raw) && !comparatorImage) {
    const result = runCheckerDocker(args, timeout, checkDirectory, runners);
    return raw ? result : dockerResult(result, 8000);
  }
  const fail = (message, missingTool = false, result) => raw ? executionFailure(message, missingTool, result) : diagnostic(message, 2000) + (result ? `\n${dockerResult(result, 3000)}` : "");
  const docker = (runners.findExecutable || findExecutable)("docker");
  if (!docker) return fail("[docker] Cannot run Lean: docker was not found on PATH. Install Docker Desktop (Linux containers) or Docker Engine and start it.", true);
  if (/\.(cmd|bat)$/i.test(docker)) return fail(`[docker] Found ${docker}, but batch shims cannot run safely with shell:false. Put the native Docker executable on PATH.`, true);
  const image = comparatorImage ? (process.env.MATH_TOOLKIT_COMPARATOR_IMAGE || "opencode-math-comparator") : (process.env.MATH_TOOLKIT_LEAN_IMAGE || "opencode-math-lean");
  const volume = process.env.MATH_TOOLKIT_LEAN_VOLUME || "opencode-math-lean";
  const toolsVolume = process.env.MATH_TOOLKIT_COMPARATOR_VOLUME || "opencode-comparator-tools";
  if (![volume, ...(comparatorImage ? [toolsVolume] : [])].every(name => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name))) return fail("[docker] Invalid Docker volume name. Configure MATH_TOOLKIT_LEAN_VOLUME / MATH_TOOLKIT_COMPARATOR_VOLUME with named volumes, not paths.");
  const run = (command, limit = 30000) => (runners.spawnSync || spawnSync)(docker, command, { shell: false, encoding: "utf8", timeout: limit, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const available = successful;
  const imageCheck = run(["image", "inspect", "--", image]);
  if (!available(imageCheck)) {
    const daemon = run(["info", "--format", "{{.ServerVersion}}"]);
    if (!available(daemon)) return fail("[docker] Docker is unavailable. Start Docker Desktop (Linux containers) or Docker Engine and check docker info. Explicitly retry with docker:true when ready.", false, daemon);
    return fail(`[docker] Docker image ${image} is not available. Build it with docker build -f docker/${comparatorImage ? "comparator" : "lean"}.Dockerfile -t ${image} .`, false, imageCheck);
  }
  const volumeCheck = run(["volume", "inspect", "--", volume]);
  if (!available(volumeCheck)) {
    const leanImage = process.env.MATH_TOOLKIT_LEAN_IMAGE || "opencode-math-lean";
    return fail(`[docker] Docker volume ${volume} is not available. Create and initialize it with docker volume create ${volume}, then docker run --rm -e SKIP_BUILD=1 -v ${volume}:/work ${leanImage} verify-lean.sh (downloads/cache require time and disk).`, false, volumeCheck);
  }
  const mounts = ["-v", `${volume}:/work`];
  if (comparatorImage) {
    const created = run(["volume", "create", "--", toolsVolume]);
    if (!available(created)) return fail(`[docker] Could not create/use Comparator tools volume ${toolsVolume}.`, false, created);
    mounts.push("-v", `${toolsVolume}:/opt`);
  }
  // Pass the native absolute Windows path as one argv element; Docker Desktop
  // accepts the drive colon in -v without MSYS conversion or shell quoting.
  if (checkDirectory) mounts.push("-v", `${checkDirectory}:/check:ro`);
  const environment = challenge === undefined ? [] : ["-e", `CHALLENGE=${challenge}`];
  const container = `math-toolkit-${randomUUID()}`;
  const result = run(["run", "--rm", "--name", container, ...mounts, "-w", "/work/math/lean", ...environment, image, ...args], timeout);
  // Killing the Docker client on timeout does not necessarily stop its container.
  // Only remove this invocation's uniquely named container, never other runs.
  if (result.error || result.signal || result.timedOut) run(["rm", "--force", container]);
  return raw ? failedResult(result) : dockerResult(result, checkDirectory ? 8000 : 10000);
}

function dockerCheck(source, timeout, raw = false, runners = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "math-toolkit-check-"));
  try {
    fs.chmodSync(directory, 0o755);
    fs.writeFileSync(path.join(directory, "Check.lean"), source, { flag: "wx", mode: 0o644 });
    return runDocker([`${CHECKER_BIN}/lake`, "env", `${CHECKER_BIN}/lean`, "/check/Check.lean"], timeout, { checkDirectory: directory, raw }, runners);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

export function runLake(roots, args, timeout, tailSize, { raw = false } = {}, runners = {}) {
  const fail = (message, missingTool = false) => raw ? executionFailure(message, missingTool) : message;
  const lake = (runners.findExecutable || findExecutable)("lake");
  if (!lake) return fail(`Cannot run Lean: lake was not found on PATH. ${hostSetup(runners)}`, true);
  // Node cannot execute Windows batch files with shell:false. Do not route
  // user-controlled arguments through cmd.exe; require the native elan shim.
  if (/\.(cmd|bat)$/i.test(lake)) return fail(`Found ${diagnostic(lake, 300)}, but batch shims cannot run safely with shell:false. Put elan's native lake.exe on PATH. ${hostSetup(runners)}`, true);
  const cwd = safePath(roots.math, "lean");
  if (!fs.existsSync(cwd)) return fail(`Lean directory does not exist: ${cwd}. ${SETUP}`);
  const executed = (runners.spawnSync || spawnSync)(lake, args, { cwd, shell: false, encoding: "utf8", timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const setupFailed = leanSetupFailure(executed);
  const result = failedResult(executed, setupFailed && (runners.platform ?? process.platform) === "win32" ? WINDOWS_RECOVERY : "");
  if (setupFailed) result.notRun = true;
  if (raw) return result;
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
  const tail = output.length > tailSize ? "[earlier output truncated]\n" + output.slice(-tailSize) : output;
  return `**${successful(result) ? "PASS" : "FAIL"}** — exit code: ${result.status ?? "none"}${result.signal ? `; signal: ${result.signal}` : ""}${result.error ? `\nExecution error: ${result.error.message}` : ""}\n${fence(tail || "(no output)")}`;
}

export function leanRequestError(args, longRunning = false) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "Usage error: request must be an object, not null or an array.";
  const { docker = false, timeoutMs = 60000 } = args;
  const [min, max] = longRunning ? [10000, 1800000] : [1000, 120000];
  if (typeof docker !== "boolean" || !Number.isInteger(timeoutMs) || timeoutMs < min || timeoutMs > max) {
    return `Usage error: docker must be boolean; timeoutMs must be an integer from ${min} to ${max}.`;
  }
  if (longRunning) return;
  const { code, file, imports = [] } = args;
  if ((code !== undefined) === (file !== undefined)) return "Usage error: provide exactly one of `code` or `file`.";
  if (code !== undefined && typeof code !== "string") return "Usage error: code must be Lean source text.";
  if (file !== undefined && (typeof file !== "string" || !file.trim())) return "Usage error: file must be a .lean path under math/lean.";
  if (file !== undefined && path.extname(slash(file)).toLowerCase() !== ".lean") return "Usage error: file must have a .lean extension.";
  if (!Array.isArray(imports) || Array.from(imports).some(name => typeof name !== "string" || !/^[\p{L}_][\p{L}\p{N}_']*(?:\.[\p{L}_][\p{L}\p{N}_']*)*$/u.test(name))) {
    return "Usage error: imports must be Lean module names, not source code or paths.";
  }
}

export function runLeanSource(roots, source, { docker = false, timeoutMs = 60000 } = {}, runners = {}) {
  const error = leanRequestError({ code: source, docker, timeoutMs });
  if (error) return executionFailure(error);
  if (docker) return dockerCheck(source, timeoutMs, true, runners);
  if (!(runners.findExecutable || findExecutable)("lake")) return executionFailure(`Cannot run Lean: lake was not found on PATH. ${hostSetup(runners)}`, true);
  const leanRoot = safePath(roots.math, "lean");
  if (!fs.existsSync(leanRoot)) return executionFailure(`Lean directory does not exist. ${SETUP}`);
  const directory = safePath(leanRoot, path.join(".lake", "math-toolkit"));
  const filename = path.join(directory, `${randomUUID()}.lean`);
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(filename, source, { flag: "wx" });
    return runLake(roots, ["env", "lean", path.relative(leanRoot, filename)], timeoutMs, 8000, { raw: true }, runners);
  } finally {
    fs.rmSync(filename, { force: true });
  }
}

export function leanCheck(roots, args = {}, runners = {}) {
  const error = leanRequestError(args);
  if (error) return error;
  const { code, file, imports, timeoutMs = 60000, docker = false } = args;
  const leanRoot = safePath(roots.math, "lean");
  if (file !== undefined) {
    const normalized = slash(file).replace(/^(?:math\/)?lean\//i, "");
    const filename = safePath(leanRoot, normalized);
    if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) return "Lean file does not exist.";
    if (docker) return dockerCheck(fs.readFileSync(filename, "utf8"), timeoutMs, false, runners);
    return runLake(roots, ["env", "lean", path.relative(leanRoot, filename)], timeoutMs, 8000, {}, runners);
  }
  const modules = imports?.length ? imports : ["Mathlib"];
  if (docker) return dockerCheck(modules.map(name => `import ${name}`).join("\n") + "\n\n" + code, timeoutMs, false, runners);
  if (!(runners.findExecutable || findExecutable)("lake")) return `Cannot run Lean: lake was not found on PATH. ${hostSetup(runners)}`;
  if (!fs.existsSync(leanRoot)) return `Lean directory does not exist. ${SETUP}`;
  const directory = safePath(leanRoot, path.join(".lake", "math-toolkit"));
  const filename = safePath(leanRoot, path.join(directory, `${randomUUID()}.lean`));
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(filename, modules.map(name => `import ${name}`).join("\n") + "\n\n" + code, { flag: "wx" });
    return runLake(roots, ["env", "lean", path.relative(leanRoot, filename)], timeoutMs, 8000, {}, runners);
  } finally {
    fs.rmSync(filename, { force: true });
  }
}

export function leanBuild(index, roots, args = {}, runners = {}) {
  const error = leanRequestError(args, true);
  if (error) return error;
  const { target = "OAI.Analysis", timeoutMs = 600000, docker = false } = args;
  if (typeof target !== "string") return "Usage error: target must be a Lean library/module name.";
  const validName = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(target);
  if (!validName || !(index.lean.libraries.includes(target) || /^(?:OAI\.|HodgeConjecture(?:\.|$)|ComparatorChallenges(?:\.|$))/.test(target))) {
    return `Invalid build target. Available targets:\n${index.lean.libraries.map(name => `- ${name}`).join("\n")}`;
  }
  const result = docker ? runDocker(["bash", "-lc", `lake build ${target}`], timeoutMs, {}, runners) : runLake(roots, ["build", target], timeoutMs, 10000, {}, runners);
  return `Whole-library builds are expensive; prefer a focused library/module target.\n\n${result}`;
}

export function comparator(roots, args = {}, runners = {}) {
  const error = leanRequestError(args, true);
  if (error) return error;
  const { challenge, timeoutMs, docker = false } = args;
  if (typeof challenge !== "string" || !challenge.trim()) return "Usage error: challenge must be a nonempty challenge path.";
  // The first Docker run builds the challenge dependency closure and can take
  // far longer than a host run; later runs reuse the persistent volume.
  const limit = timeoutMs ?? (docker ? 1800000 : 600000);
  const leanRoot = safePath(roots.math, "lean");
  const challengeRoot = safePath(leanRoot, "ComparatorChallenges");
  let normalized = slash(challenge).replace(/^(?:(?:math\/)?lean\/)?ComparatorChallenges\//i, "");
  if (!normalized.toLowerCase().endsWith(".json")) normalized += ".json";
  const filename = safePath(challengeRoot, normalized);
  if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) return `Challenge file does not exist. ${COMPARATOR}`;
  if (docker) {
    const result = (runners.runDocker || runDocker)(["verify-comparator.sh"], limit, { comparatorImage: true, challenge: slash(path.relative(leanRoot, filename)) }, runners);
    return `${result}\n\nComparator v4.34.0 is rebuilt with the corpus Lean 4.34.1 toolchain and the checked-in rellich-kondrachov compatibility patch. A failed export or kernel check is not a verification pass.`;
  }
  return `${COMPARATOR}\n\n${(runners.runLake || runLake)(roots, ["env", "comparator", path.relative(leanRoot, filename)], limit, 10000, {}, runners)}`;
}
