import { isProxy } from "node:util/types";
import { elementaryCompiler, reduceClaim, Unsupported } from "./elementary-reduction.js";
import { arithmetic, term } from "./polynomial.js";
import { prepareProblem } from "./problem.js";
import { realPartition } from "./real-audit.js";

const scope = "Exact univariate real cells under the assumptions and original domain guards. Not a formal proof.";
const fits = report => Buffer.byteLength(JSON.stringify(report)) < 40000;
const id = index => `r${index}`;

function request(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) || !Object.hasOwn(args, "problem")) {
    throw new Error("Expected a plain elementary solve request with a problem.");
  }
  const input = Object.create(null);
  for (const key of Reflect.ownKeys(args)) {
    const field = Object.getOwnPropertyDescriptor(args, key);
    if (!["problem", "problemId"].includes(key) || !field.enumerable || !Object.hasOwn(field, "value")) {
      throw new Error("Use only problem and optional problemId data fields.");
    }
    input[key] = field.value;
  }
  if ("problemId" in input && typeof input.problemId !== "string") throw new Error("Expected a problemId string.");
  return input;
}

function ensure(value) {
  if (!value) throw new Error("Elementary reduction and original-input replay disagree.");
}

function holds(sign, op) {
  if (sign === null) return null;
  if (sign === 0) return ["=", "<=", ">="].includes(op);
  return (sign < 0 ? ["<", "<=", "!="] : [">", ">=", "!="]).includes(op);
}

// Compare the two contributions to LHS-RHS: sqrt(F)-sqrt(G) and A-B.
// Read each original offset's poles but never partition at its own zeros.
function rootPairOrder(sides, fraction, column) {
  const { multiply, add } = arithmetic();
  function offset({ offset }) {
    if (!offset?.value) return { n: term(offset?.signedP ?? 0n), d: term(offset?.q ?? 1n) };
    const { numerator, denominator } = offset.value;
    return { n: offset.sign === "-" ? multiply(term(-1n), numerator) : numerator, d: denominator };
  }
  const read = sides.map(s => fraction(s.value, true));
  const holes = sides.filter(s => s.offset?.value).map(s => fraction(s.offset.value, false));
  const [a, b] = sides.map(offset);
  const n = add(multiply(a.n, b.d), multiply(b.n, a.d), -1n);
  const d = multiply(a.d, b.d);
  const shift = column(n), divisor = column(d);
  const [f, g] = sides.map(s => s.value);
  const fn = multiply(f.numerator, g.denominator), gn = multiply(g.numerator, f.denominator);
  const difference = add(fn, gn, -1n), diff = column(difference);
  const q = n.size ? multiply(d, d) : term(1n);
  const w = multiply(multiply(n, n), multiply(f.denominator, g.denominator));
  const excess = column(add(w, multiply(add(fn, gn, 1n), q), -1n));
  // (F-G-D^2)^2 - 4*D^2*G has roots at both squared magnitudes
  // (sqrt(F) +/- sqrt(G))^2. Only the lower boundary can give equality.
  const residual = add(multiply(difference, q), w, -1n);
  const product = column(add(multiply(residual, residual), multiply(w, multiply(gn, q)), -4n));
  return signs => {
    const [l, r] = read.map(get => get(signs));
    if (!l || !r || l.sign < 0 || r.sign < 0 || holes.some(get => !get(signs))) return null;
    const scale = l.denominator * r.denominator;
    const roots = signs[diff] * scale, offsets = signs[shift] * signs[divisor];
    if (!offsets) return roots;
    if (!roots || roots === offsets) return offsets;
    // Between the boundaries or above their midpoint, the offset wins,
    // including at the outer sum. Below both, the root difference wins.
    if (signs[product] < 0 || signs[excess] * scale > 0) return offsets;
    return signs[product] === 0 ? 0 : roots;
  };
}

