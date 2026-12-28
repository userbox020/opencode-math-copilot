import { findGuides, guideById } from "./theorem-facts.js";

const GENERIC = new Set(`a an and are as at be by can could do does for from has have how in into is it of on or our
  that the their this to we what where which with would about using via show prove proofs proof proving find give
  named related relevant search explain use apply application applications statement statements main principal key
  first second auxiliary general result results theorem theorems lemma lemmas proposition propositions corollary
  corollaries inequality inequalities introduction section sections appendix paper manuscript math mathematical
  method methods approach strategy strategies outline sketch discussion version case following`.split(/\s+/));
const normalize = text => text.normalize("NFC").trim().toLowerCase();
const terms = text => [...new Set(normalize(text).match(/[\p{L}\p{N}\p{M}]+/gu))]
  .filter(word => word.length > 1 && /\p{L}/u.test(word) && !GENERIC.has(word));
const text = (value, max = 1024) => typeof value === "string" && value.length <= max && value.trim() ? value : "";
const list = value => Array.isArray(value) ? value : [];
const bound = limit => Number.isSafeInteger(limit) ? Math.max(0, Math.min(20, limit)) : 0;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const rank = (a, b) => b.score - a.score || compare(a.paper.id, b.paper.id)
  || compare(a.file, b.file) || a.line - b.line;

// Keep locators verbatim or omit them. Never shorten a path into a different citation.
function locator(value) {
  return text(value) && value === value.trim() &&
    !/[:\u0000-\u001f\u007f]|^[/\\]|[/\\]$|(?:^|[/\\])\.\.(?:[/\\]|$)|(?:^|[/\\])\.$/u.test(value);
}

function headingKind(title) {
  const kind = title.match(/\b(theorem|lemma|proposition|corollary)\b/i)?.[1];
  if (kind) return kind.toLowerCase();
  return /\b(?:main|principal|central)\s+(?:results?|theorems?)\b/i.test(title) ? "main_result" : null;
}

function retrieve(index, query, limit, accept) {
  const key = normalize(text(query, 4096));
  const hits = [], papers = [], ids = [], titles = [];
  let truncated = false, byId = false, byTitle = false;
  if (!key || !limit) return { hits, papers, exact: [], key: "", truncated };
  for (const m of list(index?.manuscripts)) {
    if (!text(m?.id) || !locator(m.pdf) || !text(m.title, 2048)) continue;
    const identity = normalize(m.id) === key || normalize(m.pdf) === key;
    const title = normalize(m.title) === key;
    // An excluded exact target must not fall through to unrelated partial matches.
    byId ||= identity;
    byTitle ||= title;
    if (!accept(m)) continue;
    papers.push(m);
    if (identity) ids.push(m);
    if (title) titles.push(m);
  }
  const exact = byId ? ids : byTitle ? titles : [];
  exact.sort((a, b) => compare(a.id, b.id));
  const words = terms(key).slice(0, 32);
  const overlap = tokens => words.filter(word => tokens.includes(word)).length;
  const candidates = byId || byTitle ? exact : words.length ? papers : [];
  for (const paper of candidates) {
    const title = overlap(terms(`${paper.title} ${text(paper.leanTitle, 2048)}`));
    const abstract = !title && typeof paper.abstract === "string" ? overlap(terms(paper.abstract.slice(0, 8192))) : 0;
    for (const section of list(paper.sections)) {
      const heading = text(section?.title, 2048);
      const kind = headingKind(heading);
      if (!kind || !locator(section.file) || !Number.isSafeInteger(section.line) || section.line < 1) continue;
      const tokens = terms(heading);
      const direct = overlap(tokens);
      const main = /\b(?:main|principal|central)\b/i.test(heading);
      // Context can locate an otherwise unnamed result, not rename an unrelated named theorem.
      if (!byId && !byTitle && !direct && (!(title || abstract) || (tokens.length && !main))) continue;
      if (hits.some(h => h.paper.id === paper.id && h.file === section.file && h.line === section.line)) continue;
      // At most 32 terms: each field outweighs all weaker fields together.
      const score = direct * 10000 + title * 100 + abstract + Number(main) + Number(normalize(heading) === key) * 1000000;
      hits.push({ paper, heading, file: section.file, line: section.line, kind, score });
      if (hits.length > limit) {
        hits.sort(rank).pop();
        truncated = true;
      }
    }
  }
  return { hits: hits.sort(rank), papers, exact, key, byId, truncated };
}

function metadata(m) {
  return { title: m.title, pdf: m.pdf, family: text(m.family, 128), formalized: m.formalized === true };
}

export function theoremLeads(index, { query, limit = 8, accept = () => true }) {
  return retrieve(index, query, bound(limit), accept).hits.map(({ paper, heading, file, line, kind }) => ({
    id: paper.id, ...metadata(paper), heading, file, line, kind,
  }));
}

