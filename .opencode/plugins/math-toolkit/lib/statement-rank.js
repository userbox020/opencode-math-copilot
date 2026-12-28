import { fingerprint, parseFormula, subtrees } from "./formula-notation.js";
import { preservesOrder } from "./formula-search.js";

export const normalize = value => value.normalize("NFC").trim().toLowerCase();
const GENERIC = new Set(`a an and are as at be by can do for from has have how in into is it of on or that the their
  this to we what where which with using via if then let assume suppose show prove proofs proof find give named search
  statement statements main result results theorem theorems lemma lemmas proposition propositions corollary corollaries
  definition definitions section paper manuscript begin end label thm lem prop cor defn mathbb mathcal mathbf left right frac text`.split(/\s+/));
const words = value => value.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const terms = value => [...new Set(words(value))].filter(t => t.length > 1 && /\p{L}/u.test(t) && !GENERIC.has(t)).slice(0, 32);
const kinds = ["lexical", "subexpression", "structure", "literal", "literal"];

// These caches belong to one decoded sidecar only. Charge for both entries and
// variable-sized strings; past the budget, score normally without retaining data.
function prepared(budget, build) {
  const cache = new WeakMap();
  return record => {
    if (cache.has(record)) return cache.get(record);
    const [value, cost] = build(record);
    if (cost <= budget) {
      budget -= cost;
      cache.set(record, value);
    }
    return value;
  };
}

function lexical(record) {
  const label = normalize(record.label || ""), name = normalize(record.name || "");
  const statement = normalize(record.statement), formulas = (record.formulas ?? []).map(normalize);
  const math = formulas.join(" "), exact = new Set(formulas.map(f => f.replace(/\s+/g, "")));
  return [{ label, name, statement, math, exact },
    256 + label.length + name.length + statement.length + math.length * 2 + exact.size * 32];
}

function scorer(key, prepare) {
  const tokens = terms(key);
  const formula = key.replace(/^\$+|\$+$/g, "").replace(/\s+/g, "");
  const symbolic = /[\\^_=+*/<>\p{Sm}-]/u.test(formula);
  function overlap(value) {
    if (!value || !tokens.some(t => value.includes(t))) return 0;
    const present = new Set(words(value));
    return tokens.filter(t => present.has(t)).length;
  }
  return (record, heading) => {
    const { label, name, statement, math, exact } = prepare(record);
    if (label === key || name === key) return 10000;
    if ((symbolic || tokens.length) && exact.has(formula)) return 9000;
    if (!tokens.length) return 0;
    const body = overlap(statement);
    return 32 * overlap(name) + 24 * overlap(label) + 12 * overlap(math) +
      8 * body + 4 * overlap(normalize(heading)) + (body && statement.includes(key) ? 16 : 0);
  };
}

function notation(value, nested) {
  const tree = parseFormula(value, true);
  if (!tree) return;
  return { value, key: fingerprint(tree), nested: nested && tree[0] !== "exact" ? fingerprint(tree, true) : null };
}

function unwrap(value) {
  for (const [left, right] of [["$$", "$$"], ["$", "$"], ["\\(", "\\)"], ["\\[", "\\]"]]) {
    if (value.startsWith(left) && value.endsWith(right)) return value.slice(left.length, -right.length).trim();
  }
  return value;
}

// A clause may combine prose with marked mathematics. Do not treat command
// names or individual variable tokens in notation as matching prose.
function clause(value) {
  const math = [];
  const prose = value.replace(/\$\$([\s\S]*?)\$\$|\$([^$]*)\$|\\\((.*?)\\\)|\\\[(.*?)\\\]|\\begin\{(\w+\*?)\}(.*?)\\end\{\5\}/g,
    (_, display, inline, parens, brackets, env, body) => {
      if (math.length < 32) math.push((display ?? inline ?? parens ?? brackets ?? body).trim());
      return " ";
    });
  if (!math.length) {
    const bare = value.replace(/[.,;]$/, "").trim();
    const pattern = notation(bare);
    if (pattern || /^\p{L}$/u.test(bare)) return { tokens: [], math: [pattern ?? { value: bare }] };
  }
  return { tokens: terms(normalize(prose)),
    math: math.filter(f => f && f.length <= 256).map(f => notation(f) ?? { value: f }) };
}

