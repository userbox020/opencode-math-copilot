import assert from "node:assert/strict";
import { theoremGraph, theoremLeads } from "../lib/theorem-graph.js";

const section = (title, line, file = "source/main.tex") => ({ title, file, line });
const paper = (id, title, sections = [], overrides = {}) => ({
  id, title, pdf: `preprints/${id}/article.pdf`, family: "042", familyTitle: "Analysis",
  formalized: false, sections, ...overrides,
});
const named = paper("z", "Variations", [
  section("Introduction to Café", 1), section("Café theorem", 3), section("Other lemma", 4),
  section("Proof of the Café corollary", 8), section("Café proposition", 9),
  section("Café lemma", 12), section("Main results", 15),
  ...[0, -2, 2.5, "2", null, Number.MAX_SAFE_INTEGER + 1].map(line => section("Café theorem", line)),
  ...["", " ", "../outside.tex", "x\nfile.tex", "C:\\outside.tex", null].map(file => section("Café theorem", 10, file)),
], { leanDocs: ["lean/docs/042.md"] });
const sibling = paper("s", "Other results", [section("Distant lemma", 5)], {
  formalized: true, leanTitle: "Other catalogue title", leanDocs: ["lean/docs/s.md"],
});
const context = paper("a", "Notes", [section("Theorem 1", 1)], { family: "010", abstract: "The Café problem." });
const title = paper("b", "Café estimates", [section("Main theorem", 4)], { family: "011" });
const catalogue = paper("c", "Notes II", [section("Main result", 5)], {
  family: "012", formalized: true, leanTitle: "Café regularity",
});
const index = {
  manuscripts: [context, named, sibling, title, catalogue],
  families: [{ number: "042", leanDocs: ["lean/docs/042.md", "lean/docs/overview.md"] }],
  lean: { docs: [{ family: "042", path: "lean/docs/extra.md" }, { family: "090", path: "lean/docs/090.md" }] },
};
const original = structuredClone(index);
const leads = (query, options) => theoremLeads(index, { query, ...options });
const graph = (query, options) => theoremGraph(index, { query, ...options });
const query = "Cafe\u0301 theorem";
const ranked = leads(query);
assert.deepEqual(ranked[0], {
  id: "z", title: named.title, pdf: named.pdf, family: "042", formalized: false,
  heading: "Café theorem", file: "source/main.tex", line: 3, kind: "theorem",
});
assert.deepEqual(ranked.map(h => h.id), ["z", "z", "z", "z", "b", "c", "a"]);
assert.deepEqual(ranked.slice(0, 4).map(h => h.kind), ["theorem", "corollary", "proposition", "lemma"]);
assert.deepEqual(leads(query, { limit: 2 }), ranked.slice(0, 2));
assert.deepEqual(leads(query, { accept: m => m.formalized }), [ranked[5]]);
assert.deepEqual(theoremLeads({ manuscripts: [...index.manuscripts].reverse() }, { query }), ranked);
for (const q of ["", "the proof of a theorem", "find the main results", "lemma 1", "mystery proposition", "Caf"]) {
  assert.deepEqual(leads(q), []);
}
for (const q of [named.id, named.pdf, named.title]) {
  assert.deepEqual(leads(q).map(h => h.line), [15, 3, 4, 8, 9, 12]);
  assert.equal(leads(q)[0].kind, "main_result");
  assert.deepEqual(leads(q, { accept: m => m !== named }), []);
}
assert.deepEqual(leads("Cafe\u0301 estimates").map(h => h.id), ["b"]);
ranked[0].heading = "changed";
assert.equal(leads(query)[0].heading, "Café theorem");

