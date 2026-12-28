import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { clip, fence, leanLabel } from "./format.js";
import { findExecutable, mathPath, relativeMath, rejectTraversal, safePath, slash } from "./paths.js";
import { parseTexHeading } from "./tex-headings.js";
import { texGraph } from "./tex-graph.js";

const LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 };
const level = section => typeof section.level === "number" ? section.level : (LEVELS[section.level] ?? 2);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_SOURCE = 8 * 1024 * 1024;
const MAX_BYTES = 100 * 1024 * 1024;
const EXCLUSIONS = ["**/.git/**", "**/node_modules/**", "**/.lake/**", "**/build/tools/**", "**/build/figures/**", "**/.env", "**/.env.*", "**/*.{pem,key,p12,pfx}", "**/*credential*", "**/*token*", "**/*endpoint*", "**/*password*"];

function readSource(filename) {
  if (fs.statSync(filename).size > MAX_SOURCE) throw new Error("Source exceeds the 8 MB read limit; use math_grep on a smaller file.");
  return fs.readFileSync(filename, "utf8");
}

function sourceLines(text) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function equalAfterCRLF(a, b) {
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === 13 && a[i + 1] === 10) i++;
    if (b[j] === 13 && b[j + 1] === 10) j++;
    if (a[i++] !== b[j++]) return false;
  }
  return i === a.length && j === b.length;
}

// Resolve HEAD once, then compare the raw (not smudged/textconv) Git blob
// with the very buffer used for the excerpt. Never consult a parent checkout.
function archiveRevision(root, file, bytes) {
  if (!fs.existsSync(path.join(root, ".git"))) return null;
  // Do not inherit GIT_DIR, worktree, object database or config overrides.
  // The empty transport allowlist also works on Git predating NO_LAZY_FETCH.
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "", GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1",
     GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" };
  const executable = findExecutable(process.platform === "win32" ? "git.exe" : "git", { PATH: env.PATH, MATH_TOOLKIT_DISABLE_EXTRAS: "1" });
  if (!executable) return null;
  const git = (args, maxBuffer = 8192) => {
    const r = spawnSync(executable, ["--literal-pathspecs", ...args], { cwd: root, env, shell: false,
      timeout: 2000, maxBuffer, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    return r.status === 0 && !r.error ? r.stdout : null;
  };
  try {
    const top = git(["rev-parse", "--show-toplevel"])?.toString().trimEnd();
    if (!top || path.relative(fs.realpathSync(root), fs.realpathSync(top)) !== "") return null;
    const head = git(["rev-parse", "--verify", "HEAD^{commit}"])?.toString().trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head || "")) return null;
    const entry = git(["ls-tree", "-z", head, "--", file])?.toString();
    const match = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t/.exec(entry || "");
    if (!match || entry.slice(match[0].length) !== file + "\0") return null;
    const blob = git(["cat-file", "blob", match[1]], MAX_SOURCE);
    if (!blob || blob.length > MAX_SOURCE) return null;
    if (blob.equals(bytes)) return { revision: head };
    if (!equalAfterCRLF(blob, bytes)) return null;
    return { revision: `${head} (line text verified after CRLF normalization; raw checkout bytes differ)`,
      blobHash: createHash("sha256").update(blob).digest("hex") };
  } catch { return null; }
}

function noExcerpt(quote, message) {
  return quote === undefined ? message : `Quote: not established.\n${message}`;
}

function texQuote(source, quote, file, start) {
  const needle = quote.replaceAll("\r\n", "\n");
  const offset = source.indexOf(needle);
  if (offset < 0) return "Quote: not established in the displayed complete TeX lines.";
  if (source.indexOf(needle, offset + 1) >= 0) return "Quote: ambiguous in the displayed TeX. Narrow the line range or supply a longer quote.";
  const first = start + source.slice(0, offset).split("\n").length - 1;
  const last = first + needle.slice(0, -1).split("\n").length - 1;
  return `Quote: exact match in displayed TeX: \`${file}:${first}-${last}\` (text only; not a proof check).`;
}

