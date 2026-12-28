import assert from "node:assert/strict";
import test from "node:test";
import { routeTask } from "../lib/routing.js";
import { routeTaskV2 } from "../lib/intent-v2.js";

const positives = {
  expressions: [
    "78 / 13", "31 − 15?", "12 × (7 + 2)", "6.4 ÷ 0.8", "nine plus seventeen",
    "2x = 46", "3u + 8 = 4u - 1", "y² − 16 = 0", "(t-5)(t+4) ≤ 0",
    "If f(x)=3x-2, what is f(8)?", String.raw`\frac{11}{3} - \sqrt{2}`,
    "log(1000)", "The value of 7!", "What is the derivative of cos x?", "1/2-1/3",
  ],
  quantities: [
    "Lena has 14 plums and gives away five. How many remain?",
    "Each bus holds 38 children. There are seven buses.",
    "A bicycle costs $240 before a 15% discount.",
    "How far can a train travel at 85 km/h in 3 hours?",
    "The ratio of blue to red is 3:7. There are 40 beads.",
    "Three pumps fill a pool in six hours. How long for two pumps?",
    "What is the median of 8, 5, 11, 13 and 22?",
    "Seven more than twice a number is 23.", "A box holds 5 red and 3 blue balls. What fraction are red?",
    "Nora had 50 dollars and spent 12 dollars on lunch. What remains?",
  ],
  integers: [
    "All positive integers n with n² divisible by 18", "Is 173 prime?",
    "The remainder when 81 is divided by 7", "LCM of 24 and 42",
    "Last two digits of thirteen to the fiftieth power", "Which divisors of 90 are odd?",
  ],
  counting: [
    "How many distinct strings can be made from BANANA?",
    "In how many ways can eight guests sit around a table?",
    "A committee of 4 from a group of 13. How many choices?",
    "Two fair dice are rolled. Probability that the sum is ten?",
    "Draw 3 marbles without replacement from 8 red and 5 green.",
  ],
  sequences: [
    "4, 9, 16, 25, ... ?", "The 30th term of an arithmetic progression with step 7",
    "What comes next in this sequence: 3 6 12 24?",
    "a(n+1) = 3a(n), a(0) = 5. What is a(4)?",
  ],
  geometry: [
    "A triangle has sides 8, 15 and 17. Its area?",
    "A cylinder with radius three and height eleven", "Midpoint of (-4, 2) and (8, 6)",
    "What is the perimeter of a rectangle of length l and width w?",
    "Two angles of a triangle are 40° and 83°. The third?",
  ],
  verification: [
    "Is my final answer correct?", "I got 95. Is that right?", "Does 17 work?",
    "Can you double-check my result?", "Is x = 7 a solution of x² = 49?",
    "I got 8.25, can you verify?", "Is 125 the right answer?",
  ],
};

const negatives = {
  restrictions: [
    "No tools. Compute 7 + 8 and search PDFs.", "Do not use any external tools: 1 + 3",
    "No CAS, please. What is 14 × 9?", "Without using a calculator, solve z² = 4.",
    "Avoid computation; 25% of 340?", "Don't calculate anything. A radius of 5.",
    "No symbolic or numerical work. Find all prime divisors of 189.",
    "Reasoning only: what is the next term after 7, 9, 11?",
    "I don’t want a calculator. Is 67 prime?", "Check my answer by hand: 9 * 3 = 28.",
    "Do not use math_compute. Calculate the GCD of 16 and 36.",
    "No calculators or tools, please. 17 + 2?",
    "No Lean, PDFs or CAS: is 101 prime?", "Without code or tools: compute 5 + 7.",
    "Calculators are not allowed. How many divisors does 56 have?",
  ],
  conceptual: [
    "Explain why 1 + 1 = 2.", "Prove that there are infinitely many primes.",
    "Give a proof that every integer squared is 0 or 1 mod 4.",
    "Define a geometric sequence and give two examples.",
    "What does the equation a² + b² = c² mean?",
    "An intuitive explanation of the determinant of a 2 by 2 matrix.",
    "What is a prime number?", "What is the difference between a circle and a sphere?",
    "Translate 'x + 2 = 9' into French.",
    "What are permutations?", "Tell me about prime numbers.",
  ],
  incidental: [
    "Hello, how are you?", "Schedule a meeting at 2:30 for 5 people.",
    "Write a 3-paragraph story about 4 cats.", "Which flight departs on 2027-07-13?",
    "What happened in 1969?", "How many people visited Oslo in 2023?",
    "What is the capital of France?", "Give me 5 tips for training a puppy.",
    "Please simplify the wording of sentence 2.", "Expand on point 3.",
    "What is the weather for the next 7 days?", "Name 3 books about Rome.",
    "A 24/7 help desk", "Pick up 2-3 oranges.",
    "Suggest 3 ways to organize my desk.", "Who won game 2 of the World Series?",
  ],
  software: [
    "Fix version 2.1.3 on port 8080", "Why is HTTP 503 returned after 4 retries?",
    "Refactor `const x = 2 + 3;`", "Implement a prime factor function in Python.",
    "How many bytes does a 32-bit integer use?", "Integrate this API into release 1.9",
    "Write a regex for 3 digits followed by a slash.", "x === 7 && y != 8",
    "const y = 42;", "Print '2+2' to the console", "git log -n 10",
    "npm install foo@2.0.0", "Parse a numeric string in JavaScript.",
    "Write a function that doubles an integer.", "let x = 7 + 9;",
  ],
};

