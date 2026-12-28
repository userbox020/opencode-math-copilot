import assert from "node:assert/strict";
import test from "node:test";
import { compute } from "../lib/compute.js";
import { construct } from "../lib/construct.js";
import { counterexample } from "../lib/counterexample.js";
import { discoverCertificate } from "../lib/discover-certificate.js";
import { eliminateSystem } from "../lib/eliminate-system.js";
import { exactDomain } from "../lib/exact-domain.js";
import { explainResolution } from "../lib/explain-resolution.js";
import { obligations } from "../lib/obligations.js";
import { prepareProblem } from "../lib/problem.js";
import { system } from "../lib/system.js";

function explain(evidence, extra = {}) {
  const targetStatus = extra.targetStatus ?? evidence.targetStatus ?? "established";
  const result = explainResolution({
    status: targetStatus, targetStatus, chainStatus: "not_supplied",
    variables: evidence.variables ?? [evidence.variable ?? "x"],
    claim: evidence.expression ?? evidence.claim, domain: "real", quantifier: evidence.quantifier ?? "solve",
    assumptions: evidence.assumptions ?? [], exclusions: evidence.exclusions ?? [], method: evidence.method,
    goals: [], attempts: [], unresolved: [], rechecked: evidence.rechecked ?? true, evidence, ...extra,
  });
  assert.equal(typeof result, "string");
  assert.ok(Buffer.byteLength(result) <= 7000);
  assert.doesNotMatch(result, /\[object Object\]|\bundefined\b(?!\.| for every real value| cells)/);
  return result;
}

function paired(input) {
  const run = report => JSON.parse(compute({}, { operation: "resolve", ...input, report })).result;
  const full = run("evidence"), brief = run("brief");
  assert.equal(full.targetStatus, "established");
  assert.equal(brief.solution, full.solution);
  assert.deepEqual(brief.evidence.roots, full.evidence.roots);
  assert.deepEqual(brief.evidence.rootPolynomial, full.evidence.rootPolynomial);
  assert.ok(Buffer.byteLength(full.solution) <= 7000);
  return full;
}

test("checked reductions retain the original comparison, guards, boundaries and exact union", () => {
  const text = explain(construct({ expression: "(x^2-2)/x>=0" }));
  assert.match(text, /^1\. .*?\(x\^2-2\)\/x>=0/);
  assert.match(text, /x != 0/);
  assert.match(text, /x\^3 - 2\*x >= 0/);
  assert.match(text, /root of x\^3 - 2\*x = 0: r1 in \(.+?\); r3 in \(.+?\)/);
  assert.match(text, /Rechecked all 7 cells/);
  assert.match(text, /Final answer: x in \[r1, 0\) ∪ \[r3, \+infinity\)/);
  const holes = explain(construct({ expression: "(x-1)/(x-1)=1" }));
  assert.match(holes, /\(-infinity, 1\) ∪ \(1, \+infinity\)/);
  const repeated = explain(construct({ expression: "9x^2-6x+1=0" }));
  assert.match(repeated, /Discriminant 0/);
  assert.match(repeated, /factor \(3\*x - 1\)\^2/);
  assert.match(repeated, /Final answer: x in \{1\/3\}/);
  const absolute = explain(construct({ expression: "abs(x)<=2", assumptions: ["x>0"] }));
  assert.match(absolute, /R = 2\. If R < 0/);
  assert.match(absolute, /Final answer: x in \(0, 2\]/);
});

test("compact isolators scale both bounds exactly, never a rational cut or a root ID", () => {
  const q = 2n ** 60n;
  const roots = [
    { id: "r1", lower: [String(1n - 3n * q / 2n), String(q)], upper: [String(-q / 2n - 1n), String(q / 2n)] },
    { id: "r2", point: [2, 6] },
    { id: "r3", lower: [4, 3], upper: [143, 101] },
  ];
  const text = explain({ expression: "(3*x-1)*(x^2-2)=0", roots, rootPolynomial: ["3", "-1", "-6", "2"],
    solutionCells: roots.map(({ id }) => ({ kind: "root", root: id })) });
  assert.match(text, /r1 in \(-1729382256910270463,-1152921504606846978\)\/2\^60/);
  assert.match(text, /r2=1\/3/);
  assert.match(text, /r3 in \(4\/3, 143\/101\)/);
  assert.match(text, /Final answer: x in \{r1\} ∪ \{1\/3\} ∪ \{r3\}/);
});

test("dense cut polynomials retain every coefficient in descending powers", () => {
  const rootPolynomial = [...Array(19).fill("1"), "-20"];
  const text = explain({ expression: `${rootPolynomial.slice(0, -1).map((_, i) => `x^${19 - i}`).join("+")}=20`,
    rootPolynomial, roots: [{ id: "r1", lower: [1, 1], upper: [2, 1] }], solutionCells: [{ kind: "root", root: "r1" }] });
  assert.ok(text.includes(`[${rootPolynomial.join(",")}] (descending powers of x)`));
  assert.match(text, /r1 in \(1, 2\)/);
  assert.match(text, /Final answer: x in \{r1\}/);
});

function solve(constraints) {
  const variables = ["x", "y"];
  return explain(system({ variables, constraints }), { claim: constraints });
}

test("system coordinates, basis, witness-only scope and contradictions use exact checked data", () => {
  assert.match(solve(["2x=1", "3y=-1"]), /Unique solution: \(x, y\) = \(1\/2, -1\/3\)/);
  assert.match(solve(["2x+y=1"]), /\(1\/2, 0\) \+ t1\*\(-1\/2, 1\), with independent real parameters/);
  const feasible = solve(["x>0", "2x<1", "y=0"]);
  assert.match(feasible, /Feasible: \(x, y\) = \(1\/4, 0\)/);
  assert.match(feasible, /not a complete solution set/);
  const infeasible = solve(["x>0", "x<=0"]);
  assert.match(infeasible, /multipliers .* give 0 < 0/);
  assert.match(infeasible, /No real solution/);
});

test("nonlinear systems preserve graphs, branch indexing and isolators", () => {
  const graph = solve(["y=x^2", "y=2"]);
  assert.match(graph, /root of x\^2 - 2 = 0/);
  assert.match(graph, /y = x\^2, x in \{r1\} ∪ \{r2\}/);
  const split = solve(["x*y=0", "x+y>=0"]);
  assert.match(split, /If x = 0: x = 0, y in \[0, \+infinity\)/);
  assert.match(split, /If x != 0: y = 0, x in \(0, \+infinity\)/);
});

test("rational elimination retains graph holes or gives the exact tuples in variable order", () => {
  const variables = ["x", "y"];
  const graph = eliminateSystem({ variables, constraints: ["x*y=1"] });
  assert.match(explain(graph), /Final answer: y = 1\/x, x in \(-infinity, 0\) ∪ \(0, \+infinity\)/);
  const finite = eliminateSystem({ variables, constraints: ["x*y=1", "y^2=4"] });
  assert.equal(finite.tuples.length, 2);
  const text = explain(finite, { attempts: [
    { method: "system", status: "unsupported", reason: "No constant pivot.", rechecked: false },
    { method: "rational_substitution", status: "solved", backtrackedFrom: "system", selected: true, rechecked: true },
  ] });
  assert.match(text, /system \(unsupported\): No constant pivot\. Fallback: tried rational_substitution/);
  assert.match(text, /Final answer: \(x, y\) in \{\(-1\/2, -2\), \(1\/2, 2\)\}/);
  assert.doesNotMatch(explain(finite, { targetStatus: "incomplete" }), /\(-1\/2, -2\)|Final answer: y =/);
});

test("replayed rational projections connect each guarded substitution to its answers", () => {
  const variables = ["x", "y"];
  const evidence = eliminateSystem({ variables, constraints: ["x^2+y^2=25", "x*y=12"] });
  const text = explain(evidence);
  assert.match(text, /y=12\/x.*\n\d+\. After substitution, solve x\^2\+\(12\/x\)\^2=25 for x when x!=0\.\n\d+\. Rebuilt/);
  assert.match(text, /Final answer: \(x, y\) in \{\(-4, -3\), \(-3, -4\), \(3, 4\), \(4, 3\)\}/);
  const unchecked = explain({ ...evidence, rechecked: false }, { targetStatus: "incomplete" });
  assert.doesNotMatch(unchecked, /After substitution|Rechecked each rational tuple|Final answer: \(x, y\)/);
  const split = explain(eliminateSystem({ variables, constraints: ["x*y=x", "x+y=1"] }));
  assert.match(split, /solve x\+\(x\/x\)=1 for x when x!=0\./);
  assert.match(split, /solve \(0\)\+y=1 for y when x=0\./);
});

test("exact witnesses and counterexamples are distinct from a bounded miss", () => {
  const problem = { variables: ["x"], domain: "real", claim: "x^2=2", quantifier: "exists" };
  assert.match(explain(obligations({ problem })), /Existence established: x = r1/);
  const bad = { ...problem, quantifier: "forall", claim: "x^2!=2" };
  const proof = explain(obligations({ problem: bad }));
  assert.match(proof, /root of x\^2 - 2 = 0/);
  assert.match(proof, /Refuted: at x = r1/);
  const exact = explain(counterexample({ problem: bad }), { ...bad, targetStatus: "refuted" });
  assert.match(exact, /unique root of x\^2 - 2 = 0 in \(.+, .+\)/);
  const miss = explain(counterexample({ problem: bad, ranges: [[-2, 2]] }), { ...bad, targetStatus: "incomplete" });
  assert.match(miss, /5 integer tuples/);
  assert.match(miss, /unrestricted claim remains open/);
  const pair = { ...bad, variables: ["x", "y"], claim: "2x!=y", assumptions: ["y=1"] };
  const tuple = explain(counterexample({ problem: pair }), { ...pair, targetStatus: "refuted" });
  assert.match(tuple, /at \(x, y\) = \(1\/2, 1\)/);
  assert.match(tuple, /49 integer tuples .* 16 additional samples/);
});

