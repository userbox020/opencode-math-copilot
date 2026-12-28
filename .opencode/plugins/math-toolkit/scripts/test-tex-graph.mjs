import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sectionGraph } from "../lib/corpus.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "math-tex-graph-"));
const dir = "preprints/fixture", file = `${dir}/body.tex`, filename = path.join(root, file);
const heading = { file, line: 1, title: "First", level: "section" };
const doc = { dir, sections: [heading] };
const read = (manuscript = doc, section = "First") => sectionGraph({ math: root }, manuscript, section);
const tex = String.raw;
function write(body) {
  const source = `\\section{First}\r\n${body}`;
  fs.writeFileSync(filename, source);
  return source;
}
function bounded(graph) {
  assert.ok(JSON.stringify(graph).length <= 30000);
  const ids = new Set(graph.nodes.map(node => node.id));
  assert.equal(ids.size, graph.nodes.length);
  for (const { from, to } of graph.edges) assert.ok(ids.has(from) && ids.has(to));
  for (const { from } of graph.unresolved) assert.ok(ids.has(from));
}

try {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const source = write([
    tex`\begin{theorem*}[Same`,
    tex`  name]\label{t}A 50\% bound. % \end{theorem*} \ref{bogus}`,
    tex`See \ref{l}, \eqref{d}, \autoref{p}, \cref{c, absent}.`,
    tex`\end{theorem*}\begin{lemma}[Same name]\label{l}B.\end{lemma}`,
    tex`\subsection{Child}`,
    tex`\begin {definition}\label{d}C.\end{definition}`,
    tex`\begin{proposition}\label{p}D.\end{proposition}\begin{corollary}\label{c}E.\end{corollary}`,
    tex`\section{Other}`,
    tex`\begin{theorem}\label{absent}Outside.\end{theorem}`,
  ].join("\r\n"));
  const scoped = { dir, sections: [heading, { ...heading, title: "Child", line: 6, level: "subsection" },
    { ...heading, title: "Other", line: 9 }] };
  const graph = read(scoped);
  bounded(graph);
  assert.deepEqual([graph.file, graph.section, graph.startLine, graph.endLine], [file, "First", 1, 8]);
  assert.equal(graph.sha256, createHash("sha256").update(source).digest("hex"));
  assert.equal(graph.truncated, false);
  assert.deepEqual(graph.nodes.map(n => n.kind), ["theorem", "lemma", "definition", "proposition", "corollary"]);
  const [first, second] = graph.nodes;
  assert.deepEqual([first.name, first.starred, first.label, first.startLine, first.endLine], ["Same name", true, "t", 2, 5]);
  assert.equal(first.name, second.name);
  assert.equal(second.startLine, 5);
  assert.match(first.excerpt, /^A 50\\% bound\. See/);
  assert.doesNotMatch(first.excerpt, /bogus|label/);
  assert.deepEqual(graph.edges.map(e => [e.command, e.from, e.to, e.line]), ["ref", "eqref", "autoref", "cref"]
    .map((command, i) => [command, first.id, graph.nodes[i + 1].id, 4]));
  assert.deepEqual(graph.unresolved.map(e => [e.label, e.reason]), [["absent", "missing"]]);
  assert.deepEqual(read(scoped, "Child").nodes.map(n => n.label), ["d", "p", "c"]);
  assert.match(graph.note, /not proof dependencies/);

  const fake = tex`\begin{lemma}\label{hidden}Fake.\end{lemma}`;
  write([`% ${fake}`, `\\\\${fake.slice(1)}`, `\\verb|${fake}|`, `\\newcommand{\\sample}{${fake}}`,
    ...["example", "example*", "comment", "verbatim", "Verbatim", "lstlisting", "minted", "proof"].map(env =>
      `\\begin{${env}}\n${fake}\n\\end{${env}}`),
    tex`\iffalse ${fake}\fi`,
    tex`\begin{lemma}Wrong.\end{theorem}`,
    tex`\begin{lemma}[unterminated Oops.\end{lemma}`,
    tex`\begin{lemma}Nested ${fake}\end{lemma}`,
    tex`\begin{lemma}Real. \verb|\ref{hidden}| \label{__proto__}\end{lemma}`,
    tex`\begin{theorem}See \ref{__proto__}.\end{theorem}`,
    tex`\begin{theorem}No end.`,
  ].join("\n"));
  const filtered = read();
  assert.deepEqual(filtered.nodes.map(n => n.label), ["__proto__", null]);
  assert.equal(filtered.edges.length, 1);
  assert.doesNotMatch(JSON.stringify(filtered), /hidden|Fake/);
  for (const skipped of [
    tex`\begin{lemma}[Bound for $\sqrt{\frac{a}{b}}$]A.\end{lemma}`,
    tex`\begin{lemma}Wrong.\end{theorem}`,
    tex`\begin{lemma}No end.`,
  ]) {
    write(skipped);
    const incomplete = read();
    assert.deepEqual(incomplete.nodes, []);
    assert.equal(incomplete.truncated, true);
  }
  write(tex`\begin{lemma}\label{a}A.\end{lemma}
    \begin{lemma}\label{a}B.\end{lemma}
    \begin{equation}\label{e}x=1\end{equation}
    \begin{theorem}\cref{a,e,no}\end{theorem}`);
  const duplicates = read();
  assert.deepEqual(duplicates.edges, []);
  assert.deepEqual(duplicates.unresolved.map(e => e.reason), ["ambiguous", "no emitted statement", "missing"]);

  write(tex`\begin{lemma}\label{a}A.\end{lemma}
\begin{lemma}\label{b}B.\end{lemma}
\begin{lemma}\label{c}C.\end{lemma}
\begin{proof}\begin{equation}\label{a}x=1\end{equation}\ref{c}
% \label{c}
\verb|\label{c}|\iffalse\label{c}\fi
\begin{verbatim}\label{c}\end{verbatim}
\end{proof}
\begin{example}\begin{lemma}\label{b}Fake. \ref{a}\end{lemma}\end{example}
\begin{theorem}See \cref{a,b,c}.\end{theorem}`);
  const live = read();
  assert.deepEqual(live.nodes.map(n => n.label), ["a", "b", "c", null]);
  assert.deepEqual(live.unresolved.map(e => [e.label, e.reason]), [["a", "ambiguous"], ["b", "ambiguous"]]);
  assert.deepEqual(live.edges.map(e => [e.label, e.line]), [["c", 11]]);
  assert.equal(live.truncated, false);

  for (const end of [tex`\end{document}`, tex`\endinput`]) {
    write([`% ${end}`, `\\verb|${end}|`, tex`\begin{verbatim}`, end, tex`\section{Sample}`,
      tex`\end{verbatim}`, tex`\iffalse${end}\fi`, tex`\begin{lemma}See \ref{old}.\end{lemma}`,
      end, tex`\begin{lemma}\label{old}Discarded.\end{lemma}`, tex`\section{Dead}`].join("\n"));
    const stopped = read();
    assert.equal(stopped.endLine, 9);
    assert.deepEqual(stopped.nodes.map(n => [n.kind, n.startLine, n.endLine]), [["lemma", 9, 9]]);
    assert.deepEqual(stopped.edges, []);
    assert.deepEqual(stopped.unresolved.map(e => [e.label, e.reason]), [["old", "missing"]]);
    assert.equal(stopped.truncated, false);
    assert.throws(() => read({ dir, sections: [{ ...heading, title: "Dead", line: 12 }] }, "Dead"), /stale/i);
  }

  write(tex`\begin{lemma}\label{a}${"x".repeat(500)}\cref{a,z}\end{lemma}` +
    tex`\begin{lemma}${"\"\x01".repeat(200)}\end{lemma}`.repeat(200) +
    tex`\begin{lemma}\label{a}Late duplicate.\end{lemma}\begin{lemma}\label{z}Last.\end{lemma}`);
  const many = read();
  bounded(many);
  assert.ok(many.truncated && many.nodes[0].truncated);
  assert.equal(many.unresolved[0].reason, "ambiguous");
  write(tex`\begin{lemma}\label{a}A.\end{lemma}\begin{lemma}${tex`\ref{a}`.repeat(500)}\end{lemma}`);
  const links = read();
  bounded(links);
  assert.ok(links.truncated && links.edges.length > 0);
  write(tex`\begin{lemma}\label{a}A. \ref{a}\end{lemma}${"x".repeat(1024 * 1024)}\label{a}`);
  const partial = read();
  assert.ok(partial.truncated);
  assert.deepEqual(partial.edges, []);
  assert.equal(partial.unresolved[0].reason, "incomplete scan");

  for (const title of ["", "Fi", "first", "First ", null, 1, "x".repeat(1001)])
    assert.throws(() => read(doc, title), /exact indexed/i);
  assert.throws(() => read({ dir, sections: [heading, { ...heading, file: "missing.tex" }] }), /ambiguous/i);
  write(tex`Text.\section{Unindexed}${fake}`);
  assert.throws(() => read(), /stale/i);
  write(`\\section{Unindexed}\n${fake}`);
  assert.throws(() => read(), /stale/i);
  for (const grouped of [tex`{\section{Second}}`, tex`{\chapter{Second}}`]) {
    write(`${fake}\n${grouped}\n${fake}`);
    assert.throws(() => read(), /stale/i);
    write(`${fake}\n% ${grouped}\n\\begin{verbatim}\n${grouped}\n\\end{verbatim}\n${fake}`);
    assert.deepEqual(read().nodes.map(n => n.startLine), [2, 7]);
  }
  write("Changed boundary.");
  assert.throws(() => read(scoped), /stale/i);
  for (const line of [0, 2, 1.5, 100])
    assert.throws(() => read({ dir, sections: [{ ...heading, line }] }), /stale/i);
  fs.writeFileSync(filename, `\\begin{verbatim}\n\\section{First}\n${fake}\n\\end{verbatim}`);
  assert.throws(() => read({ dir, sections: [{ ...heading, line: 2 }] }), /ignored/i);
  fs.writeFileSync(filename, Buffer.from([0xff, 0xfe]));
  assert.throws(() => read(), /UTF-8/);
  fs.truncateSync(filename, 8 * 1024 * 1024 + 1);
  assert.throws(() => read(), /8 MB/);
  write(fake);
  fs.mkdirSync(path.join(root, dir, "folder.tex"));
  for (const unsafe of [path.resolve(filename), `${dir}/../fixture/body.tex`, `${dir}/folder.tex`, `${dir}/missing.tex`,
    `${dir}/body.tex:other.tex`, `${dir}/.env.tex`, `${dir}/body.pdf`, "preprints/other/body.tex", "body.tex"])
    assert.throws(() => read({ dir, sections: [{ ...heading, file: unsafe }] }), /unsafe/i);
  const alias = `${dir}/alias`;
  fs.symlinkSync(path.dirname(filename), path.join(root, alias), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => read({ dir, sections: [{ ...heading, file: `${alias}/body.tex` }] }), /unsafe/i);
  console.log("PASS: bounded section TeX graph, reference scope, duplicate labels, ignored markup, stale index and safe source paths.");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
