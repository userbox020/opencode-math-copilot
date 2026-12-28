import { readIndexedTex } from "./corpus.js";

export function readStatementSource(roots, manuscript, file) {
  if (typeof file !== "string" || !manuscript || (file !== manuscript.texFile &&
      !(Array.isArray(manuscript.sections) && manuscript.sections.some(section => section?.file === file))))
    throw new Error("Expected an exact indexed manuscript TeX file.");
  const { bytes, sha256 } = readIndexedTex(roots, manuscript.dir, file);
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { file, sha256, text };
  } catch { throw new Error("Invalid UTF-8 TeX source."); }
}

const KINDS = new Map([
  ["theorem", "theorem"], ["thm", "theorem"], ["lemma", "lemma"], ["lem", "lemma"],
  ["definition", "definition"], ["defn", "definition"], ["proposition", "proposition"],
  ["prop", "proposition"], ["corollary", "corollary"], ["cor", "corollary"],
]);
const OMIT = /^(?:proof|examples?)\*?$/i;
const LITERAL = /^(?:comment|verbatim|lstlisting|minted|listing|alltt|filecontents|VerbatimOut|hidden)\*?$/i;
const CONDITIONAL = /^\\if(?:true|false|x|num|dim|case|defined|csname|cat|odd|hmode|vmode|mmode|inner|eof|void|hbox|vbox)?$/;
const MAX_RECORDS = 2048;
const MAX_STATEMENT = 4096;
const MAX_NAME = 256;
const MAX_DEPTH = 64;
const MAX_FORMULAS = 32;
const MAX_REFERENCES = 16;