function currentSection(lines, heading, next, checkBody = true) {
  const matches = indexed => {
    if (!Number.isSafeInteger(indexed.line) || indexed.line > lines.length) return false;
    const actual = parseTexHeading(lines[indexed.line - 1]);
    return actual && actual.title === indexed.title && level(actual) === level(indexed);
  };
  try {
    if (!matches(heading) || (next && !matches(next))) return false;
    // The graph checks headings on live tokens, not raw lines in verbatim or discarded TeX.
    if (!checkBody) return true;
    // Check the entire indexed extent, not just the requested or displayed lines.
    const end = next ? next.line - 1 : lines.length;
    const scopeLevel = level(heading);
    for (let i = heading.line; i < end; i++) {
      // A heading command ends scope even if its title isn't indexable on this line.
      const command = /^\s*\\([a-z]+)(?=\s|\*|\[|\{|%|$)/.exec(lines[i]);
      if (command && LEVELS[command[1]] <= scopeLevel) return false;
    }
    return true;
  } catch { return false; } // Unparseable markup cannot establish a boundary.
}

function indexedSource(roots, dir, heading) {
  const filename = safePath(dir, mathPath(roots, heading.file));
  const file = relativeMath(roots, filename);
  const stat = fs.statSync(filename);
  if (!file.endsWith(".tex") || path.relative(fs.realpathSync(roots.math), fs.realpathSync(filename)) !== path.relative(roots.math, filename) ||
      !stat.isFile() || stat.size > MAX_SOURCE) throw Error();
  const bytes = fs.readFileSync(filename);
  if (bytes.length > MAX_SOURCE) throw Error();
  return { file, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function sectionExtent(bytes, heading, sections) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const lines = sourceLines(text);
  const next = sections.filter(s => s.file === heading.file && s.line > heading.line && level(s) <= level(heading)).sort((a, b) => a.line - b.line)[0];
  const first = heading.line, last = Math.min(lines.length, next ? next.line - 1 : lines.length);
  return { lines, next, first, last };
}

export function readIndexedTex(roots, dir, file) {
  try {
    // Only canonical index paths. Reject even in-tree aliases before resolving a target.
    if (typeof dir !== "string" || !dir.startsWith("preprints/") || typeof file !== "string" ||
        file.length > 1024 || !file.startsWith(`${dir}/`) || !file.endsWith(".tex") ||
        /[\\:\x00-\x1f]/.test(file) || excluded(file)) throw Error();
    let current = roots.math;
    let stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw Error();
    for (const part of file.split("/")) {
      if (!part || part.startsWith(".") || /[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part) ||
          /(?:credential|token|endpoint|password|secret|(?:^|\.)(?:pem|key|p12|pfx)(?:\.|$))/i.test(part)) throw Error();
      current = path.join(current, part);
      stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) throw Error();
    }
    if (!stat.isFile() || stat.nlink !== 1 ||
        slash(path.relative(fs.realpathSync.native(roots.math), fs.realpathSync.native(current))) !== file) throw Error();
    return indexedSource(roots, safePath(path.join(roots.math, "preprints"), mathPath(roots, dir)), { file });
  } catch { throw new Error("Unsafe, missing or unsupported indexed TeX source (regular .tex file, 8 MB limit, no links)."); }
}

export function sectionGraph(roots, manuscript, section) {
  if (typeof section !== "string" || !section.trim() || section.length > 1000)
    throw new Error("Provide an exact indexed section title (1–1000 characters).");
  const sections = manuscript?.sections;
  const matches = Array.isArray(sections) ? sections.filter(s => s?.title === section) : [];
  if (!matches.length) throw new Error("No exact indexed section title matches. Check the manuscript outline.");
  if (matches.length !== 1) throw new Error("Ambiguous section title. Select a unique indexed heading.");
  const [heading] = matches;
  const source = readIndexedTex(roots, manuscript.dir, heading.file);
  let extent;
  try { extent = sectionExtent(source.bytes, heading, sections); }
  catch { throw new Error("Invalid UTF-8 source or malformed section index."); }
  const { lines, next, first, last } = extent;
  if (!Number.isSafeInteger(first) || first < 1 || first > last || !currentSection(lines, heading, next, false))
    throw new Error("Stale section index or invalid line bounds. Rebuild the manuscript index.");
  return texGraph(lines, { file: source.file, section, startLine: first, endLine: last, sha256: source.sha256 },
    command => LEVELS[command] <= level(heading));
}

function sectionExcerpt(roots, dir, heading, sections, { startLine, endLine, maxChars, quote }) {
  let indexed;
  try { indexed = indexedSource(roots, dir, heading); }
  catch { return noExcerpt(quote, "Indexed TeX source unavailable or unsupported (8 MB limit). Check the section outline and rebuild a stale index."); }
  const { file, bytes, sha256 } = indexed;
  const archive = archiveRevision(roots.math, file, bytes);
  const provenance = `Source SHA-256: ${sha256}\nArchive revision: ${archive?.revision || "unavailable (working-tree bytes; no verified matching HEAD blob)"}${archive?.blobHash ? `\nArchive blob SHA-256: ${archive.blobHash}` : ""}`;
  let extent;
  try { extent = sectionExtent(bytes, heading, sections); }
  catch { return noExcerpt(quote, `${provenance}\nNo lines shown: source is not valid UTF-8.`); }
  const { lines, next, first, last } = extent;
  if (!Number.isSafeInteger(first) || first < 1 || first > last) return noExcerpt(quote, `${provenance}\nNo lines shown: indexed heading is outside the source. Rebuild the index.`);
  if (quote !== undefined && !currentSection(lines, heading, next))
    return noExcerpt(quote, `${provenance}\nNo lines shown: stale section index. Rebuild the manuscript index with math_reindex and check the section outline.`);
  const header = `${provenance}\nSection extent: lines ${first}-${last}`;
  const start = startLine === undefined ? first : startLine, end = endLine === undefined ? last : endLine;
  if (![start, end].every(Number.isSafeInteger) || start < first || end < start || end > last)
    return noExcerpt(quote, `${header}\nUse inclusive integer startLine and endLine within ${first}-${last}, with startLine <= endLine.`);
  let i = start, length = 0, ticks = 3;
  for (; i <= end; i++) {
    const line = lines[i - 1];
    length += line.length + Number(i > start);
    if (length > Math.min(50000, maxChars)) break;
    for (const run of line.matchAll(/`+/g)) ticks = Math.max(ticks, run[0].length + 1);
    if (file.length * (quote === undefined ? 1 : 2) + length + 2 * ticks > 60000) break; // reserve space for locators, closing fence and continuation
  }
  const source = lines.slice(start - 1, i - 1).join("\n");
  const citation = quote === undefined ? "" : `\n${texQuote(source, quote, file, start)}`;
  const shown = i === start ? "No complete lines shown." :
    `Source: \`${file}:${start}-${i - 1}\`\n${fence(source, "tex")}`;
  const advice = i === start ? `Line ${i} does not fit. Increase maxChars (up to 50000), or inspect the source locally.` : `Continue with startLine=${i}.`;
  return `${header}${citation}\n${shown}${i <= end ? `\nTruncated. ${advice}` : ""}`;
}

export function resolveManuscript(index, roots, value) {
  rejectTraversal(value);
  const normalized = slash(value).replace(/^math\//i, "").replace(/\/$/, "");
  let key = normalized.toLowerCase();
  const absolute = path.isAbsolute(normalized) || path.win32.isAbsolute(normalized);
  if (absolute || /^preprints(?:\/|$)/i.test(normalized)) {
    const resolved = mathPath(roots, normalized);
    safePath(path.join(roots.math, "preprints"), resolved);
    key = relativeMath(roots, resolved).toLowerCase();
  }
  const exact = index.manuscripts.filter(m => [m.id, m.pdf, m.dir, m.title, path.posix.basename(m.dir)].some(v => v?.toLowerCase() === key));
  if (exact.length) return exact;
  if (!key) return [];
  return index.manuscripts.filter(m => m.title.toLowerCase().includes(key) || path.posix.basename(m.dir).toLowerCase().includes(key));
}

export function manuscript(index, roots, { path: requested, section, maxChars = 12000, startLine, endLine, quote }) {
  if (quote !== undefined) {
    if (typeof quote !== "string" || !quote.trim() || quote.length > 4000 || [...quote].length > 2000)
      return noExcerpt(quote, "Provide a nonblank quote of 1 to 2000 characters.");
    if (typeof section !== "string" || !section.trim()) return noExcerpt(quote, "Provide a named section when using quote.");
  }
  if ((startLine !== undefined || endLine !== undefined) && section === undefined) return "Provide a named section when using startLine or endLine. Omit the range to read README metadata.";
  if (section !== undefined && (typeof section !== "string" || !section.trim())) return "Provide a non-empty section title from the manuscript outline.";
  const matches = resolveManuscript(index, roots, requested);
  if (!matches.length) return noExcerpt(quote, "No manuscript found. Use math_search to find an indexed title or PDF path.");
  if (matches.length > 1) return noExcerpt(quote, clip(`Ambiguous manuscript; use one of these PDF paths:\n${matches.slice(0, 30).map(m => `- ${m.title}: \`${m.pdf}\``).join("\n")}${matches.length > 30 ? `\n… ${matches.length - 30} more candidates.` : ""}`, 15000));
  const m = matches[0];
  const preprints = path.join(roots.math, "preprints");
  const sourcePath = value => safePath(preprints, mathPath(roots, value));
  let dir, files;
  try { dir = sourcePath(m.dir); files = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return noExcerpt(quote, "Indexed manuscript directory unavailable. Check the archive path and index."); }
  const outlineLine = s => `${"  ".repeat(Math.max(0, Math.min(8, level(s) - 2)))}- ${s.title} (${s.file}:${s.line})`;
  const fullOutline = m.sections.map(outlineLine).join("\n");
  const topLevel = m.sections.filter(s => level(s) <= 2);
  const compactOutline = (topLevel.length ? topLevel : m.sections.slice(0, 20)).map(outlineLine).join("\n");
  const outline = section !== undefined ? compactOutline : fullOutline;
  const outlineTitle = section !== undefined ? "## Section outline (top level)" : "## Section outline";
  const metadata = `# ${m.title}\n- Family: ${m.family} — ${m.familyTitle}\n- Authors: ${m.author || "unknown"}\n- Date: ${m.date || "unknown"}\n- Formalized: ${leanLabel(m)}\n- Lean title: ${m.leanTitle || "none"}\n- PDF: \`${m.pdf}\`\n- README: \`${m.readme}\`\n- Main TeX: \`${m.texFile || "not indexed"}\`\n\n## Top-level files\n${files.slice(0, 50).map(f => `- ${f.name}${f.isDirectory() ? "/" : ""}`).join("\n")}${files.length > 50 ? "\n… [file listing truncated]" : ""}\n\n${outlineTitle}\n${clip(outline || "No headings indexed.", section !== undefined ? 6000 : 18000)}`;
  if (section !== undefined) {
    const headings = m.sections.filter(s => s.title.toLowerCase().includes(section.toLowerCase()));
    const exact = headings.filter(s => s.title.toLowerCase() === section.toLowerCase());
    const heading = exact[0] || headings[0];
    if (!heading) return noExcerpt(quote, `No section matches ${JSON.stringify(section)}. Use a heading from the outline, or omit section for the full outline.\n\n${metadata}`);
    if (quote !== undefined && headings.length > 1 && exact.length !== 1)
      return noExcerpt(quote, `Ambiguous section. Provide a unique heading from the outline.\n\n${metadata}`);
    const excerpt = sectionExcerpt(roots, dir, heading, m.sections, { startLine, endLine, maxChars, quote });
    return `# ${clip(m.title, 500)}\n\n## Section source: ${clip(heading.title, 500)}\n${headings.length > 1 ? "Multiple headings matched; showing the first/exact match.\n" : ""}${excerpt}\n\n${metadata.slice(metadata.indexOf("\n") + 1)}`;
  }
  return `${metadata}\n\n## README citation/metadata\n${fence(clip(readSource(sourcePath(m.readme)), maxChars), "markdown")}`;
}

function expandBraces(pattern) {
  const match = pattern.match(/\{([^{}]+)\}/);
  if (!match) return [pattern];
  return match[1].split(",").flatMap(part => expandBraces(pattern.slice(0, match.index) + part + pattern.slice(match.index + match[0].length)));
}

function globRegex(pattern) {
  let expression = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") { i++; expression += "(?:.*/)?"; }
      else expression += ".*";
    } else if (char === "*") expression += "[^/]*";
    else if (char === "?") expression += "[^/]";
    else expression += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${expression}$`, "i");
}

const excludedPatterns = EXCLUSIONS.flatMap(expandBraces).map(globRegex);
function excluded(relative) {
  return excludedPatterns.some(re => re.test(relative) || re.test(relative + "/"));
}

function grepFallback(roots, target, { query, glob, literal, limit, context }) {
  let regex;
  if (!literal) {
    try { regex = new RegExp(query); } catch (error) { return `Invalid regex: ${error.message}`; }
  }
  const patterns = expandBraces(slash(glob)).map(globRegex);
  const fileMatches = name => patterns.some(re => re.test(name.includes("/") ? name : path.basename(name)) || re.test(path.posix.basename(name)));
  let scanned = 0, bytes = 0, hits = 0, outputChars = 0, truncated = false, skipped = 0;
  const output = [];
  function* walk(filename) {
    const relative = relativeMath(roots, filename);
    if (excluded(relative)) return;
    const stat = fs.lstatSync(filename);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(filename)) yield* walk(path.join(filename, entry));
    } else if (stat.isFile() && fileMatches(relative)) yield { filename, stat, relative };
  }
  for (const { filename, stat, relative } of walk(target)) {
    if (scanned >= 20000) { truncated = true; break; }
    scanned++;
    if (stat.size > MAX_FILE) { skipped++; continue; }
    if (bytes + stat.size > MAX_BYTES) { truncated = true; break; }
    bytes += stat.size;
    const buffer = fs.readFileSync(safePath(roots.math, filename));
    if (buffer.includes(0)) continue;
    const lines = sourceLines(buffer.toString("utf8"));
    const emitted = new Set();
    for (let i = 0; i < lines.length; i++) {
      if (!(literal ? lines[i].includes(query) : regex.test(lines[i]))) continue;
      if (hits >= limit) { truncated = true; break; }
      hits++;
      for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) {
        if (emitted.has(j)) continue;
        emitted.add(j);
        const line = `${relative}:${j + 1}: ${clip(lines[j], 1000)}`;
        output.push(line);
        outputChars += line.length;
      }
      if (outputChars > 55000) { truncated = true; break; }
    }
    if (truncated) break;
  }
  return `${hits ? fence(output.join("\n")) : "No matches found."}\n\nNode fallback: scanned ${scanned} files, ${bytes} bytes.${skipped ? ` Skipped ${skipped} oversized files.` : ""}${truncated ? " Results truncated (match, output, or scan budget reached)." : ""}`;
}

export function grepCorpus(roots, { query, path: requested = "preprints", glob = "*.{tex,md,lean}", literal = true, limit = 40, context = 0 }) {
  const target = mathPath(roots, requested);
  if (!fs.existsSync(target)) return "Search path does not exist.";
  if (!query) return "Provide a non-empty query.";
  const relative = relativeMath(roots, target);
  if (excluded(relative)) return "This path is excluded from text searches (generated, dependency, or sensitive files).";
  if (fs.statSync(target).isFile() && fs.statSync(target).size > MAX_FILE) return "File exceeds the 2 MB search limit.";
  const options = { query, glob, literal, limit, context };
  const rg = process.env.MATH_TOOLKIT_DISABLE_RG ? null : findExecutable("rg");
  if (!rg || /\.(cmd|bat)$/i.test(rg)) return grepFallback(roots, target, options);
  const args = ["--json", "--no-config", "--color", "never", "--max-filesize", "2M", "--max-count", String(limit + 1), "--context", String(context), "--glob", glob];
  for (const pattern of EXCLUSIONS) args.push("--iglob", "!" + pattern);
  if (literal) args.push("--fixed-strings");
  args.push("--", query, target);
  const result = spawnSync(rg, args, { cwd: roots.math, shell: false, encoding: "utf8", timeout: 30000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  if (result.error?.code === "ENOENT") return grepFallback(roots, target, options);
  if (result.status > 1 && /regex|pattern|parse error/i.test(result.stderr || "")) return `Invalid regex or glob: ${clip(result.stderr, 2000)}`;
  let hits = 0, chars = 0, truncated = Boolean(result.error), stop = false;
  const output = [];
  for (const record of (result.stdout || "").split(/\r?\n/)) {
    if (!record) continue;
    let event;
    try { event = JSON.parse(record); } catch { truncated = true; continue; }
    if (event.type !== "match" && event.type !== "context") continue;
    if (event.type === "match") {
      if (hits >= limit) { truncated = true; stop = true; break; }
      hits++;
    }
    const data = event.data;
    if (!data.path?.text || !data.lines?.text) continue;
    const filename = safePath(roots.math, data.path.text);
    const text = `${relativeMath(roots, filename)}:${data.line_number}: ${clip(data.lines.text.replace(/\r?\n$/, ""), 1000)}`;
    output.push(text);
    chars += text.length;
    if (chars > 55000) { truncated = true; stop = true; break; }
  }
  const error = result.error || (result.status > 1 ? { message: result.stderr } : null);
  return `${hits ? fence(output.join("\n")) : "No matches found."}${truncated || stop ? "\n\nResults truncated (match/output limit or execution budget reached)." : ""}${error ? `\n\nSearch incomplete: ${clip(error.message, 2000)}` : ""}`;
}