export function statementOptions({ formula, hypothesis, conclusion, subexpression }) {
  if (typeof subexpression !== "boolean") throw new RangeError("Expected a boolean subexpression option.");
  const roles = [];
  for (const [name, value] of Object.entries({ formula, hypothesis, conclusion })) {
    if (value === undefined) continue;
    const max = name === "formula" ? 256 : 512;
    if (typeof value !== "string" || !value.trim() || value.length > max)
      throw new RangeError(`Expected a nonempty ${name} of at most ${max} characters.`);
    if (name !== "formula") roles.push([name, clause(value.trim())]);
  }
  return { roles, required: formula !== undefined,
    pattern: formula === undefined ? null : notation(unwrap(formula.trim()), subexpression) };
}

function strength(pattern, value, key) {
  if (pattern.value === value) return 4;
  if (!pattern.key || !key || pattern.key.structure !== key.structure) return 0;
  if (pattern.key.literal === key.literal) return 3;
  return preservesOrder(pattern.key, key) ? 2 : 0;
}

// Build per-file postings lazily, only after manuscript/locator filters.
// A cold lookup also streams matches, so even a single oversized file needs
// no unbounded temporary index. Subtrees have their own opt-in budget.
function postings(nested, budget) {
  const cache = new WeakMap();
  return (row, pattern, found) => {
    const wanted = nested ? pattern.nested : pattern.key;
    function visit({ record, value, key }) {
      const rank = nested ? Number(preservesOrder(wanted, key)) : strength(pattern, value, key);
      if (rank > (found.get(record)?.rank ?? 0)) found.set(record, { rank, value });
    }
    if (cache.has(row)) {
      for (const entry of cache.get(row).get(wanted.structure) ?? []) visit(entry);
      return;
    }
    let buckets = new Map(), cost = 128;
    for (const record of row.records) {
      for (const value of record.formulas ?? []) {
        const tree = parseFormula(value, true);
        if (!tree) continue;
        // parseFormula caps tokens and depth; only proper AST nodes are visited.
        for (const node of nested ? subtrees(tree) : [tree]) {
          const key = fingerprint(node, nested), entry = { record, value, key };
          if (key.structure === wanted.structure) visit(entry);
          if (!buckets) continue;
          cost += 192 + key.structure.length + (key.literal?.length ?? 0) + 16 * (key.names.length + key.bound.length);
          if (cost > budget) { buckets = null; continue; }
          if (!buckets.has(key.structure)) buckets.set(key.structure, []);
          buckets.get(key.structure).push(entry);
        }
      }
    }
    if (buckets) {
      budget -= cost;
      cache.set(row, buckets);
    }
  };
}

function roleMatch(query, source) {
  let best = 0;
  for (const pattern of query.math) {
    for (const { value, key } of source.math) best = Math.max(best, strength(pattern, value, key));
  }
  const overlap = query.tokens.filter(t => source.tokens.includes(t)).length;
  return { kind: best ? kinds[best] : "lexical", score: best * 32 + overlap };
}

export function createStatementRanker() {
  const fields = prepared(24_000_000, lexical);
  const clauses = prepared(4_000_000, record => {
    const hypothesis = clause(record.hypotheses ?? ""), conclusion = clause(record.conclusion ?? "");
    return [{ hypothesis, conclusion }, 256 + (record.hypotheses?.length ?? 0) * 8 +
      (record.conclusion?.length ?? 0) * 8 + (hypothesis.math.length + conclusion.math.length) * 192];
  });
  const full = postings(false, 32_000_000), nested = postings(true, 24_000_000);
  return (key, byPaper, { roles, required, pattern }) => {
    const score = byPaper ? () => 1 : scorer(key, fields);
    function prepare(row) {
      const found = new Map();
      if (required) {
        if (!pattern) return;
        full(row, pattern, found);
        if (pattern.nested) nested(row, pattern, found);
        if (!found.size) return;
      }
      return record => {
        const formula = found.get(record);
        if (required && !formula) return;
        const formulaRank = formula?.rank ?? 0;
        const match = { kind: kinds[formulaRank], roles: [] };
        if (formula) match.formula = formula.value;
        let roleScore = 0, source;
        for (const [role, query] of roles) {
          if (!record[role === "hypothesis" ? "hypotheses" : role]) continue;
          source ??= clauses(record);
          const { kind, score } = roleMatch(query, source[role]);
          if (!score) continue;
          match.roles.push(role);
          match[role] = kind;
          roleScore += score;
        }
        return { formulaRank, match, roleScore };
      };
    }
    return { score, prepare };
  };
}
