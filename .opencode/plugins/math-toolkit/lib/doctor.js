import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findExecutable, REBUILD, slash } from "./paths.js";
import { sympyVersion } from "./compute.js";
import { pdfCacheDirectory } from "./pdf.js";
import { getPdfIndex, PDF_INDEX_FILE, PDF_INDEX_BUILD } from "./pdf-index.js";
import { clip } from "./format.js";

const data = fileURLToPath(new URL("../data/", import.meta.url));
const leanRebuild = "Rebuild with `node .opencode/plugins/math-toolkit/scripts/build-lean-index.mjs` from the workspace root, then reload the plugin.";
const pdfRebuild = `Run \`${PDF_INDEX_BUILD}\` from the workspace root, then reload the plugin.`;

function fileStat(filename) {
  try { const stat = fs.statSync(filename); return stat.isFile() ? stat : null; }
  catch { return null; }
}

function fileInfo(stat) {
  return stat ? `${stat.size} bytes; modified ${stat.mtime.toISOString()}` : "missing or inaccessible";
}

function pdfCoverage(manuscripts, documents) {
  if (!Array.isArray(manuscripts) || !Array.isArray(documents)) return null;
  // Never infer missing paths from a truncated document set.
  if (manuscripts.length > 10000 || documents.length > 10000) return { skipped: true };
  const paths = (rows, key) => new Set(rows.flatMap(row => {
    const value = row?.[key];
    return typeof value === "string" && value.trim() ? [slash(value).replace(/^\.\//, "")] : [];
  }));
  const expected = paths(manuscripts, "pdf");
  if (!expected.size) return null;
  const indexed = paths(documents, "path");
  let missing = 0;
  for (const pdf of expected) if (!indexed.has(pdf)) missing++;
  return { missing, total: expected.size };
}

export function indexDiagnostics(mathRoot, loaded, pdf, directory = data) {
  const manuscript = fileStat(path.join(directory, "math-index.json"));
  const lean = fileStat(path.join(directory, "lean-index.json.gz"));
  const excerpts = fileStat(path.join(directory, path.basename(PDF_INDEX_FILE)));
  const lines = [
    `- Manuscript index: ${fileInfo(manuscript)}`,
    loaded?.index ? `- Manuscript counts: ${JSON.stringify(loaded.index.counts)}` : `- ${loaded?.error || REBUILD}`,
    `- Lean declaration index: ${fileInfo(lean)} (not decompressed)`,
    `- PDF excerpt index: ${fileInfo(excerpts)}`,
  ];
  if (pdf) {
    const age = Date.now() - Date.parse(pdf.generatedAt);
    lines.push(`- PDF excerpts: version ${pdf.version}; ${JSON.stringify(pdf.counts)}; generated ${pdf.generatedAt}; age ${Number.isFinite(age) ? Math.max(0, Math.floor(age / 86400000)) + " days" : "unknown"}`);
  } else lines.push(`- PDF excerpts unavailable; ${pdfRebuild}`);

  const contents = "CONTENTS.md", formalization = "lean/formalization.yaml";
  const landmarks = [contents, formalization].map(name => ({ name, stat: fileStat(path.join(mathRoot, name)) }));
  lines.push("- Index freshness: timestamps and PDF path coverage are heuristics, not proof of freshness.");
  const absent = landmarks.filter(item => !item.stat).map(item => item.name);
  if (absent.length) lines.push(`- Timestamp checks skipped for missing or inaccessible landmarks: ${absent.join(", ")}.`);
  function check(label, stat, generatedAt, sources, rebuild, reason) {
    if (!stat?.size) {
      lines.push(`- ${label} missing, empty or inaccessible. ${rebuild}`);
      return;
    }
    const generated = Date.parse(generatedAt);
    const timestamp = Number.isFinite(generated) ? generated : stat.mtimeMs;
    const newer = sources.filter(item => item.stat?.mtimeMs > timestamp).map(item => item.name);
    const reasons = newer.length ? [`older than ${newer.join(", ")}`] : [];
    if (reason) reasons.push(reason);
    if (reasons.length) lines.push(`- Warning: ${label} potentially stale: ${reasons.join("; ")}. ${rebuild}`);
  }
  if (loaded?.index) check("Manuscript index", manuscript, loaded.index.generatedAt, landmarks, REBUILD);
  check("Lean declaration index", lean, undefined, landmarks, leanRebuild);
  if (pdf) {
    const coverage = pdfCoverage(loaded?.index?.manuscripts, pdf.documents);
    if (coverage?.skipped) lines.push("- PDF path coverage skipped: more than 10000 entries.");
    else if (coverage) lines.push(`- PDF path coverage: ${coverage.total - coverage.missing}/${coverage.total} unique manuscript PDFs.`);
    const gap = coverage?.missing ? `missing ${coverage.missing} manuscript PDF path(s) from the loaded excerpts (extraction may have skipped files)` : null;
    check("PDF excerpt index", excerpts, pdf.generatedAt, [landmarks[0]], pdfRebuild, gap);
  }
  return lines;
}

function cacheInfo() {
  const directory = pdfCacheDirectory();
  let count = 0, bytes = 0, inspected = 0;
  try {
    const handle = fs.opendirSync(directory);
    try {
      let entry;
      while ((entry = handle.readSync()) && inspected++ < 10000) {
        if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
        try { bytes += fs.statSync(path.join(directory, entry.name)).size; count++; } catch { /* Concurrent pruning. */ }
      }
    } finally { handle.closeSync(); }
    return `${directory}: ${count} entries, ${bytes} bytes${inspected > 10000 ? " (scan capped at 10000 directory entries)" : ""}`;
  } catch { return `${directory}: absent or inaccessible (created on first complete extraction)`; }
}

function diskFree(directory) {
  try {
    const stat = fs.statfsSync(directory, { bigint: true });
    return `${stat.bavail * stat.bsize} bytes available`;
  } catch { /* Windows Node versions may not implement statfs. */ }
  if (process.platform === "win32") {
    const powershell = findExecutable("powershell");
    if (powershell) {
      const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", "(Get-Item -LiteralPath $env:MATH_DOCTOR_DISK_PATH -ErrorAction Stop).PSDrive.Free"], {
        env: { ...process.env, MATH_DOCTOR_DISK_PATH: directory }, shell: false, encoding: "utf8", timeout: 2000, maxBuffer: 4096, windowsHide: true,
      });
      if (result.status === 0 && /^\d+$/.test(result.stdout.trim())) return `${result.stdout.trim()} bytes available`;
    }
  }
  return "unavailable (path missing or filesystem probe unsupported)";
}

