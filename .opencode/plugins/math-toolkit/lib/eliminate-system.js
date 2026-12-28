import { isProxy } from "node:util/types";
import { arithmetic, term } from "./polynomial.js";
import { check, original, partition, render } from "./rational-projection.js";
import { signChart } from "./real-roots.js";

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error("Expected own data fields.");
  return field.value;
}

function list(value, max) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      !value.length || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`Expected a dense array of 1..${max} entries.`);
  }
  return Array.from({ length: value.length }, (_, i) => data(value, i));
}

function validate(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(k => !["variables", "constraints"].includes(k))) {
    throw new Error("Use only variables and constraints over the real domain.");
  }
  const variables = list(data(args, "variables"), 4), constraints = list(data(args, "constraints"), 8);
  if (new Set(variables).size !== variables.length ||
      variables.some(v => typeof v !== "string" || !/^[A-Za-z]$/.test(v))) {
    throw new Error("Use distinct single ASCII letters for variables.");
  }
  if (constraints.some(s => typeof s !== "string" || s.length > 512 || !s.trim())) {
    throw new Error("Use comparison strings of 1..512 characters.");
  }
  return { variables, constraints };
}

// Select a genuine nonconstant pivot. No cancellation, even if A and B
// have a common factor: the zero set of that factor may carry whole lines.
function pivot(variables, items) {
  const [x, y] = variables;
  for (const [index, item] of items.entries()) {
    if (item.relation !== "=") continue;
    for (const variable of [y, x]) {
      const a = new Map(), b = new Map();
      if ([...item.numerator.keys()].some(k => k.indexOf(variable) !== k.lastIndexOf(variable))) continue;
      for (const [key, n] of item.numerator) {
        if (key.includes(variable)) a.set(key.replace(variable, ""), n);
        else b.set(key, -n);
      }
      if (![...a.keys()].some(Boolean)) continue;
      const { add, multiply } = arithmetic();
      const reconstructed = add(multiply(a, term(1n, variable)), b, -1n);
      check(!add(reconstructed, item.numerator, -1n).size);
      const parameter = variable === y ? x : y;
      const negative = render(a).startsWith("-");
      const orient = poly => negative ? multiply(poly, term(-1n)) : poly;
      return { index, variable, parameter, numerator: orient(b), denominator: orient(a) };
    }
  }
  throw new Error("Need an equality affine in one variable with a nonconstant pivot.");
}

function split(plan) {
  const { variable, parameter, numerator, denominator } = plan;
  const a = render(denominator), b = render(numerator);
  const expression = `${numerator.size > 1 ? `(${b})` : b}/${a === parameter ? a : `(${a})`}`;
  const guard = `${a}!=0`;
  const graphs = [{ ...plan, when: guard, expression }];
  let incompatible = 0;
  for (const { signs, kind, point } of signChart([denominator, numerator])) {
    if (signs[0]) continue;
    check(kind === "root");
    if (signs[1]) {
      incompatible++;
      continue;
    }
    if (!point) throw new Error("Irrational common pivot zero: cannot certify the entire exceptional line.");
    if (graphs.length >= 9) throw new Error("More than eight exceptional lines.");
    const [p, q] = point;
    const value = q === "1" ? p : `${p}/${q}`;
    graphs.push({
      variable: parameter, parameter: variable, numerator: term(BigInt(p)), denominator: term(BigInt(q)),
      expression: value, when: `${parameter}=${value}`,
    });
  }
  const derivation = [
    `Reconstructed constraint ${plan.index + 1} from its two sides: (${a})*${variable}=(${b}) on its original domain.`,
    `For ${guard}, ${variable}=${expression}. The pivot sign chart rules out ${incompatible} zero(s) ` +
      `with nonzero right side and retains ${graphs.length - 1} common zero(s) as disjoint lines.`,
  ];
  return { graphs, derivation };
}

// The root isolator returns exact string pairs, not necessarily safe JS
// integers. Evaluate B/A homogeneously and reduce before serializing.
function tuple(variables, graph, point, items) {
  const [p, q] = point.map(BigInt);
  const degree = Math.max(...[...graph.numerator.keys(), ...graph.denominator.keys()].map(key => key.length));
  function value(poly) {
    let n = 0n;
    for (const [key, c] of poly) n += c * p ** BigInt(key.length) * q ** BigInt(degree - key.length);
    return n;
  }
  let n = value(graph.numerator), d = value(graph.denominator);
  check(d !== 0n);
  if (d < 0n) [n, d] = [-n, -d];
  let a = n < 0n ? -n : n, b = d;
  while (b) [a, b] = [b, a % b];
  const result = variables.map(v => v === graph.parameter ? point : [String(n / a), String(d / a)]);
  // Replay the returned coordinates in declaration order, not the graph.
  const common = BigInt(result[0][1]) * BigInt(result[1][1]);
  const scaled = new Map(variables.map((v, i) => [v, BigInt(result[i][0]) * (common / BigInt(result[i][1]))]));
  function sign(poly) {
    const m = Math.max(0, ...[...poly.keys()].map(key => key.length));
    let sum = 0n;
    for (const [key, c] of poly) {
      let product = c * common ** BigInt(m - key.length);
      for (const v of key) product *= scaled.get(v);
      sum += product;
    }
    return sum < 0n ? -1 : sum > 0n ? 1 : 0;
  }
  for (const item of items) {
    const divisor = sign(item.denominator);
    check(divisor && item.guardPolynomials.every(sign));
    const s = sign(item.numerator) * divisor;
    check({ "=": s === 0, "!=": s !== 0, ">": s > 0, ">=": s >= 0, "<": s < 0, "<=": s <= 0 }[item.relation]);
  }
  return result;
}

