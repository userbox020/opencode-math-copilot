import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractStatements, readStatementSource } from "../lib/statement-source.js";

const tex = String.raw;
const math = fs.mkdtempSync(path.join(os.tmpdir(), "math-statement-source-"));
const dir = "preprints/fixture", file = `${dir}/body.tex`, filename = path.join(math, file);
const read = (file, manuscript = { dir, texFile: file }) => readStatementSource({ math }, manuscript, file);
try {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const text = "\uFEFF% α\r\n\\begin{lemma}One.\\end{lemma}\r\n";
  fs.writeFileSync(filename, text);
  const source = { file, sha256: createHash("sha256").update(text).digest("hex"), text };
  assert.deepEqual(read(file), source);
  assert.deepEqual(read(file, { dir, sections: [null, { file }] }), source);
  assert.throws(() => read(file, { dir, texFile: file.toUpperCase(), sections: [] }), /exact indexed/);
  assert.throws(() => read(file, { dir, sections: {} }), /exact indexed/);
  assert.throws(() => read(null), /exact indexed/);
  assert.throws(() => read(file, { dir: "preprints/other", texFile: file }), /unsafe/i);
  fs.mkdirSync(path.join(math, dir, "folder.tex"));
  for (const value of [filename, `${dir}/./body.tex`, `${dir}/../fixture/body.tex`, `${dir}//body.tex`,
    `${dir}\\body.tex`, `${dir}/body.tex:stream.tex`, `${dir}/missing.tex`, `${dir}/folder.tex`,
    `${dir}/body.pdf`, `${dir}/.env.tex`, `${dir}/secret.tex`, `${dir}/credentials/key.tex`,
    `${dir}/tokens.tex`, `${dir}/endpoint.tex`, `${dir}/keys.pem.tex`, `${dir}/password.tex`])
    assert.throws(() => read(value), /unsafe/i);
  fs.symlinkSync(path.dirname(filename), path.join(math, dir, "alias"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => read(`${dir}/alias/body.tex`), /unsafe/i);
  const link = `${dir}/hard.tex`;
  fs.linkSync(filename, path.join(math, link));
  for (const linked of [file, link]) assert.throws(() => read(linked), /unsafe/i);
  fs.unlinkSync(path.join(math, link));
  fs.writeFileSync(filename, Buffer.from([0xc3, 0x28]));
  assert.throws(() => read(file), /UTF-8/);
  fs.truncateSync(filename, 8 * 1024 * 1024 + 1);
  assert.throws(() => read(file), /8 MB/);
} finally {
  fs.rmSync(math, { recursive: true, force: true });
}

const sample = [
  tex`\begin{document}`,
  tex`\begin {theorem*}[Bound for`,
  tex`$\sqrt{\frac{a}{b}}$]\label{thm:bound}`,
  tex`If $x > 0$, % then not this`,
  tex`then \(x^2>0\).`,
  tex`\end{theorem*}% no intervening material`,
  "",
  tex`\begin{proof}[Sketch]`,
  tex`\begin{lemma}Not a source.\end{lemma}`,
  tex`\end{proof}\begin{defn}A 50\% bound.\end{defn}`,
  tex`\begin{prop*}Assume that $P$. Then \[Q.\]\end{prop*}`,
  tex`\begin{cor}\begin{equation}\label{eq}a=b\end{equation}\end{cor}`,
  tex`\begin{lem*}$$f(x)=x$$\end{lem*}\begin{proof*}Done.\end{proof*}`,
  tex`\end{document}`,
];
for (const newline of ["\r\n", "\n", "\r"]) {
  const { records, truncated } = extractStatements(sample.join(newline));
  assert.equal(truncated, false);
  assert.deepEqual(records.map(r => r.kind), ["theorem", "definition", "proposition", "corollary", "lemma"]);
  assert.deepEqual(records[0], { kind: "theorem", name: tex`Bound for $\sqrt{\frac{a}{b}}$`, label: "thm:bound",
    startLine: 2, endLine: 6, statement: tex`If $x > 0$, then \(x^2>0\).`, hypotheses: "$x > 0$",
    conclusion: tex`\(x^2>0\).`, formulas: ["x > 0", "x^2>0"], proof: { startLine: 8, endLine: 10 }, truncated: false });
  assert.deepEqual(records[1], { kind: "definition", name: null, label: null, startLine: 10, endLine: 10,
    statement: tex`A 50\% bound.`, truncated: false });
  assert.equal(records[2].hypotheses, "$P$");
  assert.equal(records[2].conclusion, tex`\[Q.\]`);
  assert.equal(records[3].label, null);
  assert.deepEqual(records[3].formulas, ["a=b"]);
  assert.deepEqual(records[4].formulas, ["f(x)=x"]);
  assert.deepEqual(records[4].proof, { startLine: 13, endLine: 13 });
}

const fake = tex`\begin{lemma}\label{hidden}Fake.\end{lemma}`;
const real = tex`\begin{thm}Real.\end{thm}`;
for (const conditional of [tex`\iftrue${real}\else${fake}\fi`, tex`\iffalse${fake}\else${real}\fi`,
  tex`\ifdefined\unknown${fake}\else${fake}\fi${real}`, tex`\string\begin{lemma}Fake.\string\end{lemma}${real}`])
  assert.deepEqual(extractStatements(conditional).records.map(r => r.statement), ["Real."]);
const filtered = extractStatements(tex`\begin{thm}Before \verb|hidden| \iffalse${fake}\fi
  \begin{example}${fake}\end{example}\begin{proof}${fake}\end{proof}After.\end{thm}`);
assert.deepEqual(filtered, { records: [], truncated: true });
for (const omitted of [tex`\verb|not|`, tex`\verb*!not!`, tex`\Verb+not+`, tex`\lstinline[lang=TeX]!not!`,
  tex`\ifdefined\unknown not\fi`, tex`\begin{proof}not\end{proof}`, tex`\begin{examples*}${fake}\end{examples*}`,
  tex`\begin{example}\begin{proof}not\end{proof}\end{example}`,
  tex`\begin{verbatim}
not
\end{verbatim}
`, tex`\begin{comment}not\end{comment}
`]) {
  const unsafe = tex`\begin{lemma}If $P$, then ${omitted} $Q$.\end{lemma}`;
  const result = extractStatements(unsafe + real);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.records.map(r => r.statement), ["Real."]);
}
for (const env of ["comment", "verbatim*", "Verbatim", "lstlisting", "minted", "hidden"]) {
  const begin = tex`\begin{${env}}`, end = tex`\end{${env}}`;
  const hidden = [begin, `% ${end}`, fake, `quoted ${end}`, fake, `${end} extra`, fake];
  assert.deepEqual(extractStatements(hidden.join("\n")), { records: [], truncated: true });
  assert.deepEqual(extractStatements(`${begin}% ${end}\n${fake}`), { records: [], truncated: true });
  const lines = [...hidden, `  ${end}\t`, real];
  const result = extractStatements(lines.join("\r\n"));
  assert.deepEqual(result.records.map(r => [r.statement, r.startLine]), [["Real.", lines.length]]);
  assert.deepEqual(extractStatements(begin + fake + end), { records: [], truncated: false });
}
for (const end of [tex`\endinput`, tex`\end{document}`]) {
  const lines = [`% ${fake}`, `\\\\${fake.slice(1)}`, tex`\verb*|${fake}|`, tex`\lstinline[lang=TeX]!${fake}!`,
    tex`\newcommand{\demo}{${fake}${end}}`, tex`\def\fake#1{${fake}}`, tex`\iffalse\iftrue${fake}\fi${end}\fi`,
    ...["example", "examples*", "proof", "comment", "verbatim*", "Verbatim", "lstlisting", "minted", "hidden"]
      .map(env => tex`\begin{${env}}${fake}\end{${env}}`),
    tex`\begin{verbatim}`, `% ${end}`, tex`\end{verbatim}`, real, end, fake];
  const { records } = extractStatements(lines.join("\n"));
  assert.deepEqual(records.map(r => [r.statement, r.startLine]), [["Real.", lines.length - 2]]);
}
const proof = tex`\begin{proof}Proof text.\end{proof}`;
for (const gap of ["Interlude.", tex`\label{other}`, tex`\begin{example}A\end{example}`, tex`\verb|text|`])
  assert.equal(extractStatements(real + gap + proof).records[0].proof, undefined);
