import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createSearch, tokenize } from "../lib/search.js";

function testSearch() {
  const common = {
    title: "Alpha β", family: "003", familyTitle: "Number Theory",
    abstract: "Prime numbers", sections: [{ title: "Proof" }], formalized: true,
  };
  const index = { manuscripts: [
    { ...common, id: "b" },
    { ...common, id: "a", formalized: false },
    { ...common, id: "c", family: "015", familyTitle: "Geometry" },
  ] };
  const search = createSearch(index);
  const requests = [
    { query: "alpha" },
    { query: "alpha", limit: 1 },
    { query: "alpha", family: "3" },
    { query: "alpha", family: "GEOM" },
    { query: "alpha", leanOnly: true },
    { query: "alpha family:3 has:lean", family: "theory" },
    { query: "FAMILY:003 LEAN:true" },
    { query: "family:15", family: "003" },
    { query: "Alpha Β" },
    { query: "proof proof prime" },
    { query: "notfound" },
  ];
  const expected = requests.map(request => createSearch(index)(request));
  const ids = rows => rows.map(row => row.manuscript.id).join("");
  assert.deepEqual(expected.map(ids), ["abc", "a", "ab", "c", "bc", "b", "b", "", "abc", "abc", ""]);
  for (let pass = 0; pass < 2; pass++) {
    requests.forEach((request, i) => {
      const rows = search(request);
      assert.deepEqual(rows, expected[i]);
      if (rows.length) {
        rows[0].score = -1;
        rows[0].manuscript.sections[0].title = "changed";
        rows.pop();
      }
    });
  }
  assert.equal(common.sections[0].title, "Proof");
  assert.deepEqual(search(requests[0]), expected[0]);

  // A filtered-out manuscript is inspected only when scoring, not when cloning hits.
  let reads = 0;
  const observed = { manuscripts: [
    { ...common, id: "skip", get formalized() { reads++; return false; } },
    { ...common, id: "hit" },
  ] };
  const cached = createSearch(observed);
  const request = { query: "alpha", leanOnly: true };
  assert.equal(ids(cached(request)), "hit");
  const afterMiss = reads;
  assert(afterMiss > 0);
  assert.equal(ids(cached(request)), "hit");
  assert.equal(reads, afterMiss);
  for (let i = 0; i < 32; i++) cached({ query: `other${i}` });
  cached(request);
  assert(reads > afterMiss, "old entries should be evicted");
  observed.manuscripts[1].title = "Replacement";
  assert.deepEqual(createSearch(observed)(request), [], "a rebuilt search must not reuse stale results");
  console.log("PASS: search parity, ties, filters, mutation isolation, cache hits, eviction and rebuild.");
  testCanonicalSearch();
}

function testCanonicalSearch() {
  const nfc = "Poincaré";
  const nfd = nfc.normalize("NFD");
  for (const [title, query] of [[nfc, nfd], [nfd, nfc]]) {
    const manuscript = { id: "p", title, sections: [] };
    const lexical = createSearch({ manuscripts: [manuscript] });
    const hits = lexical({ query });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].manuscript.title, title);
    assert.deepEqual(hits, lexical({ query: title }), "same phrase boost across canonical forms");
    assert.deepEqual(lexical({ query: "Poincare" }), []);
    assert.deepEqual(tokenize(query), ["poincaré"]);

    const heading = { title: `Proof of ${title}`, file: "proof.tex", line: 8 };
    const search = createSearch({ manuscripts: [{
      ...manuscript, familyTitle: title, abstract: title,
      sections: [{ title: "Proof overview", file: "proof.tex", line: 1 }, heading],
    }] });
    const related = search({ query, family: query, mode: "related" });
    assert.equal(related[0]?.seed, true);
    assert.equal(related[0].manuscript.familyTitle, title);
    assert.equal(related[0].manuscript.abstract, title);
    assert.deepEqual(related, search({ query: title, mode: "related" }));
    const strategy = search({ query: `${query} family:${query}`, mode: "strategy" });
    assert.deepEqual(strategy[0]?.leads[0], heading);
  }
  assert.deepEqual(tokenize("ﬁ"), ["ﬁ"], "compatibility forms remain distinct");
  console.log("PASS: canonical search equivalence and original source spellings.");
}

// Run with --bench in a fresh process. Exclude JSON I/O, parsing and result hashing from timings.
function benchmark() {
  const raw = readFileSync(new URL("../data/math-index.json", import.meta.url));
  const index = JSON.parse(raw);
  const start = performance.now();
  const search = createSearch(index);
  const coldMs = performance.now() - start;
  const queries = [...new Set(index.manuscripts.map(m => tokenize(m.title).slice(0, 3).join(" ")))].filter(Boolean);
  const repeated = { query: "Riemann hypothesis" };
  for (const query of queries.slice(-60)) search({ query });
  search(repeated);
  const hash = createHash("sha256");
  function measure(requests) {
    const times = requests.map(request => {
      const start = performance.now();
      const results = search(request);
      const ms = performance.now() - start;
      hash.update(JSON.stringify(results.map(r => [r.manuscript.id, r.score])));
      return ms;
    }).sort((a, b) => a - b);
    return { n: times.length, p50: times[Math.ceil(times.length * 0.5) - 1], p95: times[Math.ceil(times.length * 0.95) - 1] };
  }
  const repeatMs = measure(Array(400).fill(repeated));
  const variedMs = measure(queries.slice(0, 400).map(query => ({ query })));
  console.log(JSON.stringify({
    node: process.version, count: index.manuscripts.length, data: createHash("sha256").update(raw).digest("hex"),
    coldMs, repeatMs, variedMs, results: hash.digest("hex"),
  }));
}

if (process.argv.includes("--bench")) benchmark();
else testSearch();
