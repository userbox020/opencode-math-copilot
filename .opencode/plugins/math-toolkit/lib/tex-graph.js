const STATEMENT = /^(theorem|lemma|proposition|corollary|definition)(\*?)$/;
const OMIT = /^(?:examples?|proof)\*?$/i;
const LITERAL = /^(?:comment|verbatim|lstlisting|minted|listing|alltt|filecontents)\*?$/i;
const MAX_CHARS = 1024 * 1024;
const MAX_REFS = 128;

// Lexical leads only. Keep line numbers, but never expand macros or follow inputs.
// Track opaque environments across the opening heading (e.g. a verbatim sample
// containing a heading that the line-based indexer mistook for a real section).
function visibleSource(lines, graph) {
  let start = 0;
  for (let i = 0; i < graph.startLine - 1; i++) start += lines[i].length + 1;
  const text = lines.slice(0, graph.endLine).join("\n");
  const stop = Math.min(text.length, start + MAX_CHARS);
  const tokens = /%[^\n]*|\\(?:(begin|end)\s*\{([a-zA-Z]+\*?)\}|[a-zA-Z@]+|.)/g;
  const hidden = [];
  let cursor = start, visible = "", match;
  while ((match = tokens.exec(text)) && match.index < stop) {
    const [token, action, env] = match;
    const top = hidden.at(-1);
    if (top && match.index >= start && cursor === start)
      throw new Error("Indexed heading inside ignored TeX material. Check the section outline.");
    if (top && LITERAL.test(top)) {
      if (action !== "end" || env !== top) continue;
      hidden.pop();
    } else if (token === "\\verb" || token === "\\lstinline") {
      let i = tokens.lastIndex;
      if (text[i] === "*") i++;
      const delimiter = text[i++];
      while (i < stop && text[i] !== "\n" && text[i] !== delimiter) i++;
      tokens.lastIndex = text[i] === delimiter ? i + 1 : i;
    } else if (!hidden.includes("iffalse") && (token === "\\endinput" || (action === "end" && env === "document"))) {
      if (match.index < start) throw new Error("Stale section index: heading after end of TeX input.");
      visible += text.slice(cursor, match.index);
      graph.endLine = graph.startLine + (visible.trimEnd().match(/\n/g)?.length ?? 0);
      return { visible, incomplete: false };
    } else if ((action === "begin" && (LITERAL.test(env) || (match.index < start && OMIT.test(env)))) || token === "\\iffalse") {
      if (hidden.length >= 64) throw new Error("Excessive nesting in ignored TeX material.");
      hidden.push(env || "iffalse");
    } else if ((action === "end" && top === env) || (top === "iffalse" && token === "\\fi")) {
      hidden.pop();
    } else if (token[0] !== "%") {
      continue;
    }
    if (tokens.lastIndex <= start) continue;
    if (match.index < start) throw new Error("Indexed heading overlaps ignored TeX material.");
    if (!top) visible += text.slice(cursor, match.index);
    if (!hidden.length) {
      const from = top ? cursor : match.index;
      visible += text.slice(from, Math.min(stop, tokens.lastIndex)).replace(/[^\n]+/g, " ");
      cursor = tokens.lastIndex;
    } else if (!top) cursor = match.index;
  }
  if (!hidden.length) visible += text.slice(cursor, stop);
  return { visible, incomplete: stop < text.length || hidden.length > 0 };
}

function lead(body, block, id, endLine) {
  const clean = body.replace(/\\label\s*\{[^{}\\]*\}/g, " ").replace(/\s+/g, " ").trim();
  const title = /^\[((?:[^\]{}]|\{[^{}]*\})*)\]\s*/.exec(clean);
  if (clean.startsWith("[") && !title) return null;
  const name = title?.[1].trim() || null;
  const excerpt = clean.slice(title?.[0].length ?? 0);
  if (!excerpt) return null;
  const { kind, starred, labels, startLine } = block;
  return { id, kind, starred, name: name?.slice(0, 120) ?? null, label: labels[0] ?? null,
    ...(labels.length > 1 ? { labels } : {}), startLine, endLine, excerpt: excerpt.slice(0, 320),
    truncated: excerpt.length > 320 || name?.length > 120 };
}

