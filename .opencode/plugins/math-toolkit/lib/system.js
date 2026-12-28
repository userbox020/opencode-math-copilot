import { isProxy } from "node:util/types";
import { compile } from "./algebra.js";
import { linearSystem } from "./linear-system.js";
import { arithmetic, term } from "./polynomial.js";
import { realPartition } from "./real-audit.js";

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error("Expected own data fields.");
  return field.value;
}

function list(value, name, max) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      !value.length || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`Expected a dense ${name} array of 1..${max} entries.`);
  }
  return Array.from({ length: value.length }, (_, i) => data(value, i));
}

function validate(args) {
  if (!args || typeof args !== "object" || isProxy(args) || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !["variables", "constraints"].includes(key))) {
    throw new Error("Use only variables and constraints over the real domain.");
  }
  const variables = list(data(args, "variables"), "variables", 4);
  const constraints = list(data(args, "constraints"), "constraints", 8);
  if (new Set(variables).size !== variables.length ||
      variables.some(v => typeof v !== "string" || !/^[A-Za-z]$/.test(v))) {
    throw new Error("Use distinct single ASCII letters for variables.");
  }
  if (constraints.some(s => typeof s !== "string" || s.length > 512 || !s.trim())) {
    throw new Error("Use comparison strings of 1..512 characters.");
  }
  return { variables, constraints };
}

function check(ok) {
  if (!ok) throw new Error("Exact system recheck failed.");
}

function expression(poly, scale) {
  const text = [...poly].sort(([a], [b]) => b.length - a.length).map(([key, n], i) => {
    const sign = n < 0n ? (i ? " - " : "-") : (i ? " + " : "");
    const magnitude = n < 0n ? -n : n;
    const power = key.length > 1 ? `${key[0]}^${key.length}` : key;
    return sign + (!key ? String(magnitude) : magnitude === 1n ? power : `${magnitude}*${power}`);
  }).join("") || "0";
  return scale === 1n ? text : `(${text})/${scale}`;
}

// An equality must force the graph on its entire defined domain. Never
// cancel a variable factor, including one that might vanish on a whole line.
function graphs(variables, items) {
  const [x, y] = variables;
  if (!y) return { method: "real_partition", graphs: [{ parameter: x }], derivation: [] };
  if (variables.length !== 2) throw new Error("Nonlinear elimination supports at most two variables.");
  for (const [index, item] of items.entries()) {
    if (item.relation !== "=" || !item.polynomial) continue;
    for (const variable of [y, x]) {
      const pivot = item.polynomial.get(variable);
      if (!pivot || [...item.polynomial.keys()].some(k => k !== variable && k.includes(variable))) continue;
      const parameter = variable === x ? y : x;
      const scale = pivot < 0n ? -pivot : pivot;
      const poly = new Map(item.polynomial);
      poly.delete(variable);
      if (pivot > 0n) for (const [k, n] of poly) poly.set(k, -n);
      // Reconstruct the full equality, not just its value on the graph.
      const { add } = arithmetic();
      const graph = add(term(scale, variable), poly, -1n);
      check(!add(item.polynomial, graph, pivot > 0n ? -1n : 1n).size);
      return {
        method: "polynomial_substitution", graphs: [{ variable, parameter, poly, scale, index }],
        derivation: [`Constraint ${index + 1} has constant pivot ${pivot} in its numerator for ${variable}. ` +
          `Reconstructing the numerator gives ${variable} = ${expression(poly, scale)} on the original domain.`],
      };
    }
  }
  const { add, multiply } = arithmetic();
  const product = multiply(term(1n, x), term(1n, y));
  for (const [index, item] of items.entries()) {
    if (item.relation !== "=" || item.polynomial?.size !== 1) continue;
    const [coefficient] = item.polynomial.values();
    if (add(item.polynomial, multiply(term(coefficient), product), -1n).size) continue;
    return {
      method: "zero_product", graphs: [
        { variable: x, parameter: y, poly: term(0n), scale: 1n, index, when: `${x} = 0` },
        { variable: y, parameter: x, poly: term(0n), scale: 1n, index, when: `${x} != 0` },
      ],
      derivation: [`Constraint ${index + 1} has numerator ${coefficient}*${x}*${y}. ` +
        `Either ${x} = 0, or ${x} != 0 and ${y} = 0. These branches are disjoint and exhaustive.`],
    };
  }
  throw new Error("Need a polynomial equality with a nonzero constant pivot or a scalar multiple of x*y = 0.");
}

