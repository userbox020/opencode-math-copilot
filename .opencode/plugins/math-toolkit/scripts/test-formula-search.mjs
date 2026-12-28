import assert from "node:assert/strict";
import test from "node:test";
import { createFormulaSearch } from "../lib/formula-search.js";

const paper = (id, abstract, extra = {}) => ({
  id, title: "Sample", pdf: `${id}.pdf`, family: "001", formalized: false, abstract, sections: [], ...extra,
});
const searchFor = (...manuscripts) => createFormulaSearch({ manuscripts });
const ids = rows => rows.map(row => row.id);
const tex = String.raw;

test("literal before structure, best source per manuscript, stable ties and section locators", () => {
  const heading = "Case $a²+b²=c²$";
  const section = { title: heading, file: "main.tex", line: 19 };
  const find = searchFor(
    paper("z", "For $$u^2+v^2-w^2=0$$ we have a result."),
    paper("b", tex`Case \(r^{2}+s^{2}=t^{2}\).`),
    paper("a", tex`Also \[a^{2} + b^{2} = c^{2}\]`),
    paper("s", "$x²+y²=z²$", { sections: [section, section] }),
  );
  const results = find({ query: "a²+b²=c²" });
  assert.deepEqual(ids(results), ["s", "a", "z", "b"]);
  assert.deepEqual(results[0], {
    id: "s", title: "Sample", pdf: "s.pdf", family: "001", formalized: false,
    field: "section", formula: "a²+b²=c²", match: "literal", file: "main.tex", line: 19, heading,
  });
  assert.equal(results[1].formula, "a^{2} + b^{2} = c^{2}");
  assert.equal(results[2].match, "structure");
  assert.equal(results[2].formula, "u^2+v^2-w^2=0");
  assert.deepEqual(ids(find({ query: "u²+v²−w²=0", limit: 1 })), ["z"]);
  for (const query of ["u²+v²+w²=0", "u²+v²-w²=1", "u²-v²=w²", "u²+u²=w²", "u²+v²≤w²"]) {
    assert.deepEqual(find({ query }), []);
  }
});

test("plain and delimited fields, including nested Markdown in indexed abstracts", () => {
  const formula = tex`X^3+Y^3=\ell Z^3`;
  const find = searchFor(
    paper("math", "For $`" + formula + "`$ we obtain a bound."),
    paper("code", "The cubic `" + formula + "` appears here."),
    paper("title", "", { title: formula }),
    paper("plain", formula),
    paper("section", "", { sections: [{ title: formula, file: "case.tex", line: 5 }] }),
  );
  const hits = find({ query: "$`" + formula + "`$" });
  assert.deepEqual(hits.map(h => h.field), ["abstract", "abstract", "title", "abstract", "section"]);
  assert.ok(hits.every(h => h.formula === formula && h.match === "literal"));
  assert.equal(find({ query: "a³+b³=ℓ c³" }).length, 5);
  assert.deepEqual(find({ query: tex`a³+b³=\lambda c³` }), []);
  assert.deepEqual(find({ query: "a³+b³=c³" }), []);
});

test("mixed notation preserves powers, grouping, signs, constants and functions", () => {
  const find = searchFor(paper("mixed", tex`$\frac{\sin\left(x_{1}\right)}{x+2}\,\cdot y^{3}\leq f(x)$`));
  for (const query of [
    "sin(a₁)/(a+2) × b³ ≤ f(a)",
    tex`\frac{\sin(a_1)}{a+2}\times b^3 <= f(a)`,
    tex`\sin(a_1) ÷ (a+2) · b³ \le f(a)`,
  ]) assert.deepEqual(ids(find({ query })), ["mixed"], query);
  for (const query of [
    "cos(a₁)/(a+2) × b³ ≤ f(a)", "sin(a₁)/(a+2) × b³ ≤ g(a)", "sin(a₁)/(a+2) × b³ ≤ f(b)",
    "sin(a¹)/(a+2) × b³ ≤ f(a)", "sin(a₁)/(2+a) × b³ ≤ f(a)", "sin(a₁)/a+2 × b³ ≤ f(a)",
    "sin(a₁)/(a-2) × b³ ≤ f(a)", "sin(a₁)/(a+3) × b³ ≤ f(a)", "sin(a₁)/(a+2) / b³ ≤ f(a)",
    "sin(a₁)/(a+2) × b³ < f(a)", "sin(a₁)/(a+2) × b³ ≥ f(a)",
  ]) assert.deepEqual(find({ query }), [], query);
});

