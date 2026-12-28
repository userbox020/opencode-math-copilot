import { sectionGraph } from "./corpus.js";
import { createFormulaSearch } from "./formula-search.js";
import { formatSearch, tokenize } from "./search.js";
import { createStatementSearch } from "./statement-index.js";
import { findGuides } from "./theorem-facts.js";
import { theoremGraph, theoremLeads } from "./theorem-graph.js";

const legacy = ["lexical", "related", "strategy"];
const modes = [...legacy, "formula", "method", "theorem", "graph", "statement"];
export const STATEMENT_FIELDS = {
  formula: { type: "string", minLength: 1, maxLength: 256, pattern: "\\S", description: "Statement mode only: match formula structure in indexed TeX." },
  hypothesis: { type: "string", minLength: 1, maxLength: 512, pattern: "\\S", description: "Statement mode only: lexical terms in the hypothesis." },
  conclusion: { type: "string", minLength: 1, maxLength: 512, pattern: "\\S", description: "Statement mode only: lexical terms in the conclusion." },
};
const statementKeys = Object.keys(STATEMENT_FIELDS);
const options = new Set(["mode", "report", "query", "family", "leanOnly", "limit", "section", "subexpression", ...statementKeys]);
const scope = {
  lexical: "Lexical ranking of indexed manuscript metadata.",
  related: "Lexical seeds and one-hop term overlap, not mathematical implications.",
  strategy: "Proof-method headings from lexically ranked manuscripts; applicability not assessed.",
  formula: "Bounded notation matching in indexed titles, abstracts and headings; not algebraic equivalence.",
  statement: "Lexical and structural hints from indexed TeX statements, not quotations or proofs. Missing or stale coverage cannot establish absence.",
  method: "Local guides and independent indexed strategy headings; applicability not assessed.",
  theorem: "Local theorem guides and independent indexed headings; hypotheses not checked against the query.",
  graph: "Indexed and suggested connections, not proof dependencies. Lean searches are suggestions only.",
  section: "Local TeX section references, not proof dependencies or a complete TeX analysis.",
};

// Match createSearch's filter intersection, without normalizing formulas or PDF paths.
function filters({ query, family, leanOnly = false, mode }) {
  if (family !== undefined && (typeof family !== "string" || !family.trim() || family.length > 512))
    throw new RangeError("Search family must be a non-empty string of at most 512 characters.");
  if (typeof leanOnly !== "boolean") throw new TypeError("Search leanOnly must be boolean.");
  const families = family ? [family] : [];
  const text = query.replace(/(?:^|\s)(family:([^\s]+)|lean:true|has:lean)(?=\s|$)/gi, (_, filter, value) => {
    if (value) families.push(value);
    else leanOnly = true;
    return " ";
  }).trim();
  const normalize = s => (s || "").normalize("NFC").toLowerCase();
  const tests = families.map(value => {
    if (/^\d+$/.test(value)) {
      const number = value.padStart(3, "0");
      return m => m.family === number;
    }
    const title = normalize(value);
    return m => normalize(m.familyTitle).includes(title);
  });
  // Topic ranking folds case. Do not conflate distinct indexed PDF paths.
  if ((mode === "theorem" || mode === "graph") && /\.pdf$/i.test(text)) {
    const path = normalize(text);
    tests.push(m => m.pdf === text || m.id === text || (normalize(m.pdf) !== path && normalize(m.id) !== path));
  }
  const accept = m => (!leanOnly || !!m.formalized) && tests.every(test => test(m));
  return { text, accept, filtered: leanOnly || families.length > 0, families, leanOnly };
}

function statements(graph, limit, compact) {
  if (graph.nodes.length > limit) {
    graph.truncated = true;
    graph.nodes = graph.nodes.slice(0, limit);
    const shown = new Set(graph.nodes.map(node => node.id));
    graph.edges = graph.edges.filter(edge => shown.has(edge.from) && shown.has(edge.to));
    graph.unresolved = graph.unresolved.filter(ref => shown.has(ref.from));
  }
  if (compact) graph.nodes = graph.nodes.map(({ excerpt, ...node }) => node);
  return graph;
}

function metadata({ id, title, pdf, family, familyTitle, formalized }) {
  return { id, title, pdf, family, familyTitle, formalized };
}

function ranked(rows, compact) {
  return rows.map(({ manuscript, score, leads, lexicalScore, seed, relatedTerms }) => {
    const hit = { ...metadata(manuscript), leads, seed, relatedTerms };
    if (!compact) {
      hit.score = score;
      hit.lexicalScore = lexicalScore;
      if (manuscript.abstract) {
        hit.abstract = manuscript.abstract.slice(0, 400);
        if (manuscript.abstract.length > 400) hit.abstractTruncated = true;
      }
    } else if (relatedTerms) {
      hit.lexicalMatch = lexicalScore > 0;
    }
    return hit;
  });
}