export function doctor(roots, getIndex) {
  const directoryExists = filename => { try { return fs.statSync(filename).isDirectory(); } catch { return false; } };
  const lines = ["# Math toolkit doctor", "", "## Corpus and indexes",
    `- Corpus clone path: ${roots.math}`,
    `- Math root: ${directoryExists(roots.math) ? "present" : "missing; clone openai/math into math/"}`,
    `- lean/: ${directoryExists(path.join(roots.math, "lean")) ? "present" : "missing; restore the corpus lean/ directory"}`,
  ];
  const loaded = getIndex();
  let pdf;
  try { pdf = getPdfIndex(); } catch { /* Report the unavailable index below. */ }
  lines.push(...indexDiagnostics(roots.math, loaded, pdf),
    `- PDF cache: ${cacheInfo()}${process.env.MATH_TOOLKIT_DISABLE_PDF_CACHE === "1" ? "; disabled" : ""}`);
  lines.push("", "## Host tools");
  for (const name of ["lake", "lean", "comparator", "landrun", "lean4export", "python", "rg"]) {
    const executable = findExecutable(name) || (name === "python" ? findExecutable("python3") : null);
    lines.push(`- ${name}: ${executable || "not found; install and add to PATH"}`);
  }
  lines.push(`- sympy: ${sympyVersion() || "unavailable; install with python -m pip install sympy"}`, "", "## Docker (inspection only)");
  const docker = findExecutable("docker");
  const usable = docker && !/\.(cmd|bat)$/i.test(docker);
  lines.push(`- Docker executable: ${docker || "missing; install/start Docker Desktop (Linux containers) or Docker Engine"}`);
  const resources = [
    ["image", "Lean image", process.env.MATH_TOOLKIT_LEAN_IMAGE || "opencode-math-lean", "build using docker/lean.Dockerfile; see docker/README.md"],
    ["image", "Comparator image", process.env.MATH_TOOLKIT_COMPARATOR_IMAGE || "opencode-math-comparator", "build using docker/comparator.Dockerfile; see docker/README.md"],
    ["volume", "Lean volume", process.env.MATH_TOOLKIT_LEAN_VOLUME || "opencode-math-lean", "initialize with verify-lean.sh as documented in docker/README.md"],
    ["volume", "Comparator tools volume", process.env.MATH_TOOLKIT_COMPARATOR_VOLUME || "opencode-comparator-tools", "created by the first Docker Comparator run; see docker/README.md"],
  ];
  for (const [kind, label, name, action] of resources) {
    const result = usable ? spawnSync(docker, [kind, "inspect", "--format", kind === "image" ? "{{.Id}}" : "{{.Name}}", "--", name], { shell: false, encoding: "utf8", timeout: 2000, maxBuffer: 16384, windowsHide: true }) : null;
    lines.push(`- ${label} (${name}): ${result?.status === 0 ? "present" : `missing or inspection unavailable; start Docker, then ${action}`}`);
  }
  lines.push("", "## Disk space", `- Repo (${roots.workspace}): ${diskFree(roots.workspace)}`, `- Corpus (${roots.math}): ${diskFree(roots.math)}`, "", "Availability only: no Lean checks, Docker builds, or recursive corpus scans were run.");
  return clip(lines.join("\n"), 16000);
}
