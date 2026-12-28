import { fingerprint, parseFormula, subtrees } from "./formula-notation.js";

const MAX_FORMULA = 256;
const MAX_FIELD = 16384;
const delimiters = new Map([
  ["$$", "$$"], ["$", "$"], ["\\(", "\\)"], ["\\[", "\\]"], ["```", "```"], ["``", "``"], ["`", "`"],
]);

// Remove only whole wrappers, including the $`...`$ used in indexed abstracts.
function unwrap(text) {
  text = text.trim();
  for (const [open, close] of delimiters) {
    if (text.startsWith(open) && text.endsWith(close) && text.length >= open.length + close.length) {
      text = text.slice(open.length, -close.length).trim();
      if (open.startsWith("$") && text.startsWith("`") && text.endsWith("`")) text = text.slice(1, -1).trim();
      break;
    }
  }
  return text;
}

function* fragments(source) {
  if (typeof source !== "string") return;
  const text = source.slice(0, MAX_FIELD);
  let close, start, marked = false, count = 0;
  for (const token of text.matchAll(/\\[\\$`()\[\]]|\${1,2}|`+/g)) {
    const marker = token[0];
    if (["\\\\", "\\$", "\\`"].includes(marker)) continue;
    marked = true;
    if (!close) {
      close = delimiters.get(marker);
      if (!close) return;
      start = token.index;
    } else if (marker === close) {
      if (token.index - start - close.length <= MAX_FORMULA + 2) {
        yield { formula: unwrap(text.slice(start, token.index + close.length)), marked: true };
      }
      if (++count >= 64) return;
      close = undefined;
    } else if (!marker.startsWith("`") && !close.startsWith("`")) {
      return; // Mismatched delimiters: do not stitch adjacent fragments together.
    }
  }
  if (!marked && source.length <= MAX_FORMULA) yield { formula: source.trim(), marked: false };
}

function insert(buckets, key, hit) {
  if (!buckets.has(key.structure)) buckets.set(key.structure, []);
  buckets.get(key.structure).push({ hit, key });
}

function build(index) {
  const buckets = new Map(), entries = [];
  for (const manuscript of index.manuscripts) {
    function add(field, text, locator) {
      for (const { formula, marked } of fragments(text)) {
        if (formula.length > MAX_FORMULA) continue;
        const tree = parseFormula(formula, marked);
        if (!tree) continue;
        const hit = { manuscript, field, formula, ...locator };
        insert(buckets, fingerprint(tree), hit);
        entries.push({ tree, hit });
      }
    }
    add("title", manuscript.title);
    add("abstract", manuscript.abstract);
    for (const { title, file, line } of manuscript.sections ?? []) {
      if (typeof file === "string" && file.trim() && Number.isSafeInteger(line) && line > 0) {
        add("section", title, { file, line, heading: title });
      }
    }
  }
  return { buckets, entries };
}

function buildSubexpressions(entries) {
  const buckets = new Map();
  for (const { tree, hit } of entries) {
    for (const child of subtrees(tree)) insert(buckets, fingerprint(child, true), hit);
  }
  return buckets;
}

// A renaming must not permute shared names or trade free and bound roles.
export function preservesOrder(query, candidate) {
  return query.names.every((name, i) => {
    const other = candidate.names[i];
    if (query.bound.includes(name) !== candidate.bound.includes(other)) return false;
    return name === other || (!candidate.names.includes(name) && !candidate.bound.includes(name) && !query.bound.includes(other));
  });
}

export function createFormulaSearch(index) {
  let full, nested;
  return ({ query, limit = 8, accept = () => true, subexpression = false }) => {
    if (typeof query !== "string" || query.length > MAX_FORMULA) return [];
    const formula = unwrap(query);
    const tree = parseFormula(formula, true);
    if (!tree) return [];
    const key = fingerprint(tree);
    full ??= build(index);
    const best = new Map();
    for (const { hit, key: candidate } of full.buckets.get(key.structure) ?? []) {
      const rank = hit.formula === formula ? 0 : candidate.literal === key.literal ? 1 : 2;
      if (rank === 2 && !preservesOrder(key, candidate)) continue;
      const previous = best.get(hit.manuscript);
      if (!previous || rank < previous.rank) best.set(hit.manuscript, { hit, rank });
    }
    if (subexpression === true && tree[0] !== "exact") {
      nested ??= buildSubexpressions(full.entries);
      const subtree = fingerprint(tree, true);
      for (const { hit, key: candidate } of nested.get(subtree.structure) ?? []) {
        if (!preservesOrder(subtree, candidate)) continue;
        if (!best.has(hit.manuscript)) best.set(hit.manuscript, { hit, rank: 3 });
      }
    }
    const cap = Number.isFinite(limit) ? Math.min(20, Math.max(1, Math.trunc(limit))) : 8;
    const leads = [];
    for (const { hit, rank } of [...best.values()].sort((a, b) => a.rank - b.rank)) {
      const { manuscript, ...source } = hit;
      if (!accept(manuscript)) continue;
      const { id, title, pdf, family, formalized } = manuscript;
      const match = rank === 3 ? "subexpression" : rank === 2 ? "structure" : "literal";
      leads.push({ id, title, pdf, family, formalized, ...source, match });
      if (leads.length === cap) break;
    }
    return leads;
  };
}