// Rebuild the order in the original orientation, without the transformed
// comparison or its truth column. Read numerator, denominator and guard signs
// separately.
function originalChart({ claim, assumptions }) {
  const { left, right, relation, variables } = claim;
  const columns = [];
  const column = numerator => columns.push({ variables, numerator, denominator: term(1n), guardPolynomials: [] }) - 1;
  function fraction(value, needSign) {
    const d = column(value.denominator), guards = value.guardPolynomials.map(column);
    const n = needSign ? column(value.numerator) : null;
    return signs => {
      if (!signs[d] || guards.some(i => !signs[i])) return null;
      return { denominator: signs[d], sign: needSign ? signs[n] * signs[d] : null };
    };
  }
  const sides = [left, right];
  const constraints = assumptions.map(item => fraction(item, true));
  function chart(compare) {
    return realPartition(columns).map(({ cell, signs }) => ({
      cell, claim: holds(compare(signs), relation),
      assumptions: constraints.map((get, i) => holds(get(signs)?.sign ?? null, assumptions[i].relation)),
    }));
  }
  if (sides.every(s => s.kind === "sqrt") && sides.some(s => s.offset)) {
    return chart(rootPairOrder(sides, fraction, column));
  }
  const { multiply, add } = arithmetic();
  const radical = sides.some(s => s.kind === "sqrt");
  // Rebuild N/D ∓ P/Q without a separate cut at P = 0. Neither fraction's
  // hidden holes can be recovered from the product denominator alone.
  const fractions = sides.map(({ value }, i) => {
    const offset = sides[1 - i].offset;
    if (offset === undefined) return value;
    const { numerator, denominator, guardPolynomials } = value;
    if (offset.value) {
      const { numerator: p, denominator: q, guardPolynomials: guards } = offset.value;
      return {
        numerator: add(multiply(numerator, q), multiply(p, denominator), offset.sign === "+" ? -1n : 1n),
        denominator: multiply(denominator, q), guardPolynomials: [...guardPolynomials, ...guards],
      };
    }
    const scale = term(offset.q);
    return {
      numerator: add(multiply(scale, numerator), denominator, -offset.signedP),
      denominator: multiply(scale, denominator), guardPolynomials,
    };
  });
  const read = sides.map((s, i) => fraction(fractions[i], radical || s.kind === "log"));
  const positive = sides.some(s => s.kind === "exp") && sides.some(s => s.kind === "plain" && s.normalized === "0");
  function operand(i) {
    const side = sides[i], other = sides[1 - i];
    const { numerator: n, denominator: d } = fractions[i];
    if (side.kind !== "plain") return { n, d };
    if (other.kind === "sqrt") return { n: multiply(n, n), d: multiply(d, d) };
    // Inverse images of 0 under log and 1 under exp, respectively.
    return { n: term(other.kind === "log" ? 1n : 0n), d: term(1n) };
  }
  const a = operand(0), b = operand(1);
  const cross = positive ? null : column(add(multiply(b.n, a.d), multiply(a.n, b.d), -1n));
  function order(signs) {
    const values = read.map(get => get(signs));
    if (values.some((v, i) => !v || (sides[i].kind === "log" && v.sign <= 0) ||
        (sides[i].kind === "sqrt" && v.sign < 0))) return null;
    if (positive) return left.kind === "exp" ? 1 : -1;
    if (radical) {
      // sqrt has the sign of its radicand. Only two strictly positive
      // sides after isolation require a magnitude comparison.
      const [l, r] = values.map(v => v.sign);
      if (l !== r || !l) return Math.sign(l - r);
    }
    const denominators = values.map((v, i) => sides[i].kind === "plain" ? 1 : v.denominator);
    const direction = left.kind === "power" && right.p < right.q ? -1 : 1;
    return -signs[cross] * denominators[0] * denominators[1] * direction;
  }
  return chart(order);
}

function replay(prepared, rows, solutions) {
  const chart = originalChart(prepared);
  ensure(chart.length === rows.length);
  let found = 0, boundaries = 0;
  for (const [i, { cell, claim, assumptions }] of chart.entries()) {
    const row = rows[i];
    ensure(cell.kind === row.cell.kind && claim === row.claim && assumptions.every((t, j) => t === row.assumptions[j]));
    if (cell.kind === "root") {
      // Index among the ordered roots of the same squarefree polynomial
      // identifies an irrational endpoint even if the isolators differ.
      boundaries++;
      ensure(JSON.stringify(cell.polynomial) === JSON.stringify(row.cell.polynomial));
      ensure(JSON.stringify(cell.point) === JSON.stringify(row.cell.point));
    }
    if (claim !== true || !assumptions.every(t => t === true)) continue;
    const solution = solutions[found++];
    ensure(solution?.kind === cell.kind);
    if (cell.kind === "root") ensure(solution.root === id(boundaries));
    else {
      ensure(solution.open === true && solution.lower === (boundaries ? id(boundaries) : "-infinity"));
      ensure(solution.upper === (i === chart.length - 1 ? "+infinity" : id(boundaries + 1)));
    }
  }
  ensure(found === solutions.length);
}