export function theoremGraph(index, { query, limit = 8, accept = () => true, filtered = false }) {
  const count = bound(limit);
  const { hits, papers, exact, key, byId, truncated } = retrieve(index, query, count, accept);
  const formalization = {
    searches: [], outlines: [], familyDocs: [],
    reminders: [
      "Search suggestions, indexed headings and family docs do not establish declarations or proof dependencies.",
      "Check the source hypotheses, domains and conclusion against an independently trusted expectedType.",
      "Compilation is not verification. Require a math_lean_verify math-lean-verify/v1 receipt with proof.status: verified and check the axiom policy. Informal correspondence is separate.",
    ],
  };
  const graph = { nodes: [], edges: [], formalization, truncated };
  if (!key) return graph;

  // Charge escaped JSON plus a comma per item. Commit a new node and its edge together.
  let remaining = 30000 - JSON.stringify(graph).length;
  const ids = new Set(), edges = new Set();
  function add(node, from, type, provenance) {
    const fresh = !ids.has(node.id);
    const edge = from && { from, to: node.id, type, provenance };
    const encoded = edge && JSON.stringify(edge);
    if (edges.has(encoded)) return true;
    const cost = (fresh ? JSON.stringify(node).length + 1 : 0) + (edge ? encoded.length + 1 : 0);
    if (cost > remaining || (fresh && ids.size >= 48) || (edge && edges.size >= 64)) {
      graph.truncated = true;
      return false;
    }
    remaining -= cost;
    if (fresh) {
      ids.add(node.id);
      graph.nodes.push(node);
    }
    if (edge) {
      edges.add(encoded);
      graph.edges.push(edge);
    }
    return true;
  }
  function suggest(items, item) {
    const cost = JSON.stringify(item).length + 1;
    if (items.length >= 8 || cost > remaining) graph.truncated = true;
    else {
      remaining -= cost;
      items.push(item);
    }
  }
  function search(query, source) {
    if (query && !formalization.searches.some(s => s.query === query)) {
      suggest(formalization.searches, { tool: "math_lean_search", query, literal: true, source });
    }
  }

  // Only query matches expand. The linked cards are editorial suggestions, not further seeds.
  const guides = filtered || byId ? [] : findGuides(key, Math.min(5, count) + 1);
  if (guides.length > Math.min(5, count)) graph.truncated = true;
  const card = ({ id, links, ...guide }) => ({ id: `guide:${id}`, type: "guide", ...guide });
  for (const guide of guides.slice(0, Math.min(5, count))) {
    const root = card(guide);
    if (!add(root)) continue;
    search(guide.leanQuery, root.id);
    for (const { relation, target } of guide.links) {
      const related = guideById(target);
      if (related) add(card(related), root.id, relation, "local_guide");
    }
  }

  const paperNode = m => ({ id: `paper:${m.id}`, type: "paper", ...metadata(m), provenance: "manuscript_index" });
  const seeds = new Set([...hits.map(h => h.paper), ...exact]);
  const queryTerms = new Set(byId ? [] : terms(key).slice(0, 32));
  function fragment(title) {
    const tokens = terms(title);
    return tokens.find(word => queryTerms.has(word)) ?? tokens[0];
  }
  if (seeds.size > count) graph.truncated = true;
  const families = new Map();
  for (const m of [...seeds].slice(0, count)) {
    const paper = paperNode(m);
    if (!add(paper)) continue;
    suggest(formalization.outlines, { tool: "math_manuscript", path: paper.pdf });
    for (const { paper: owner, heading, file, line, kind } of hits) {
      if (owner !== m) continue;
      const id = `heading:${JSON.stringify([m.id, file, line])}`;
      if (add({ id, type: "heading", heading, file, line, kind }, paper.id, "has_heading", "indexed_outline")) {
        search(fragment(heading), id);
      }
    }
    if (paper.formalized && text(m.leanTitle, 2048)) {
      add({ id: `catalogue:${m.id}`, type: "catalogue_title", title: m.leanTitle },
        paper.id, "catalogued_as", "lean/formalization.yaml");
    }
    search(fragment((paper.formalized && text(m.leanTitle, 2048)) || paper.title), paper.id);
    if (!paper.family) continue;
    const family = { id: `family:${paper.family}`, type: "family", number: paper.family, title: text(m.familyTitle) };
    if (!add(family, paper.id, "member_of", "manuscript_index")) continue;
    if (!families.has(paper.family)) families.set(paper.family, { family, root: paper, docs: new Set() });
    for (const doc of list(m.leanDocs)) if (locator(doc)) families.get(paper.family).docs.add(doc);
  }

  for (const [number, { family, root, docs }] of families) {
    const entry = list(index.families).find(f => f?.number === number);
    for (const doc of list(entry?.leanDocs)) if (locator(doc)) docs.add(doc);
    for (const doc of list(index.lean?.docs)) if (doc?.family === number && locator(doc.path)) docs.add(doc.path);
    if (docs.size > 3) graph.truncated = true;
    for (const path of [...docs].sort().slice(0, 3)) {
      if (add({ id: `doc:${path}`, type: "lean_doc", path }, family.id, "family_doc", "manuscript_index")) {
        suggest(formalization.familyDocs, { family: number, path });
      }
    }
    // Prefer siblings with shared topic words. The edge only asserts family membership.
    const topic = new Set([...queryTerms, ...terms(root.title)]);
    const siblings = papers.filter(m => m.family === number && !seeds.has(m))
      .map(m => ({ paper: m, score: terms(m.title).filter(word => topic.has(word)).length }))
      .sort((a, b) => b.score - a.score || compare(a.paper.id, b.paper.id));
    if (siblings.length > 2) graph.truncated = true;
    for (const { paper: sibling } of siblings.slice(0, 2)) {
      const node = paperNode(sibling);
      if (add(node, root.id, "same_family", "manuscript_index")) {
        add(family, node.id, "member_of", "manuscript_index");
      }
    }
  }
  return graph;
}
