import assert from "node:assert/strict";
import test from "node:test";
import { findGuides, guideById } from "../lib/theorem-facts.js";
import { theoremGraph } from "../lib/theorem-graph.js";

const original = [
  "am-gm", "cauchy-schwarz", "jensen", "triangle-inequality", "homogenization", "substitution",
  "induction", "pigeonhole", "contradiction", "monotonicity", "intermediate-value-theorem", "compactness",
];
const strategies = [
  ["division-algorithm", "quotient with a nonnegative remainder", /0 ≤ r < d/],
  ["modular-congruences", "test divisibility using residues", /coprime/],
  ["euclidean-algorithm", "successive remainders", /b = 0/],
  ["bezout-identity", "express gcd as a linear combination", /integer solutions exactly when/],
  ["rank-nullity", "matrix rank and kernel dimension", /finite-dimensional/],
  ["gaussian-elimination", "solve a linear system with pivot rows", /nonzero scalars/],
  ["pythagorean-theorem", "find the hypotenuse from the legs", /Euclidean right triangle/],
  ["law-of-cosines", "two sides and included angle", /90°/],
  ["bayes-theorem", "posterior from prior and likelihood", /P\(A\) > 0 and P\(B\) > 0/],
  ["linearity-of-expectation", "expected count using indicators", /integrable/],
  ["affine-recurrence", "first-order linear recurrence", /For a = 1/],
  ["telescoping-sums", "cancel consecutive differences in a sum", /boundary terms/],
  ["inclusion-exclusion", "cardinality of overlapping sets", /triple intersection/],
  ["double-counting", "count vertex incidences", /same multiplicities/],
  ["mean-value-theorem", "secant and tangent slopes", /continuous.*differentiable/],
  ["integration-by-parts", "simplify an integral using an antiderivative", /endpoint products/],
  ["bernoulli-inequality", "linear lower bound on a power", /x ≥ −1.*n ≥ 1/],
  ["substitution-at-zero", "functional equation with zero input", /full equation/],
  ["parity-decomposition", "parity in functional equations", /closed under/],
  ["closed-interval-optimization", "maximum at stationary points or endpoints", /does not exist/],
  ["completing-the-square", "minimum of a quadratic", /a ≠ 0/],
];
const ids = [...original, ...strategies.map(([id]) => id)];

test("guide IDs, titles and one-hop links resolve to public cards", () => {
  for (const id of ids) {
    const card = guideById(id);
    assert.equal(card.id, id);
    assert.equal(card.provenance, "local_guide");
    assert.ok(["theorem", "method"].includes(card.kind));
    for (const key of ["title", "hypotheses", "conclusion", "why", "caution", "leanQuery"]) {
      assert.match(card[key], /\S/);
    }
    assert.deepEqual(findGuides(card.title, 1), [card]);
    assert.deepEqual(findGuides(id, 1), [card]);
    assert.ok(card.links.length > 0);
    assert.equal(new Set(card.links.map(link => link.target)).size, card.links.length);
    assert.ok(!("aliases" in card || "cues" in card));
    for (const { relation, target } of card.links) {
      assert.notEqual(target, id);
      assert.ok(ids.includes(target));
      assert.equal(relation, `related_${guideById(target).kind}`);
    }
  }
  assert.equal(guideById("unknown"), undefined);
  assert.equal(guideById("__proto__"), undefined);
});

test("strategies rank domain cues and give local examples and applicable restrictions", () => {
  for (const [id, query, restriction] of strategies) {
    const card = guideById(id);
    assert.equal(findGuides(query)[0]?.id, id, query);
    assert.match(`${card.hypotheses} ${card.conclusion} ${card.caution}`, restriction, id);
    assert.match(card.example, /^Editorial example: .+[=≥≡→]/, id);
    assert.match(card.leanQuery, /^[A-Za-z][\w.]+$/, id);
    assert.ok(!("file" in card || "pdf" in card || "line" in card || "proof" in card));
  }
});

test("strategy graph stays bounded and separate from indexed leads", () => {
  const query = strategies.map(([id]) => id).join(" ");
  const graph = theoremGraph({ manuscripts: [] }, { query, limit: 100 });
  assert.equal(graph.truncated, true);
  assert.ok(JSON.stringify(graph).length <= 30000);
  const nodes = new Set(graph.nodes.map(node => node.id));
  assert.ok(graph.nodes.every(node => node.type === "guide" && node.provenance === "local_guide"));
  const seeds = findGuides(query).map(card => `guide:${card.id}`);
  assert.deepEqual(graph.formalization.searches.map(s => s.source), seeds);
  assert.deepEqual(graph.formalization.outlines, []);
  for (const edge of graph.edges) {
    assert.ok(seeds.includes(edge.from) && nodes.has(edge.from) && nodes.has(edge.to));
    assert.match(edge.type, /^related_(theorem|method)$/);
    assert.equal(edge.provenance, "local_guide");
  }
});