// For each numerator, denominator and guard, project F(t,z) to
// b^degree_z(F) F(t,P(t)/b). The scale is positive even for inequalities.
function projector({ variable, parameter, poly, scale }, substitution) {
  if (!variable) return p => p;
  const parsed = compile(substitution[variable], true);
  check(parsed.polynomial && !parsed.relation && !parsed.exclusions.length &&
    parsed.variables.every(v => v === parameter) && parsed.scale === scale);
  const horner = arithmetic(), direct = arithmetic();
  check(!direct.add(parsed.polynomial, poly, -1n).size);
  return p => {
    const coefficients = [];
    for (const [key, n] of p) {
      const k = key.split(variable).length - 1;
      (coefficients[k] ??= new Map()).set(parameter.repeat(key.length - k), n);
    }
    let value = coefficients.at(-1) ?? term(0n), denominator = term(1n);
    for (let i = coefficients.length - 2; i >= 0; i--) {
      denominator = horner.multiply(denominator, term(scale));
      value = horner.multiply(value, poly);
      if (coefficients[i]) value = horner.add(value, horner.multiply(coefficients[i], denominator), 1n);
    }
    // Independently expand original monomials using the reported graph.
    // Equality of coefficients checks all parameter values, including
    // algebraic roots, without relying on numerical witnesses.
    let expanded = term(0n);
    for (const [key, n] of p) {
      let product = term(n), divisor = 1n;
      for (const name of key) {
        if (name === variable) divisor *= parsed.scale;
        product = direct.multiply(product, name === variable ? parsed.polynomial : term(1n, name));
      }
      const common = denominator.get("");
      check(common > 0n && common % divisor === 0n);
      expanded = direct.add(expanded, direct.multiply(product, term(common / divisor)), 1n);
    }
    check(!direct.add(value, expanded, -1n).size);
    return value;
  };
}

function solveGraph(graph, items, roots, branch) {
  const { variable, parameter, when, index } = graph;
  const substitution = variable ? { [variable]: expression(graph.poly, graph.scale) } : {};
  const project = projector(graph, substitution);
  const originals = when ? [...items, compile(when)] : items;
  const projected = originals.map(item => ({
    variables: [parameter], relation: item.relation,
    numerator: project(item.numerator), denominator: project(item.denominator),
    guardPolynomials: item.guardPolynomials.map(project),
  }));
  if (variable) check(!projected[index].numerator.size);
  // Recheck the conjunction from the separate original factors' signs,
  // including undefined points, on the same exhaustive real partition.
  const factors = projected.flatMap(p => [p.numerator, p.denominator, ...p.guardPolynomials]);
  if (factors.length > 64) throw new Error("System exceeds 64 residual and guard polynomials.");
  const rows = realPartition([...projected, ...factors.map(numerator => ({
    variables: [parameter], numerator, denominator: term(1n), guardPolynomials: [], relation: "!=",
  }))]);
  const solutionCells = [], undefinedCells = [];
  const tag = when ? { branch } : {};
  let rootPolynomial, previous = null;
  for (const [i, { cell, truth, signs }] of rows.entries()) {
    check(cell.kind === (i % 2 ? "root" : "interval"));
    let reference;
    if (cell.kind === "root") {
      const { polynomial, kind, ...root } = cell;
      rootPolynomial ??= polynomial;
      previous = roots.push({ ...tag, ...root }) - 1;
      reference = { ...tag, kind, root: previous };
    } else {
      reference = { ...tag, kind: "interval", left: previous, right: i + 1 < rows.length ? roots.length : null };
    }
    let offset = originals.length, accepted = true, undefinedHere = false;
    for (const [j, original] of originals.entries()) {
      const n = signs[offset++], d = signs[offset++];
      let defined = d !== 0;
      for (let k = 0; k < original.guardPolynomials.length; k++) if (signs[offset++] === 0) defined = false;
      const s = n * d;
      const holds = !defined ? null : { "=": s === 0, "!=": s !== 0, ">": s > 0, "<": s < 0,
        ">=": s >= 0, "<=": s <= 0 }[original.relation];
      check(holds === truth[j]);
      accepted &&= holds === true;
      undefinedHere ||= !defined;
    }
    check(offset === signs.length);
    if (accepted) solutionCells.push(reference);
    if (undefinedHere) undefinedCells.push(reference);
  }
  check(rows.length % 2 === 1);
  return {
    ...(when ? { when } : {}), parameters: [parameter], substitution, ...(rootPolynomial ? { rootPolynomial } : {}),
    checkedCount: rows.length, solutionCells, undefinedCells,
  };
}

