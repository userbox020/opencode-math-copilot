import { isProxy } from "node:util/types";
import { createCompiler } from "./algebra.js";
import { arithmetic, term } from "./polynomial.js";
import { prepareProblem } from "./problem.js";
import { realPartition } from "./real-audit.js";

const scope = "Exact real solution sets for every admissible parameter cell. Submitted steps are audited separately. Not a formal proof.";
const method = "parameter_sign_chart";
const equal = (p, q) => p.size === q.size && [...p].every(([k, n]) => q.get(k) === n);

function bounded(report, joint = false) {
  if (Buffer.byteLength(JSON.stringify(report)) >= 40000) {
    throw new Error(joint ? "Common parameter chart exceeds the report limit." : "Parameter solution exceeds the report limit.");
  }
  return report;
}

function check(ok) {
  if (!ok) throw new Error("Exact parameter solution replay failed.");
}

function request(args) {
  const keys = ["problem", "problemId", "parameter", "steps"];
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args))) throw new Error("Expected a plain request.");
  const input = Object.create(null);
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!keys.includes(key) || !field.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) {
      throw new Error(`Use only data fields: ${keys.join(", ")}.`);
    }
    input[key] = field.value;
  }
  if ("problemId" in input && typeof input.problemId !== "string") throw new Error("Expected a problemId string.");
  if (typeof input.parameter !== "string" || !/^[a-zA-Z]$/.test(input.parameter)) {
    throw new Error("Specify a single ASCII parameter letter.");
  }
  if ("steps" in input) {
    const { steps } = input;
    if (isProxy(steps) || !Array.isArray(steps) || Object.getPrototypeOf(steps) !== Array.prototype ||
        steps.length < 2 || steps.length > 10 || Reflect.ownKeys(steps).length !== steps.length + 1) {
      throw new Error("Use a dense array of 2..10 steps.");
    }
    input.steps = Array.from({ length: steps.length }, (_, i) => {
      const field = Object.getOwnPropertyDescriptor(steps, i);
      if (!field?.enumerable || typeof field.value !== "string" || !field.value.trim() || field.value.length > 512) {
        throw new Error("Each step must be a nonempty equation string of at most 512 characters.");
      }
      return field.value;
    });
  }
  return input;
}

function render(poly) {
  return [...poly].sort(([a], [b]) => b.length - a.length).map(([key, n], i) => {
    const sign = n < 0n ? (i ? " - " : "-") : (i ? " + " : "");
    const value = n < 0n ? -n : n;
    const power = key.length > 1 ? `${key[0]}^${key.length}` : key;
    return sign + (!key ? String(value) : value === 1n ? power : `${value}*${power}`);
  }).join("") || "0";
}

// Optional exact division in Z[t]. Never discard the divisor's zero cells.
function quotient(n, d, parameter) {
  if (!d.size) return null;
  const { add, multiply } = arithmetic();
  const lead = p => [...p.keys()].reduce((a, b) => a.length > b.length ? a : b);
  const k = lead(d), q = new Map();
  let r = n;
  while (r.size) {
    const j = lead(r);
    if (j.length < k.length || r.get(j) % d.get(k)) return null;
    const key = parameter.repeat(j.length - k.length), value = r.get(j) / d.get(k);
    q.set(key, value);
    r = add(r, multiply(term(value, key), d), -1n);
  }
  check(equal(multiply(q, d), n));
  return q;
}

function equation(item, variable, parameter) {
  if (item.relation !== "=" || !item.polynomial || item.guardPolynomials.some(p => !p.has("") || p.size !== 1) ||
      item.variables.some(v => v !== parameter && v !== variable)) {
    throw new Error("Expected a polynomial equation in the declared variables without domain holes.");
  }
  const coefficients = [new Map(), new Map(), new Map()];
  for (const [key, n] of item.polynomial) {
    const degree = key.split(variable).length - 1;
    if (degree > 2) throw new Error(`Degree in ${variable} exceeds two.`);
    coefficients[degree].set(parameter.repeat(key.length - degree), n);
  }
  const [C, B, A] = coefficients;
  const { add, multiply } = arithmetic();
  const D = add(multiply(B, B), multiply(term(4n), multiply(A, C)), -1n);
  const linear = { numerator: multiply(term(-1n), C), denominator: B };
  const quadratic = { numerator: multiply(term(-1n), B), denominator: multiply(term(2n), A) };

  // Rebuild the original numerator by Horner expansion. With Y = d*x - n,
  // verify Y^2 - D = 4*A*P (and d*x - n = P - A*x^2 for the linear case).
  const x = term(1n, variable), P = item.numerator;
  const rebuilt = add(multiply(add(multiply(A, x), B, 1n), x), C, 1n);
  check(item.scale > 0n && equal(rebuilt, P));
  const affine = ({ numerator, denominator }) => add(multiply(denominator, x), numerator, -1n);
  check(equal(affine(linear), add(P, multiply(A, term(1n, variable.repeat(2))), -1n)));
  const y = affine(quadratic);
  check(equal(quadratic.denominator, add(A, A, 1n)));
  check(equal(add(multiply(y, y), D, -1n), multiply(multiply(term(4n), A), P)));
  const square = !B.size ? quotient(linear.numerator, A, parameter) : null;
  return { A, B, C, D, linear, quadratic, square };
}

