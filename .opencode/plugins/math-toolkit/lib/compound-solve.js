import { isProxy } from "node:util/types";
import { compoundCompiler, fourWorkingOperands, nonnegativeWitness, ratioTarget, reduceCompound, signedNormCut } from "./compound-reduction.js";
import { cellScope, chartOrder, rootInterpretation } from "./construct.js";
import { Unsupported } from "./elementary-reduction.js";
import { crossingReplay, fourCrossing, signedCrossing, signedCrossingReplay } from "./four-crossing.js";
import { arithmetic, term } from "./polynomial.js";
import { prepareProblem } from "./problem.js";
import { realPartition, realPartitionWithAuxiliary } from "./real-audit.js";
import { createChartMemo } from "./real-roots.js";
import { signedPlan } from "./signed-residual.js";

const fits = report => Buffer.byteLength(JSON.stringify(report)) < 36000;
const id = index => `r${index}`;

function request(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) || !Object.hasOwn(args, "problem")) {
    throw new Error("Expected a plain compound solve request with a problem.");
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

function holds(sign, op) {
  if (sign === null) return null;
  if (!sign) return ["=", ">=", "<="].includes(op);
  return (sign > 0 ? [">", ">=", "!="] : ["<", "<=", "!="]).includes(op);
}

// Try a single input denominator before building products. Divide in Z[x],
// clearing one degree per step with the replay's bounded arithmetic.
function commonInputScale(denominators, { multiply, add }) {
  const leading = p => [...p.keys()].reduce((a, b) => a.length >= b.length ? a : b);
  const inputs = denominators.map(p => {
    const key = leading(p), n = p.get(key);
    return { p, key, magnitude: n < 0n ? -n : n };
  });
  const { p: P, key: top } = inputs.reduce((a, b) => b.key.length > a.key.length ||
    (b.key.length === a.key.length && b.magnitude > a.magnitude) ? b : a);
  const factors = [];
  for (const { p, key } of inputs) {
    if (p === P) {
      factors.push(term(1n));
      continue;
    }
    if (p.size === 1 && p.get("") === 1n) {
      factors.push(P);
      continue;
    }
    let rest = P;
    const quotient = new Map(), divisor = p.get(key);
    for (let degree = top.length; degree >= key.length && rest.size; degree--) {
      const n = rest.get(top.slice(0, degree));
      if (!n) continue;
      if (n % divisor) return null;
      const shift = top.slice(key.length, degree), coefficient = n / divisor;
      quotient.set(shift, coefficient);
      rest = add(rest, multiply(p, term(coefficient, shift)), -1n);
    }
    if (rest.size) return null;
    factors.push(quotient);
  }
  return { P, factors };
}

function sumScale(operands, radicalTarget, ops) {
  const { multiply } = ops;
  const arity = operands.length - 1;
  const { numerator: t, denominator: d } = operands[arity].value;
  const denominators = operands.map(o => o.value.denominator);
  const unit = d.size === 1 && d.get("") === 1n;
  if (!radicalTarget && !unit) denominators[arity] = multiply(d, d);
  const scaled = (factor, i) => multiply(i === arity && !radicalTarget ? multiply(t, t) : operands[i].value.numerator, factor);
  // For signed powers of one variable the largest power is already a
  // common denominator. The bounded square above includes den(W)^2.
  if (denominators.every(p => p.size === 1)) {
    const powers = denominators.map(p => p.entries().next().value);
    const key = powers.reduce((max, [k]) => k.length > max.length ? k : max, "");
    if (powers.every(([k, n]) => (n === 1n || n === -1n) && k === key.slice(0, 1).repeat(k.length))) {
      return [term(1n, key), ...powers.map(([k, sign], i) => scaled(term(sign, key.slice(k.length)), i))];
    }
  }
  const common = commonInputScale(denominators, ops);
  if (common) return [common.P, ...common.factors.map(scaled)];
  // Products at opposite ends multiply to P. Appending a copy times a new
  // denominator preserves this pairing and computes each cofactor only once.
  const products = [term(1n)];
  if (!unit) {
    products.push(d);
    if (!radicalTarget) products.push(denominators[arity]);
  }
  const target = products.length - 1;
  function match(den, divisor, negative) {
    if (den.size !== divisor.size) return false;
    for (const [key, n] of den) if (divisor.get(key) !== (negative ? -n : n)) return false;
    return true;
  }
  const factors = operands.slice(0, arity).map(({ value: { numerator, denominator } }) => {
    for (const [i, divisor] of products.entries()) {
      if (match(denominator, divisor, false)) return { i, numerator };
      if (match(denominator, divisor, true)) return { i, numerator: multiply(term(-1n), numerator) };
    }
    const i = products.length;
    products.push(...products.map(p => multiply(p, denominator)));
    return { i, numerator };
  });
  factors.push({ i: target, numerator: radicalTarget ? t : multiply(t, t) });
  return [products.at(-1), ...factors.map(({ i, numerator }) => multiply(numerator, products.at(-1 - i)))];
}

// Reconstruct signs from the original fractions and every hidden guard.
// No transformed comparison, sign condition or truth column is read here.
export function originalChecks({ claim, assumptions }, legacy) {
  const { operands, kind, op, variables, nested, triple, four, five, pairOnRight, relation, rootSigns } = claim;
  const ops = arithmetic(), { multiply, add } = ops;
  const product = (...polys) => polys.reduce(multiply);
  const difference = (a, b) => add(a, b, -1n);
  const columns = [], auxiliary = [];
  const column = numerator => columns.push({ variables, numerator, denominator: term(1n), guardPolynomials: [] }) - 1;
  function fraction(value, needSign) {
    const d = column(value.denominator), guards = value.guardPolynomials.map(column);
    const n = needSign ? column(value.numerator) : null;
    return signs => {
      if (!signs[d]) return null;
      for (let i = 0; i < guards.length; i++) if (!signs[guards[i]]) return null;
      return needSign ? signs[n] * signs[d] : 1;
    };
  }
  const read = operands.map(o => fraction(o.value, kind !== "exp"));
  const { numerator: u, denominator: a } = operands[0].value;
  const { numerator: v, denominator: b } = operands[1].value;
  const { numerator: w, denominator: c } = operands[2].value;
  const radicalTarget = operands.at(-1).kind === "sqrt";
  const mixed = rootSigns?.includes(1);
  const negate = rootSigns && !mixed;
  // Read every guard and target sign from the input. For -S vs W the
  // magnitude tests use S vs -W, whose order is the opposite of -S vs W.
  const compare = order => holds(pairOnRight !== Boolean(negate) ? -order : order, relation);
  const negativeSign = sign => negate ? sign > 0 : sign < 0;
  let projected = operands;
  if (negate) {
    const target = operands.at(-1);
    const numerator = multiply(term(-1n), target.value.numerator);
    projected = [...operands.slice(0, -1), { ...target, value: { ...target.value, numerator } }];
  }
  function negativeTarget() {
    const { numerator: t, denominator: d, variables } = projected.at(-1).value;
    if (!variables.length) return ((t.get("") ?? 0n) < 0n) !== (d.get("") < 0n);
    if (nonnegativeWitness(projected)) return false;
    // Only the raw claim is partitioned here: even cells rejected by an
    // assumption must agree with the reduction on the original comparison.
    return realPartition(columns).every(({ signs }) => read.some((get, i) => {
      const value = get(signs);
      return value === null || (i === read.length - 1 ? negativeSign(value) : value < 0);
    }));
  }
  const multi = triple || four || five;
  const negative = multi && !mixed && !radicalTarget && negativeTarget();
  const compact = five || four || (triple && !mixed && ratioTarget(operands));
  const working = multi && !mixed && !negative ? fourWorkingOperands(projected, compact) : null;
  const crossing = working && compact && fourCrossing(working, projected);
  const constraints = assumptions.map(a => fraction(a, true));
  let test, recheck, signedKind, exactOrder, legacyPlan;
  if (mixed) {
    const cert = !legacy && signedCrossing(fourWorkingOperands(operands, true), operands, rootSigns);
    function signedColumn(p, role) {
      // A bounded term needs at most 78 digits, two 9-character decimal
      // blocks, a sign and "*x^32". Five terms plus "=0" still fit 512.
      const i = column(role === "norm" && p.size > 5 ? signedNormCut(p).numerator : p);
      if (role === "auxiliary") auxiliary.push(columns[i]);
      return i;
    }
    let order;
    if (cert) {
      signedKind = "crossing";
      order = signedCrossingReplay(operands, rootSigns, cert, ops, column);
    } else {
      ({ order, kind: signedKind, legacy: legacyPlan } = legacy ? legacy(signedColumn)
        : signedPlan(operands, rootSigns, variables[0], signedColumn, true));
      if (signedKind === "complete") auxiliary.length = 0;
      if (signedKind === "affine" || signedKind === "finite" || signedKind === "complete") exactOrder = order;
    }
    test = signs => {
      const sign = order(signs);
      ensure(sign === -1 || sign === 0 || sign === 1);
      return compare(sign);
    };
    recheck = cert ? "Recompute the signed crossing and check the original signed order on every defined cell."
      : signedKind === "affine" ? "Verify factor witnesses against raw fractions and guards; rebuild N-D*S in reverse order. Compare -sign(D)*sign(N-D*S) with the forward order on every defined cell."
      : signedKind === "finite" ? "Verify factor witnesses against raw fractions and guards; rebuild the finite domain and eliminate principal roots in reverse order at each defined point."
      : signedKind === "complete" ? "Verify factor witnesses against raw fractions and guards; rebuild N-D*S in reverse elimination order with every leaf cut. Compare -sign(D)*sign(N-D*S) with the forward order on every defined cell."
      : "Verify cancellations against raw fractions and guards; rebuild N-D*S, eliminate roots in reverse order and restore the signed denominator.";
  } else if (negative) {
    test = () => compare(1);
    recheck = "Check W<0 on the original domain without assumptions.";
  } else if (crossing) {
    const order = crossingReplay(projected, crossing, ops, column);
    test = (signs, values) => {
      const sign = order(signs);
      if (negativeSign(values.at(-1))) ensure(sign === 1);
      return compare(sign);
    };
    recheck = "Recompute crossing; test raw fraction differences per defined branch.";
  } else if (five) {
    throw new Unsupported("No complete five-root crossing certificate.");
  } else if (four) {
    // Regroup F,H and G,I. Only E needs the sign of P; D,M,R carry P^2,P^4,P^8.
    const [scale, F, G, H, I, Q] = sumScale(working, radicalTarget, ops);
    const square = p => multiply(p, p);
    const a = add(F, H, 1n), b = add(G, I, 1n), u = multiply(F, H), v = multiply(G, I);
    const E = difference(Q, add(a, b, 1n));
    const D = add(square(E), add(add(u, v, 1n), multiply(a, b), 1n), -4n);
    const L = add(D, v, 8n), C = multiply(term(4n), add(E, a, 2n));
    // Use b+2sqrt(v) as the third radicand. Its three-root test compares
    // L-Csqrt(v) to sqrt(64uQ(b+2sqrt(v))). M>=0 is necessary and ensures
    // L>=Csqrt(v); N=M+2C^2v is then nonnegative for the final squaring.
    const weight = product(term(64n), u, Q);
    const base = difference(square(L), multiply(weight, b)), offset = multiply(square(C), v);
    const M = difference(base, offset), N = add(base, offset, 1n);
    const R = add(square(N), multiply(v, square(add(multiply(L, C), weight, 1n))), -4n);
    const P = column(scale), gap = column(E), cross = column(D), bound = column(M), residual = column(R);
    if (R.size) auxiliary.push(columns[gap], columns[cross], columns[bound]);
    test = (signs, values) => {
      if (negativeSign(values.at(-1)) || signs[gap] * signs[P] < 0 || signs[cross] < 0 || signs[bound] < 0) return compare(1);
      return compare(-signs[residual]);
    };
  } else if (triple) {
    const [scale, F, G, H, Q] = sumScale(working, radicalTarget, ops);
    // Q >= F+G+H implies Q >= F and L = Q+F-G-H >= 0. Only the
    // linear gap needs P's sign; B and the residual carry P^2 and P^4.
    const gap = difference(Q, add(F, add(G, H, 1n), 1n));
    const P = column(scale), bound = column(gap);
    const L = add(gap, F, 2n);
    const U = product(term(4n), G, H), V = product(term(4n), Q, F);
    const square = multiply(L, L), B = difference(difference(square, U), V);
    // B >= 0 gives L >= sqrt(V) and M = L^2+V-U >= 0, so comparing
    // sqrt(U) with L-sqrt(V) reduces to comparing 2L*sqrt(V) with M.
    const cross = column(B), M = add(B, V, 2n);
    const residual = column(difference(product(term(4n), square, V), multiply(M, M)));
    if (compact && columns[residual].numerator.size) auxiliary.push(columns[bound], columns[cross]);
    test = (signs, values) => {
      if (negativeSign(values[3]) || signs[bound] * signs[P] < 0 || signs[cross] < 0) return compare(1);
      return compare(signs[residual]);
    };
  } else if (nested) {
    // For t = F^(1/4) and W >= 0, complete the square in t^2+t.
    // Compare F with ((sqrt(4W+1)-1)/2)^4, i.e. compare
    // (2W+1)*sqrt(4W+1) with B = 2W^2+4W+1-2F. Clear a*c^2.
    const cc = multiply(c, c);
    const den = column(multiply(a, cc));
    const base = add(add(cc, multiply(w, c), 4n), multiply(w, w), 2n);
    const B = add(multiply(a, base), multiply(u, cc), -2n);
    const cross = column(B), linear = add(c, w, 2n);
    const residual = column(difference(product(linear, linear, add(c, w, 4n), c, a, a), multiply(B, B)));
    test = (signs, [, , W]) => compare(W < 0 || signs[cross] * signs[den] < 0 ? 1 : signs[residual]);
  } else if (kind === "sqrt") {
    // Isolate sqrt(U) against target - s*sqrt(V), s = +/-1.
    // U=A/P, V=B/P, Q=C/P. Keep the legacy product cuts for sums and
    // equality; ordered differences can reuse a signed common denominator.
    const q = radicalTarget ? [c] : [c, c];
    const [scale, A, B, C] = op === "-" && relation !== "="
      ? sumScale(fourWorkingOperands(operands, true), false, ops)
      : [product(a, b, ...q), product(u, b, ...q), product(v, a, ...q),
        radicalTarget ? product(w, a, b) : product(w, w, a, b)];
    const P = column(scale);
    const L = difference(add(C, B, 1n), A);
    const gap = column(difference(C, B)), cross = column(L);
    // Keep the legacy L^2-4QV cut; the sign for the sum is its opposite.
    const residual = column(difference(multiply(L, L), product(term(4n), B, C)));
    if (op === "-" && relation !== "=") {
      recheck = "Isolate sqrt(U) vs W+sqrt(V). If the latter is negative the difference exceeds W; else compare U-V-W^2 vs 2W*sqrt(V) by sign and squared magnitude.";
    }
    test = (signs, [, V, W]) => {
      const delta = signs[gap] * signs[P];
      const signL = signs[cross] * signs[P];
      if (op === "+") return compare(W < 0 || delta < 0 || signL < 0 ? 1 : -signs[residual]);
      // sqrt(U) vs W+sqrt(V). Once the right side is nonnegative, compare
      // -L/P with 2W*sqrt(V); equal negative signs reverse magnitude order.
      if (W < 0 && delta > 0) return compare(1);
      const m = -signL, n = W * V;
      return compare(m !== n ? Math.sign(m - n) : m * signs[residual]);
    };
  } else {
    let residual;
    if (kind === "log") {
      residual = op === "+" ? difference(product(w, a, b), product(u, v, c))
        : difference(product(u, b, c), product(w, v, a));
    } else {
      const gap = difference(product(w, a, b), product(u, b, c));
      residual = add(gap, product(v, a, c), op === "*" ? -1n : 1n);
    }
    const index = column(residual);
    test = signs => !signs[index];
  }
  return {
    columns, auxiliary, recheck, signedKind, exactOrder, legacy: legacyPlan,
    evaluate(signs) {
      // The signed test reads its own order columns, not the operand values.
      const values = mixed ? null : [];
      let defined = true;
      for (let i = 0; i < read.length; i++) {
        const value = read[i](signs);
        if (value === null || (kind === "sqrt" && operands[i].kind === "sqrt" && !(value >= 0)) ||
            (kind === "log" && !(value > 0))) defined = false;
        if (values) values.push(value);
      }
      const claim = defined ? test(signs, values) : null;
      const results = [];
      for (let i = 0; i < constraints.length; i++) results.push(holds(constraints[i](signs), assumptions[i].relation));
      return { claim, assumptions: results };
    },
  };
}

function ensure(condition) {
  if (!condition) throw new Error("Compound reduction and original-input replay disagree.");
}

// Both tests must justify skipping auxiliary cuts: a nonzero residual
// controls open intervals, or the finite domain rules them out entirely.
// Share cuts and request-local arithmetic, but rebuild each chart, isolate
// roots and evaluate truth independently.
export function compoundPartition(reduction, original, cuts, originalFirst = false, memo) {
  ensure(reduction.signedKind === original.signedKind);
  if (original.signedKind === "complete" || original.signedKind === "affine") {
    ensure(!reduction.auxiliary.length && !original.auxiliary.length);
  }
  const columns = originalFirst ? original.columns.concat(cuts) : cuts.concat(original.columns);
  if (!reduction.auxiliary?.length || !original.auxiliary.length) return realPartition(columns, memo);
  return realPartitionWithAuxiliary(columns, new Set([...reduction.auxiliary, ...original.auxiliary]), memo);
}

export function firstCompoundChart(prepared, memo) {
  let reduction = reduceCompound(prepared), original = originalChecks(prepared);
  let cuts = reduction.columns.concat(prepared.assumptions), rows;
  try {
    rows = compoundPartition(reduction, original, cuts, false, memo);
  } catch (error) {
    // Only denseInputs' pre-chart count rejection can replace both plans.
    if (reduction.signedKind !== "affine" || original.signedKind !== "affine" ||
        !(error instanceof Error) || error.message !== "Expected an array of at most 64 polynomials.") throw error;
    reduction = reduceCompound(prepared, reduction.legacy);
    original = originalChecks(prepared, original.legacy);
    cuts = reduction.columns.concat(prepared.assumptions);
    rows = compoundPartition(reduction, original, cuts, false, memo);
  }
  return { reduction, original, cuts, rows };
}

function sameStrings(a, b) {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function replay(reduction, original, cuts, rows, solutions, memo) {
  // The reduction columns only refine the partition. Evaluate the original
  // tests on the prefix alone, including all excluded and omitted cells.
  const chart = compoundPartition(reduction, original, cuts, true, memo);
  ensure(chart.length === rows.length);
  let found = 0, boundaries = 0;
  for (let i = 0; i < chart.length; i++) {
    const { cell, signs } = chart[i];
    const raw = signs.slice(0, original.columns.length);
    const { claim, assumptions } = original.evaluate(raw);
    const row = rows[i];
    ensure(cell.kind === row.cell.kind && claim === row.claim && sameStrings(assumptions, row.assumptions));
    // Equal truth values can mask opposite orders, e.g. for !=.
    if (claim !== null && original.exactOrder) {
      ensure(original.exactOrder(raw) === reduction.exactOrder(signs.slice(original.columns.length)));
    }
    if (cell.kind === "root") {
      boundaries++;
      // Same ordinal in the squarefree union identifies even an irrational root.
      ensure(sameStrings(cell.polynomial, row.cell.polynomial));
      ensure(sameStrings(cell.point, row.cell.point));
    }
    if (!claim || !assumptions.every(Boolean)) continue;
    const solution = solutions[found++];
    ensure(solution?.kind === cell.kind);
    if (cell.kind === "root") ensure(solution.root === id(boundaries));
    else {
      ensure(solution.open && solution.lower === (boundaries ? id(boundaries) : "-infinity"));
      ensure(solution.upper === (i === chart.length - 1 ? "+infinity" : id(boundaries + 1)));
    }
  }
  ensure(found === solutions.length);
}

function solve(prepared) {
  const { problem, problemId, exclusions, claim } = prepared;
  const memo = createChartMemo();
  const { reduction, original, cuts, rows: chart } = firstCompoundChart(prepared, memo);
  const rows = chart.map(row => ({
    cell: row.cell, claim: reduction.truth(row), assumptions: row.truth.slice(reduction.columns.length, cuts.length),
  }));
  const roots = [], solutionCells = [];
  let eligible = 0, satisfying = 0, rootPolynomial;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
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
    if (!row.assumptions.every(Boolean)) continue;
    satisfying++;
    if (row.claim === null) continue;
    eligible++;
    if (row.claim) solutionCells.push(cell.kind === "root" ? { kind: "root", root: id((i + 1) / 2) } : {
      kind: "interval", open: true, lower: i ? id(i / 2) : "-infinity",
      upper: i + 1 === rows.length ? "+infinity" : id(i / 2 + 1),
    });
  }
  replay(reduction, original, cuts, rows, solutionCells, memo);
  const unresolved = [...problem.obligations];
  if (!eligible) unresolved.push(satisfying ? "Claim undefined everywhere under the assumptions." : "No cell satisfies every assumption.");
  const sum = claim.kind === "sqrt" && claim.op === "+";
  const radical = claim.operands.at(-1).kind === "sqrt";
  const names = claim.five || claim.four || claim.triple
    ? `Radicands F,G,H${claim.five ? ",I,K" : claim.four ? ",I" : ""}; target ${radical ? "sqrt(J)" : "W"}.`
    : claim.nested ? "Repeated radicand F; target W."
    : sum && (radical || claim.relation !== "=") ? `Radicands F,G; target ${radical ? "sqrt(H)" : "W"}.`
    : "Arguments U,V; W is the opposite value or argument.";
  const target = radical ? "Q=J" : "W<0: sum larger; else Q=W^2";
  const projection = claim.rootSigns?.every(sign => sign === -1)
    ? "Read raw W and guards, then reverse the order for -S (below W means the negated target). " : "";
  const recheck = original.recheck ?? (claim.four
    ? `${target}. Regroup F,H and G,I: a=F+H,b=G+I,u=FH,v=GI. E,D>=0: L-Csqrt(v) vs sqrt(64uQ(b+2sqrt(v))), L=D+8v,C=4E+8a. M=L^2-C^2v-64uQb<0: sum larger; else L>=Csqrt(v), N=M+2C^2v>=0. Square twice: sign(sum-target)=-sign(N^2-4v(LC+64uQ)^2).`
    : claim.triple
    ? `${target}. Isolate sqrt(F): L=Q+F-G-H,U=4GH,V=4QF. Q<F+G+H or L^2<U+V: sum larger; else L>=sqrt(V), M=L^2+V-U>=0, use sign(4L^2V-M^2).`
    : claim.nested
    ? "Complete the square in t^2+t, t=sqrt(sqrt(F)); W>=0: F vs ((sqrt(4W+1)-1)/2)^4."
    : sum ? "Isolate the first root; check signs before squaring."
    : claim.kind === "sqrt" ? "Isolate sqrt(U); check nonnegativity and cross-term sign and magnitude."
    : "Rebuild argument cross-products and check each domain.");
  const steps = [{
    rule: "original_domain",
    reason: `Keep all assumptions and original guards: ${exclusions.join("; ") || "all real inputs"}. ${names}`,
  }, ...reduction.steps, {
    rule: "sign_chart", cells: rows.length, truth: rows.map(row => [row.claim, ...row.assumptions]),
    reason: chartOrder,
  }, {
    rule: "original_recheck", checkedCells: rows.length, included: solutionCells.length, omitted: rows.length - solutionCells.length,
    reason: `${projection}${recheck} Independent replay: all cells, even omissions.`,
  }];
  for (const step of steps) step.checked = true;
  return {
    status: unresolved.length ? "incomplete" : "solved", problemId, variable: problem.variables[0], method: reduction.method,
    scope: cellScope,
    expression: problem.claim, assumptions: problem.assumptions, relation: claim.relation, exclusions,
    interpretation: rootInterpretation(rootPolynomial),
    solutionCells, roots, ...(rootPolynomial && { rootPolynomial }),
    cellCount: rows.length, eligibleCellCount: eligible, emptyDomain: !eligible,
    reductions: reduction.reductions, derivation: steps, rechecked: true, unresolved,
  };
}

export function compoundSolve(args) {
  const input = request(args);
  let prepared;
  function unsupported(reason) {
    const spec = prepared?.problem ?? input.problem;
    const labels = Object.hasOwn(spec, "obligations") ? spec.obligations : [];
    const report = {
      status: "unsupported", method: null, scope: "No solution set established. No sampling fallback.", reason,
      solutionCells: [], roots: [], reductions: [], derivation: [], rechecked: false, cellCount: 0, eligibleCellCount: 0,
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
    prepared = prepareProblem(input.problem, input.problemId, compoundCompiler());
  } catch (error) {
    if (error instanceof Unsupported || error.message === "Problem uses an undeclared variable.") return unsupported(error.message);
    throw error;
  }
  const { variables, domain, quantifier } = prepared.problem;
  if (variables.length !== 1 || domain !== "real" || quantifier !== "solve") {
    return unsupported("Compound solving requires one real variable and quantifier solve.");
  }
  try {
    const result = solve(prepared);
    return fits(result) ? result : unsupported("Exact derivation exceeds the report limit. Simplify without dropping guards.");
  } catch (error) {
    return unsupported(error.message);
  }
}