export function texGraph(lines, locator, endsScope) {
  const graph = { ...locator, nodes: [], edges: [], unresolved: [], truncated: false,
    note: "TeX statement leads only. Explicit references are not proof dependencies. Excerpts are not verified quotations." };
  const { visible, incomplete } = visibleSource(lines, graph);
  const tokens = /\\(?:(begin|end)\s*\{([\w@.-]+\*?)\}|(label|ref|eqref|autoref|cref)\*?\s*\{([^{}\\]+)\}|[a-zA-Z@]+|.)|[{}\n]/g;
  const counts = new Map(), targets = new Map(), refs = [], omitted = [];
  let line = locator.startLine, depth = 0, block = null, partial = incomplete, sawHeading = false;
  let size = JSON.stringify(graph).length;
  for (const match of visible.matchAll(tokens)) {
    const [token, action, env, command, argument] = match;
    const startLine = line;
    line += token === "\n" ? 1 : token.match(/\n/g)?.length ?? 0;
    if (!action && !command && token.startsWith("\\") && endsScope(token.slice(1))) {
      if (sawHeading) throw new Error("Stale section index: unexpected inline heading.");
      sawHeading = true;
    }
    // Proofs and examples are live label sites, but never statement or reference sources.
    if (action === "begin" && OMIT.test(env)) {
      if (omitted.length >= 64) { partial = true; break; }
      if (!omitted.length && block) block.prefix += visible.slice(block.start, match.index) + " ";
      omitted.push(env);
      continue;
    }
    if (omitted.length && action === "end" && env === omitted.at(-1)) {
      omitted.pop();
      if (!omitted.length && block) block.start = match.index + token.length;
      continue;
    }
    if (omitted.length && command !== "label") continue;
    if (token === "{") depth++;
    if (token === "}") {
      if (!depth && block) block.invalid = true;
      depth = Math.max(0, depth - 1);
    }
    if (action === "begin") {
      const statement = STATEMENT.exec(env);
      if (block) {
        if (statement) block.invalid = true;
        if (block.stack.length >= 64) { partial = true; break; }
        block.stack.push(env);
      } else if (statement && !depth) {
        block = { kind: statement[1], starred: !!statement[2], startLine, start: match.index + token.length, prefix: "",
          stack: [env], labels: [], refs: [] };
      } else if (statement) graph.truncated = true;
    } else if (action === "end" && block) {
      if (block.stack.pop() !== env) block.invalid = true;
      if (block.stack.length) continue;
      const closed = block;
      block = null;
      if (closed.invalid || depth) { graph.truncated = true; continue; }
      const id = `s${graph.nodes.length + 1}`;
      const node = lead(closed.prefix + visible.slice(closed.start, match.index), closed, id, line);
      if (!node) { graph.truncated = true; continue; }
      const cost = JSON.stringify(node).length + 1;
      if (graph.nodes.length >= 64 || size + cost > 21000) { graph.truncated = true; continue; }
      size += cost;
      graph.nodes.push(node);
      graph.truncated ||= node.truncated;
      for (const label of closed.labels) targets.set(label, id);
      for (const ref of closed.refs) refs.push({ from: id, ...ref });
    } else if (command) {
      if (argument.length > 2048) {
        graph.truncated = true;
        if (command === "label") partial = true;
        continue;
      }
      for (const raw of command === "cref" ? argument.split(",") : [argument]) {
        const label = raw.trim();
        if (!label || /[\s,]/.test(label)) continue;
        if (label.length > 128) { graph.truncated = true; continue; }
        if (command === "label") {
          // Count even labels outside statements and after the node budget.
          if (counts.size >= 8192) { partial = true; break; }
          counts.set(label, (counts.get(label) || 0) + 1);
          if (!omitted.length && block?.stack.length === 1 && !depth) {
            if (block.labels.length < 8) block.labels.push(label);
            else graph.truncated = true;
          }
        } else if (block) {
          if (refs.length + block.refs.length < MAX_REFS) block.refs.push({ command, label, line: startLine });
          else graph.truncated = true;
        }
      }
    }
  }
  partial ||= omitted.length > 0;
  graph.truncated ||= partial || block !== null;
  for (const ref of refs) {
    const count = counts.get(ref.label), to = targets.get(ref.label);
    const reason = partial ? "incomplete scan" : !count ? "missing" : count > 1 ? "ambiguous" : !to ? "no emitted statement" : null;
    const link = reason ? { ...ref, reason } : { ...ref, to };
    size += JSON.stringify(link).length + 1;
    if (size > 30000) { graph.truncated = true; break; }
    (reason ? graph.unresolved : graph.edges).push(link);
  }
  return graph;
}