test("no variable merging or operator erasure; no lexical or cross-fragment fallback", () => {
  const find = searchFor(
    paper("repeat", "$x+y=x$"), paper("distinct", "$a+b=c$"),
    paper("separate", "$x$+$y$=$x$"), paper("broken", "$`x+` `y=x`$"),
    paper("words", "We discuss x+y=x here."), paper("pieces", "`x+` and `y=x`"),
    paper("joined", "", { searchText: "x+y=x", familyTitle: "x+y=x" }),
  );
  assert.deepEqual(ids(find({ query: "u+v=u" })), ["repeat"]);
  assert.deepEqual(ids(find({ query: "u+v=w" })), ["distinct"]);
  for (const query of ["u+v=v", "u+u=v", "x-y=x", "x*y=x", "x+y≠x", "x+y=x+1", "x+y=x+0"]) {
    assert.deepEqual(find({ query }), []);
  }
});

test("scripts and unary signs retain their operand and function scope", () => {
  const find = searchFor(paper("power", tex`$-2\sin x^{-2}$`), paper("outer", tex`$-2\sin(x)^{-2}$`));
  assert.deepEqual(ids(find({ query: "-2sin(α⁻²)" })), ["power"]);
  assert.deepEqual(ids(find({ query: "-2sin(α)⁻²" })), ["outer"]);
  for (const query of ["2sin(α)⁻²", "-2sin(α)²", "-2sin(α)₋₂"]) assert.deepEqual(find({ query }), []);
});

test("calls keep ordered arguments, arity, function names and a shared variable map", () => {
  const find = searchFor(
    paper("tuple", "$f(x,y)$"), paper("repeat", "$f(x,x)$"),
    paper("command", tex`$\kappa(X,K_X)=1$`), paper("nested", "$f(x,g(y,x))=y$"),
  );
  assert.deepEqual(ids(find({ query: tex`f\left(a,b\right)` })), ["tuple"]);
  assert.deepEqual(ids(find({ query: "f(u,u)" })), ["repeat"]);
  assert.deepEqual(ids(find({ query: tex`\kappa(A,B_{A})=1` })), ["command"]);
  assert.deepEqual(ids(find({ query: "f(a,g(b,a))=b" })), ["nested"]);
  for (const query of [
    "g(x,y)", "f(x)", "f(x,y,z)", "f(x y)", "f(x,g(x,y))=y", "f(x,g(y,x))=x",
    tex`\kappa(K_X,X)=1`, tex`\kappa(X,K_Y)=1`, tex`\kappa(X,K_X)=2`, tex`\lambda(X,K_X)=1`,
  ]) assert.deepEqual(find({ query }), [], query);
});

test("two-letter products need algebraic context and retain order and identity", () => {
  const find = searchFor(
    paper("renamed", "$a²+2ab+b²$"), paper("exact", "$x^2+2xy+y^2$"),
    paper("ratio", "$V(cx)/V(x)$"), paper("log", "$ln(x)/ln(y)$"),
    paper("coefficient", "$2xy=1$"), paper("product", "$xy=x+y$"),
  );
  assert.deepEqual(ids(find({ query: "x^2+2xy+y^2" })), ["exact", "renamed"]);
  assert.deepEqual(ids(find({ query: "u²+2u v+v²" })), ["renamed", "exact"]);
  assert.deepEqual(ids(find({ query: "V(dt)/V(t)" })), ["ratio"]);
  assert.deepEqual(ids(find({ query: "V(c x)/V(x)" })), ["ratio"]);
  assert.deepEqual(ids(find({ query: "2a b=1" })), ["coefficient"]);
  assert.deepEqual(ids(find({ query: "a b=a+b" })), ["product"]);
  assert.deepEqual(ids(find({ query: tex`\ln(a)/\ln(b)` })), ["log"]);
  for (const query of [
    "x²+2yx+y²", "x²+2xx+y²", "x²-2xy+y²", "x²+2xy+z²", "x²+2ln+y²",
    "V(xc)/V(x)", "V(xx)/V(x)", "V(c x)/V(y)", "W(cx)/W(x)", "V(c)/V(x)", "V(c,x)/V(x)",
  ]) assert.deepEqual(find({ query }), [], query);
});