function fraction({ numerator, denominator }, radical = "") {
  const top = render(numerator) + radical;
  return render(denominator) === "1" ? top : `(${top})/(${render(denominator)})`;
}

function solveCell(eq, [a, b, c, d]) {
  if (!a && !b) {
    return c ? { kind: "none", solutions: [], reason: "A = B = 0, C != 0: nonzero constant." }
      : { kind: "all", solutions: ["all real numbers"], reason: "A = B = C = 0: identity." };
  }
  if (!a) return {
    kind: "one", solutions: [c ? fraction(eq.linear) : "0"],
    reason: "A = 0, B != 0: divide the linear equation by B.",
  };
  if (d < 0) return { kind: "none", solutions: [], reason: "A != 0, D < 0: no real square equals D." };
  if (!d) return {
    kind: "one", solutions: [b ? fraction(eq.quadratic) : "0"],
    reason: "A != 0, D = 0: one double root.",
  };
  if (eq.square) {
    const root = `sqrt(${render(eq.square)})`;
    return {
      kind: "two", solutions: [`-${root}`, root],
      reason: "A != 0, B = 0, D > 0: only here divide by A and take both square roots of -C/A.",
    };
  }
  const root = `sqrt(${render(eq.D)})`;
  return {
    kind: "two", solutions: [fraction(eq.quadratic, ` - ${root}`), fraction(eq.quadratic, ` + ${root}`)],
    reason: "A != 0, D > 0: both signs give distinct roots with denominator 2*A.",
  };
}

// Compute the count independently of the display cases. Nonzero affine
// slope gives a bijection, including at isolated irrational parameters.
function replayCount([a, b, c, d], slope, linearSlope) {
  check(slope === a && linearSlope === b);
  if (!a || !c) check(d === b * b);
  if (!b) check(d === -a * c);
  if (slope) return ["none", "one", "two"][d + 1];
  if (linearSlope) return "one";
  return c === 0 ? "all" : "none";
}

function describe(rows, parameter) {
  const roots = [];
  let rootPolynomial;
  for (const [i, { cell }] of rows.entries()) {
    check(cell.kind === (i % 2 ? "root" : "interval"));
    if (cell.kind !== "root") continue;
    const id = `r${roots.length + 1}`;
    if (cell.point) roots.push({ id, point: cell.point });
    else {
      rootPolynomial = cell.polynomial;
      roots.push({ id, lower: cell.lower, upper: cell.upper });
    }
  }
  check(rows.length === 2 * roots.length + 1);
  function label({ point, id }) {
    return !point ? id : point[1] === "1" ? point[0] : point.join("/");
  }
  const cells = rows.map((_, i) => {
    if (i % 2) {
      const root = roots[(i - 1) / 2];
      return { when: { kind: "root", root: root.id }, condition: `${parameter} = ${label(root)}` };
    }
    const lower = roots[i / 2 - 1], upper = roots[i / 2];
    const when = { kind: "interval", lower: lower?.id ?? "-infinity", upper: upper?.id ?? "+infinity", open: true };
    const condition = !roots.length ? `${parameter} is real`
      : `${lower ? `${label(lower)} < ` : ""}${parameter}${upper ? ` < ${label(upper)}` : ""}`;
    return { when, condition };
  });
  return { roots, cells, ...(rootPolynomial && { rootPolynomial }) };
}

