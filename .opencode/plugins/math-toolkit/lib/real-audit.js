import { createCompiler } from "./algebra.js";
import { firstIssue } from "./audit-issue.js";
import { signChart, signChartWithAuxiliary } from "./real-roots.js";

function holds(sign, relation) {
  if (sign === null) return null;
  switch (relation) {
    case "=": return sign === 0;
    case "!=": return sign !== 0;
    case "<": return sign < 0;
    case ">": return sign > 0;
    case "<=": return sign <= 0;
    case ">=": return sign >= 0;
    default: return null;
  }
}

// Equal bucket keys only identify candidates; compare every sparse term.
function sameTerms(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, n] of a) if (n === undefined || b.get(key) !== n) return false;
  return true;
}

export function realPartition(compiledArray, memo) {
  return partition(compiledArray, undefined, memo);
}

// Auxiliary numerator signs (and their truth values) on open intervals
// describe only the common sample. All boundary signs are exact.
export function realPartitionWithAuxiliary(compiledArray, auxiliaryColumns, memo) {
  return partition(compiledArray, auxiliaryColumns, memo);
}

function partition(compiledArray, auxiliaryColumns, memo, audit) {
  const polys = [], previous = [], indices = new Map();
  let unit;
  function index(poly) {
    const one = poly.size === 1 && poly.get("") === 1n;
    if (one && unit !== undefined) return unit;
    // Use P(0) when present, otherwise P(1). Both are insertion-order
    // independent; signChart still validates every distinct polynomial.
    let key = poly instanceof Map ? poly.get("") : undefined;
    if (typeof key !== "bigint") {
      key = 0n;
      for (const n of poly.values()) if (typeof n === "bigint") key += n;
    }
    const head = indices.get(key);
    for (let i = head; i !== undefined; i = previous[i]) {
      if (poly === polys[i] || sameTerms(poly, polys[i])) return i;
    }
    const i = polys.length;
    indices.set(key, i);
    previous.push(head);
    polys.push(poly);
    if (one) unit = i;
    return i;
  }
  let variable;
  for (const item of compiledArray) {
    for (const name of item.variables) {
      variable ??= name;
      if (name !== variable) throw new Error("Real partitions require one common variable.");
    }
  }
  const primary = auxiliaryColumns?.size ? [] : null;
  const columns = compiledArray.map(item => {
    const n = index(item.numerator), d = index(item.denominator);
    const guards = item.guardPolynomials.length ? item.guardPolynomials.map(index) : item.guardPolynomials;
    if (primary) {
      if (!auxiliaryColumns.has(item)) primary[n] = true;
      primary[d] = true;
      for (const guard of guards) primary[guard] = true;
    }
    return { n, d, guards };
  });
  let chart;
  if (primary) {
    // Any primary use overrides an auxiliary numerator, in either order.
    const auxiliary = new Set();
    for (let i = 0; i < polys.length; i++) if (!primary[i]) auxiliary.add(i);
    chart = auxiliary.size ? signChartWithAuxiliary(polys, auxiliary, memo) : signChart(polys, memo);
  } else chart = signChart(polys, memo);
  return chart.map((row, index) => {
    const raw = row.signs;
    const cell = row.kind === "interval" ? { kind: row.kind, sample: row.sample }
      : { kind: row.kind, lower: row.lower, upper: row.upper, polynomial: row.polynomial };
    if (row.point) cell.point = row.point;
    const signs = new Array(columns.length), truth = new Array(columns.length);
    for (let i = 0; i < columns.length; i++) {
      const { n, d, guards } = columns[i];
      let sign = d === unit ? raw[n] : !raw[d] ? null : raw[n] === 0 ? 0 : raw[n] * raw[d];
      for (let j = 0; sign !== null && j < guards.length; j++) {
        if (!raw[guards[j]]) sign = null;
      }
      signs[i] = sign;
      const relation = compiledArray[i].relation;
      truth[i] = relation ? holds(sign, relation) : null;
    }
    if (audit) {
      const sets = audit.solutionSets;
      let eligible = true;
      for (let i = sets.length; i < truth.length; i++) {
        if (truth[i] !== true) { eligible = false; break; }
      }
      if (eligible) {
        audit.eligibleCellCount++;
        for (let i = 0; i < sets.length; i++) if (truth[i]) sets[i].push(index);
      }
      return { cell, eligible, truth, signs };
    }
    return { cell, truth, signs };
  });
}

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new Error("Expected own data fields.");
  return field.value;
}