function nonlinear({ variables, constraints }, items) {
  const { method, graphs: plans, derivation } = graphs(variables, items);
  const roots = [];
  const parts = plans.map((graph, branch) => solveGraph(graph, items, roots, branch));
  const solutionCells = parts.flatMap(p => p.solutionCells);
  const result = parts.length === 1 ? parts[0] : {
    substitution: null, branches: parts.map(({ when, parameters, substitution, rootPolynomial, checkedCount }) =>
      ({ when, parameters, substitution, ...(rootPolynomial ? { rootPolynomial } : {}), checkedCount })),
    solutionCells, undefinedCells: parts.flatMap(p => p.undefinedCells),
    checkedCount: parts.reduce((n, part) => n + part.checkedCount, 0),
  };
  return {
    status: solutionCells.length ? "solved" : "infeasible", method, variables, constraints, roots, ...result,
    scope: "All real solutions of the supplied conjunction on its original defined domain. Counts are cells, not points.",
    interpretation: "Apply the substitution on each solution cell of its parameter (per branch for a split). " +
      "Indices into roots and branches are zero-based. Intervals are open; null endpoints mean infinity. " +
      "Roots include nonsolution boundaries. Each is isolated between rational [p,q] bounds for the " +
      "rootPolynomial (descending coefficients), with point [p,q] when rational.",
    exclusions: [...new Set(items.flatMap(item => item.exclusions))],
    derivation: [...derivation, "Partition by every original numerator, denominator and domain guard. " +
      "Recheck the original conjunction on every interval and isolated root."],
    rechecked: true, unresolved: [],
  };
}

export function system(args) {
  const input = validate(args);
  const { variables, constraints } = input;
  const unsupported = reason => ({
    status: "unsupported", method: "system", variables, scope: "No solution-set claim.", reason,
    substitution: null, roots: [], solutionCells: [], derivation: [], rechecked: false, unresolved: [reason],
  });
  try {
    let result = linearSystem(input);
    if (result.status === "unsupported") {
      const items = constraints.map(text => compile(text, true));
      if (items.some(item => !item.relation || item.variables.some(v => !variables.includes(v)))) {
        return unsupported("Each constraint must be a comparison using only the declared variables.");
      }
      // Do not reinterpret a linear worker's budget or certificate failure.
      if (items.every(item => item.relation !== "!=" && item.polynomial &&
          [...item.polynomial.keys()].every(key => key.length <= 1) &&
          item.guardPolynomials.every(p => p.size === 1 && p.has("")))) return result;
      result = nonlinear(input, items);
    }
    if (Buffer.byteLength(JSON.stringify(result)) >= 40000) return unsupported("System report exceeds the size limit.");
    return result;
  } catch (error) {
    return unsupported(error.message.slice(0, 240));
  }
}