test("literal script markers preserve script position, sign and scripted calls", () => {
  const find = searchFor(paper("index", "$c_*$"), paper("pullback", "$f^*L$"), paper("plus", "$P^+(n)$"));
  assert.deepEqual(ids(find({ query: "a_{*}" })), ["index"]);
  assert.deepEqual(ids(find({ query: "f^{*} M" })), ["pullback"]);
  assert.deepEqual(ids(find({ query: tex`P^{+}\left(k\right)` })), ["plus"]);
  for (const query of [
    "c^*", "c_+", "c_i", "f_*L", "f*L", "f^*f", "f^*(L)", "P_+(n)", "P^-(n)", "P^*(n)", "Q^+(n)", "P^+(n,m)",
  ]) assert.deepEqual(find({ query }), [], query);
});

test("malformed, trivial, prose and unbounded expressions fail closed", () => {
  const bad = [
    "", "x", "42", "+", "(x)", "x+", "=x", "x==y", "x^", "x^^2", "x+*y", "x++y", "x+()", "x+(y]",
    "x^{2", "x^2}", "x$+y", "$x+y", "$x+y$$", "$x$+$y$", "x 12 34", "theorem", "the sum x+y",
    "first+second", "x; y", tex`\frac{x}`, tex`\left(x+y)`, tex`x\bad!+y`, "x+y" + " ".repeat(254),
    "f()", "f(,x)", "f(x,)", "f(x,,y)", "f(x,+)", "f(x,y]", "f((x,y))", "(x,y)", "x,y",
    "xy", "if x+y", "if i+f", "2 is 1+1", "x is y", "we+go", "by(x)", "x²+2xyz+y²", "x^+2", "x^+y", "x^**y",
    "x^++y", "x_*_1", "x^*^2", "x^{**}", "x_*(", "x_*/", tex`x^\cdot`,
  ];
  const find = searchFor(...bad.map((text, i) => paper(String(i), text)), paper("ok", "$x+y$"),
    paper("long", "a".repeat(50000) + "$x+y$"), paper("truncated", "$x+" + " ".repeat(50000) + "y$"));
  for (const query of [...bad, null, 12, undefined]) assert.deepEqual(find({ query }), [], String(query));
  assert.deepEqual(ids(find({ query: "x+y" })), ["ok"]);
});

test("lazy index, independent filters, bounded results and isolated JSON leads", () => {
  let builds = 0;
  const papers = Array.from({ length: 25 }, (_, i) => paper(String(i), "$x^2+1$", {
    formalized: i % 2 === 0, family: i > 20 ? "002" : "001",
  }));
  const find = createFormulaSearch({ get manuscripts() { builds++; return papers; } });
  assert.equal(builds, 0);
  const query = "u²+1";
  const rows = find({ query });
  assert.equal(rows.length, 8);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), rows);
  rows[0].title = rows[0].formula = "changed";
  rows.pop();
  assert.equal(find({ query, limit: 100 }).length, 20);
  assert.deepEqual(ids(find({ query, limit: 0 })), ["0"]);
  assert.deepEqual(ids(find({ query, accept: m => m.formalized && m.family === "002" })), ["22", "24"]);
  assert.deepEqual(find({ query, accept: () => false }), []);
  assert.equal(find({ query })[0].formula, "x^2+1");
  assert.equal(papers[0].title, "Sample");
  assert.equal(builds, 1);
});