function solve(prepared) {
  const { problem, problemId, claim, assumptions, exclusions } = prepared;
  const reduction = reduceClaim(claim);
  const chart = realPartition([...reduction.columns, ...assumptions]);
  const rows = chart.map(row => ({
    cell: row.cell, claim: reduction.truth(row), assumptions: row.truth.slice(reduction.columns.length),
  }));
  const roots = [], solutionCells = [];
  let eligible = 0, satisfying = 0, rootPolynomial;
  for (const [i, row] of rows.entries()) {
    const { cell } = row;
    if (cell.kind === "root") {
      const root = { id: id((i + 1) / 2), claim: row.claim, assumptions: row.assumptions };
      if (cell.point) root.point = cell.point;
      else {
        rootPolynomial = cell.polynomial;
        root.lower = cell.lower;
        root.upper = cell.upper;
      }
      roots.push(root);
    }
    if (!row.assumptions.every(t => t === true)) continue;
    satisfying++;
    if (row.claim === null) continue;
    eligible++;
    if (row.claim) solutionCells.push(cell.kind === "root" ? { kind: "root", root: id((i + 1) / 2) } : {
      kind: "interval", open: true, lower: i ? id(i / 2) : "-infinity",
      upper: i + 1 === rows.length ? "+infinity" : id(i / 2 + 1),
    });
  }
  replay(prepared, rows, solutionCells);
  const unresolved = [...problem.obligations];
  if (!eligible) unresolved.push(satisfying ? "Claim undefined everywhere under the assumptions." : "No cell satisfies every assumption.");
  const steps = [{
    rule: "original_domain", reason: `Keep all assumptions and original domain conditions: ${exclusions.join("; ") || "all real inputs"}.`,
  }, reduction.step, {
    rule: "sign_chart", cells: rows.length, truth: rows.map(row => [row.claim, ...row.assumptions]),
    reason: "Sturm isolation separates ordered roots and open intervals. Truth follows claim then assumptions; null means undefined.",
  }, {
    rule: "original_recheck", checkedCells: rows.length, included: solutionCells.length, omitted: rows.length - solutionCells.length,
    reason: "Repartition original guards and cross-products. Check original order, every endpoint, interval and omission.",
  }];
  return {
    status: unresolved.length ? "incomplete" : "solved", problemId, variable: problem.variables[0], method: reduction.method, scope,
    expression: problem.claim, assumptions: problem.assumptions, relation: claim.relation, exclusions,
    interpretation: "Root IDs include domain cuts and holes. Pairs are exact fractions. Each open isolator contains one root of rootPolynomial (descending coefficients).",
    solutionCells, roots, ...(rootPolynomial && { rootPolynomial }),
    cellCount: rows.length, eligibleCellCount: eligible, emptyDomain: !eligible,
    derivation: steps.map(step => ({ ...step, checked: true })), rechecked: true, unresolved,
  };
}

export function elementarySolve(args) {
  const input = request(args);
  let prepared;
  function unsupported(reason) {
    // prepareProblem validates the spec and all labels before calling our
    // compiler, even if the claim or an assumption is outside its grammar.
    const spec = prepared?.problem ?? input.problem;
    const labels = Object.hasOwn(spec, "obligations") ? spec.obligations : [];
    const report = {
      status: "unsupported", method: null, scope: "No solution set established. No sampling fallback.", reason,
      solutionCells: [], roots: [], derivation: [], rechecked: false, cellCount: 0, eligibleCellCount: 0,
      exclusions: prepared?.exclusions ?? [], unresolved: [...labels, reason],
    };
    if (prepared) {
      report.problemId = prepared.problemId;
      report.variable = prepared.problem.variables[0];
    }
    if (!fits(report)) {
      report.exclusions = [];
      report.unresolved.push("Guard list exceeds the output limit; refer to the original input.");
    }
    return report;
  }
  try {
    prepared = prepareProblem(input.problem, input.problemId, elementaryCompiler());
  } catch (error) {
    if (error instanceof Unsupported || error.message === "Problem uses an undeclared variable.") return unsupported(error.message);
    throw error;
  }
  const { variables, domain, quantifier } = prepared.problem;
  if (variables.length !== 1 || domain !== "real" || quantifier !== "solve") {
    return unsupported("Elementary solving requires one real variable and quantifier solve.");
  }
  try {
    const result = solve(prepared);
    return fits(result) ? result : unsupported("Exact derivation exceeds the report limit. Simplify without dropping guards.");
  } catch (error) {
    return unsupported(error.message);
  }
}