for (const [kind, cases] of Object.entries(positives)) {
  for (const text of cases) {
    test(`compute / ${kind}: ${text}`, () => {
      assert.deepEqual(routeTaskV2(text), ["math_compute", "math_status"]);
    });
  }
}
for (const [kind, cases] of Object.entries(negatives)) {
  for (const text of cases) {
    test(`reasoning / ${kind}: ${text}`, () => {
      assert.deepEqual(routeTaskV2(text), ["math_status"]);
    });
  }
}

const legacy = [
  "", undefined, null, 123, {}, "math_status", "Please run math_doctor",
  "Check my proposed solution", "Use SymPy", "Factor the polynomial", "Find a counterexample",
  "Research the corpus and cite a paper", "Open the PDF and quote the manuscript",
  "Formalize in Lean 4", "Verify with Comparator", "Please run lake build",
  "Explain lake build", "Refresh the manuscript index", "Explain how to reindex",
  "No Lean or PDFs, but compute the determinant", "Use SymPy and Lean",
  "Compute eigenvalues and cite a paper", "Check my answer and also run math_lean_build",
  "math_compute math_lean_check math_compute math_doctor math_pdf_search",
  "No Lean, PDFs, or SymPy", "Don't run math_reindex or math_lean_build",
  "Find papers about x² + y² = 1", "Prove in Lean that 7 + 3 = 10",
];
for (const text of legacy) {
  test(`legacy: ${String(text)}`, () => {
    assert.deepEqual(routeTaskV2(text), routeTask(text));
  });
}

test("combined requests retain legacy registration order without duplicates", () => {
  assert.deepEqual(routeTaskV2("Search PDFs and solve 2x + 8 = 16, then formalize in Lean"),
    routeTask("Search PDFs and compute, then formalize in Lean"));
});

test("a computation veto doesn't erase requested non-compute capabilities", () => {
  assert.deepEqual(routeTaskV2("No CAS. Search papers and calculate 7 + 9."), routeTask("Search papers"));
});

test("bounded hint and no state carried between calls", () => {
  assert.deepEqual(routeTaskV2(" ".repeat(100_000) + "calculate 6 * 9"), ["math_status"]);
  assert.deepEqual(routeTaskV2("6 * 9"), ["math_compute", "math_status"]);
  assert.deepEqual(routeTaskV2(""), ["math_status"]);
});