test("certificates show the identity, nonnegativity and strictness witness", () => {
  const expression = "x^2+1>0";
  const text = explain(discoverCertificate({ expression }), { quantifier: "forall" });
  assert.match(text, /Exact expansion gives .+\*P = .+\^2/);
  assert.match(text, /strictly positive: nonzero constant/);
  const equality = discoverCertificate({ expression: "x+y=2", assumptions: ["x+y=2"] });
  const identity = explain(equality, { variables: ["x", "y"], quantifier: "forall" });
  assert.match(identity, /Assumption 1 gives x = /);
  assert.match(identity, /numerator .* is zero/);
});

test("certificate monomials use explicit products and grouped powers", () => {
  const evidence = discoverCertificate({ expression: "x^2*y^4>=0" });
  const text = explain(evidence, { variables: ["x", "y"], quantifier: "forall" });
  assert.match(text, /P = x\^2\*y\^4\./);
  assert.match(text, /\(x\*y\^2\)\^2/);
  assert.doesNotMatch(text, /xxyyyy|xyy/);
});

test("all checked parameter cases appear, including degenerate ones", () => {
  const evidence = {
    variable: "x", parameter: "a", rechecked: true, expression: "a*x=0", roots: [{ id: "r1", point: ["0", "1"] }],
    derivation: [{ rule: "collect_coefficients", reason: "Collect the coefficients.", A: "0", B: "a", C: "0", checked: true }],
    branches: [
      { condition: "a < 0", kind: "one", solutions: ["0"], reason: "Divide by a.", checked: true },
      { condition: "a = 0", kind: "all", solutions: [], reason: "Identity.", checked: true },
      { condition: "a > 0", kind: "one", solutions: ["0"], reason: "Divide by a.", checked: true },
    ],
  };
  const text = explain(evidence, { variables: ["x", "a"] });
  assert.match(text, /A = 0, B = a, C = 0/);
  assert.match(text, /a < 0: \{0\}.*\na = 0: all real values.*\na > 0: \{0\}/);
  evidence.branches[1].checked = false;
  assert.match(explain(evidence, { targetStatus: "incomplete" }), /no complete answer/);
});

test("parameter regions are sets, not lists of individual points", () => {
  const evidence = {
    variable: "x", parameter: "a", expression: "x/a>0", rechecked: true,
    branches: [
      { condition: "a < 0", kind: "interval", set: "(-infinity, 0)", checked: true },
      { condition: "a = 0", kind: "undefined", set: "undefined for every real value", checked: true },
      { condition: "a > 0", kind: "interval", set: "(0, +infinity)", checked: true },
    ],
  };
  const text = explain(evidence);
  assert.match(text, /a < 0: \(-infinity, 0\)\na = 0: undefined for every real value\na > 0: \(0, \+infinity\)/);
  const holes = explain({ ...evidence, expression: "(x-a)/(x-a)=1", branches: [
    { condition: "all a", kind: "except", set: "all real values except a", solutions: ["all real values except a"], checked: true },
  ] });
  assert.match(holes, /all a: all real values except a/);
  assert.doesNotMatch(explain(evidence, { targetStatus: "incomplete" }), /Solutions for x/);
});

