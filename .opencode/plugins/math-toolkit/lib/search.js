import { clip, leanLabel } from "./format.js";

const FIELDS = [["title", 5], ["familyTitle", 3], ["abstract", 1], ["sections", 2], ["leanTitle", 2]];
const CACHE_SIZE = 32;
const normalize = text => String(text || "").normalize("NFC").toLowerCase();
const words = text => text.match(/[\p{L}\p{N}]+/gu) || [];
export const tokenize = text => words(normalize(text));
const rank = (a, b) => b.score - a.score || a.manuscript.id.localeCompare(b.manuscript.id);

const NON_CONCEPT = /^(?:a|an|and|are|as|at|be|by|can|for|from|has|how|in|into|is|it|of|on|or|that|the|their|this|to|we|which|with|using|via|show|prove|proofs?|results?|theorems?|lemmas?|propositions?|introduction|appendix|section|mathbb|mathcal|mathbf|begin|end|left|right|frac|text)$/;

function relatedResults(rows, fields, tokens) {
  const concepts = tokens.filter(term => !NON_CONCEPT.test(term));
  if (!concepts.length) return [];
  const contains = (row, term) => fields.some(field => field.documents[row.position].terms.has(term));
  const seeds = [];
  // Require half the query concepts and stay close to the best qualifying hit.
  for (const row of rows.filter(r => r.score > 0).sort(rank)) {
    const hits = concepts.filter(term => contains(row, term)).length;
    if (!hits) row.score = 0; // A stopword or a substring alone is not evidence.
    if (hits * 2 >= concepts.length && seeds.length < 3 && (!seeds.length || row.score >= seeds[0].score * 0.6)) {
      seeds.push(row);
    }
  }
  if (!seeds.length) return [];

  // One hop only: reuse the lexical index's field-weighted IDF, never expand from inferred hits.
  const importance = new Map();
  for (const seed of seeds) {
    for (const field of fields) {
      for (const [term, tf] of field.documents[seed.position].terms) {
        if (!/^\p{L}{3,40}$/u.test(term) || NON_CONCEPT.test(term) || tokens.includes(term)) continue;
        const weight = field.weights.get(term) * (1 + Math.log(tf)) * seed.score / seeds[0].score;
        importance.set(term, (importance.get(term) || 0) + weight);
      }
    }
  }
  // Cap corpus scans, then keep only discriminating terms shared beyond the seeds.
  const candidates = [...importance].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 48);
  const shared = [];
  let total = 0;
  for (const [term, weight] of candidates) {
    const matches = rows.filter(row => contains(row, term));
    if (matches.length > Math.max(4, rows.length / 4) || !matches.some(row => !seeds.includes(row))) continue;
    if (matches.length === rows.length && rows.length > 2) continue;
    shared.push({ term, weight, matches });
    total += weight;
    if (shared.length === 8) break;
  }
  const maxBonus = seeds[0].score * 0.35;
  for (const { term, weight, matches } of shared) {
    for (const row of matches) {
      (row.relatedTerms ??= []).push(term);
      row.bonus = (row.bonus ?? 0) + maxBonus * weight / total;
    }
  }
  const results = [];
  for (const row of rows) {
    if (!row.score && !row.bonus) continue;
    results.push({
      manuscript: row.manuscript, score: row.score + (row.bonus ?? 0),
      lexicalScore: row.score, seed: seeds.includes(row), relatedTerms: row.relatedTerms ?? [],
    });
  }
  return results;
}

const METHOD = /\b(?:proofs?|strateg(?:y|ies)|methods?|approach(?:es)?|arguments?|techniques?|reductions?|constructions?|induction|descent|contradiction|compactness|duality|sieve|decomposition|bootstrapping|interpolation|diagonalization|pigeonhole)\b/i;
function strategyLeads(sections, tokens) {
  const leads = [];
  for (const { title, file, line } of sections) {
    if (typeof file !== "string" || !file.trim() || !Number.isInteger(line) || line < 1) continue;
    const heading = normalize(title);
    if (!METHOD.test(heading)) continue;
    const terms = words(heading);
    const overlap = tokens.filter(term => terms.includes(term)).length;
    const overview = /\b(?:overview|outline|strategy|sketch|method)\b/i.test(heading);
    leads.push({ title, file, line, priority: overlap * 2 + Number(overview) });
  }
  return leads.sort((a, b) => b.priority - a.priority).slice(0, 2).map(({ title, file, line }) => ({ title, file, line }));
}