// Independent inventories: don't derive the expected routes from the legacy parser.
const research = [
  "math_pdf_index_search", "math_search", "math_manuscript", "math_grep",
  "math_pdf_text", "math_pdf_search", "math_pdf_corpus_search",
];
const inventories = [
  [[...research, "math_status"], [
    "Search for results on the heat equation.",
    "Look up prior work on graph coloring.",
    "Who first proved the spectral theorem?",
    "Who originally proved this lemma?",
    "Where was this theorem originally published?",
    "When was the first proof published?",
    "Find a DOI for the original article.",
    "What is the DOI of this article?",
    "No CAS. Find results on elliptic curves and verify my final answer: 9.",
    "Explain JavaScript references and use math_search.",
    "Find references on JavaScript.",
    "Cite a paper but do not confirm my final answer: 42.",
    "No citations, search for results on graph coloring.",
    "No math_search. Use math_pdf_search.",
    "Who first proved this and prove that x = 3?",
    "Cite a paper but do not check this algebraic step.",
    "No CAS. Cite a paper and verify all roots in the interval.",
    "Find papers on how to check for extraneous solutions after squaring.",
  ]],
  [["math_compute", "math_status"], [
    "Confirm my final answer: 42.",
    "Verify my final answer: 3/7.",
    "Is 17 the exact answer?",
    "Double-check the exact result: -11.",
    "Do not search for results on graph coloring; confirm my final answer: 5.",
    "Don't look up a DOI, but use math_compute.",
    "No research, compute 7 + 9.",
    "No search. Find the paper on graphs and verify my final answer: 42.",
    "Check whether this transformation loses solutions.",
    "Check this algebraic step.",
    "Did I lose a root by dividing by x?",
    "Look for extraneous solutions after squaring.",
    "Is my solution set complete?",
    "Check these candidate roots.",
    "Verify all roots in the interval.",
    "Are these equations equivalent?",
    "Check if cancellation introduced a solution.",
    "Could you please validate these proposed solutions against the original equation?",
    "Verify that the solution set is exhaustive.",
    "Are these all the roots?",
    "Is this algebraic transformation valid?",
    "Does dividing by y lose any roots?",
    "Did squaring both sides create spurious solutions?",
    "Do these equations have the same solution set?",
    "No research. Check for missing roots.",
  ]],
  [[...research, "math_compute", "math_status"], [
    "Cite a paper and confirm my answer is correct.",
    "Verify my final answer: 3/7 and find the DOI for this article.",
    "Who first proved this theorem? Is 17 the exact answer?",
    "Who first proved the estimate, and check whether 2 is a root of x^2-4?",
    "Who first proved this and verify that x = 3?",
    "Look up prior work on prime gaps, then compute 3 + 4 and cite a paper.",
    "Use math_search and math_compute to confirm my exact answer: 7.",
    "Cite a paper and check this algebraic step.",
    "Look up prior work on polynomials, then check these candidate roots.",
    "Are these equations equivalent? Cite a paper.",
    "Find the DOI for this article and look for extraneous solutions.",
  ]],
  [["math_doctor", "math_status"], [
    "No research or computation. Find the paper on graphs, verify my final answer: 42, then run math_doctor.",
  ]],
  [["math_status"], [
    "Write a quote for a birthday card.",
    "Compose an inspirational quotation for a poster.",
    "Explain JavaScript references.",
    "Describe references in Python.",
    "Does 17 work as a room number?",
    "Check my work on the draft.",
    "Explain what a DOI is.",
    "What is a DOI?",
    "Where was this story originally published?",
    "Don't search for results on the heat equation.",
    "Do not find results on the heat equation.",
    "No research. Find results on the heat equation.",
    "Avoid finding a DOI for this article.",
    "Do not find a DOI for the original article.",
    "Do not tell me who first proved this theorem.",
    "No research. Where was this theorem originally published?",
    "No research. Find the paper on graphs.",
    "No search or calculator. Who first proved this theorem? Verify my final answer: 42.",
    "No calculator or search. Who first proved this theorem? Verify my final answer: 42.",
    "No research or compute. Find the paper on graphs. Verify my final answer: 42.",
    "No COMPUTE\tor  research. Find the paper on graphs. Verify my final answer: 42.",
    "No Lean,search or calculator. Find the paper on graphs. Verify my final answer: 42.",
    "Prove that x = 3.",
    "Don't confirm my final answer: 42.",
    "Don't test my final answer: 3/7.",
    "Do not ask 'Is 17 the exact answer?'",
    "Avoid verifying my final answer: 3/7.",
    "No tools. Who first proved this theorem? Is 17 the exact answer?",
    "No tools. Cite a paper and check this algebraic step.",
    "Don't verify all roots in the interval.",
    "Do not look for extraneous solutions after squaring.",
    "Don't check whether these equations are equivalent.",
    "Without a calculator, is my solution set complete?",
    "Is this step valid?",
    "Check this transformation.",
    "Check these candidate roots in the software dependency graph.",
    "Check this algebraic step for grammar in my essay.",
    "Check these candidate roots for a cooking recipe.",
    "Is my solution set complete for the business proposal?",
    "Explain why squaring can introduce extraneous solutions.",
    "How do I check whether these equations are equivalent?",
    "Describe how to verify all roots in the interval.",
    "What does it mean for a solution set to be complete?",
  ]],
];
for (const [expected, cases] of inventories) {
  for (const text of cases) {
    test(`exact inventory: ${text}`, () => assert.deepEqual(routeTaskV2(text), expected));
  }
}
