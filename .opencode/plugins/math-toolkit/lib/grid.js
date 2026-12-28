import { compile } from "./algebra.js";

const fields = ["variables", "constraints", "assumptions", "ranges", "tuples", "goal", "symmetry"];
const preview = 8;

function list(value, name, min, max = min) {
  if (!Array.isArray(value) || value.length < min || value.length > max ||
      Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} requires ${min === max ? min : `${min}..${max}`} entries.`);
  }
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error(`${name} must be a dense array.`);
  }
}

function pair(value, name) {
  list(value, name, 2);
  if (value.some(n => !Number.isInteger(n) || Math.abs(n) > 1_000_000)) {
    throw new Error(`${name} requires integers in -1000000..1000000.`);
  }
}

function domain(args) {
  const { variables, ranges, tuples } = args;
  list(variables, "variables", 1, 4);
  if (variables.some(v => typeof v !== "string" || !/^[a-zA-Z]$/.test(v)) ||
      new Set(variables).size !== variables.length) {
    throw new Error("Use unique single ASCII letters for variables.");
  }
  if (Object.hasOwn(args, "ranges") === Object.hasOwn(args, "tuples")) {
    throw new Error("Provide exactly one of ranges or tuples.");
  }
  if (Object.hasOwn(args, "tuples")) {
    list(tuples, "tuples", 1, 64);
    for (const tuple of tuples) {
      list(tuple, "tuple", variables.length);
      for (const value of tuple) {
        pair(value, "[p,q]");
        if (value[1] < 1) throw new Error("Use a positive denominator q.");
      }
    }
    return tuples.length;
  }
  list(ranges, "ranges", variables.length);
  let size = 1;
  for (const range of ranges) {
    pair(range, "range");
    const [lo, hi] = range;
    if (lo > hi) throw new Error("Each range requires lo <= hi.");
    size *= hi - lo + 1;
    if (size > 10001) throw new Error("The integer grid may contain at most 10001 points.");
  }
  return size;
}

function predicates(args, size) {
  let work = 0;
  function parse(name) {
    list(args[name], name, 1, 8);
    return args[name].map(text => {
      if (typeof text !== "string" || text.length > 512) {
        throw new Error(`${name} requires comparison strings of at most 512 characters.`);
      }
      const predicate = compile(text);
      if (!predicate.relation) throw new Error(`${name} requires comparisons.`);
      if (predicate.variables.some(v => !args.variables.includes(v))) {
        throw new Error(`${name} uses an undeclared variable.`);
      }
      // Charge the original expression (including guards) and expanded terms
      // over the full domain, independent of short-circuiting or symmetry.
      work += text.length;
      for (const terms of [predicate.numerator, predicate.denominator]) {
        for (const key of terms.keys()) {
          if (key.length > 12) throw new Error("Grid degree limit is 12.");
          work += key.length + 1;
        }
      }
      if (size * work > 1_000_000) throw new Error("Grid work budget exceeded; reduce the domain or predicates.");
      return predicate;
    });
  }
  return {
    constraints: parse("constraints"),
    assumptions: Object.hasOwn(args, "assumptions") ? parse("assumptions") : [],
  };
}

function invariant({ polynomial, exclusions }, a, b) {
  if (!polynomial || exclusions.length) return false;
  for (const [key, coefficient] of polynomial) {
    const swapped = [...key].map(v => v === a ? b : v === b ? a : v).sort().join("");
    if (polynomial.get(swapped) !== coefficient) return false;
  }
  return true;
}

function findSwap({ variables, ranges, symmetry }, predicates) {
  if (!ranges || !symmetry) return null;
  for (let i = 0; i < variables.length; i++) {
    for (let j = i + 1; j < variables.length; j++) {
      const [lo, hi] = ranges[i];
      if (lo !== hi && lo === ranges[j][0] && hi === ranges[j][1] &&
          predicates.every(p => invariant(p, variables[i], variables[j]))) return [i, j];
    }
  }
  return null;
}

function* integerTuples(ranges, prefix = []) {
  if (prefix.length === ranges.length) {
    yield prefix;
    return;
  }
  const [lo, hi] = ranges[prefix.length];
  for (let x = lo; x <= hi; x++) yield* integerTuples(ranges, [...prefix, [x, 1]]);
}

function classify(bindings, assumptions, constraints) {
  if (!assumptions.every(p => p.evaluate(bindings)?.holds)) return "excluded";
  let failed = false;
  for (const predicate of constraints) {
    const value = predicate.evaluate(bindings);
    // A later pole takes precedence over an earlier failed comparison.
    if (!value) return "undefined";
    if (!value.holds) failed = true;
  }
  return failed ? "counterexample" : "solution";
}

function compareTuples(a, b) {
  for (let i = 0; i < a.tuple.length; i++) {
    const diff = a.tuple[i][0] - b.tuple[i][0];
    if (diff) return diff;
  }
  return 0;
}

export function grid(args) {
  if (!args || typeof args !== "object" || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(k => !fields.includes(k))) {
    throw new Error(`Grid accepts only: ${fields.join(", ")}.`);
  }
  const { variables, ranges, tuples, goal = "solutions", symmetry = false } = args;
  if (!["solutions", "counterexample"].includes(goal)) throw new Error("Use goal solutions or counterexample.");
  if (typeof symmetry !== "boolean") throw new Error("symmetry must be a boolean.");
  const checkedCount = domain(args);
  const { constraints, assumptions } = predicates(args, checkedCount);
  const swap = findSwap(args, [...constraints, ...assumptions]);
  const result = {
    goal, variables, checkedCount, evaluatedCount: 0,
    symmetryApplied: Boolean(swap), ...(swap && { swap: swap.map(i => variables[i]) }),
    ...(ranges
      ? { coverage: "integer_grid", ranges, scope: "All integer tuples in the supplied closed ranges only; not a general proof." }
      : { coverage: "samples", scope: "Supplied tuples only, counting repeats; no completeness claim or general proof." }),
    excludedCount: 0, undefinedCount: 0, solutionCount: 0, counterexampleCount: 0,
    solutions: [], witnesses: [], undefinedPoints: [], omitted: {},
  };
  const examples = { solution: "solutions", counterexample: "witnesses", undefined: "undefinedPoints" };
  for (const tuple of tuples ?? integerTuples(ranges)) {
    const diff = swap ? tuple[swap[0]][0] - tuple[swap[1]][0] : 0;
    if (diff > 0) continue;
    result.evaluatedCount++;
    const bindings = Object.fromEntries(variables.map((v, i) => [v, tuple[i]]));
    const kind = classify(bindings, assumptions, constraints);
    result[`${kind}Count`] += diff ? 2 : 1;
    if (kind === "excluded") continue;
    const rows = result[examples[kind]];
    // Keep both members of at least the first eight matching orbits.
    // Representatives come first lexicographically within their orbits.
    if (rows.length >= (swap ? 2 * preview : preview)) continue;
    rows.push({ tuple });
    if (diff) {
      const [i, j] = swap;
      const other = [...tuple];
      [other[i], other[j]] = [other[j], other[i]];
      rows.push({ tuple: other });
    }
  }
  for (const [kind, key] of Object.entries(examples)) {
    if (swap) result[key].sort(compareTuples);
    result[key] = result[key].slice(0, preview);
    const omitted = result[`${kind}Count`] - result[key].length;
    if (omitted) result.omitted[key] = omitted;
  }
  result.eligibleCount = checkedCount - result.excludedCount;
  if (!result.eligibleCount) result.status = "no_eligible_points";
  else if (goal === "counterexample" && result.counterexampleCount) result.status = "counterexample_found";
  else if (result.undefinedCount) result.status = "partial_domain";
  else if (goal === "solutions" && result.solutionCount) result.status = "solutions_found";
  else result.status = ranges ? "none_in_grid" : "none_in_samples";
  return result;
}