function integrity(g) {
  assert.ok(JSON.stringify(g).length <= 30000);
  const nodes = new Set(g.nodes.map(n => n.id));
  assert.equal(nodes.size, g.nodes.length);
  assert.equal(new Set(g.edges.map(e => JSON.stringify(e))).size, g.edges.length);
  for (const edge of g.edges) {
    assert.ok(nodes.has(edge.from) && nodes.has(edge.to));
    assert.ok(edge.type && edge.provenance);
  }
  for (const s of g.formalization.searches) {
    assert.ok(nodes.has(s.source) && s.query && s.literal && s.tool === "math_lean_search");
  }
}
const g = graph(named.pdf);
integrity(g);
assert.deepEqual(graph(named.id), g);
assert.ok(g.edges.some(e => e.from === "paper:z" && e.type === "member_of" && e.to === "family:042"));
assert.ok(g.edges.some(e => e.from === "paper:z" && e.type === "same_family" && e.to === "paper:s"));
assert.ok(g.nodes.some(n => n.type === "heading" && n.file === "source/main.tex" && n.line === 3));
assert.equal(g.edges.filter(e => e.type === "family_doc" && e.from === "family:042").length, 3);
assert.ok(!g.edges.some(e => e.from === "paper:z" && e.type === "catalogued_as"));
assert.doesNotMatch(JSON.stringify(g), /Distant lemma|090\.md|docs\/s\.md/);
assert.equal(g.nodes.find(n => n.id === "paper:z").formalized, false);
assert.deepEqual(g.formalization.outlines, [{ tool: "math_manuscript", path: named.pdf }]);
assert.match(g.formalization.reminders.join(" "), /hypotheses.*expectedType.*math-lean-verify\/v1.*proof.status: verified/);
const filtered = graph(sibling.pdf, { filtered: true, accept: m => m.formalized });
assert.ok(filtered.nodes.some(n => n.type === "catalogue_title" && n.title === sibling.leanTitle));
assert.ok(filtered.edges.some(e => e.type === "catalogued_as" && e.provenance === "lean/formalization.yaml"));
assert.ok(!filtered.nodes.some(n => n.id === "paper:z"));
assert.deepEqual(graph(named.pdf, { filtered: true, accept: m => m.formalized }).nodes, []);
const relatives = { manuscripts: [named, sibling, paper("aa", "Notes"), paper("zz", "Variations revisited")] };
const nearby = theoremGraph(relatives, { query: named.id });
assert.ok(nearby.truncated);
assert.deepEqual(nearby.edges.filter(e => e.type === "same_family").map(e => e.to), ["paper:zz", "paper:aa"]);
assert.deepEqual(theoremGraph(relatives, { query: named.id, filtered: true, accept: m => m !== sibling })
  .nodes.filter(n => n.type === "paper").map(n => n.id), ["paper:z", "paper:zz", "paper:aa"]);
const noHeadings = paper("blank", "An outline", [], { leanTitle: "Not catalogued", leanDocs: ["lean/docs/test.md"] });
const blank = theoremGraph({ manuscripts: [noHeadings] }, { query: noHeadings.pdf });
assert.ok(blank.nodes.some(n => n.type === "paper"));
assert.ok(blank.nodes.some(n => n.type === "lean_doc"));
assert.ok(!blank.nodes.some(n => ["catalogue_title", "heading"].includes(n.type)));

const guide = graph("Jensen's inequality");
integrity(guide);
assert.ok(guide.nodes.every(n => n.type === "guide" && n.provenance === "local_guide"));
assert.ok(guide.edges.some(e => e.type === "related_method"));
assert.ok(guide.edges.some(e => e.type === "related_theorem"));
assert.ok(guide.edges.every(e => e.from === "guide:jensen" && e.provenance === "local_guide"));
assert.ok(guide.formalization.searches.some(s => s.query === "ConvexOn.map_sum_le"));
assert.deepEqual(graph("Jensen", { filtered: true }).nodes, []);
assert.ok(graph("induction").edges.some(e => e.from === "guide:induction"));
guide.nodes[0].title = "changed";
g.formalization.familyDocs[0].path = "changed";
g.nodes[0].title = "changed";
assert.notEqual(graph("Jensen").nodes[0].title, "changed");
assert.notEqual(graph(named.pdf).formalization.familyDocs[0].path, "changed");
assert.deepEqual(index, original);

const hostile = paper("__proto__", "```</script>\"\\", [
  section("Theorem `x` ${notCode}", 8, "source/quoted\"name.tex"),
  section("Theorem `x` ${notCode}", 8, "source/quoted\"name.tex"),
], { family: "constructor", leanDocs: ["javascript:bad()", "/invalid", "lean/docs/local.md"] });
const unusual = theoremGraph({ manuscripts: [hostile] }, { query: hostile.id });
integrity(unusual);
assert.equal(theoremLeads({ manuscripts: [hostile] }, { query: hostile.id }).length, 1);
assert.equal(unusual.nodes.filter(n => n.type === "heading").length, 1);
assert.deepEqual(unusual.formalization.familyDocs, [{ family: "constructor", path: "lean/docs/local.md" }]);
assert.equal(unusual.nodes.find(n => n.type === "paper").title, hostile.title);
const many = { manuscripts: Array.from({ length: 100 }, (_, i) => paper(`row${i}`, '"\\'.repeat(600),
  [section(`Long theorem ${"\u0001".repeat(1900)}`, i + 1)], { family: `group${i}` })) };
const request = { query: "Long theorem", limit: 10000 };
assert.equal(theoremLeads(many, request).length, 20);
const capped = theoremGraph(many, request);
integrity(capped);
assert.ok(capped.truncated && capped.nodes.some(n => n.type === "heading"));
assert.deepEqual(theoremGraph(many, request), capped);
assert.ok(graph(query, { limit: 1 }).truncated);
console.log("PASS: located theorem leads, one-hop provenance, catalogue scope, filters, graph bounds and isolation.");