// Look ahead only: the scanner still records both braced arguments verbatim
// (modulo whitespace), without expanding a macro or interpreting its contents.
function formattingRenewal(text, cursor) {
  const args = text.slice(cursor, cursor + 128);
  const head = /^[ \t\n]*\{\\(arraystretch|theenumi|labelenumi)\}[ \t\n]*\{/.exec(args);
  if (!head) return false;
  let end = head[0].length, depth = 1;
  while (end < args.length && depth) {
    if (args[end] === "{") depth++;
    if (args[end] === "}") depth--;
    end++;
  }
  if (depth) return false;
  const body = args.slice(head[0].length, end - 1).trim();
  if (head[1] === "arraystretch") return /^\d{1,2}(?:\.\d{1,3})?$/.test(body) && Number(body) > 0;
  if (head[1] === "theenumi") return /^L?\\(?:roman|arabic)\{enumi\}$/.test(body);
  let label = /^\\textup\{(.*)\}$/.exec(body)?.[1] ?? body;
  if (label.endsWith(".")) label = label.slice(0, -1);
  if ((label.startsWith("(") && label.endsWith(")")) || (label.startsWith("[") && label.endsWith("]")))
    label = label.slice(1, -1);
  return /^\\(?:theenumi|(?:roman|arabic)\{enumi\})$/.test(label);
}

// A multiline literal ends only on a delimiter line, never on a quoted
// delimiter inside its contents. Also accept simple, self-contained one-liners.
function literalEnd(text, cursor, env) {
  const end = `\\end{${env}}`;
  for (let start = cursor; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const stop = newline < 0 ? text.length : newline;
    let last = stop;
    while (last > start && (text[last - 1] === " " || text[last - 1] === "\t")) last--;
    const line = text.slice(start, last);
    if (line.endsWith(end)) {
      const prefix = line.slice(0, -end.length);
      if (start === cursor ? !prefix.includes("%") && !prefix.includes(end) && !prefix.endsWith("\\")
        : /^[ \t]*$/.test(prefix)) return stop;
    }
    start = stop + 1;
  }
  return -1;
}

// Only split a single explicit conditional. Mask literal math so punctuation
// or words in a formula cannot supply the boundary between the two fragments.
function fragments(record) {
  const { statement } = record;
  const delimiters = /\\(?:begin|end)\{(?:equation|align|gather|multline|displaymath)\*?\}|\\.|\$\$?/g;
  const formulas = [], prose = [];
  let closing, start, cursor = 0, omitted = 0, malformed = false;
  for (const match of statement.matchAll(delimiters)) {
    const token = match[0];
    if (token === closing) {
      const formula = statement.slice(start, match.index).trim();
      if (formula && formula.length <= 256 && formulas.length < MAX_FORMULAS) formulas.push(formula);
      else omitted++;
      if (!formula) malformed = true;
      cursor = match.index + token.length;
      prose.push("M".repeat(cursor - start));
      closing = null;
      continue;
    }
    if (closing && (token.startsWith("$") || token.length > 2 || ["\\(", "\\)", "\\[", "\\]"].includes(token))) break;
    if (token === "$" || token === "$$") closing = token;
    else if (token === "\\(") closing = "\\)";
    else if (token === "\\[") closing = "\\]";
    else if (token.startsWith("\\begin")) closing = token.replace("begin", "end");
    else if (token === "\\)" || token === "\\]" || token.startsWith("\\end")) { malformed = true; break; }
    else continue;
    start = match.index + token.length;
    prose.push(statement.slice(cursor, match.index), "M".repeat(token.length));
  }
  if (formulas.length) record.formulas = formulas;
  if (closing) omitted++;
  if (omitted) record.formulaOmittedCount = omitted;
  if (omitted || malformed) record.metadataClipped = true;
  if (closing || malformed || record.truncated) return;
  const plain = prose.join("") + statement.slice(cursor);
  const prefix = /^(?:If|(?:Assume|Suppose)(?: that)?|Let) /i.exec(plain);
  if (!prefix) return;
  const rest = plain.slice(prefix[0].length);
  const split = /[,.]? then /i.exec(rest);
  if (!split || (/^Let /i.test(plain) && !/^[,.]/.test(split[0]))) return;
  const left = prefix[0].length, middle = left + split.index, right = middle + split[0].length;
  for (const clause of [plain.slice(left, middle), plain.slice(right).replace(/\.$/, "")]) {
    if (!/[\p{L}\p{N}]/u.test(clause) || /\b(?:if|then|else|unless|assume|suppose|let|iff)\b|[.?!;{}\\]|[,:]$/i.test(clause)) return;
  }
  if (middle > left && right < statement.length && middle - left <= 512 && statement.length - right <= 512) {
    record.hypotheses = statement.slice(left, middle);
    record.conclusion = statement.slice(right);
  }
}

// Use only commands seen at top level by the TeX scanner. Re-scanning the
// normalized body would also pick up quoted commands and macro arguments.
function references(record, block, offset) {
  const keys = new Set();
  for (const ref of block.refs) {
    if (ref.start < offset) continue; // optional statement name
    if (!ref.command || ref.end > offset + record.statement.length || ref.end === ref.start || block.body[ref.end - 1] !== "}") {
      record.metadataClipped = true;
      continue;
    }
    const labels = /^[cC]ref$/.test(ref.command) ? ref.argument.split(",") : [ref.argument];
    for (const label of labels) {
      const key = label.trim();
      if (!key || key.length > 128 || /[\s,#]/.test(key) || (keys.size >= MAX_REFERENCES && !keys.has(key))) {
        record.metadataClipped = true;
        continue;
      }
      keys.add(key);
    }
  }
  if (keys.size) record.references = [...keys];
}

function finish(block, endLine) {
  let statement = block.body.trim(), name = null;
  if (statement.startsWith("[")) {
    let braces = 0, i = 1;
    for (; i < statement.length; i++) {
      if (statement[i] === "\\") i++;
      else if (statement[i] === "{") braces++;
      else if (statement[i] === "}") braces--;
      else if (!braces && statement[i] === "]") break;
    }
    if (i >= statement.length) return null;
    name = statement.slice(1, i).trim() || null;
    statement = statement.slice(i + 1).trim();
  }
  if (!statement) return null;
  const record = { kind: block.kind, name: name?.slice(0, MAX_NAME) ?? null, label: block.label ?? null,
    startLine: block.startLine, endLine, statement: statement.slice(0, MAX_STATEMENT),
    truncated: block.truncated || name?.length > MAX_NAME || statement.length > MAX_STATEMENT };
  references(record, block, block.body.trimEnd().length - statement.length);
  fragments(record);
  return record;
}

// Lexical leads, not expanded TeX. Consume each span once; even after clipping
// a body, require its matching end and retain the physical source line numbers.
export function extractStatements(text) {
  if (typeof text !== "string" || text.length > 8 * 1024 * 1024) throw new Error("Expected bounded TeX source text.");
  text = text.replace(/\r\n?/g, "\n");
  const tokens = /%[^\n]*|\\(?:(begin|end)\s*\{([\w@.-]+\*?)\}|label\s*\{([^{}\\%\n]*)\}|(ref|eqref|[cC]ref)\*?\s*\{([^{}\\%]*)\}|(?:string|noexpand)\s*\\(?:[a-zA-Z@]+|.)|[a-zA-Z@]+|.)|[{}]/g;
  const records = [], conditions = [];
  let block = null, pending = null, truncated = false;
  let cursor = 0, line = 1, depth = 0;

  function append(value) {
    if (pending && /\S/.test(value)) pending = null;
    if (!block?.kind || block.invalid) return;
    for (const char of value) {
      if (/\s/.test(char)) {
        if (block.body && !block.body.endsWith(" ")) block.body += " ";
      } else if (block.body.length < MAX_STATEMENT + MAX_NAME + 16) block.body += char;
      else { block.truncated = true; break; }
    }
  }
  function advance(end) {
    for (; cursor < end; cursor++) if (text[cursor] === "\n") line++;
  }

  let match;
  while ((match = tokens.exec(text))) {
    const [token, action, env, label, command, argument] = match;
    const branch = conditions.at(-1);
    if (!branch?.hidden) append(text.slice(cursor, match.index));
    advance(match.index);
    const startLine = line;
    advance(tokens.lastIndex);
    if (token[0] === "%") continue;
    // Never evaluate an unknown test. Both of its branches are uncertain.
    if (!depth && CONDITIONAL.test(token)) {
      if (conditions.length >= MAX_DEPTH) { truncated = true; break; }
      const unknown = token !== "\\iftrue" && token !== "\\iffalse";
      if (unknown) {
        truncated = true;
        pending = null;
        if (block?.kind) block.invalid = true;
      }
      conditions.push({ hidden: branch?.hidden || token !== "\\iftrue", showElse: !branch?.hidden && token === "\\iffalse" });
      append(" ");
      continue;
    }
    if (!depth && branch && (token === "\\else" || token === "\\fi")) {
      if (token === "\\fi") conditions.pop();
      else branch.hidden = !branch.showElse;
      append(" ");
      continue;
    }
    if (branch?.hidden) continue;
    if (/^\\(?:verb|Verb|lstinline)$/.test(token)) {
      // Dropping even a single literal can negate or otherwise change a claim.
      if (block?.kind) block.invalid = true;
      let i = cursor;
      if (text[i] === "*") i++;
      if (token === "\\lstinline" && text[i] === "[") {
        while (i < text.length && text[i] !== "]" && text[i] !== "\n") i++;
        if (text[i] === "]") i++;
      }
      const delimiter = text[i];
      if (delimiter && delimiter !== "\n") {
        i++;
        while (i < text.length && text[i] !== delimiter && text[i] !== "\n") i++;
      }
      if (i < text.length && text[i] === delimiter && delimiter !== "\n") i++;
      else truncated = true;
      advance(tokens.lastIndex = i);
      pending = null;
      continue;
    }
    // Ignore structural commands in braced arguments (including macro bodies).
    if (token === "{") depth++;
    if (depth) {
      if (token === "}") depth--;
      if (action && (KINDS.has(env.replace(/\*$/, "")) || OMIT.test(env) || LITERAL.test(env))) {
        if (block?.kind) block.invalid = true;
        truncated = true;
      }
      append(token);
      continue;
    }
    if (token === "}") {
      truncated = true;
      if (block) block.invalid = true;
    }
    if (token === "\\endinput" || (action === "end" && env === "document")) break;
    if (action === "begin" && LITERAL.test(env)) {
      if (block?.kind) block.invalid = true;
      const end = literalEnd(text, cursor, env);
      if (end < 0) { truncated = true; break; }
      advance(tokens.lastIndex = end);
      pending = null;
      continue;
    }
    if (block?.kind && /^\\(?:[egx]?def|let|(?:new|renew|provide)command|DeclareRobustCommand)$/.test(token) &&
        !(token === "\\renewcommand" && formattingRenewal(text, cursor)))
      block.invalid = true;
    if (block?.kind && !block.invalid && (command || /^\\(?:ref|eqref|[cC]ref)$/.test(token))) {
      const start = block.body.length;
      append(token);
      // Once the body buffer fills, retain only one marker for omitted refs.
      if (block.refs.at(-1)?.start !== start)
        block.refs.push({ start, end: block.body.length, command, argument });
      continue;
    }
    if (label !== undefined && block?.kind) {
      if (block.stack.length === 1) {
        const key = label.trim();
        if (block.label !== undefined || !key || key.length > 128 || /[\s,]/.test(key)) {
          block.label = null;
          block.truncated = true;
        } else block.label = key;
      }
      append(" ");
      continue;
    }
    if (!action) { append(token); continue; }
    const kind = KINDS.get(env.replace(/\*$/, ""));
    if (!block) {
      if (action === "begin" && (kind || OMIT.test(env))) {
        block = { kind, startLine, stack: [env], body: "", refs: [], truncated: false,
          adjacent: /^proof\*?$/i.test(env) ? pending : null };
      } else if (kind || OMIT.test(env)) truncated = true;
      pending = null;
      continue;
    }
    if (action === "begin") {
      if (block.stack.length >= MAX_DEPTH) { truncated = true; break; }
      if (block.kind && (kind || OMIT.test(env))) block.invalid = true;
      block.stack.push(env);
      append(token);
      continue;
    }
    if (block.stack.at(-1) !== env) {
      truncated = true;
      block.invalid = true;
      if (env === block.stack[0] || (block.kind && kind && block.stack.length === 1)) block = null;
      continue;
    }
    if (block.stack.length > 1) {
      append(token);
      block.stack.pop();
      continue;
    }
    if (block.invalid) truncated = true;
    else if (block.kind) {
      if (records.length === MAX_RECORDS) { truncated = true; break; }
      pending = finish(block, line);
      if (pending) records.push(pending);
      truncated ||= !pending || pending.truncated;
    } else if (block.adjacent) {
      block.adjacent.proof = { startLine: block.startLine, endLine: line };
    }
    block = null;
  }
  return { records, truncated: truncated || !!block || depth > 0 || conditions.length > 0 };
}