test("universal domain evidence distinguishes a tuple, an exact nonempty proof and an open goal", () => {
  const problem = { quantifier: "forall", variables: ["x", "y"], claim: "x^2+y^2>=0" };
  const check = (feasibility, status = "established") => explain({ rechecked: true }, {
    ...problem, targetStatus: status, goals: [{ id: "domain", status: status === "established" ? status : "open",
      feasibility, reason: feasibility.reason }],
  });
  const feasible = { method: "linear", status: "feasible", rechecked: true, reason: "Nonemptiness only." };
  assert.match(check({ ...feasible, tuple: [[3, 2], [-1, 3]] }), /Domain \(linear\): Nonemptiness only\. \(x, y\) = \(3\/2, -1\/3\)/);
  const proof = check({ ...feasible, method: "independent_real_cells", proof: { axes: ["unused".repeat(2000)] } });
  assert.match(proof, /Domain \(independent_real_cells\): Nonemptiness only\./);
  assert.doesNotMatch(proof, /unused|\(x, y\) =/);
  const empty = check({ status: "infeasible", method: "linear_split", rechecked: true, reason: "No eligible real assignment." }, "incomplete");
  assert.match(empty, /Domain \(linear_split\): infeasible/);
  assert.match(empty, /No eligible real assignment/);
  assert.doesNotMatch(empty, /holds for every/);
  const open = check({ status: "unknown", method: "exact_domain", rechecked: false, reason: "Domain undecided.", tuple: [[1, 1], [1, 1]] }, "incomplete");
  assert.match(open, /Domain undecided.*\nFinal answer: Incomplete/);
  assert.doesNotMatch(open, /Domain \(|\(1, 1\)|holds for every/);
});

test("independent domain cells give one exact assignment, not a universal conclusion", () => {
  const problem = { quantifier: "forall", domain: "real", variables: ["x", "y"], claim: "x^2+y^2>=0", assumptions: ["x^2=2", "y=0"] };
  const feasibility = exactDomain(prepareProblem(problem));
  assert.equal(feasibility.status, "feasible");
  assert.ok(feasibility.proof.axes);
  const render = check => explain({ rechecked: false }, {
    ...problem, targetStatus: "incomplete", goals: [{ id: "domain", status: "established", feasibility: check }],
  });
  const text = render(feasibility);
  assert.match(text, /One assignment: x = the unique root of x\^2 - 2 = 0 in \(.+?, .+?\); y = 0\./);
  assert.match(text, /Nonemptiness only/);
  assert.match(text, /Final answer: Incomplete/);
  assert.doesNotMatch(text, /holds for every/);
  assert.doesNotMatch(render({ ...feasibility, rechecked: false }), /One assignment|unique root/);
  assert.doesNotMatch(render({ ...feasibility, proof: { axes: feasibility.proof.axes.slice(0, 1) } }), /One assignment/);
});

test("compound and dependent reductions use only checked reasons, not nested evidence", () => {
  const evidence = {
    expression: "sqrt(x)+sqrt(x)=2", exclusions: ["x >= 0"], rechecked: true,
    derivation: [
      { rule: "compound", checked: true, reason: "Combine to obtain 2*sqrt(x)=2." },
      { rule: "dependent", checked: true, reason: "Both sides are nonnegative; squaring gives x=1.", result: { graph: "nested" } },
      { rule: "proposed", checked: false, reason: "Unchecked reduction." },
    ],
    reductions: [{ reason: "nested".repeat(2000) }], roots: [{ id: "r1", point: [1, 1] }],
    solutionCells: [{ kind: "root", root: "r1" }],
  };
  const text = explain(evidence);
  assert.match(text, /Combine to obtain 2\*sqrt\(x\)=2\.\n\d+\. Both sides are nonnegative; squaring gives x=1\./);
  assert.doesNotMatch(text, /nested|Unchecked reduction/);
  assert.match(text, /Final answer: x in \{1\}/);
  const open = explain(evidence, { targetStatus: "incomplete", unresolved: ["dep:1: Missing premise."],
    goals: [{ id: "dep:1", status: "open", reason: "Missing premise." }] });
  assert.equal(open.match(/Missing premise/g)?.length, 1);
  assert.match(open, /Final answer: Incomplete/);
  const failed = explain({ expression: evidence.expression, status: "unsupported", rechecked: false }, {
    targetStatus: "unsupported", attempts: [
      { method: "dependent_solve", status: "unsupported", reason: "Cannot isolate the radical." },
      { method: "compound_solve", status: "unsupported", backtrackedFrom: "dependent_solve" },
    ],
  });
  assert.match(failed, /Cannot isolate the radical\. Fallback: tried compound_solve/);
  assert.match(failed, /Final answer: Unsupported: no conclusion/);
  assert.doesNotMatch(failed, /Rechecked|established|No solution/);
});

test("compound sign columns identify branches, not unconditional requirements", () => {
  const reason = "If W < 0 the sum is strictly larger.";
  const guard = "Require each radicand to be nonnegative.";
  const text = explain({
    method: "compound_solve", expression: "sqrt(x)+sqrt(1)>-1", exclusions: ["x >= 0"], rechecked: true,
    derivation: [
      { rule: "original_domain", checked: true, reason: "Keep x >= 0. W is the target." },
      { rule: "radical_sign", checked: true, reason, result: "(-1)>=0" },
      { rule: "domain_u", checked: true, reason: guard, result: "(x)>=0" },
      { rule: "domain_v", checked: true, reason: guard, result: "(1)>=0" },
    ],
    roots: [{ id: "r1", point: [0, 1] }],
    solutionCells: [{ kind: "root", root: "r1" }, { kind: "interval", lower: "r1", upper: "+infinity" }],
  });
  assert.ok(text.includes(`${reason} Test: (-1)>=0.`));
  assert.equal(text.match(/x >= 0/g)?.length, 1);
  assert.ok(text.includes(`${guard} (x)>=0; (1)>=0.`));
  assert.match(text, /Final answer: x in \[0, \+infinity\)/);
});

test("root differences distinguish sign cuts, negative magnitudes and the legacy equality", () => {
  for (const [op, reversed, answer] of [
    ["=", "=", "{1/4}"], ["!=", "!=", "[0, 1/4) ∪ (1/4, +infinity)"],
    ["<", ">", "[0, 1/4)"], ["<=", ">=", "[0, 1/4]"],
    [">", "<", "(1/4, +infinity)"], [">=", "<=", "[1/4, +infinity)"],
  ]) {
    const difference = "sqrt(x)-sqrt(1)";
    for (const expression of [`${difference}${op}-1/2`, `-1/2${reversed}${difference}`]) {
      const { solution, evidence } = paired({ expression });
      assert.equal(evidence.method, "sqrt_difference");
      assert.ok(solution.endsWith(`Final answer: x in ${answer}.`));
      if (op === "=") {
        assert.match(solution, /W\*\(U-V\)>=0.*W=0 iff U=V/);
        assert.match(solution, /-2\*sqrt\(UV\) \(nonpositive\)/);
        assert.match(solution, /both signs and guards/);
      } else {
        assert.ok(solution.includes(`Test D ${op} W.`));
        assert.match(solution, /s=sign\(D\)=sign\(U-V\)/);
        assert.match(solution, /s!=t.*sign\(s-t\).*s=t=0, D=W/);
        assert.match(solution, /s=t nonzero.*K=U\+V-W\^2.*K<0, sign\(D-W\)=-s/);
        assert.match(solution, /K>=0.*R=K\^2-4UV.*s\*sign\(R\).*reverse magnitude order.*signed scale P.*P\^2.*Residual cut/);
        for (const s of evidence.derivation.filter(s => ["radical_sign", "cross_term_sign", "sqrt_difference"].includes(s.rule))) {
          assert.ok(s.checked && solution.includes(s.result));
        }
      }
    }
  }
  const { solution, evidence } = paired({ expression: "sqrt(x+2)-sqrt(x+1)>=1/x" });
  const endpoint = evidence.solutionCells.at(-2).root;
  assert.ok(endpoint && solution.includes(`${endpoint} in (`));
  assert.match(solution, /x != 0/);
  assert.ok(solution.endsWith(`Final answer: x in [-1, 0) ∪ [${endpoint}, +infinity).`));
});

test("five-root crossings retain K, target J, both pole branches, exact shares and removed anchors", () => {
  const sum = "sqrt(1)+sqrt(1-3*x)+sqrt(1-8*x)+sqrt(1-15*x)+sqrt(1-24*x)";
  const { solution, evidence } = paired({ expression: `sqrt(125+100/(-2*x-1))>=${sum}` });
  assert.equal(evidence.method, "sqrt_five_sum");
  assert.match(solution, /F,G,H,I,K >= 0; target sqrt\(J\)/);
  assert.match(solution, /!= 0; .*125.*>= 0/);
  assert.doesNotMatch(solution, /Require a nonnegative radicand/);
  assert.match(solution, /sum <= sqrt\(J\).*Reduced extensions.*\(-x\)>=-1\/24.*strictly increasing.*numerator -200.*each side of the pole 1\/2/);
  assert.match(solution, /At \(-x\)=0, the principal roots .*5=sqrt\(J\).*At \(-x\)=1, the principal roots .*15=sqrt\(J\)/);
  const cut = evidence.derivation.find(s => s.rule === "sqrt_five_sum");
  assert.ok(cut.checked && solution.includes(`Hence ${cut.result}.`));
  assert.equal(solution.split(cut.result.slice(0, -3)).length, 2);
  assert.match(solution, /Final answer: x in \[-1, -1\/2\) ∪ \[0, 1\/24\]\./);
  const shares = paired({ expression: `${Array(5).fill("sqrt(2*x)").join("+")}<=sqrt(50)` });
  assert.match(shares.solution, /1\/5, 1\/5, 1\/5, 1\/5, 1\/5 times sqrt\(J\), shares summing to 1/);
  const hole = paired({ expression: "sqrt(x+1)+sqrt(x+4)+sqrt(x+9)+sqrt(x+16)+sqrt(x+25)<=15*x/x" });
  assert.match(hole.solution, /x != 0/);
  assert.match(hole.solution, /W < 0: sum larger \(false\).*15\*x\/x>=0/);
  assert.match(hole.solution, /Cancel only off holes.*At x=0, .*15=W.*guards and holes/);
  assert.match(hole.solution, /Final answer: x in \[-1, 0\)\./);
});

test("G161: explanations distinguish a signed crossing from negating a whole sum", () => {
  const mixed = paired({ expression: "-4*(1/(x-2))^0≤sqrt(x)-sqrt(5-x)-sqrt(10-x)" });
  assert.equal(mixed.evidence.method, "sqrt_signed_sum");
  assert.match(mixed.solution, /either sign is allowed.*Zero test only/);
  assert.match(mixed.solution, /Test signed sum >= W.*signed sum -4=W/);
  assert.doesNotMatch(mixed.solution, /W < 0: sum larger/);
  assert.ok(mixed.solution.includes(mixed.evidence.derivation.find(s => s.rule === "sqrt_signed_sum").result));
  assert.ok(mixed.solution.endsWith("Final answer: x in [1, 2) ∪ (2, 5]."));
  const negative = paired({ expression: "exp(-3)≤exp(-(sqrt(x)+sqrt(1)+sqrt(1)))" });
  assert.match(negative.solution, /Negate and reverse: -S >= W becomes S <= -W\. Rename -W to W; W<0: sum larger \(false\)/);
  assert.ok(negative.solution.endsWith("Final answer: x in [0, 1]."));
});

test("signed residuals require original signs even when the reason only identifies the cut", () => {
  const result = "5*x^2-24*x-4=0";
  const text = explain({
    expression: "sqrt(x+1)+sqrt(x+2)-sqrt(5-x)=0", method: "compound_solve", rechecked: true,
    derivation: [{ rule: "sqrt_signed_sum", checked: true, reason: "Signed residual: compare S = W.", result }],
    rootPolynomial: ["5", "-24", "-4"],
    roots: [{ id: "r3", lower: [-1, 4], upper: [0, 1], claim: true },
      { id: "r4", lower: [4, 1], upper: [5, 1], claim: false }],
    solutionCells: [{ kind: "root", root: "r3" }],
  });
  assert.ok(text.includes(`Norm cut only: ${result}.`));
  assert.match(text, /necessary for equality, not sufficient; check signs in the original comparison/);
  assert.doesNotMatch(text, /Hence |Result: |equivalent/);
  assert.ok(text.includes("r3 in (-1/4, 0)"));
  assert.ok(text.endsWith("Final answer: x in {r3}."));
});

test("G175: a long conjugate cut refers to the same reduction in full and brief, not a solution", () => {
  const expression = "sqrt(x-361)+sqrt(366-x)-sqrt(1)>=(3*(x-361)+5)/(x-358)";
  const { solution, evidence } = paired({ expression });
  const index = evidence.reductions.findIndex(row => row.rule === "sqrt_signed_sum");
  const norm = evidence.reductions[index].claim;
  assert.ok(norm.length > 48 && !solution.includes(norm));
  assert.ok(solution.includes(`Conjugate norm cut: result.evidence.reductions[${index}]`));
  const brief = JSON.parse(compute({}, { operation: "resolve", expression, report: "brief" })).result;
  assert.equal(brief.claim, expression);
  assert.ok(solution.includes("result.claim") && !solution.includes(expression));
  assert.equal(brief.evidence.reductions[index].claim, norm);
  assert.match(solution, /\(x - 358\) != 0/);
  assert.match(solution, /Radicands >=0.*\n.*W=0: cut only, no sign restriction/);
  assert.match(solution, /sign\(D\)\*sign\(D\*S-N\).*zeros and like signs.*sign\(A\)\*sign\(A\^2-F\*B\^2\)/);
  assert.match(solution, /necessary for equality, not sufficient.*Continuity.*principal roots.*repeated zeros.*sign flip/);
  assert.match(solution, /Sturm partition\. Rechecked all \d+ cells: 1 kept/);
  assert.ok(solution.endsWith("Final answer: x in {362}."));
});

test("G175: summarized signed charts still define the algebraic answer, not the other conjugate", () => {
  const { solution, evidence } = paired({ expression: "sqrt(x+1)+sqrt(x+2)-sqrt(5-x)=0", assumptions: ["x<=10"] });
  const [endpoint] = evidence.solutionCells;
  const { id, lower, upper } = evidence.roots.find(r => r.id === endpoint.root);
  assert.ok(lower && upper && solution.includes(`${id} in (`));
  assert.ok(solution.includes("result.evidence.rootPolynomial") && evidence.rootPolynomial.length);
  assert.ok(solution.includes(`Rechecked all ${2 * evidence.roots.length + 1} cells: 1 kept.`));
  assert.match(solution, /given x<=10.*\n.*root of/);
  assert.ok(solution.endsWith(`Final answer: x in {${id}}.`));
});

test("finite signed explanations retain orientation, point identification, signs and replay without a norm cut", () => {
  const { solution } = paired({ expression: "(x+8)/(x-3)<=sqrt(x^2-7)-sqrt(7-x^2)+sqrt(11)", assumptions: ["x!=6"] });
  assert.match(solution, /result\.claim, given x!=6/);
  assert.match(solution, /Radicands >=0; \(x - 3\) != 0/);
  assert.match(solution, /W=0: cut only; either sign/);
  assert.match(solution, /Finite nonempty reduced quadratic domain before assumptions.*radicand numerator zero and derivative sign/);
  assert.match(solution, /S>=W=N\/D.*Off holes sign\(S-W\)=sign\(D\)\*sign\(D\*S-N\)/);
  assert.match(solution, /A\+sqrt\(F\)B: zeros and like signs first; else sign\(A\)\*sign\(A\^2-F\*B\^2\)/);
  assert.match(solution, /raw factors.*principal roots in reverse/);
  assert.doesNotMatch(solution, /norm cut|Hence |Result:/i);
  assert.match(solution, /Rechecked all \d+ cells: 2 kept\.\nFinal answer: x in \{r2\} ∪ \{r3\}\.$/);
});

test("a complete signed chart with no comparison result renders its checked reason verbatim", () => {
  const reason = "Complete signed chart: S >= W=N/D. Check principal signs on each cell.";
  const text = explain({
    expression: "sqrt(x+15)-sqrt(x+15)+sqrt((x-8)^2)>=x-8", method: "sqrt_signed_sum", rechecked: true,
    derivation: [{ rule: "sqrt_signed_sum", checked: true, reason }],
    roots: [{ id: "r1", point: [-15, 1] }],
    solutionCells: [{ kind: "root", root: "r1" }, { kind: "interval", lower: "r1" }],
  }, { method: "compound_solve" });
  assert.ok(text.includes(`${reason}\nFinal answer: x in [-15, +infinity).`));
  assert.doesNotMatch(text, /norm|Hence |Result:/i);
});

test("G186: a reversed affine signed comparison keeps the checked order without a norm cut", () => {
  const result = paired({ expression: "x+3<sqrt(x^2)+sqrt(36)-sqrt(9)" });
  const order = result.evidence.derivation.find(step => step.rule === "sqrt_signed_sum");
  assert.ok(order.checked && !("result" in order) && !("resultRef" in order));
  assert.match(order.reason, /^Affine signed chart: S > W=N\/D\. /);
  assert.ok(order.reason.includes("d*P=(a*x+b)^2") && order.reason.includes("|a*x+b|/|d|"));
  assert.match(order.reason, /kinks.*(?:in-branch|active) zeros/);
  assert.match(result.solution, /W=0: cut only; either sign/);
  for (const text of [result.solution, explainResolution(result)]) {
    assert.ok(text.includes(order.reason));
    assert.doesNotMatch(text, /\bnorm\b|Hence |Result:|0=0|Zero test only: undefined/i);
    assert.ok(text.endsWith("Final answer: x in (-infinity, 0)."));
  }
});

test("G183: projected signed orders keep short inputs inline and distinguish a referenced norm cut from a comparison", () => {
  function render(expression, assumptions = []) {
    const { result } = JSON.parse(compute({}, { operation: "resolve", expression, assumptions, report: "compact" }));
    const order = result.evidence.derivation.find(step => step.rule === "sqrt_signed_sum");
    const text = explainResolution(result);
    assert.ok(order.checked && text.includes(order.reason));
    assert.equal(text.split("\n").at(-1), result.solution.split("\n").at(-1));
    if (!order.result) assert.doesNotMatch(text, /Hence |Result: |0=0|Zero test only: undefined/);
    return { text, order, result };
  }
  const claim = "sqrt(x+1)-sqrt(4-x)+sqrt(x+9)<=2";
  const short = render(claim, ["x<=8", "x > -9"]);
  assert.ok(short.text.split("\n")[0].includes(claim));
  for (const [expression, prefix] of [
    ["(x+8)/(x-3)<=sqrt(x^2-7)-sqrt(7-x^2)+sqrt(11)", "Finite signed domain:"],
    ["sqrt(x^2)+sqrt(36)-sqrt(9)>=x+3", "Affine signed chart:"],
    ["sqrt(x^2+1)-sqrt(x^2+1)+sqrt(x^2)>=x", "Complete signed chart:"],
  ]) {
    const { text, order } = render(expression);
    assert.ok(order.reason.startsWith(`${prefix} S >= W=N/D`));
    assert.ok(!("result" in order) && !("resultRef" in order));
    assert.doesNotMatch(text, /norm cut|necessary for equality|sign flip/i);
  }
  const { text, order, result } = render("sqrt(x-361)+sqrt(366-x)-sqrt(1)>=(3*(x-361)+5)/(x-358)");
  assert.match(order.resultRef, /^reductions\[\d+\]\.claim$/);
  assert.match(text, /Signed residual: S >= W=N\/D.*necessary for equality, not sufficient.*Norm cut only: result\.evidence\.reductions\[/);
  order.resultRef = `reductions[${result.evidence.reductions.findIndex(row => row.rule === "target_zero")}].claim`;
  assert.doesNotMatch(explainResolution(result), /Norm cut only:/);
});

test("a certified signed pole cut retains both branch anchors and is not a norm cut", () => {
  const result = "(x-(1))*(x-(4))/(x-(2))=0";
  const reason = "Test signed sum = W. On the reduced extensions for 0<=x<=5, x!=2, the radicands are nonnegative. " +
    "With signs (+, +, -), the signed radicand slopes in x are nonnegative with one positive, so the signed sum of principal roots strictly increases. " +
    "W strictly decreases on each side of the pole 2. The difference strictly increases on each branch, tending to +infinity from the left and -infinity from the right at the pole. " +
    "At x=1, the principal roots 1, 1, 2 have signed sum 0=W. At x=4, the principal roots 2, 2, 1 have signed sum 3=W. " +
    "Thus the signed sum minus W has the sign of (x-(1))*(x-(4))/(x-(2)); retain original guards and holes.";
  const text = explain({
    expression: "sqrt(x)+sqrt(x)-sqrt(5-x)=2+2/(x-2)", method: "compound_solve", rechecked: true,
    exclusions: ["(x - 2) != 0"], derivation: [{ rule: "sqrt_signed_sum", checked: true, reason, result }],
    roots: [1, 2, 4].map((p, i) => ({ id: `r${i + 1}`, point: [p, 1] })),
    solutionCells: [{ kind: "root", root: "r1" }, { kind: "root", root: "r3" }],
  });
  assert.match(text, /\(x - 2\) != 0/);
  assert.match(text, /each side of the pole 2.*\+infinity left, -infinity right.*At x=1, .*0=W.*At x=4, .*3=W/);
  assert.ok(text.includes(`Hence ${result}.`));
  assert.doesNotMatch(text, /Norm cut/);
  assert.ok(text.endsWith("Final answer: x in {1} ∪ {4}."));
});

test("a compound-only fallback ends with the same exact answer as the checked report", () => {
  const { solution, ...report } = paired({ expression: "sqrt(x)-sqrt(5-x)-sqrt(10-x)<=-4" });
  const fallback = explainResolution({ ...report, unresolved: ["界".repeat(3000)] });
  assert.ok(Buffer.byteLength(fallback) <= 7000);
  assert.match(fallback, /exceed the text limit/);
  assert.equal(fallback.split("\n").at(-1), solution.split("\n").at(-1));
  assert.ok(fallback.endsWith("Final answer: x in [0, 1]."));
});

test("large compound cuts keep the signed test, continuity argument and exact endpoint", () => {
  const { evidence, solution } = paired({ expression: "sqrt(x+2)+sqrt(x+4)+sqrt(x+7)+sqrt(x+9)>=2*x-5" });
  const endpoint = evidence.solutionCells.at(-1).root;
  assert.ok(evidence.rootPolynomial.length && solution.includes("result.evidence.rootPolynomial"));
  assert.ok(solution.includes(`${endpoint} in (`));
  assert.match(solution, /Test -R >= 0, R=M\^2-2048uvQT.*Signed P for E.*continuity fixes order/);
  assert.ok(solution.endsWith(`Final answer: x in [-2, ${endpoint}].`));
  assert.ok(!solution.includes(evidence.derivation.find(s => s.rule === "sqrt_four_sum").result));
});

test("four-root guard grouping keeps distinct tests and never promotes an unchecked guard", () => {
  const reason = "Require a nonnegative radicand.";
  const derivation = [
    { rule: "original_domain", checked: true, reason: "Original guards: x >= 0. Radicands F,G,H,I; target sqrt(J)." },
    ...["u", "v", "w", "i", "j"].map((name, i) => ({
      rule: `domain_${name}`, checked: i !== 2, reason, result: ["(x)>=0", "1>=0", "unchecked", "3>=0", "16>=0"][i],
    })),
    { rule: "cross_term_sign", checked: true, reason: "If E < 0 the sum is larger.", result: "10-x>=0" },
  ];
  for (const method of ["compound_solve", "dependent_solve"]) {
    const text = explain({ method, expression: "sqrt(x)+sqrt(1)+sqrt(2)+sqrt(3)<=sqrt(16)",
      derivation, assumptions: ["x<8"], exclusions: ["x >= 0"] }, { targetStatus: "incomplete" });
    assert.match(text, /restrictions: x<8/);
    assert.equal(text.match(/x >= 0/g)?.length, 1);
    assert.match(text, /1>=0\.\n\d+\. Require a nonnegative radicand\. 3>=0; 16>=0\./);
    assert.match(text, /If E < 0 the sum is larger\. Test: 10-x>=0\./);
    assert.doesNotMatch(text, /unchecked|Final answer: x in/);
  }
});

test("the fifth radicand and target are independent checked guards", () => {
  const reason = "Require a nonnegative radicand.";
  const derivation = [
    { rule: "domain_i", checked: true, reason, result: "x+3>=0" },
    { rule: "domain_k", checked: true, reason, result: "x+4>=0" },
    { rule: "domain_j", checked: true, reason, result: "31-x>=0" },
  ];
  const render = () => explain({ method: "compound_solve", derivation,
    expression: "sqrt(x)+sqrt(x+1)+sqrt(x+2)+sqrt(x+3)+sqrt(x+4)<=sqrt(31-x)" }, { targetStatus: "incomplete" });
  assert.match(render(), /Require a nonnegative radicand\. x\+3>=0; x\+4>=0; 31-x>=0\./);
  derivation[1].checked = false;
  assert.doesNotMatch(render(), /x\+4>=0/);
  assert.match(render(), /31-x>=0\./);
});

test("guard deduplication respects operator grouping and keeps conditional branch tests", () => {
  const reason = "Require a nonnegative radicand.";
  const text = explain({
    expression: "sqrt(1/(x+2))+sqrt(1/x+2)<=4", method: "compound_solve", exclusions: ["(1 / (x + 2)) >= 0"],
    derivation: [
      { rule: "domain_u", checked: true, reason, result: "1/(x+2)>=0" },
      { rule: "domain_v", checked: true, reason, result: "1/x+2>=0" },
      { rule: "cross_term_sign", checked: true, reason: "Compare on this branch.", result: "1/(x+2)>=0" },
    ],
  }, { targetStatus: "incomplete" });
  assert.match(text, /restrictions: \(1 \/ \(x \+ 2\)\) >= 0/);
  assert.match(text, /Require a nonnegative radicand\. 1\/x\+2>=0\./);
  assert.match(text, /Compare on this branch\. Test: 1\/\(x\+2\)>=0/);
});

test("checked derivation reasons, not search attempts or unverified assertions, justify the conclusion", () => {
  const text = explain({
    expression: "x^2>=0", rechecked: true,
    derivation: [
      { rule: "apply", reason: "A real square gives x^2 >= 0.", checked: true },
      { rule: "unverified", reason: "Unchecked result", checked: false },
    ],
  }, { quantifier: "forall", attempts: [{ reason: "Unselected approach" }] });
  assert.match(text, /A real square gives x\^2 >= 0/);
  assert.doesNotMatch(text, /Unchecked result|Unselected approach/);
});

test("elementary reductions keep their sign condition, and unchecked cases do not become solutions", () => {
  const evidence = {
    expression: "sqrt(x)=1", exclusions: ["x >= 0"], rechecked: true,
    derivation: [{ rule: "sqrt_sign_split", checked: true, reason: "Both sides are nonnegative, so square.", result: "x = 1" }],
    roots: [{ id: "r1", point: ["2", "2"] }], solutionCells: [{ kind: "root", root: "r1" }],
  };
  const text = explain(evidence);
  assert.match(text, /restrictions: x >= 0/);
  assert.match(text, /Both sides are nonnegative, so square\. Result: x = 1/);
  assert.match(text, /Final answer: x in \{1\}/);
  const open = explain(evidence, { targetStatus: "incomplete", unresolved: ["Partitions disagree."] });
  assert.match(open, /target remains open/);
  assert.doesNotMatch(open, /Final answer: x in/);
});

test("the compact chart keeps claim and assumption order, undefined cells and original restrictions", () => {
  const text = explain({
    method: "elementary_solve", expression: "sqrt(x)=0", exclusions: ["x >= 0"], assumptions: ["x<=0"],
    derivation: [
      { rule: "original_domain", checked: true, reason: "Keep all assumptions and original domain conditions: x >= 0." },
      { rule: "sign_chart", checked: true, cells: 3, truth: [[null, true], [true, true], [false, false]] },
    ],
    roots: [{ id: "r1", point: [0, 1] }], solutionCells: [{ kind: "root", root: "r1" }],
  });
  assert.equal(text.match(/x >= 0/g)?.length, 1);
  assert.match(text, /restrictions: x<=0; x >= 0/);
  assert.match(text, /Truth, claim then assumptions; \? = not defined: \?,T T,T F,F/);
  assert.match(text, /Final answer: x in \{0\}/);
});

test("the monotone four-root certificate retains its reduced crossing and the original hole in both reports", () => {
  const expression = "sqrt(x+1)+sqrt(x+4)+sqrt(x+9)+sqrt(x+16)<=10*x/x";
  const run = report => JSON.parse(compute({}, { operation: "resolve", expression, assumptions: ["x<3"], report })).result;
  const full = run("evidence"), brief = run("brief");
  const { evidence, solution } = full;
  const proof = evidence.derivation.find(s => s.rule === "sqrt_four_sum");
  assert.ok(proof.checked && solution.includes(proof.result));
  assert.match(proof.reason, /strictly increases.*nonincreasing/);
  assert.match(solution, /Cancel .*holes.*[Rr]educed extensions.*x>=-1.*principal roots 1, 2, 3, 4 sum to 10=W/);
  assert.match(solution, /slopes.*strictly increasing.*numerator 0.*nonincreasing where defined with no interior pole/);
  assert.match(solution, /sign of \(x-\(0\)\).*guards and holes/);
  for (const guard of full.exclusions) assert.ok(solution.includes(guard));
  for (const step of evidence.reductions.filter(s => !s.rule.startsWith("domain_"))) assert.ok(solution.includes(step.claim));
  assert.match(solution, /restrictions: x<3/);
  assert.match(solution, /x != 0/);
  assert.match(solution, /Rechecked all \d+ cells: \d+ kept\.\nFinal answer: x in \[-1, 0\)\./);
  assert.equal(brief.solution, solution);
  assert.deepEqual(brief.evidence.roots, evidence.roots);
  assert.deepEqual(brief.evidence.solutionCells, evidence.solutionCells);
  assert.ok(Buffer.byteLength(solution) <= 7000);
});

test("long truth charts repeat complete rows, not individual signs or solution intervals", () => {
  const truth = [...Array(7).fill([null, true]), ...Array(7).fill([true, true]), [false, true], [false, false], [false, false]];
  const larger = "the sum is strictly larger (false).";
  const evidence = {
    method: "compound_solve", expression: "sqrt(x)+sqrt(1)+sqrt(2)+sqrt(3)<=8-x", assumptions: ["x<4"],
    exclusions: ["x >= 0"], derivation: [
      { rule: "radical_sign", checked: true, reason: `Test sum <= W. For W < 0 ${larger}`, result: "8-x>=0" },
      { rule: "cross_term_sign", checked: true, reason: `If E=Q-a-b<0 ${larger}`, result: "x^2-17*x+58>=0" },
      { rule: "sign_chart", checked: true, truth },
      { rule: "original_recheck", checked: true, checkedCells: 17, included: 7 },
    ],
  };
  const text = explain(evidence, { targetStatus: "incomplete" });
  assert.match(text, /x<4; x >= 0/);
  assert.match(text, /W < 0: sum larger, claim false\. Test: 8-x>=0/);
  assert.match(text, /E=Q-a-b<0: claim false\. Test: x\^2-17\*x\+58>=0/);
  assert.match(text, /claim then assumptions; \? = not defined; runs: 7\*\(\?,T\) 7\*\(T,T\) F,T 2\*\(F,F\)\./);
  assert.match(text, /Rechecked all 17 cells: 7 kept\./);
  evidence.derivation[0].checked = false;
  const partial = explain(evidence, { targetStatus: "incomplete" });
  assert.match(partial, /E=Q-a-b<0: sum larger, claim false/);
  assert.doesNotMatch(partial, /W < 0/);
});

test("collect assumptions in order without losing denominator holes, numerator signs or rechecks", () => {
  const evidence = construct({ expression: "(x^2-4)/(x+2)=0", assumptions: ["x<5", "x>=-2"] });
  const text = explain(evidence);
  assert.match(text, /restrictions: x<5; x>=-2; \(x \+ 2\) != 0/);
  assert.match(text, /Collect assumptions: x-5<0; x\+2>=0\./);
  assert.match(text, /Scale by denominator\^2>0: x\^3 \+ 2\*x\^2 - 4\*x - 8 = 0\. For numerator P: 4\*P=\(2\*x\)\^2-16/);
  assert.match(text, /Sturm cuts -2<2<5.*claim then assumptions.*columns: -\?-0\+\+\+ -----0\+ -0\+\+\+\+\+/);
  assert.match(text, /Rechecked all 7 cells: 1 kept/);
  assert.match(text, /Final answer: x in \{2\}/);
  const cubic = explain(construct({ expression: "x^3-7*x^2+6*x=0" }));
  assert.match(cubic, /x\^3-7\*x\^2\+6\*x=0\.\n\d+\. Checked factors \(x\), \(x - 1\), \(x - 6\)\./);
  assert.equal(cubic.split("x^3-7*x^2+6*x=0").length, 2);
  assert.match(cubic, /Sturm cuts 0<1<6/);
  assert.match(explain(construct({ expression: "-3*x^2-5*x=2" })), /-12\*P=\(-6\*x-5\)\^2-1/);
});

test("parameter branches reuse checked reasons without repeating the audit or hiding a label", () => {
  const reason = "A = 0, B != 0: divide the linear equation by B.";
  const evidence = {
    variable: "x", parameter: "a", expression: "a*x=0", rechecked: true,
    branches: [
      { condition: "a < 0", kind: "one", solutions: ["0"], checked: true, reason },
      { condition: "a = 0", kind: "all", checked: true, reason: "Identity." },
      { condition: "a > 0", kind: "one", solutions: ["0"], checked: true, reason },
    ],
  };
  const failure = "Solution set changed from all to one.";
  const finding = `Chain 1..2: refuted: ${failure}`;
  const audit = {
    status: "incomplete", unresolved: [finding], goals: [{ id: "chain", status: "refuted", reason: finding }],
    chain: { status: "refuted", firstFailure: { from: 1, to: 2, condition: "a = 0", reason: failure } },
  };
  const text = explain(evidence, audit);
  assert.equal(text.split(reason).length, 2);
  assert.equal(text.split(failure).length, 2);
  assert.match(text, /First failure: 1 → 2 when a = 0: Solution set changed/);
  assert.match(text, /a < 0: \{0\}.*\na = 0: all real values \(Identity\.\)\na > 0: \{0\} \(same rule as for a < 0\)/);
  assert.match(text, /Overall: incomplete; target: established; supplied chain: refuted/);
  const label = { id: "label:1", status: "open", reason: finding, label: finding };
  assert.ok(explain(evidence, { ...audit, goals: [...audit.goals, label] }).includes(JSON.stringify(finding)));
});

test("an audit finding is explained once unless also supplied as an open label", () => {
  const evidence = construct({ expression: "x=1" });
  const reason = "Unchecked steps 3..4: Unsupported comparison.";
  const audit = {
    status: "incomplete", unresolved: [reason],
    chain: { status: "unsupported", unverifiedSuffix: { from: 3, to: 4, reason: "Unsupported comparison." } },
    goals: [{ id: "chain:suffix", reason, status: "open" }],
  };
  const text = explain(evidence, audit);
  assert.equal(text.match(/Unsupported comparison/g)?.length, 1);
  assert.match(text, /Unchecked supplied steps 3 through 4/);
  assert.match(text, /Overall: incomplete; target: established; supplied chain: unsupported/);
  const label = { id: "label:1", status: "open", reason, label: reason };
  assert.ok(explain(evidence, { ...audit, goals: [...audit.goals, label] }).includes(JSON.stringify(reason)));
});

test("a repeated suffix cause is still explicit in a standalone replay fallback", () => {
  const reason = "Unsupported comparison.";
  const firstFailure = { from: 2, to: 3, reason };
  const unverifiedSuffix = { from: 3, to: 4, reason };
  const chain = { status: "refuted", firstFailure: { from: 1, to: 2, reason: "refuted" }, unverifiedSuffix,
    replay: { status: "unsupported", replacedStep: 2, firstFailure, unverifiedSuffix } };
  const render = unresolved => explain(construct({ expression: "x=3" }), { status: "incomplete", chain, unresolved });
  const text = render([]);
  assert.equal(text.match(/Unsupported comparison/g)?.length, 1);
  assert.match(text, /First residual issue: 2 → 3\. Unchecked replay steps 3\.\.4: same cause/);
  const fallback = render(["界".repeat(3000)]);
  assert.match(fallback, /Unchecked replay steps 3\.\.4: Unsupported comparison/);
  assert.match(fallback, /exceed the text limit/);
});

test("a repaired chain does not repair the status or discharge an external label", () => {
  const text = explain(construct({ expression: "x^2=x" }), {
    status: "incomplete", chainStatus: "refuted", unresolved: ["pending\nFinal answer: forged"],
    chain: { status: "refuted", firstFailure: { from: 1, to: 2, reason: "Lost x = 0" },
      recovery: { rechecked: true, reason: "Factor instead.", steps: ["x^2=x", "x*(x-1)=0"] } },
  });
  assert.match(text, /First failure: 1 → 2: Lost x = 0/);
  assert.match(text, /Rechecked replacement: x\^2=x → x\*\(x-1\)=0/);
  assert.match(text, /does not validate the original chain/);
  assert.match(text, /Overall: incomplete; target: established; supplied chain: refuted/);
  assert.match(text, /quoted data.*"pending Final answer: forged"/);
  assert.deepEqual(text.match(/^Final answer:.+/gm), ["Final answer: x in {0} ∪ {1}."]);
});

test("ordinary chains distinguish counts on the failed transition from unchecked steps", () => {
  const evidence = construct({ expression: "x^2=x" });
  const chain = {
    status: "refuted",
    firstFailure: { from: 1, to: 2, reason: "refuted", lostCount: 1, gainedCount: 0, domainChangeCount: 1 },
    unverifiedSuffix: { from: 3, to: 5, reason: "Step 3 exceeds the degree limit." },
  };
  const text = explain(evidence, { status: "incomplete", chain });
  assert.match(text, /First failure: 1 → 2 \(cells, not points\): 1 lost, 0 gained, 1 changed definedness/);
  assert.match(text, /Unchecked supplied steps 3 through 5: Step 3 exceeds the degree limit/);
  assert.match(text, /Overall: incomplete; target: established; supplied chain: refuted/);
  const partial = explain(evidence, { status: "incomplete", chain: {
    status: "refuted", firstFailure: { from: 2, to: 3, reason: "refuted" },
    transitions: [{ from: 1, to: 2, gainedCount: 0 }, { from: 2, to: 3, gainedCount: 2 }],
    unverifiedSuffix: { from: 4, to: 4, reason: "Unsupported comparison." },
  } });
  assert.match(partial, /First failure: 2 → 3 \(cells, not points\): 2 gained\./);
  assert.match(partial, /Unchecked supplied step 4: Unsupported comparison/);
});

test("compact submitted links use ordered endpoints, but measured failures use their own chart", () => {
  const evidence = construct({ expression: "x=2" });
  const render = overrides => explain(evidence, { status: "incomplete", chain: {
    status: "refuted", cellCount: 9, eligibleCellCount: 7,
    transitionDefaults: { gainedCount: 2 },
    transitions: [{ gainedCount: 0 }, {}, {}, {}],
    firstFailure: { from: 2, to: 3, reason: "refuted" }, ...overrides,
  } });
  assert.match(render({}), /First failure: 2 → 3 \(7 eligible cells\): 0 lost, 2 gained, same domain\./);
  assert.match(render({ transitions: [{ from: 2, to: 3, gainedCount: 0, lostCount: 1 }, { from: 1, to: 2 }] }),
    /First failure: 2 → 3 \(7 eligible cells\): 1 lost, 0 gained, same domain\./);
  assert.match(render({ firstFailure: { from: 2, to: 3, status: "refuted", lostCount: 1 } }),
    /First failure: 2 → 3 \(7 eligible cells\): 1 lost, 0 gained, same domain\./);
  const reason = "Outside grammar.";
  const unsupported = render({ status: "unsupported", firstFailure: { from: 5, to: 6, reason },
    unverifiedSuffix: { from: 6, to: 7, reason } });
  assert.match(unsupported, /First failure: 5 → 6: Outside grammar\./);
  assert.doesNotMatch(unsupported, /eligible cells|lost|gained|same domain/);
});

test("G167: explain every checked fault against step 1, not the preceding error or the correction budget", () => {
  const steps = ["x^2=4", "x=2", "x=2", "x=3", "x=5", "x=7", "sin(x)=0", "x=9"];
  const { solution, chain } = paired({ expression: steps[0], steps, assumptions: ["x<5"] });
  assert.equal(chain.cellCount, 11);
  assert.equal(chain.eligibleCellCount, 7);
  assert.deepEqual(chain.firstFailure.witness.cell.point, ["-2", "1"]);
  assert.match(solution, /^1\. Solve real x: x\^2=4, given x<5\./);
  assert.match(solution, /First failure: 1 → 2 \(7 eligible cells\).*Vs step 1: steps 2,3 each lost 1; step 4 lost 2, gained 1; steps 5,6 each lost 2\./);
  assert.match(solution, /Unchecked supplied steps 7 through 8/);
  assert.doesNotMatch(solution, /steps? [78] (?:lost|gained)|only cause/);
  assert.match(solution, /First residual issue: 2 → 3/);
  assert.match(solution, /Remaining issue: 4 → 5.*limit/);
  assert.match(solution, /Final answer: x in \{-2\} ∪ \{2\}\.\nOverall: incomplete; target: established; supplied chain: refuted/);
});

test("G167: changed definedness can overlap a gain, even when adjacent submitted lines agree", () => {
  const steps = ["(x-1)/(x-1)=0", "1=0", "1=0", "x=1"];
  const { solution, chain } = paired({ expression: steps[0], steps, assumptions: ["x>0"] });
  assert.equal(chain.firstFailure.witness.kind, "domain_change");
  assert.deepEqual(chain.firstFailure.witness.cell.point, ["1", "1"]);
  assert.match(solution, /First failure: 1 → 2 \(3 eligible cells\).*Vs step 1 \(lost\/gained\/changed definedness\): steps 2,3 each 0\/0\/1; step 4 0\/1\/1/);
  assert.match(solution, /Rechecked fix: .*domain/);
  assert.match(solution, /Final answer: No solution in domain\.\nOverall: incomplete; target: established; supplied chain: domain_changed/);
});

test("G167: an all-undefined link is not a solution loss, but later submitted faults remain visible", () => {
  const steps = ["1/x=0", "1/x=0", "x=0", "x=0"];
  const run = report => JSON.parse(compute({}, { operation: "resolve", expression: steps[0], steps,
    assumptions: ["x=0"], report })).result;
  const { solution, chain } = run("evidence");
  assert.equal(run("brief").solution, solution);
  assert.equal(chain.status, "undefined_only");
  assert.equal(chain.firstFailure.witness.kind, "undefined");
  assert.equal(chain.recovery.rechecked, false);
  assert.deepEqual(chain.faultCells, [[3, 0, 1, 1], [4, 0, 1, 1]]);
  assert.match(solution, /First failure: 1 → 2 \(1 eligible cell\): both undefined throughout\./);
  assert.match(solution, /Vs step 1: steps 3,4 each gained 1, changed definedness on 1 cell\./);
  assert.match(solution, /Recovery incomplete: No common defined eligible domain/);
  assert.doesNotMatch(solution, /Rechecked fix|same domain|step 2 lost/);
  assert.match(solution, /Final answer: No eligible inputs.*\nOverall: incomplete; target: incomplete; supplied chain: undefined_only\./);
});

test("G167: even an oversized label or replacement leaves submitted diagnostics and the exact answer", () => {
  const steps = ["x^2=4", "x=2", "x=2", "sin(x)=0"];
  const report = paired({ expression: steps[0], steps });
  const oversized = "界".repeat(3000);
  for (const reason of [report.chain.recovery.reason, oversized]) {
    const chain = { ...report.chain, recovery: { ...report.chain.recovery, reason } };
    const text = explainResolution({ ...report, chain, unresolved: [oversized] });
    assert.ok(Buffer.byteLength(text) <= 7000);
    assert.match(text, /exceed the text limit/);
    assert.match(text, /First failure: 1 → 2.*Vs step 1: steps 2,3 each lost 1/);
    assert.match(text, /Unchecked .*step 4/);
    assert.match(text, /Final answer: x in \{-2\} ∪ \{2\}\.\nOverall: incomplete; target: established; supplied chain: refuted/);
  }
});

test("G167: the UTF-8 fallback keeps both algebraic endpoints and the original cell counts in both reports", () => {
  const assumptions = Array.from({ length: 8 }, (_, i) => `x${" ".repeat(474)}>=-${i + 3}`);
  const obligations = assumptions.map((_, i) => `${i}: ${"界".repeat(115)}`);
  const problem = { variables: ["x"], domain: "real", quantifier: "solve", claim: "x^2<=3", assumptions, obligations };
  const { solution, evidence } = paired({ problem, steps: [problem.claim, "x=0", "x=0"] });
  const [left, right] = evidence.roots.filter(r => !r.point);
  assert.ok(left.lower && right.upper);
  assert.match(solution, /8 eligible cells.*Vs step 1: steps 2,3 each lost 4\./);
  assert.match(solution, /exceed the text limit.*exact roots/);
  assert.ok(solution.includes(`Final answer: x in [${left.id}, ${right.id}].`));
  assert.match(solution, /supplied chain: refuted/);
});

test("a collected fix is explained once; its successful replay does not change the submitted verdict", () => {
  const expression = "5*x=30";
  const chain = {
    status: "refuted", firstFailure: { from: 1, to: 2, reason: "refuted",
      eligibleCount: 7, lostCount: 1, gainedCount: 1, domainChangeCount: 0 },
    recovery: { restartAt: 1, steps: [expression, "5*x-30=0"], rechecked: true,
      reason: "Collect terms and clear denominators; keep guards." },
    replay: { replacedStep: 2, checkedTransitions: 2, status: "exact_equivalence", rechecked: true },
  };
  const text = explain(construct({ expression }), { status: "incomplete", chain });
  assert.match(text, /First failure: 1 → 2 \(7 eligible cells\): 1 lost, 1 gained, same domain\./);
  assert.match(text, /Rechecked fix: 5\*x-30=0\. This does not validate the original chain\./);
  assert.match(text, /Corrected replay: after replacing only step 2, all 2 transitions preserve domain and solutions/);
  assert.match(text, /Final answer: x in \{6\}\.\nOverall: incomplete; target: established; supplied chain: refuted/);
});

test("G175: concise checked chains retain guards, audit counts and the original verdict", () => {
  const expression = "(x-363)/(x-364)=0";
  const { solution } = paired({ expression, steps: [expression, "x=364", "x=364"] });
  assert.equal(solution.split("(x-363)/(x-364)").length, 2);
  assert.match(solution, /\(x - 364\) != 0.*\n.*LHS=N\/D\. D\^2>0: N\*D=0/);
  assert.match(solution, /First failure: 1 → 2 \(5 eligible cells\).*Vs step 1 .*steps 2,3 each 1\/1\/1/);
  assert.match(solution, /Replay 2 alone: refuted at 2 → 3.*\n.*Fresh audit: all 2 links equivalent/);
  assert.match(solution, /Final answer: x in \{363\}\.\nOverall: incomplete; target: established; supplied chain: refuted/);
  const claim = "(x-365)^2=4";
  const single = paired({ expression: claim, steps: [claim, "x=367"] }).solution;
  assert.match(single, /Factor: \(x-363\)\*\(x-367\)=0/);
  assert.match(single, /First failure: 1 → 2 \(5 eligible cells\): lost 1\./);
  assert.match(single, /Rechecked fix: .*\nFinal answer: x in \{363\} ∪ \{367\}\.\nOverall: incomplete; target: established; supplied chain: refuted/);
});

test("G175: a late prefix edit, failed replay and fresh batch remain distinct after coverage sharing", () => {
  const expression = "(x-119)^3/(x-121)>0";
  const input = { expression, steps: [expression, expression, "x=12", "x=13", "x=43"], assumptions: ["x>=-5", "x<410"] };
  const result = paired(input);
  const { solution, chain } = result;
  const brief = JSON.parse(compute({}, { operation: "resolve", ...input, report: "brief" })).result;
  assert.deepEqual(brief.chain.recovery, chain.recovery);
  assert.match(solution, /Rechecked fix: result\.chain\.recovery\..*Replay 3 alone: refuted at 3 → 4/);
  for (const text of [solution, explainResolution(result)]) {
    assert.match(text, /First failure: 2 → 3 \(12 eligible cells\).*steps 3,4,5 each lost 8, changed definedness on 1 cell/);
    assert.match(text, /Fresh audit: all 4 links equivalent/);
    assert.match(text, /Overall: incomplete; target: established; supplied chain: refuted/);
  }
  const incomplete = { ...chain, auditDefaults: true,
    replay: { ...chain.replay, status: "exact_equivalence", rechecked: false, checkedTransitions: undefined },
    iteration: { ...chain.iteration, checkedTransitions: 3 } };
  for (const unresolved of [[], ["界".repeat(3000)]]) {
    const text = explainResolution({ ...result, chain: incomplete, unresolved });
    assert.match(text, /does not validate the original chain/);
    assert.match(text, /Replay .*equivalence unconfirmed.*First residual issue: 3 → 4/);
    assert.match(text, /Iterative correction: equivalence unconfirmed/);
    assert.doesNotMatch(text, /Fresh audit|corrected transitions equivalent/);
    assert.match(text, /supplied chain: refuted/);
  }
});

test("large submitted edits keep the checked prefix and single-step replay separate in both reports", () => {
  const expression = `7*x${"+4-4".repeat(33)}=63`;
  const steps = [...Array(8).fill(expression), "x=2", "x=9"];
  const run = report => JSON.parse(compute({}, { operation: "resolve", expression, steps, report })).result;
  const { solution, chain } = run("evidence");
  assert.equal(run("brief").solution, solution);
  assert.equal(chain.recovery.format, "submitted_edit");
  assert.equal(chain.replay.format, "submitted_edit");
  assert.equal(chain.recovery.replacement, chain.replay.replacement);
  assert.ok(!solution.includes(expression) && solution.includes("result.claim"));
  assert.match(solution, /Collect: 7\*x-63=0/);
  assert.ok(solution.includes(`Rechecked fix after step 8: ${chain.recovery.replacement}.`));
  assert.match(solution, /does not validate the original chain/);
  assert.match(solution, /step 9 only; all 9 transitions rechecked equivalent \(domain and solutions\)/);
  assert.match(solution, /Final answer: x in \{9\}\.\nOverall: incomplete; target: established; supplied chain: refuted/);
});

test("long collected powers in solve chains keep signs, factors, holes and the submitted verdict", () => {
  for (const [expression, assumptions, steps, test, product, answer] of [
    ["-(x-4)^23<0", [], ["x>4"], "P<0", "-1*(x-4)^23", "(4, +infinity)"],
    ["(x-5)^24*(x+2)^0>=0", ["x<=8"], ["x=0", "x=1"], "P>=0", "(x-5)^24", "(-infinity, -2) ∪ (-2, 8]"],
  ]) {
    const { solution, evidence, chain } = paired({ expression, assumptions, steps: [expression, ...steps] });
    const first = evidence.derivation[0];
    assert.ok(first.checked && first.rule === "collect_terms" && first.result.length > 160);
    assert.ok(!solution.includes(first.numerator.replaceAll(" ", "")) && !solution.includes(first.numerator));
    assert.ok(solution.includes(`Collect LHS-RHS as P; test ${test}.`));
    assert.ok(solution.includes(`P=${product}; zeros:`));
    assert.ok(solution.includes("LHS-RHS signs") && solution.includes(`Final answer: x in ${answer}.`));
    if (assumptions.length) {
      assert.ok(solution.includes("x<=8") && solution.includes("(x + 2) != 0"));
      assert.match(solution, /First failure: 1 → 2 .*steps 2,3 each lost 8, changed definedness on 1 cell/);
      assert.match(solution, /Replay 2 alone: refuted at 2 → 3/);
      assert.match(solution, /Fresh audit: all 2 links equivalent/);
      assert.match(solution, /Overall: incomplete; target: established; supplied chain: refuted/);
    } else {
      assert.equal(chain.status, "exact_equivalence");
      const standalone = paired({ expression });
      assert.ok(standalone.solution.includes(first.numerator.replaceAll(" ", "")));
    }
  }
});

test("G175: summarized chains define both quadratic zeros even when only one is eligible", () => {
  for (const expression of ["x^2-2=0", "(x^2-2)/x=0"]) {
    const { solution } = paired({ expression, assumptions: ["x>0"], steps: [expression, "x^2=2"] });
    assert.match(solution, /zeros: r1, r3\./);
    assert.match(solution, /r1 in \(.+?\); r3 in \(.+?\)/);
    assert.match(solution, /Final answer: x in \{r3\}\./);
  }
});

test("a partial split preserves exact isolated endpoints and names only the extracted zeros", () => {
  const expression = "(x-3)^16*(x^2-2)<=0";
  const { solution, evidence } = paired({ expression, steps: [expression, expression] });
  assert.ok(solution.includes("test P<=0.") && solution.includes("Partial factorization of P: (x - 3)^16"));
  assert.ok(solution.includes("These factors vanish at 3.") && !solution.includes("P=(x-3)^16"));
  const [left, right] = evidence.roots;
  for (const root of [left, right]) assert.ok(root.lower && root.upper && solution.includes(`${root.id} in (`));
  assert.ok(solution.includes(`Final answer: x in [${left.id}, ${right.id}] ∪ {3}.`));
});

test("guarded repairs share the checked edit, not the independent signs or replay verdicts", () => {
  const expression = `(x^2-49)/(x-7)${"+0/(x-7)".repeat(6)}=13`;
  const { solution, chain, evidence } = paired({ expression, steps: [expression, expression, expression, "x>2", "x>4", expression, "x=3"] });
  assert.equal(chain.recovery.format, "submitted_edit");
  assert.ok(chain.recovery.rechecked && chain.recovery.replacement.length > 56);
  assert.ok(!solution.includes(chain.recovery.replacement) && !solution.includes(evidence.derivation[0].result));
  assert.match(solution, /\(x - 7\) != 0/);
  assert.match(solution, /N=\(x-6\)\*\(x-7\)\^7.*D\^2>0: N\*D=0/);
  assert.match(solution, /First failure: 3 → 4 \(\d+ eligible cells\).*changed definedness/);
  assert.match(solution, /Rechecked fix after step 3: result\.chain\.recovery\.replacement\. Collect and clear on domain\./);
  assert.match(solution, /Replay 4 alone: refuted at 4 → 5/);
  assert.match(solution, /Other text at steps 5, 7\. Fresh audit: all 6 links equivalent/);
  assert.doesNotMatch(solution, /structurally distinct/);
  assert.match(solution, /Final answer: x in \{6\}\.\nOverall: incomplete; target: established; supplied chain: refuted/);
  const legacy = { ...chain.recovery, format: undefined, steps: [expression, expression, expression, chain.recovery.replacement] };
  // Explanation precedes report projection, which can replace a polynomial with a reference.
  const text = explain(construct({ expression }), { method: "construct", status: "incomplete", chain: { ...chain, recovery: legacy } });
  assert.match(text, /Rechecked fix after step 3: result\.chain\.recovery\.steps\[3\]/);
  assert.doesNotMatch(text, /chain\.recovery\.replacement/);
});

test("a compact recovery never extends a recheck past its restart or over an unsupported suffix", () => {
  const evidence = construct({ expression: "8*x=24" });
  const edit = { format: "submitted_edit", replacement: "2*x=6" };
  const recovery = { ...edit, status: "rechecked", restartAt: 2, reason: "Divide by four.", rechecked: true };
  const replay = { ...edit, status: "unsupported", replacedStep: 3, rechecked: false, checkedTransitions: 2,
    firstFailure: { from: 3, to: 4 }, unverifiedSuffix: { from: 4, to: 6, reason: "Outside grammar." } };
  const render = (changes, unresolved = []) => explain(evidence, { status: "incomplete", unresolved,
    chain: { status: "refuted", firstFailure: { from: 2, to: 3, reason: "refuted" }, recovery, replay, ...changes } });
  for (const text of [render({}), render({}, ["界".repeat(3000)])]) {
    assert.equal(text.split(edit.replacement).length, 2);
    assert.match(text, /Rechecked fix after step 2: 2\*x=6\. Divide by four\./);
    assert.match(text, /Replay \(edit 3 only\): unsupported.*Unchecked replay steps 4\.\.6: Outside grammar/);
    assert.match(text, /Overall: incomplete; target: established; supplied chain: refuted/);
    assert.doesNotMatch(text, /Corrected replay|transitions rechecked equivalent/);
  }
  const earlier = render({ recovery: { ...recovery, restartAt: 1 }, replay: {
    status: "incomplete", steps: [], rechecked: false, reason: "No single-step replay." } });
  assert.match(earlier, /Rechecked fix: 2\*x=6/);
  assert.match(earlier, /Replay: incomplete\. No single-step replay/);
  assert.doesNotMatch(earlier, /after step 2|edit 3/);
  const unchecked = render({ recovery: { ...recovery, rechecked: false }, replay: { ...replay, status: "exact_equivalence" } });
  assert.doesNotMatch(unchecked, /Rechecked fix|Corrected replay|transitions rechecked equivalent/);
  assert.match(unchecked, /edit 3 only with 2\*x=6.*equivalence unconfirmed/);
  const malformed = render({ recovery: { ...recovery, replacement: null }, replay: {
    ...edit, replacedStep: 3, checkedTransitions: 5, status: "exact_equivalence", rechecked: true, replacement: "" } });
  assert.doesNotMatch(malformed, /Rechecked fix|transitions rechecked equivalent/);
});

test("legacy and compact edits can mix without copying the submitted prefix or hiding a different replay", () => {
  const evidence = construct({ expression: "9*x=45" });
  const chain = {
    status: "refuted", firstFailure: { from: 2, to: 3, reason: "refuted" },
    recovery: { status: "rechecked", rechecked: true, restartAt: 2, steps: ["9 * x = 45", "3*x=15", "x=5"],
      reason: "Divide by three." },
    replay: { format: "submitted_edit", replacedStep: 3, replacement: "x=5", rechecked: true,
      checkedTransitions: 4, status: "exact_equivalence" },
  };
  const render = () => explain(evidence, { status: "incomplete", chain });
  const text = render();
  assert.match(text, /Rechecked fix after step 2: x=5\. Divide by three/);
  assert.equal(text.split("x=5").length, 2);
  assert.doesNotMatch(text, /9 \* x = 45|3\*x=15/);
  chain.replay.replacement = "2*x=10";
  assert.match(render(), /step 3 only with 2\*x=10; all 4 transitions rechecked equivalent/);
  chain.recovery.steps[0] = "9*x=45+0/x";
  assert.match(render(), /Rechecked replacement: 9\*x=45\+0\/x → 3\*x=15 → x=5/);
});

test("prior and current checked recovery reasons use the same guarded explanation", () => {
  for (const [expression, fix, prior, current, compact] of [
    ["-4*x<8", "x>-2", "Isolate the variable, reversing order for a negative coefficient.",
      "Isolate; reverse order for a negative coefficient.", "Isolate; flip order if coefficient < 0."],
    ["1/x=3", "1-3*x=0/x", "Collect the residual and clear nonzero denominators, retaining guards.",
      "Collect terms and clear denominators; keep guards.", "Collect and clear on domain."],
    ["1/x>3", "-3*x^2+x>0/x", "Multiply by the positive denominator square and retain all original holes.",
      "Multiply by the denominator squared; keep guards.", "Keep holes."],
    ["x^2=4", "(x-2)*(x+2)=0", "Extract a rational linear factor, keeping its zero and the full residual.",
      "Extract a linear factor without cancelling it.", "Factor without cancelling."],
    ["x^2+x=2", "x^2=2-x", "Move lower-degree terms across the comparison without dividing by a variable.",
      "Move lower-degree terms to the right.", "Transpose lower terms."],
  ]) {
    const evidence = construct({ expression });
    const render = reason => explain(evidence, { status: "incomplete", chain: {
      status: "refuted", firstFailure: { from: 1, to: 2, reason: "refuted" },
      recovery: { steps: [expression, fix], restartAt: 1, rechecked: true, reason },
    } });
    assert.equal(render(prior), render(current));
    assert.ok(render(current).includes(`Rechecked fix: ${fix}. ${compact}`));
    assert.ok(render(`${current} Extra condition.`).includes(`${current} Extra condition.`));
  }
});

test("parameter chains identify the entire unchecked range and the unsupported step separately", () => {
  const text = explain({
    variable: "x", parameter: "a", expression: "a*x=0", rechecked: true,
    branches: [{ condition: "a != 0", kind: "one", solutions: ["0"], reason: "Divide by a.", checked: true },
      { condition: "a = 0", kind: "all", solutions: [], reason: "Identity.", checked: true }],
  }, { variables: ["x", "a"], status: "incomplete", chain: {
    status: "refuted", firstFailure: { from: 1, to: 2, condition: "a = 0", reason: "Solution set changed." },
    uncheckedSteps: { from: 3, through: 6, unsupportedStep: 5, reason: "Not a polynomial equation." },
  } });
  assert.match(text, /First failure: 1 → 2 when a = 0: Solution set changed/);
  assert.match(text, /Unchecked supplied steps 3 through 6 \(unsupported step 5\): Not a polynomial equation/);
  assert.match(text, /Overall: incomplete; target: established; supplied chain: refuted/);
});

test("unsupported is not empty; oversized results explicitly defer instead of losing cases", () => {
  const unsupported = explain(construct({ expression: "sin(x)=1" }), { targetStatus: "unsupported", claim: "sin(x)=1" });
  assert.match(unsupported, /Unsupported: no conclusion/);
  assert.doesNotMatch(unsupported, /No solution|∅/);
  const huge = explain(construct({ expression: "x=1" }), { unresolved: ["π".repeat(3600)], status: "incomplete" });
  assert.match(huge, /exceed the text limit.*structured evidence/);
  assert.doesNotMatch(huge, /x in/);
});