// Equal cardinality suffices only for zero or infinitely many roots.
// Compare unique roots by cross multiplication, or both Vieta ratios
// for two distinct roots. All minors are signed on the common chart.
function comparison(p, q, column) {
  const { multiply, add } = arithmetic();
  const minor = (a, b, c, d) => column(add(multiply(a, b), multiply(c, d), -1n));
  const ab = minor(p.A, q.B, q.A, p.B);
  const ac = minor(p.A, q.C, q.A, p.C);
  const bc = minor(p.B, q.C, q.B, p.C);
  const beforeDouble = minor(p.quadratic.denominator, q.C, p.B, q.B);
  const afterDouble = minor(q.quadratic.denominator, p.C, p.B, q.B);
  return (left, right, signs) => {
    if (left.kind !== right.kind) return `Solution set changed from ${left.kind} to ${right.kind}.`;
    if (left.kind === "all" || left.kind === "none") return null;
    if (left.kind === "two") {
      return signs[ab] || signs[ac] ? "Distinct-root quadratics are not proportional." : null;
    }
    const index = left.signs[0] ? (right.signs[0] ? ab : beforeDouble) : (right.signs[0] ? afterDouble : bc);
    return signs[index] ? "The unique roots differ by exact cross multiplication." : null;
  };
}

function audit(comparisons, eligible) {
  const links = [];
  if (!eligible.length) return { status: "unsupported", reason: "No admissible parameter cell.", checkedTransitions: 0, links };
  let firstFailure;
  for (const [i, compare] of comparisons.entries()) {
    const from = i + 1, to = i + 2;
    let failingCells = 0, witness;
    // Eligible rows and target branches have the same order, even with excluded cuts.
    for (const [branchIndex, { states, signs, cell }] of eligible.entries()) {
      const reason = compare(states[i], states[i + 1], signs);
      if (!reason) continue;
      failingCells++;
      witness ??= { branchIndex, reason };
      firstFailure ??= { from, to, ...cell, reason };
    }
    links.push({
      from, to, status: witness ? "refuted" : "exact_equivalence", establishesChain: !firstFailure,
      checkedCells: eligible.length, failingCells, ...(witness && { witness }),
    });
  }
  return {
    ...(firstFailure ? { status: "refuted", firstFailure } : { status: "exact_equivalence", transitions: comparisons.length }),
    checkedCells: eligible.length, checkedTransitions: links.length, links,
  };
}

function solve(prepared, base, equations) {
  const { problem, assumptions } = prepared;
  const { parameter } = base;
  const columns = [...assumptions];
  const column = numerator => columns.push({
    variables: [parameter], numerator, denominator: term(1n), guardPolynomials: [],
  }) - 1;
  const guards = assumptions.map(item => ({
    n: column(item.numerator), d: column(item.denominator), guards: item.guardPolynomials.map(column),
  }));
  const offsets = equations.map(eq => [eq.A, eq.B, eq.C, eq.D, eq.quadratic.denominator, eq.linear.denominator].map(column));
  const comparisons = equations.slice(1).map((eq, i) => comparison(equations[i], eq, column));
  const rows = realPartition(columns);
  const { cells, ...boundaries } = describe(rows, parameter);
  const eligible = comparisons.length ? [] : null, branches = [];
  for (const [i, { signs, truth }] of rows.entries()) {
    if (!truth.slice(0, assumptions.length).every(t => t === true)) continue;
    const states = offsets.map(indices => {
      const [a, b, c, d, slope, linearSlope] = indices.map(index => signs[index]);
      const values = [a, b, c, d];
      return { signs: values, kind: replayCount(values, slope, linearSlope) };
    });
    eligible?.push({ states, signs, cell: cells[i] });
    const result = solveCell(equations[0], states[0].signs);
    check(result.kind === states[0].kind);
    branches.push({ ...cells[i], ...result, checked: true });
  }

  // Recompute admissibility from the original numerator, denominator and
  // every guard. Walk the emitted cells in order, checking omissions too.
  let included = 0, boundariesSeen = 0;
  for (const { cell, signs } of rows) {
    if (cell.kind === "root") boundariesSeen++;
    const allowed = guards.every(({ n, d, guards }, j) => {
      if (!signs[d] || guards.some(k => !signs[k])) return false;
      const s = signs[n] * signs[d];
      return { "=": !s, "!=": !!s, "<": s < 0, ">": s > 0, "<=": s <= 0, ">=": s >= 0 }[assumptions[j].relation];
    });
    if (!allowed) continue;
    const when = branches[included++]?.when;
    check(when?.kind === cell.kind);
    if (cell.kind === "root") check(when.root === `r${boundariesSeen}`);
    else {
      check(when.open && when.lower === (boundariesSeen ? `r${boundariesSeen}` : "-infinity"));
      check(when.upper === (boundariesSeen === boundaries.roots.length ? "+infinity" : `r${boundariesSeen + 1}`));
    }
  }
  check(included === branches.length);
  const unresolved = [...problem.obligations];
  if (!included) unresolved.push("No parameter cell satisfies all assumptions.");
  const { A, B, C, D } = equations[0];
  return {
    ...base, status: unresolved.length ? "incomplete" : "solved", scope, method,
    expression: problem.claim, assumptions: problem.assumptions,
    interpretation: "Solutions give values of the unknown. Root IDs are ordered parameter cuts. Pairs are fractions; open isolators identify roots of rootPolynomial (descending coefficients).",
    ...boundaries, branches, cellCount: rows.length, eligibleCellCount: included, emptyDomain: !included,
    derivation: [
      { rule: "collect_coefficients", A: render(A), B: render(B), C: render(C), checked: true,
        reason: `Reconstruct the numerator of LHS minus RHS as P = A*${base.variable}^2 + B*${base.variable} + C.` },
      { rule: "complete_square", D: render(D), checked: true,
        reason: `D = B^2 - 4*A*C. Verify (2*A*${base.variable} + B)^2 - D = 4*A*P before dividing.` },
      { rule: "sign_chart", cells: rows.length, checked: true,
        reason: "Isolate all parameter roots by Sturm signs, including zeros of A, B, C, D and assumption boundaries." },
      { rule: "original_recheck", checkedCells: rows.length, included, omitted: rows.length - included, checked: true,
        reason: "Check each omission and boundary against original assumptions and guards; verify affine slopes, signs and root counts." },
    ],
    rechecked: true, unresolved, ...(comparisons.length && { chain: audit(comparisons, eligible) }),
  };
}