// Never cut a locator, a guide's conditions, a graph edge or the JSON itself.
function encode(response) {
  let json = JSON.stringify(response);
  while (json.length > 73000) {
    if (response.results?.length > 1) response.results.pop();
    else if (response.mode === "statement" && response.results?.length) {
      delete response.results;
      response.error = "Statement evidence exceeds 73000 characters. Request a compact report.";
    } else if (response.guides?.length > 1) response.guides.pop();
    else return JSON.stringify({ mode: response.mode, report: response.report, omitted: true,
      error: "Discovery evidence exceeds 73000 characters. Narrow the query or request a compact report." });
    response.omitted = true;
    if (response.mode === "statement") response.truncated = true;
    json = JSON.stringify(response);
  }
  return json;
}

export function createDiscovery(index, search) {
  let formulaSearch, statementSearch;
  return (args, roots) => {
    const { mode = "lexical", report = "evidence", section, limit = 8 } = args;
    if (!modes.includes(mode)) throw new RangeError(`Search mode must be one of: ${modes.join(", ")}.`);
    if (!["compact", "evidence"].includes(report)) throw new RangeError("Search report must be compact or evidence.");
    if (Object.keys(args).some(key => !options.has(key))) throw new TypeError("Unknown search option.");
    if (section !== undefined && mode !== "graph") throw new RangeError("Search section is only available in graph mode.");
    for (const key of statementKeys) {
      const value = args[key];
      if (value === undefined) continue;
      if (mode !== "statement") throw new RangeError(`Search ${key} is only available in statement mode.`);
      const { maxLength } = STATEMENT_FIELDS[key];
      if (typeof value !== "string" || value.length > maxLength || !value.trim())
        throw new RangeError(`Search ${key} must be a non-empty string of at most ${maxLength} characters.`);
    }
    if (args.subexpression !== undefined) {
      if (mode !== "formula" && !(mode === "statement" && args.formula !== undefined))
        throw new RangeError("Search subexpression requires formula mode or statement mode with a formula.");
      if (typeof args.subexpression !== "boolean") throw new TypeError("Search subexpression must be boolean.");
    }
    if (legacy.includes(mode) && args.report === undefined) return formatSearch(search(args));

    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new RangeError("Search limit must be an integer in 1..20.");
    const max = mode === "formula" ? 256 : 512;
    if (typeof args.query !== "string" || args.query.length > max)
      throw new RangeError(`Search query must be a string of at most ${max} characters.`);
    const { text: query, accept, filtered, families, leanOnly } = filters(args);
    if (!query || (mode !== "formula" && section === undefined && !tokenize(query).length))
      throw new RangeError("Provide a search query beyond family and Lean filters.");

    const compact = report === "compact";
    const response = {
      mode, report, query, filters: filtered || !compact ? { families, leanOnly } : undefined,
      evidence: {
        kind: "retrieval", scope: scope[section === undefined ? mode : "section"],
        limitations: "Leads only, not quotes or proofs. Formalized is index metadata, not verification.",
        indexGeneratedAt: index.generatedAt,
      },
    };
    if (section !== undefined) {
      const matches = index.manuscripts.filter(m => m.id === query || m.pdf === query);
      if (matches.length !== 1 || !accept(matches[0]))
        throw new RangeError("Section graph requires an exact unique indexed manuscript id or PDF path satisfying the filters.");
      response.limits = { statements: limit };
      response.manuscript = metadata(matches[0]);
      response.graph = statements(sectionGraph(roots, matches[0], section), limit, compact);
    } else if (mode === "graph") {
      response.limits = { headings: limit, manuscriptSeeds: limit, guideSeeds: filtered ? 0 : Math.min(limit, 5) };
      response.graph = theoremGraph(index, { query, limit, accept, filtered });
      if (compact) response.graph.nodes = response.graph.nodes.map(({ why, ...node }) => node);
    } else {
      response.limits = { results: limit };
      if (mode === "formula") {
        formulaSearch ??= createFormulaSearch(index);
        response.results = formulaSearch({ query, limit, accept, subexpression: args.subexpression });
        if (compact) response.results = response.results.map(({ title, ...hit }) => hit);
      } else if (mode === "statement") {
        statementSearch ??= createStatementSearch(index);
        const { formula, hypothesis, conclusion, subexpression } = args;
        Object.assign(response, statementSearch(roots, { query, limit, accept, compact, formula, hypothesis, conclusion, subexpression }));
        if (response.coverage.staleFiles)
          response.warning = "Stale or unavailable TeX sources were excluded. Check local sources and rebuild the statement index.";
      } else if (mode === "method" || mode === "theorem") {
        response.limits.guides = filtered ? 0 : limit;
        if (filtered) response.guidesExcluded = "Family and Lean filters apply only to manuscripts.";
        const guides = filtered ? [] : findGuides(query, 20)
          .filter(g => mode === "method" || g.kind === "theorem").slice(0, limit);
        response.guides = compact ? guides.map(({ links, ...guide }) => guide) : guides;
        response.results = mode === "method"
          ? ranked(search({ ...args, mode: "strategy" }), compact)
          : theoremLeads(index, { query, limit, accept });
      } else {
        response.results = ranked(search(args), compact);
      }
    }
    return encode(response);
  };
}