test("nested TeX, implicit products and indexed algebraic geometry notation", () => {
  const find = searchFor(
    paper("field", tex`$\mathbb F_\ell^\times$`),
    paper("map", tex`$f:X\to Z$`),
    paper("line", "$K_X+mL$"),
    paper("nested", tex`$\frac{\sqrt{1+\frac{x^2}{y+1}}}{2(x+y)}$`),
    paper("section", tex`$H^0(X,\mathcal O_X)=k$`),
    paper("norm", tex`$\|qx-\gamma\|\lt \psi(q)$`),
    paper("interval", tex`$\psi:\mathbb N\to[0,\infty)$`),
    paper("op", tex`$\mathop{\mathrm{Pic}}\nolimits (X)_{\mathbb Q}$`),
    paper("root", tex`$\sqrt[3]{\frac{x+1}{x-1}}$`),
    paper("implicit", "$2xy$"),
  );
  for (const [query, id] of [
    [tex`\mathbb{F}_{ℓ}^{\times}`, "field"], ["f:A→B", "map"], ["K_{X}+m*L", "line"],
    ["sqrt(1+a²/(b+1))/(2*(a+b))", "nested"], [tex`H^0(Y,\mathcal{O}_{Y})=k`, "section"],
    [tex`‖q*x-\gamma‖<\psi(q)`, "norm"], [tex`\psi:ℕ→[0,∞)`, "interval"],
    [tex`\operatorname{Pic}(Y)_{ℚ}`, "op"],
    [tex`\sqrt[3]{(t+1)/(t-1)}`, "root"], ["2*a*b", "implicit"],
  ]) assert.deepEqual(ids(find({ query })), [id], query);
  for (const query of [
    tex`\mathbb Q_\ell^\times`, tex`\mathbb F_\ell^*`, tex`\mathbf F_\ell^\times`,
    "g:X→Z", "f:Z→X", "K_X+Lm", "K_X+mX", "K_X-mL", "sqrt(1+a²/(b+1))/2*(a+b)",
    tex`H^1(Y,\mathcal{O}_Y)=k`, tex`|qx-\gamma|<\psi(q)`, tex`\psi:ℕ→[0,∞]`,
  ]) assert.deepEqual(find({ query }), [], query);
});

test("indexed TeX operators, cardinal scripts, binomials and sized delimiters retain literal hits", () => {
  const formulas = [
    tex`h(k)\ll k^2/(\log\log(3k))^2`,
    tex`\mathbb U_{\mathbb Q}^{\oplus2}\perp\langle-1\rangle^4`,
    tex`P=\mathbb U\oplus D_8(-1)\oplus D_4(-1)`,
    tex`K_Y+\Delta\sim_{\mathbb Q}f^*L`, tex`K_X+B\sim_{\mathbb Q}0`,
    tex`X\times\mathbb A^1\cong\mathbb A^5`, tex`X\not\cong\mathbb A^4`,
    tex`3\binom{10^{60}}3`, tex`O(n(\lg n)^{1-\kappa})`,
    tex`\beth_{\omega_2}`, tex`\beth_{(2^{\aleph_0})^+}`,
    tex`\mathbb C^{10}\otimes\mathbb C^{10}`, tex`L_{T(2)}X\simeq L_{K(2)}X`,
    tex`Z\oplus_\infty c_0`, tex`\exp\!\bigl(c(\log N)^2/(\log\log N)^2\bigr)`,
  ];
  const find = searchFor(...formulas.map((q, i) => paper(String(i), "$`" + q + "`$")));
  for (const [i, query] of formulas.entries()) {
    const [hit] = find({ query: "`" + query + "`" });
    assert.equal(hit?.id, String(i), query);
    assert.equal(hit.match, "literal");
  }
  assert.deepEqual(ids(find({ query: tex`3\binom{10^{60}}{3}` })), ["7"]);
  assert.deepEqual(ids(find({ query: tex`X\ncong\mathbb A^4` })), ["6"]);
  for (const query of [
    tex`h(k)<k^2/(\log\log(3k))^2`, tex`\mathbb U_{\mathbb Q}^{2}\perp\langle-1\rangle^4`,
    tex`\mathbb U_{\mathbb Q}^{\oplus2}\perp(-1)^4`, tex`K_X+B\sim_{\mathbb R}0`,
    tex`X\cong\mathbb A^4`, tex`3\binom{3}{10^{60}}`, tex`O(n(\ln n)^{1-\kappa})`,
    tex`\aleph_{\omega_2}`, tex`\mathbb C^{10}\times\mathbb C^{10}`, tex`L_{T(2)}X\sim L_{K(2)}X`,
    tex`Z\oplus c_0`, tex`Z\oplus_2 c_0`, tex`Z+\infty c_0`,
  ]) assert.deepEqual(find({ query }), [], query);
});

test("new TeX commands require complete operands and matched grouping", () => {
  const bad = [
    tex`x\otimes`, tex`\oplus x`, tex`x\sim_{\mathbb Q}`, tex`x\not y`, tex`x\not\cong`,
    tex`x\oplus_{}y`, tex`x^{\oplus}`, tex`x^{\oplus2+}`, tex`\beth_{}`, tex`\binom{n}`,
    tex`\binom{}{2}`, tex`\lg`, tex`\bigl(x+y)`, tex`\bigl(x+y\right)`, tex`\bigl[x+y\bigr)`,
    tex`\langle x+y)`, tex`\langle x,\rangle`, tex`x\unknownsymbol y`,
  ];
  const find = searchFor(...bad.map((q, i) => paper(String(i), `$${q}$`)));
  for (const query of bad) assert.deepEqual(find({ query, subexpression: true }), [], query);
});