test("mathematical cues rank relevant guides without requiring their names", () => {
  for (const [query, id] of [
    ["prove an inequality involving symmetric positive variables", "am-gm"],
    ["weighted average convex", "jensen"],
    ["sum of squares products", "cauchy-schwarz"],
    ["bound the norm of a sum", "triangle-inequality"],
    ["normalize the sum to 1", "homogenization"],
    ["eliminate a variable", "substitution"],
    ["prove this recurrence", "induction"],
    ["more objects than boxes", "pigeonhole"],
    ["assume the contrary", "contradiction"],
    ["sign of the derivative", "monotonicity"],
    ["continuous function with a root", "intermediate-value-theorem"],
    ["attains a maximum on a closed bounded set", "compactness"],
  ]) {
    assert.equal(findGuides(query)[0]?.id, id, query);
  }
});

test("names work across punctuation, casing and alternate spellings", () => {
  for (const [query, id] of [
    ["AM−GM", "am-gm"], ["amgm", "am-gm"], ["arithmetic–geometric mean", "am-gm"],
    ["CAUCHY—SCHWARZ", "cauchy-schwarz"], ["Jensen's inequality", "jensen"],
    ["homogenisation", "homogenization"], ["pigeon-hole principle", "pigeonhole"],
    ["IVT", "intermediate-value-theorem"], ["induction for a weighted average of convex functions", "induction"],
    ["Euclid’s algorithm", "euclidean-algorithm"], ["G.C.D.", "euclidean-algorithm"],
    ["Be\u0301zout’s identity", "bezout-identity"], ["Bezout's lemma", "bezout-identity"],
    ["extended Euclidean algorithm", "bezout-identity"], ["modular—arithmetic", "modular-congruences"],
    ["RANK–NULLITY!", "rank-nullity"], ["Gauss–Jordan elimination", "gaussian-elimination"],
    ["Pythagoras’ theorem", "pythagorean-theorem"], ["cosine-rule", "law-of-cosines"],
    ["Bayes's rule", "bayes-theorem"], ["linearity-of-expectation", "linearity-of-expectation"],
    ["telescoping recurrence", "telescoping-sums"], ["first–order affine recurrence", "affine-recurrence"],
    ["inclusion/exclusion", "inclusion-exclusion"], ["handshaking lemma", "double-counting"],
    ["Rolle’s theorem", "mean-value-theorem"], ["integrate-by-parts", "integration-by-parts"],
    ["Bernoulli's inequality", "bernoulli-inequality"], ["substitution at zero", "substitution-at-zero"],
    ["even/odd decomposition", "parity-decomposition"], ["closed-interval optimisation", "closed-interval-optimization"],
    ["Complete—the—square", "completing-the-square"],
  ]) {
    assert.equal(findGuides(query)[0]?.id, id, query);
  }
});

test("cards state domain, sign and logic restrictions", () => {
  assert.match(guideById("am-gm").hypotheses, /nonnegative real/);
  assert.match(guideById("cauchy-schwarz").hypotheses, /same length/);
  assert.match(guideById("jensen").hypotheses, /convex.*interval.*nonnegative.*summing to 1/);
  assert.match(guideById("jensen").conclusion, /concave.*reverses/);
  assert.match(guideById("induction").hypotheses, /P\(n₀\).*P\(n\).*P\(n \+ 1\)/);
  assert.match(guideById("contradiction").conclusion, /classical.*decidability/);
  assert.match(guideById("monotonicity").hypotheses, /continuous.*differentiable.*≥ 0/);
  assert.match(guideById("intermediate-value-theorem").hypotheses, /continuous.*between/);
  assert.match(guideById("compactness").hypotheses, /nonempty compact.*continuous/);
});

test("no generic, substring, repeated weak cue or out-of-budget matches", () => {
  for (const query of [
    "", null, undefined, "?!", "the and or of", "how to prove this theorem", "proof strategy",
    "an inequality", "positive positive positive", "inductionless", "precompactness", "Jensenian",
    "xAM-GM", "induction\u0301", "x".repeat(4096) + " induction",
    "division", "algorithm", "integer", "remainder", "mod", "kernel image", "rank", "matrix", "row",
    "graph", "triangle", "angle", "prior", "expected number of arguments", "expectation", "fixed initial state",
    "sequence", "sum", "count", "union", "intersection", "mean", "slope", "parts", "power", "Bernoulli trials",
    "functional programming", "zero", "parity bit", "odd", "maximum", "optimization", "square",
    "preBayes theorem", "rank nullitycheck", "kernel kernel kernel", "Pythagoreanism",
  ]) {
    assert.deepEqual(findGuides(query), []);
  }
});

test("results have a deterministic order and respect limits", () => {
  const query = ids.join(" ");
  const all = findGuides(query, 1000);
  assert.equal(all.length, ids.length);
  assert.deepEqual(findGuides(query), all.slice(0, 5));
  assert.deepEqual(findGuides(query, 2), all.slice(0, 2));
  for (const limit of [0, -1, NaN, Infinity]) assert.deepEqual(findGuides(query, limit), []);
});

test("lookups and searches do not share mutable cards or links", () => {
  for (const id of ids) {
    const expected = structuredClone(guideById(id));
    for (const copy of [guideById(id), findGuides(id)[0]]) {
      copy.title = "changed";
      copy.example = "changed";
      copy.links[0].target = "missing";
      copy.links.pop();
    }
    assert.deepEqual(guideById(id), expected);
    assert.deepEqual(findGuides(id)[0], expected);
  }
  assert.deepEqual(findGuides("jensen"), [guideById("jensen")]);
});