class Unsupported extends Error {}

function solveSteps(prepared, base, original, steps, compile) {
  const equations = [];
  let reason;
  try {
    if (compile(steps[0], true).normalized !== prepared.claim.normalized) {
      throw new Error("First step must match the normalized original equation.");
    }
    equations.push(original);
    for (const text of steps.slice(1)) {
      equations.push(equation(compile(text, true), base.variable, base.parameter));
    }
  } catch (error) {
    reason = error.message;
  }

  // Try the longest compiled prefix first (at most nine joint charts).
  // Keep its target branches and cuts together with any failure citing them.
  while (true) {
    try {
      const result = solve(prepared, base, equations.length ? equations : [original]);
      if (equations.length < steps.length) {
        const { chain = { checkedTransitions: 0, links: [] } } = result;
        const from = equations.length ? chain.checkedTransitions + 2 : 1;
        result.chain = {
          ...chain,
          ...(chain.status !== "refuted" && { status: "unsupported", reason: chain.reason ?? reason }),
          uncheckedSteps: { from, through: steps.length, unsupportedStep: equations.length + 1, reason },
        };
      }
      return bounded(result, equations.length > 1);
    } catch (error) {
      if (equations.length <= 1) throw error;
      reason = error.message;
    }
    equations.pop();
  }
}

export function parameterSolve(args, compile = createCompiler()) {
  const { problem, problemId, parameter, steps } = request(args);
  const base = { parameter };
  let prepared;
  function unsupported(reason) {
    // prepareProblem validates the entire label list before compiling any
    // expression. Keep those labels open even if the grammar is unsupported.
    const labels = prepared?.problem.obligations ?? Object.getOwnPropertyDescriptor(problem, "obligations")?.value ?? [];
    return {
      ...base, status: "unsupported", method, scope: "No solution set established. No sampling fallback.",
      reason, roots: [], branches: [], derivation: [], rechecked: false,
      unresolved: [...labels, reason],
      ...(steps && { chain: { status: "unsupported", reason, checkedTransitions: 0, links: [] } }),
    };
  }
  try {
    prepared = prepareProblem(problem, problemId, text => {
      try { return compile(text, true); } catch (error) { throw new Unsupported(error.message); }
    });
  } catch (error) {
    if (error instanceof Unsupported || error.message === "Problem uses an undeclared variable.") return unsupported(error.message);
    throw error;
  }
  base.problemId = prepared.problemId;
  const { variables, domain, quantifier } = prepared.problem;
  if (variables.length !== 2 || !variables.includes(parameter) || domain !== "real" || quantifier !== "solve") {
    return unsupported("Use two declared real variables, quantifier solve and one declared parameter.");
  }
  const variable = base.variable = variables.find(v => v !== parameter);
  if (prepared.assumptions.some(item => item.variables.includes(variable))) {
    return unsupported("Assumptions must involve only the parameter.");
  }
  try {
    const original = equation(prepared.claim, variable, parameter);
    return steps ? solveSteps(prepared, base, original, steps, compile) : bounded(solve(prepared, base, [original]));
  } catch (error) {
    return unsupported(error.message);
  }
}