test("binders scope the body, not their own limits, and preserve free references", () => {
  const find = searchFor(
    paper("sum", tex`$\sum_{i=1}^{n} a_i^2$`),
    paper("product", tex`$\prod_{k\in I}(1+x_k)$`),
    paper("dependent", tex`$\sum_{i=1}^n\prod_{j=1}^i f(i,j,n)$`),
    paper("integral", tex`$\int_{0}^{x} f(t,x)\,dt$`),
    paper("nested", tex`$\int_0^1\int_0^x g(x,y)\,dy\,dx$`),
  );
  for (const [query, id] of [
    ["∑_{j=1}^n a_j²", "sum"], [tex`\sum^{n}_{k=1} a_{k}^{2}`, "sum"],
    ["∏_{j∈I}(1+x_j)", "product"], [tex`\sum_{s=1}^n \prod_{t=1}^s f(s,t,n)`, "dependent"],
    [tex`∫_0^x f(u,x)\,\mathrm{d}u`, "integral"],
    [tex`\int_0^1\int_0^u g(u,v)dv du`, "nested"],
  ]) {
    const rows = find({ query });
    assert.deepEqual(ids(rows), [id], query);
    assert.equal(rows[0].match, "structure");
  }
  for (const query of [
    "∑_{j=0}^n a_j²", "∏_{j=1}^n a_j²", "∑_{j=1}^n a_i²", "∑_{j=1}^n j_j²",
    "∑_{n=1}^n a_n²", "∑_{n=1}^i a_n²",
    "∑_{s=1}^n ∏_{t=1}^t f(s,t,n)", "∑_{s=1}^n ∏_{t=1}^s f(t,s,n)",
    "∑_{s=1}^n ∏_{t=1}^s f(s,t,t)", "∑_{s=1}^n ∏_{s=1}^s f(s,s,n)",
    "∫_0^x f(x,x)dx", "∫_0^x f(u,y)du", "∫_x^0 f(u,x)du", "∫_0^1∫_0^v g(u,v)dv du",
  ]) assert.deepEqual(find({ query }), [], query);
});

test("derivative kind, variable, order, primes and function identity are retained", () => {
  const find = searchFor(
    paper("ordinary", tex`$\frac{d}{dx}f(x)$`), paper("partial", tex`$\frac{\partial^2 f}{\partial x^2}$`),
    paper("prime", "$g'(x)$"), paper("simple", tex`$\frac{dh}{dt}$`),
    paper("power", tex`$\frac{d}{dx}x^3$`), paper("subscript", tex`$\partial_x f(x,y)$`),
  );
  assert.deepEqual(ids(find({ query: "d/dt f(t)" })), ["ordinary"]);
  assert.deepEqual(ids(find({ query: tex`\frac{d f(u)}{du}` })), ["ordinary"]);
  assert.deepEqual(ids(find({ query: "∂²f/∂y²" })), ["partial"]);
  assert.deepEqual(ids(find({ query: "g′(t)" })), ["prime"]);
  assert.deepEqual(ids(find({ query: tex`g^{\prime}(t)` })), ["prime"]);
  assert.deepEqual(ids(find({ query: "dh/dx" })), ["simple"]);
  assert.deepEqual(ids(find({ query: "d/du u³" })), ["power"]);
  assert.deepEqual(ids(find({ query: tex`\frac{\partial f(x,y)}{\partial x}` })), ["subscript"]);
  for (const query of ["d/dx f(y)", "d/dx g(x)", "∂f/∂x", "∂²g/∂x²", "g(x)", "g''(x)", "df/dx", "d²f/dx²"]) {
    assert.deepEqual(find({ query }), [], query);
  }
});