export function createSearch(index) {
  const count = index.manuscripts.length;
  const normalized = index.manuscripts.map(m => ({
    title: normalize(m.title), familyTitle: normalize(m.familyTitle), abstract: normalize(m.abstract),
  }));
  const fields = FIELDS.map(([name, weight]) => {
    const weights = new Map();
    let totalLength = 0;
    const documents = index.manuscripts.map((manuscript, i) => {
      const text = normalized[i][name] ?? normalize(name === "sections" ? manuscript.sections.map(s => s.title).join(" ") : manuscript[name]);
      const tokens = words(text);
      const terms = new Map();
      for (const token of tokens) terms.set(token, (terms.get(token) || 0) + 1);
      for (const token of terms.keys()) weights.set(token, (weights.get(token) || 0) + 1);
      totalLength += tokens.length;
      return { terms, length: tokens.length };
    });
    // Replace document frequencies with the fixed weighted IDF for this index.
    for (const [token, df] of weights) {
      weights.set(token, weight * Math.log(1 + (count - df + 0.5) / (df + 0.5)));
    }
    return { weights, documents, average: totalLength / Math.max(1, count) || 1 };
  });

  const cache = new Map();
  return ({ query, limit = 8, family, leanOnly = false, mode = "lexical" }) => {
    if (mode !== "lexical" && mode !== "related" && mode !== "strategy") {
      throw new RangeError("Search mode must be lexical, related or strategy.");
    }
    const key = query.length + (family?.length || 0) <= 512 && Number.isInteger(limit) && limit >= 0 && limit <= 32
      ? JSON.stringify([query, limit, family, leanOnly, mode]) : null;
    if (key && cache.has(key)) return structuredClone(cache.get(key));

    const families = family ? [family] : [];
    const text = normalize(query.replace(/(?:^|\s)(family:([^\s]+)|lean:true|has:lean)(?=\s|$)/gi, (_, filter, number) => {
      if (number) families.push(number);
      else leanOnly = true;
      return " ";
    }).trim());
    const filters = families.map(value => /^\d+$/.test(value)
      ? { family: value.padStart(3, "0") } : { title: normalize(value) });
    const tokens = [...new Set(words(text))];
    let results = [];
    for (let i = 0; i < count; i++) {
      const manuscript = index.manuscripts[i];
      if (leanOnly && !manuscript.formalized) continue;
      const doc = normalized[i];
      if (filters.some(f => f.family ? manuscript.family !== f.family : !doc.familyTitle.includes(f.title))) continue;
      let score = tokens.length ? 0 : 1;
      for (const field of fields) {
        const document = field.documents[i];
        for (const token of tokens) {
          const tf = document.terms.get(token) || 0;
          if (!tf) continue;
          score += field.weights.get(token) * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * document.length / field.average));
        }
      }
      if (text) {
        if (doc.title.includes(text)) score += 12;
        if (doc.familyTitle.includes(text)) score += 8;
        if (doc.abstract.includes(text)) score += 3;
      }
      if (mode === "related") {
        results.push({ manuscript, score, position: i });
      } else if (score > 0) results.push({ manuscript, score });
    }
    if (mode === "related") results = relatedResults(results, fields, tokens);
    results.sort(rank);
    if (mode === "strategy") {
      // Visit candidates in lexical order until enough have source-backed headings.
      const matches = [];
      for (const row of results) {
        if (matches.length === limit) break;
        const leads = strategyLeads(row.manuscript.sections, tokens);
        if (leads.length) matches.push({ ...row, leads });
      }
      results = matches;
    }
    const ranked = results.slice(0, limit);
    if (key) {
      if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value);
      cache.set(key, ranked);
    }
    // Never expose cached rows or mutable manuscript data from the index.
    return structuredClone(ranked);
  };
}

export function formatSearch(results) {
  if (!results.length) return "No manuscripts found. Try broader terms or remove the family/Lean filters.";
  return results.map(({ manuscript: m, leads, relatedTerms, seed, lexicalScore }, i) => {
    let header = `### ${i + 1}. ${m.title}\n- Family: ${m.family} — ${m.familyTitle}\n- Formalized: ${leanLabel(m)}\n- PDF: \`${m.pdf}\``;
    if (leads) {
      const sources = leads.map(s => `  - ${s.title} — \`${s.file}:${s.line}\``).join("\n");
      return `${header}\n- Proof-method leads (indexed headings; applicability not assessed):\n${sources}`;
    }
    if (relatedTerms) {
      const reason = seed ? "Lexical seed" : lexicalScore ? "Lexical match" : "Term overlap with lexical seeds";
      header += `\n- Why related: ${reason}`;
      if (relatedTerms.length) header += `; shared terms: ${relatedTerms.join(", ")}`;
    }
    return `${header}\n\n${clip(m.abstract || "No abstract indexed.", 400)}`;
  }).join("\n\n");
}