function solve(input, items, exclusions) {
  const { variables } = input;
  const plan = pivot(variables, items);
  const { graphs, derivation } = split(plan);
  const roots = [], solutionCells = [], undefinedCells = [], reductions = [];
  const branches = graphs.map((graph, branch) => {
    const { rows, reduction } = partition(graph, items, plan.index, branch);
    if (reduction) reductions.push(reduction);
    const tag = graphs.length > 1 ? { branch } : {};
    let previous = null, rootPolynomial;
    for (const [i, { cell, truth }] of rows.entries()) {
      let ref;
      if (cell.kind === "root") {
        const { polynomial, kind, ...root } = cell;
        rootPolynomial ??= polynomial;
        previous = roots.push({ ...tag, ...root }) - 1;
        ref = { ...tag, kind, root: previous };
      } else {
        ref = { ...tag, kind: "interval", left: previous, right: i + 1 < rows.length ? roots.length : null };
      }
      const originalTruth = truth.slice(0, items.length);
      if (originalTruth.every(v => v === true)) solutionCells.push(ref);
      if (originalTruth.includes(null)) undefinedCells.push(ref);
    }
    return {
      ...(graphs.length > 1 && { when: graph.when }), parameters: [graph.parameter],
      substitution: { [graph.variable]: graph.expression }, ...(rootPolynomial && { rootPolynomial }),
      checkedCount: rows.length,
    };
  });
  const description = branches.length === 1 ? branches[0] : {
    substitution: null, branches, checkedCount: branches.reduce((count, b) => count + b.checkedCount, 0),
  };
  const rational = solutionCells.every(c => c.kind === "root" && roots[c.root].point);
  return {
    ...input, method: "rational_substitution", status: solutionCells.length ? "solved" : "infeasible",
    ...description, roots, solutionCells, undefinedCells, exclusions, reductions,
    ...(rational && { tuples: solutionCells.map(c => tuple(variables, graphs[c.branch ?? 0], roots[c.root].point, items)) }),
    derivation: [...derivation, "Rebuilt every original cross-product and projected its numerator, denominator and guards. " +
      "Independent monomial replay agrees on every interval and isolated root, including undefined cells.",
      ...(rational && solutionCells.length ? ["Rechecked each rational tuple against every original constraint."] : [])],
    scope: "All real solutions of the supplied conjunction on its original defined domain. Counts are cells, not points.",
    interpretation: "Union of disjoint graphs. Apply each substitution on its parameter's solution cells. " +
      "Root and branch indices are global and zero-based; a single graph is branch 0. Intervals are open, null means infinity. " +
      "Roots include nonsolution cuts, isolated by rational bounds for the branch rootPolynomial (descending coefficients). " +
      "Undefined cells include graph poles, even when a different branch covers that pivot zero. " +
      "Points and tuples use [p,q] fractions. Tuples, when present, are exhaustive in declared variable order. " +
      "Each available reduction solves exactly " +
      "one graph's parameter set (claim under all assumptions), not the union.",
    rechecked: true, unresolved: [],
  };
}

export function eliminateSystem(args) {
  const input = validate(args);
  let exclusions = [];
  try {
    if (input.variables.length !== 2) throw new Error("Rational elimination requires two real variables.");
    const items = input.constraints.map(text => original(text, input.variables));
    exclusions = [...new Set(items.flatMap(item => item.exclusions))];
    const evidence = solve(input, items, exclusions);
    if (Buffer.byteLength(JSON.stringify(evidence)) >= 36000) throw new Error("Rational system report exceeds the size limit.");
    return evidence;
  } catch (error) {
    const reason = error.message.slice(0, 240);
    const failure = {
      ...input, method: "rational_substitution", status: "unsupported", reason, scope: "No solution-set claim.",
      exclusions, substitution: null, roots: [], solutionCells: [], undefinedCells: [], checkedCount: 0,
      derivation: [], reductions: [], rechecked: false, unresolved: [reason],
    };
    // Nested divisions can expand a short input to many long guard labels.
    if (Buffer.byteLength(JSON.stringify(failure)) >= 36000) {
      failure.exclusions = [];
      failure.exclusionsOmitted = true;
    }
    return failure;
  }
}