function texts(value, name, min, max) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} must be a dense array of ${min}..${max} items.`);
  }
  const result = new Array(value.length);
  for (let i = 0; i < result.length; i++) {
    const text = data(value, i);
    if (typeof text !== "string" || !text.trim() || text.length > 512) {
      throw new Error(`${name} entry ${i + 1} must be a nonempty string of at most 512 characters.`);
    }
    result[i] = text;
  }
  return result;
}

function validate(args) {
  const keys = ["steps", "assumptions", "variable", "direction"];
  if (!args || typeof args !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => !keys.includes(key))) {
    throw new Error(`Use only ${keys.join(", ")}.`);
  }
  const get = (key, fallback) => Object.hasOwn(args, key) ? data(args, key) : fallback;
  const variable = get("variable", "x"), direction = get("direction", "equivalent");
  if (typeof variable !== "string" || !/^[A-Za-z]$/.test(variable)) throw new Error("Use one variable letter.");
  if (!["implies", "equivalent"].includes(direction)) throw new Error("Use direction implies or equivalent.");
  const steps = texts(get("steps"), "steps", 2, 10);
  const assumptions = Object.hasOwn(args, "assumptions") ? texts(data(args, "assumptions"), "assumptions", 0, 8) : [];
  return { steps, assumptions, variable, direction };
}

function transition(chart, from, direction, eligibleCount) {
  const t = {
    from, to: from + 1, direction, checkedCount: chart.length, eligibleCount,
    excludedCount: chart.length - eligibleCount, undefinedCount: 0, domainChangeCount: 0,
    lostCount: 0, gainedCount: 0,
  };
  let firstLost, firstGained, firstChanged, firstUndefined;
  for (let cellIndex = 0; cellIndex < chart.length; cellIndex++) {
    const row = chart[cellIndex];
    if (!row.eligible) continue;
    const before = row.truth[from - 1], after = row.truth[from];
    if (before === null || after === null) {
      t.undefinedCount++;
      if (before !== after) {
        t.domainChangeCount++;
        firstChanged ??= cellIndex;
      } else firstUndefined ??= cellIndex;
    }
    if (before === after) continue;
    if (before === true) {
      t.lostCount++;
      firstLost ??= cellIndex;
    } else if (after === true) {
      t.gainedCount++;
      firstGained ??= cellIndex;
    }
  }
  if (!eligibleCount) t.status = "no_eligible_cells";
  else if (t.lostCount || (direction === "equivalent" && t.gainedCount)) t.status = "refuted";
  else if (t.domainChangeCount) t.status = "domain_changed";
  else if (t.undefinedCount === eligibleCount) t.status = "undefined_only";
  else t.status = direction === "implies" ? "exact_implication" : "exact_equivalence";
  // A domain witness can itself be a gain under forward implication.
  const cellIndex = t.status === "domain_changed" ? firstChanged : firstLost ?? firstGained ?? firstUndefined;
  if (cellIndex === undefined) t.witness = null;
  else {
    const { cell, truth } = chart[cellIndex];
    const before = truth[from - 1], after = truth[from];
    const kind = before === true ? "lost" : after === true ? "gained" : before !== after ? "domain_change" : "undefined";
    t.witness = { cell, cellIndex, kind, before, after };
  }
  return t;
}

function checkChain(chain, constraints, direction, memo) {
  const audit = { solutionSets: chain.map(() => []), eligibleCellCount: 0 };
  const chart = partition(chain.concat(constraints), undefined, memo, audit);
  const transitions = [];
  for (let i = 1; i < chain.length; i++) transitions.push(transition(chart, i, direction, audit.eligibleCellCount));
  return { chart, solutionSets: audit.solutionSets, eligibleCellCount: audit.eligibleCellCount, transitions };
}

// A diagnostic from a discarded chart must not point into the full audit's
// empty chart. A checked transition count is not a certified prefix length.
function diagnostic(transitions, location) {
  return { ...(firstIssue(transitions, false) ?? { ...location, status: "unsupported" }),
    checkedTransitions: transitions.length };
}

function shortPair(pair) {
  return pair[0].length <= 32 && pair[1].length <= 32;
}

// ASCII JSON upper bound for the small shape only. A cell has at most 25
// shared polynomial coefficients and six pair entries: 31 * (32 + 3) bytes
// including quotes/commas, plus <128 for keys and punctuation. Allow 1280
// per cell (including each repeated witness), 320 per row outside the cell
// (18 truth/sign pairs), 512 per transition outside the cell, and 4096 for
// the envelope, issue and solution sets (<=10 lists of <=19 two-digit indices).
// 28 * 1280 + 19 * 320 + 9 * 512 + 4096 = 50624 < 56000.
function smallReport(chart) {
  if (chart.length > 19 || chart[1]?.cell.polynomial.some(n => n.length > 32)) return false;
  for (const { cell } of chart) {
    if (cell.kind === "interval") {
      if (!shortPair(cell.sample)) return false;
    } else if (!shortPair(cell.lower) || !shortPair(cell.upper) || (cell.point && !shortPair(cell.point))) {
      return false;
    }
  }
  return true;
}

export function realAudit(args, compileFn = createCompiler(), { checkPrefix = true, memo } = {}) {
  const { steps, assumptions, variable, direction } = validate(args);
  const base = { evidence: "real_cells", direction, variable };
  function unsupported(reason, location, issue) {
    return {
      ...base, status: "unsupported", scope: "Not evaluated.", reason,
      cellCount: 0, eligibleCellCount: 0, firstFailure: location ? { ...location, reason } : null,
      firstIssue: issue, transitions: [], chart: [], solutionSets: [],
    };
  }
  function comparison(text) {
    const item = compileFn(text, true);
    if (!item.relation || item.variables.some(name => name !== variable)) {
      throw new Error(`Expected one comparison in ${variable} only.`);
    }
    return item;
  }
  const chain = [], constraints = [];
  let checked;
  try {
    for (const text of assumptions) constraints.push(comparison(text));
    for (const text of steps) chain.push(comparison(text));
    checked = checkChain(chain, constraints, direction, memo);
  } catch (error) {
    let location = null;
    if (constraints.length < assumptions.length) location = { assumption: constraints.length + 1 };
    else if (chain.length < steps.length) {
      const from = Math.max(1, chain.length);
      location = { from, to: from + 1, step: chain.length + 1 };
    }
    // Reuse compiled inputs; at most eight shorter partitions, never a
    // recursive audit. Callers doing their own prefix search can opt out.
    let issue = diagnostic([], location);
    if (checkPrefix) {
      for (let n = Math.min(chain.length, steps.length - 1); n >= 2; n--) {
        let prefix;
        try {
          prefix = checkChain(chain.slice(0, n), constraints, direction, memo);
        } catch {
          continue;
        }
        issue = diagnostic(prefix.transitions, location?.step === n + 1 ? location : { from: n, to: n + 1 });
        break;
      }
    }
    return unsupported(error.message, location, issue);
  }

  const { chart, solutionSets, eligibleCellCount, transitions } = checked;
  const failure = transitions.find(t => t.status === "refuted");
  const status = ["refuted", "no_eligible_cells", "domain_changed", "undefined_only",
    "exact_implication", "exact_equivalence"].find(s => transitions.some(t => t.status === s));
  const result = {
    ...base, status, scope: "All real cells under the supplied assumptions. Counts are cells, not points.",
    interpretation: "Chart in increasing order; intervals extend to adjacent roots or infinity. " +
      "Truth and LHS-minus-RHS signs follow steps then assumptions; null means undefined. " +
      "Each step's solution set lists zero-based chart indices.",
    cellCount: chart.length, eligibleCellCount,
    firstIssue: firstIssue(transitions),
    firstFailure: failure ? { from: failure.from, to: failure.to } : null,
    transitions, chart, solutionSets,
  };
  if (!smallReport(chart) && Buffer.byteLength(JSON.stringify(result)) >= 56000) {
    return unsupported("Real audit output exceeds the size limit; reduce the chain or polynomial complexity.",
      null, diagnostic(transitions));
  }
  return result;
}