test("matrices preserve dimensions, repeated variables, cell and row order", () => {
  const find = searchFor(
    paper("square", tex`$\begin{pmatrix}a&b\\c&d\end{pmatrix}$`),
    paper("row", tex`$\begin{matrix}a&b&c&d\end{matrix}$`),
    paper("repeat", tex`$\begin{bmatrix}x&x\\y&1\end{bmatrix}$`),
  );
  assert.deepEqual(ids(find({ query: tex`\begin{bmatrix}p&q\\r&s\end{bmatrix}` })), ["square"]);
  assert.deepEqual(ids(find({ query: "[[a,b],[c,d]]" })), ["square"]);
  assert.deepEqual(ids(find({ query: "[[a,b,c,d]]" })), ["row"]);
  assert.deepEqual(ids(find({ query: tex`\begin{pmatrix}p&p\\q&1\end{pmatrix}` })), ["repeat"]);
  for (const query of [
    tex`\begin{matrix}b&a\\c&d\end{matrix}`, tex`\begin{matrix}c&d\\a&b\end{matrix}`,
    tex`\begin{vmatrix}a&b\\c&d\end{vmatrix}`, tex`\begin{matrix}a\\b\\c\\d\end{matrix}`,
    tex`\begin{matrix}x&y\\x&1\end{matrix}`,
  ]) assert.deepEqual(find({ query }), [], query);
});

test("subexpression is opt-in, local to AST nodes, and always ranks after full hits", () => {
  const find = searchFor(
    paper("nested", tex`$\frac{1}{x-y}$`), paper("renamed", "$h(a-b)$"), paper("full", "$u-v$"),
    paper("also", "$f(x-y)$", { title: "$x−y$" }), paper("raw", "$x-y$"), paper("reverse", "$h(y-x)$"),
    paper("window", "$z+x-y$"), paper("split", "$x$-$y$"), paper("lexical", "$z+x-y^2$"),
  );
  const query = "x-y";
  assert.deepEqual(ids(find({ query })), ["raw", "also", "full"]);
  const hits = find({ query, subexpression: true });
  assert.deepEqual(ids(hits), ["raw", "also", "full", "nested", "renamed"]);
  assert.deepEqual(hits.map(hit => hit.match), ["literal", "literal", "structure", "subexpression", "subexpression"]);
  assert.equal(hits[3].formula, tex`\frac{1}{x-y}`);
  assert.deepEqual(ids(find({ query, subexpression: true, accept: m => m.id === "renamed", limit: 1 })), ["renamed"]);
  assert.deepEqual(ids(find({ query })), ["raw", "also", "full"]);
});

test("only complete marked opaque syntax gets literal fallback; malformed or oversized inputs fail closed", () => {
  const opaque = tex`\ell\equiv4,7,8\pmod9`;
  const limit = tex`\lim_{x\to0}\frac{\sin x}{x}`;
  const bad = [
    tex`\sum_{i=1}^n`, tex`\sum_{i=}^n i`, tex`\sum_{i=1}^{n i`, tex`\sum_{i=1}^n^2 i`,
    tex`\int_0^1 f(x)`, tex`\int_0^1 f(x)\,d`, tex`\frac{d^2 f}{dx}`, tex`\lim_{x\to}f(x)`,
    tex`\begin{matrix}1&2\\3\end{matrix}`, tex`\begin{matrix}1&\\2&3\end{matrix}`,
    tex`\begin{matrix}x&y\end{pmatrix}`, tex`\begin{matrix}1&2&3&4&5&6&7&8&9\end{matrix}`,
    "[[a,b],[c]]", "[[a,b],[]]", "[[a,b],[c,d],]",
    tex`\mathbb{F`, tex`\frac{x}{\sqrt{}}`, tex`\mathop{\mathrm{Pic}}(X`, tex`\ell\equiv4,,7\pmod9`,
    tex`\ell\equiv4,7\pmod`, "if x+y", "x+y and z", "(".repeat(40) + "x+y" + ")".repeat(40),
    tex`\left|x+y|`, tex`\lvert x+y\rVert`, tex`\left(x+y\right]`, tex`\sqrt[3]{}`,
    "x+".repeat(80) + "y", "x".repeat(255), "f(".repeat(40) + "x" + ")".repeat(40),
  ];
  const find = searchFor(paper("marked", `$${opaque}$`), paper("plain", opaque), paper("limit", `$${limit}$`),
    ...bad.map((text, i) => paper(String(i), `$${text}$`)));
  assert.deepEqual(ids(find({ query: opaque })), ["marked"]);
  assert.deepEqual(ids(find({ query: limit })), ["limit"]);
  assert.deepEqual(find({ query: opaque.replace("4,", "4, ") }), []);
  assert.deepEqual(find({ query: tex`\frac{\sin x}{x}`, subexpression: true }), []);
  for (const query of bad) assert.deepEqual(find({ query, subexpression: true }), [], query);
});
