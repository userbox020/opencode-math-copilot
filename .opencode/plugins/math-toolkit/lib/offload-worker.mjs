import { readFileSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { compute } from "./compute.js";
import { grepCorpus } from "./corpus.js";
import { doctor } from "./doctor.js";
import { clip } from "./format.js";
import { searchLean } from "./lean-search.js";
import { comparator, leanBuild, leanCheck } from "./lean.js";
import { REBUILD } from "./paths.js";
import { leanVerify } from "./verify.js";

let metadata;
function getIndex() {
  try {
    if (!metadata) {
      const { counts, lean, generatedAt, manuscripts } = JSON.parse(readFileSync(new URL("../data/math-index.json", import.meta.url), "utf8"));
      // Doctor needs path coverage and the build timestamp, not section trees or abstracts.
      metadata = { counts, generatedAt, lean: lean && { libraries: lean.libraries },
        manuscripts: manuscripts?.map(row => ({ pdf: row?.pdf })) };
    }
    return { index: metadata };
  } catch (error) {
    return { error: `Math index unavailable: ${error.message}\n\n${REBUILD}` };
  }
}

function execute(name, roots, args) {
  switch (name) {
    case "math_grep": return grepCorpus(roots, args);
    case "math_lean_search": return searchLean(roots, args);
    case "math_compute": return compute(roots, args);
    case "math_lean_check": return leanCheck(roots, args);
    case "math_lean_verify": return leanVerify(roots, args);
    case "math_lean_build": {
      const { index, error } = getIndex();
      return error ?? leanBuild(index, roots, args);
    }
    case "math_comparator": return comparator(roots, args);
    case "math_doctor": return doctor(roots, getIndex);
    default: throw new Error("Unsupported math worker tool.");
  }
}

parentPort.on("messageerror", () => { throw new Error("Could not decode math worker request."); });
parentPort.on("message", ({ name, roots, args }) => {
  try {
    const result = execute(name, roots, args);
    parentPort.postMessage({ result: name === "math_lean_verify" ? result : clip(result, 75000) });
  } catch (error) {
    if (name === "math_lean_verify") parentPort.postMessage({ error: "verifier did not return a receipt" });
    else parentPort.postMessage({ result: clip(`Error: ${error.message}`, 4000) });
  }
});