for (const malformed of [tex`\begin{proof}`, tex`\begin{proof}\begin{align}\end{proof}`, tex`\begin{proof}\endinput\end{proof}`]) {
  const result = extractStatements(real + malformed);
  assert.equal(result.records[0].proof, undefined);
  assert.equal(result.truncated, true);
}
for (const malformed of [tex`\begin{lemma}No end`, tex`\begin{lemma}Bad.\end{lem}`, tex`\begin{thm}\end{thm}`,
  tex`\begin{lemma}Nested ${fake}\end{lemma}`, tex`\begin{lemma}[No end.\end{lemma}`,
  tex`\begin{lemma}{Open.\end{lemma}`, tex`\begin{lemma}Bad.\endinput\end{lemma}`, tex`\iffalse${fake}`,
  tex`\begin{verbatim}${fake}`, tex`\begin{proof}${fake}`, tex`\begin{example}${fake}`]) {
  assert.deepEqual(extractStatements(malformed), { records: [], truncated: true });
}
assert.deepEqual(extractStatements(""), { records: [], truncated: false });
assert.throws(() => extractStatements(null), /bounded/);
const lemma = body => extractStatements(tex`\begin{lemma}${body}\end{lemma}`);
for (const [text, hypothesis, conclusion] of [
  ["Suppose X. Then Y.", "X", "Y."],
  ["Suppose that $x>0$, then $x^2>0$.", "$x>0$", "$x^2>0$."],
  ["Let $n$ be positive.\nThen $n+1$ is positive.", "$n$ be positive", "$n+1$ is positive."],
  [tex`Assume $x\text{ then }y$. Then $Z$.`, tex`$x\text{ then }y$`, "$Z$."],
  ["If X then Y", "X", "Y"],
]) {
  const [record] = lemma(text).records;
  assert.equal(record.hypotheses, hypothesis);
  assert.equal(record.conclusion, conclusion);
}
for (const text of ["If X, then if Y, then Z.", "We assume P.", "Suppose X.", "If X then Y. Then Z.",
  "Suppose X. Then let Y be positive.", "Let X. Suppose Y. Then Z.", "Let X then Y.", "Suppose X. Then .",
  "If X then Y unless Z.", "If X then $y", "If $ $ then Y.", "If $X\\] then Y.", "Suppose X. Then Y; Z.",
  tex`If $x\text{ then }y$ is positive.`, tex`\label{a}\label{b}Suppose X. Then Y.`,
  `Suppose ${"x".repeat(513)}. Then Y.`, `Let X. Then ${"y".repeat(513)}.`]) {
  const [record] = lemma(text).records;
  assert.equal(record.hypotheses, undefined);
  assert.equal(record.conclusion, undefined);
}
const refs = extractStatements([
  tex`\newcommand{\alias}{\ref{macro}}`,
  tex`\begin{theorem}[See \ref{title}]\label{thm:a}`,
  tex`By \ref{thm:b} and \eqref* {eq:c}, % \ref{comment}`,
  tex`\cref{thm:b, prop:d,lem:e} and \Cref{cor:f,`,
  tex`prop:d} apply. \iffalse\ref{hidden}\else\ref{visible}\fi`,
  tex`\string\ref{quoted} \noexpand\ref{ignored} \\ref{escaped} \demo{\ref{argument}}`,
  tex`\end{theorem}`,
  tex`\begin{proof}\ref{proof}\end{proof}`,
].join("\r\n"));
assert.equal(refs.truncated, false);
assert.equal(refs.records.length, 1);
assert.deepEqual(refs.records[0].references, ["thm:b", "eq:c", "prop:d", "lem:e", "cor:f", "visible"]);
assert.equal(refs.records[0].metadataClipped, undefined);
assert.equal(refs.records[0].label, "thm:a");
assert.deepEqual([refs.records[0].startLine, refs.records[0].endLine], [2, 7]);
assert.deepEqual(refs.records[0].proof, { startLine: 8, endLine: 8 });
for (const hidden of [tex`\verb|\ref{fake}|`, tex`\begin{proof}\ref{fake}\end{proof}`,
  tex`\def\ref{fake}`, tex`\newcommand{\demo}{\ref{fake}}`]) {
  assert.deepEqual(lemma(`Suppose X. Then ${hidden} Y.`), { records: [], truncated: true });
}
for (const formatting of [
  tex`\renewcommand{\labelenumi}{\textup{(\roman{enumi})}}`,
  tex`\renewcommand{\arraystretch}{1.2}`,
  tex`\renewcommand{\theenumi}{L\arabic{enumi}}\renewcommand{\labelenumi}{(\theenumi)}`,
  tex`\renewcommand{\theenumi}{L\arabic{enumi}}\renewcommand{\labelenumi}{\textup{(\theenumi)}}`,
  tex`\renewcommand{\labelenumi}{\theenumi.}`,
]) {
  const body = tex`Before ${formatting} see \ref{visible} and $x>0$.`;
  const result = lemma(body);
  assert.equal(result.truncated, false);
  assert.equal(result.records[0].statement, body);
  assert.deepEqual(result.records[0].references, ["visible"]);
  assert.deepEqual(result.records[0].formulas, ["x>0"]);
}
const numbered = lemma(tex`\begin{enumerate}
\renewcommand{\labelenumi}
{\textup{(\roman{enumi})}}
\item Claim.\end{enumerate}`);
assert.equal(numbered.records[0].endLine, 4);
assert.equal(numbered.records[0].references, undefined);
for (const unsafe of [
  tex`\renewcommand{\ref}{\theenumi}`, tex`\renewcommand{\labelenumii}{\theenumi}`,
  tex`\newcommand{\arraystretch}{1.2}`, tex`\let\labelenumi\theenumi`,
  tex`\renewcommand{\arraystretch}{1.2\ref{hidden}}`, tex`\renewcommand{\arraystretch}{1.2pt}`,
  tex`\renewcommand{\arraystretch}{0}`, tex`\renewcommand{\arraystretch}{\theenumi}`,
  tex`\renewcommand{\theenumi}{\theenumi}`, tex`\renewcommand{\theenumi}{NOT\arabic{enumi}}`,
  tex`\renewcommand{\labelenumi}[1]{\theenumi}`, tex`\renewcommand{\labelenumi}{\textup{not}}`,
  tex`\renewcommand{\labelenumi}{\textup{(\roman{other})}}`, tex`\renewcommand{\labelenumi}{\unknown{\theenumi}}`,
  tex`\renewcommand{\labelenumi}{\textup{(\theenumi)\ref{hidden}}}`,
  tex`\renewcommand{\labelenumi}{\theenumi\label{hidden}}`,
  tex`\renewcommand{\labelenumi}{\theenumi $x+y$}`, tex`\renewcommand{\labelenumi}{${fake}}`,
  tex`\renewcommand{\arraystretch}{1.2}\renewcommand{\labelenumi}{\cref{hidden}}`,
  tex`\renewcommand{\labelenumi}{${" ".repeat(128)}\theenumi}`,
]) {
  const result = extractStatements(tex`\begin{lemma}Before ${unsafe} after.\end{lemma}${real}`);
  assert.equal(result.truncated, true, unsafe);
  assert.deepEqual(result.records.map(r => r.statement), ["Real."], unsafe);
}
const keys = Array.from({ length: 16 }, (_, i) => `eq:${i}`);
const full = tex`\Cref{${keys.join(",")}} \ref{eq:0}`;
assert.equal(lemma(full).records[0].metadataClipped, undefined);
const overflow = lemma(full + tex`\ref{extra}`);
assert.deepEqual(overflow.records[0].references, keys);
assert.equal(overflow.records[0].metadataClipped, true);
assert.equal(overflow.records[0].truncated, false);
assert.equal(overflow.truncated, false);
const uncertain = lemma(tex`\ref{a,b} \ref{bad key} \ref{\dynamic} \ref{${"x".repeat(129)}} \eqref{ok}`);
assert.deepEqual(uncertain.records[0].references, ["ok"]);
assert.equal(uncertain.records[0].metadataClipped, true);
const clippedRef = lemma(tex`\ref{yes}${"x".repeat(4082)}\ref{partial}\ref{outside}`).records[0];
assert.deepEqual(clippedRef.references, ["yes"]);
assert.ok(clippedRef.metadataClipped && clippedRef.truncated);
const ambiguous = lemma(tex`\label{a}\label{b}Body.`);
assert.equal(ambiguous.records[0].label, null);
assert.equal(ambiguous.truncated, true);
const big = lemma("x".repeat(1024 * 1024) + "\n");
assert.equal(big.records[0].statement.length, 4096);
assert.equal(big.records[0].endLine, 2);
assert.ok(big.truncated && big.records[0].truncated);
const many = extractStatements(real.repeat(2049));
assert.equal(many.records.length, 2048);
assert.ok(many.truncated);
assert.equal(extractStatements(real.repeat(2048)).truncated, false);
assert.ok(lemma(tex`\begin{align}`.repeat(100)).truncated);
assert.equal(lemma("x".repeat(4096)).truncated, false);
const formulas = Array.from({ length: 32 }, (_, i) => `x_${i}`);
const atLimit = lemma(formulas.map(f => `$${f}$`).join(" ")).records[0];
assert.deepEqual(atLimit.formulas, formulas);
assert.equal(atLimit.metadataClipped, undefined);
const extra = lemma(`Suppose ${atLimit.statement}. Then $a$ and $b$.`);
assert.deepEqual(extra.records[0].formulas, formulas);
assert.equal(extra.records[0].formulaOmittedCount, 2);
assert.equal(extra.records[0].metadataClipped, true);
assert.equal(extra.records[0].conclusion, "$a$ and $b$.");
assert.equal(extra.records[0].truncated, false);
assert.equal(extra.truncated, false);
const exact = "a".repeat(256);
const long = lemma(`$${exact}$ $${"b".repeat(257)}$ $c$`).records[0];
assert.deepEqual(long.formulas, [exact, "c"]);
assert.equal(long.formulaOmittedCount, 1);
assert.equal(long.metadataClipped, true);
assert.equal(long.truncated, false);
const clipped = lemma(`$ok$ ${"x".repeat(4088)}$abc$`).records[0];
assert.deepEqual(clipped.formulas, ["ok"]);
assert.equal(clipped.formulaOmittedCount, 1);
assert.ok(clipped.metadataClipped && clipped.truncated);
console.log("PASS: indexed statement source guards, lexical TeX leads, line provenance, proof adjacency and bounds.");
