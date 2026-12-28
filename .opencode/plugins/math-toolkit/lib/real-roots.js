// Dense coefficients in ascending order internally; [] is zero.
const abs = n => n < 0n ? -n : n;
const lead = p => p[p.length - 1];
const negate = p => p.map(n => -n);
const positive = p => lead(p) < 0n ? negate(p) : p;
const maxCoefficient = (1n << 256n) - 1n;
const maxIntermediate = (1n << 32768n) - 1n;
const minIntermediate = -maxIntermediate;
const fastLimit = 1n << 8000n;
const fastMin = -fastLimit;
const batchFloor = 1n << 64n;
const batchCeiling = 1n << 32744n;
const doubleCeiling = 1n << 1023n;
const safeInteger = (1n << 53n) - 1n;

function trim(p) {
  while (p.length && lead(p) === 0n) p.pop();
  return p;
}

function denseInputs(polys) {
  if (!Array.isArray(polys) || polys.length > 64) throw new Error("Expected an array of at most 64 polynomials.");
  let variable;
  const result = [];
  for (const terms of polys) {
    if (!(terms instanceof Map) || terms.size > 33) throw new Error("Expected a sparse polynomial Map with at most 33 terms.");
    const p = [];
    for (const [key, n] of terms) {
      if (typeof key !== "string" || typeof n !== "bigint") throw new Error("Expected string monomials and bigint coefficients.");
      if (key.length > 32) throw new Error("Input polynomial degree exceeds 32.");
      if (abs(n) > maxCoefficient) throw new Error("Input polynomial coefficient exceeds 256 bits.");
      if (key) {
        variable ??= key[0];
        if (!/^[A-Za-z]$/.test(variable) || key !== variable.repeat(key.length)) {
          throw new Error("Real sign charts require one common single-letter variable.");
        }
      }
      while (p.length < key.length) p.push(0n);
      p[key.length] = n;
    }
    result.push(trim(p));
  }
  return result;
}

// The token belongs to one request. Only this module can inspect its data;
// neither user properties nor accidental Array.map arguments are consulted.
let memoData;
class ChartMemo {
  #data = { space: 2048, primary: [], auxiliary: [], gcds: [] };
  static {
    memoData = token => token !== null && typeof token === "object" && #data in token
      ? token.#data : undefined;
  }
}

export function createChartMemo() {
  return Object.freeze(new ChartMemo());
}

function sameCoefficients(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Private copies contain only bigints. Readers never mutate a stored row;
// gcd results are rebound to current operands or copied out on a hit.
const snapshot = p => p.slice();
// Tiny reductions cost less to repeat than to snapshot and compare.
const minMemoWork = 64;

function arithmetic(memo) {
  let remaining = 1000000;
  let bounded = true;
  function checked(n) {
    if (n < fastMin || n > fastLimit) {
      bounded = false;
      if (n < minIntermediate || n > maxIntermediate) throw new Error("Real sign chart intermediate exceeds 32768 bits.");
    }
    return n;
  }
  function spend(count) {
    remaining -= count;
    if (remaining < 0) throw new Error("Real sign chart arithmetic and evaluation operation limit exceeded.");
  }

  function largeGcd(a, b) {
    // Use a common window for many batches. Exact leading bits aren't
    // required: only the final integer certificate accepts a proposal.
    // Reopening 896 bits below 2^64 keeps the window below 2^960.
    let shift = a < doubleCeiling ? 0n : BigInt(a.toString(16).length * 4 - 1000);
    while (b >= batchFloor && a < batchCeiling) {
      while (shift && (a >> shift) < batchFloor) shift = shift > 896n ? shift - 896n : 0n;
      let x = Number(shift ? a >> shift : a), y = Number(shift ? b >> shift : b);
      let u = 1, v = 0, w = 0, z = 1, steps = 0, last;
      while (x >= y && y > 0) {
        const q = Math.floor(x / y);
        // Positive quotients make |z| the largest matrix entry (successive
        // signs alternate). Bound it explicitly so accepted entries are
        // exact integers and their products with a,b fit the bit cap.
        const next = v - q * z;
        if (Math.abs(next) > 2 ** 22) break;
        const r = x - q * y, nextW = u - q * w;
        x = y; y = r;
        u = w; w = nextW;
        v = z; z = next;
        last = q;
        steps++;
      }
      if (steps > 1 && steps <= remaining) {
        const high = BigInt(u) * a + BigInt(v) * b;
        const low = BigInt(w) * a + BigInt(z) * b;
        // Certify on the original integers. Reversing each positive
        // quotient sends (h,l) to (q*h+l,h), preserving strict descent.
        // Thus all proposed remainders, and the step count, are exact.
        if (high > 0n && low === 0n) {
          // A final 1 reverses to equal operands. Fold it into the
          // preceding quotient: (..., q, 1) terminates as (..., q+1).
          spend(last === 1 ? steps - 1 : steps);
          return high;
        }
        if (high > low && low > 0n) {
          spend(steps);
          a = high;
          b = low;
          continue;
        }
      }
      // Includes disparate sizes and ambiguous quotients.
      spend(1);
      [a, b] = [b, a % b];
    }
    return scalarGcd(a, b);
  }

  function scalarGcd(a, b) {
    while (b && a > safeInteger) {
      spend(1);
      const r = a % b;
      a = b;
      b = r;
    }
    if (!b) return a;
    // Both operands and every subsequent integer remainder are exact.
    let x = Number(a), y = Number(b);
    while (y) {
      spend(1);
      const r = x % y;
      x = y;
      y = r;
    }
    return BigInt(x);
  }

  function gcd(a, b) {
    if (a < b) {
      spend(1); // The first remainder is a.
      [a, b] = [b, a];
    }
    return b >= batchFloor ? largeGcd(a, b) : scalarGcd(a, b);
  }

  function pair([p, q]) {
    if (q === 1n) {
      spend(1); // gcd(|p|, 1)
      return [String(p), "1"];
    }
    const d = gcd(abs(p), q);
    if (d === 1n) return [String(p), String(q)];
    return [String(p / d), String(q / d)];
  }

  function primitive(p, owned = false, prefix, offset) {
    if (!p.length) return p;
    if (p.length === 1) {
      spend(1); // Trimmed nonzero constant: gcd(0, |p[0]|).
      return [p[0] < 0n ? -1n : 1n];
    }
    let d = 0n, i = 0;
    const start = remaining;
    if (prefix?.length) {
      i = Math.min(offset, prefix.length);
      const saved = prefix[i - 1];
      if (saved) {
        d = abs(p[saved.first]) / saved.ratio;
        // Normalization may now reach one earlier, at the last decrease.
        spend(d === 1n ? saved.stop : saved.cost);
        if (d === 1n) return p;
      }
    }
    for (; i < p.length; i++) {
      if (!p[i]) {
        if (prefix && i < offset) prefix[i] = i ? prefix[i - 1] : undefined;
        continue;
      }
      const previous = d;
      const n = abs(p[i]);
      if (!d || n === 1n || d === n) {
        spend(1); // gcd(0,n), gcd(d,1) and gcd(n,n) take one iteration.
        d = n;
      } else if (d < n) {
        // Later coefficients frequently contain the entire running content.
        // Charge d % n and n % d; a zero remainder leaves d unchanged.
        spend(2);
        const r = n % d;
        if (r) d = gcd(d, r);
      } else d = gcd(d, n);
      if (prefix && i < offset) {
        const last = i ? prefix[i - 1] : undefined, cost = start - remaining;
        const first = last ? last.first : i;
        prefix[i] = { first, cost, stop: previous === d ? last.stop : cost,
          ratio: previous === d ? last.ratio : abs(p[first]) / d };
      }
      if (d === 1n) return p;
    }
    if (!owned) return p.map(n => n / d);
    for (let i = 0; i < p.length; i++) p[i] /= d;
    return p;
  }

  // Pseudo-division with POSITIVE scaling, even when the divisor has
  // negative leading coefficient. Sturm variations depend on these signs.
  function remainder(a, b) {
    if (a.length < b.length) return a;
    a = a.slice();
    const negative = lead(b) < 0n, scale = abs(lead(b));
    // Below the offset there is only common scaling and content division.
    // Each prefix's first nonzero coefficient / gcd and Euclidean quotient
    // sequences are invariant. Save only prefixes actually visited.
    const prefix = a.length - b.length >= 3 ? [] : undefined;
    while (a.length >= b.length) {
      spend(a.length);
      const offset = a.length - b.length;
      const factor = negative ? -lead(a) : lead(a);
      // With bounded operands both products fit in 16001 bits. Check the
      // surviving coefficients to maintain that invariant for the next pass.
      const small = bounded;
      if (small && scale === 1n) {
        // Unit scaling leaves the prefix and terms with b[i] = 0 unchanged.
        for (let i = 0; i < b.length - 1; i++) {
          if (b[i]) a[i + offset] = checked(a[i + offset] - factor * b[i]);
        }
        a.pop();
      } else if (small) {
        for (let i = 0; i < offset; i++) a[i] = checked(scale * a[i]);
        for (let i = 0; i < b.length - 1; i++) {
          a[i + offset] = checked(scale * a[i + offset] - factor * b[i]);
        }
        a.pop();
      } else {
        for (let i = 0; i < offset; i++) a[i] = checked(scale * a[i]);
        for (let i = 0; i < b.length - 1; i++) {
          a[i + offset] = checked(checked(scale * a[i + offset]) - checked(factor * b[i]));
        }
        // The two leading products are equal; still check before cancellation.
        checked(scale * a.pop());
      }
      a = primitive(trim(a), true, offset >= 2 ? prefix : undefined, offset);
    }
    return a;
  }

  function computeGcd(a, b) {
    while (b.length > 1) [a, b] = [b, remainder(a, b)];
    return b.length ? [1n] : positive(a);
  }

  function polynomialGcd(a, b) {
    if (!memo || !bounded || a.length < 2 || b.length < 2) return computeGcd(a, b);
    // Ordered primitive operands: swapping can change the checked work.
    // Rebind an entire-operand gcd to the current division's own input.
    for (const entry of memo.gcds) {
      // Auxiliary reductions often have the same long union on the left.
      if (sameCoefficients(entry.right, b) && sameCoefficients(entry.left, a)) {
        if (entry.cost > remaining) return computeGcd(a, b);
        spend(entry.cost);
        return entry.factor === entry.right ? b : entry.factor === entry.left ? a : entry.factor.slice();
      }
    }
    const before = remaining;
    const factor = computeGcd(a, b);
    const size = a.length + b.length + factor.length;
    if (bounded && before - remaining >= minMemoWork && memo.gcds.length < 32 && size <= memo.space) {
      const left = snapshot(a), right = snapshot(b);
      memo.gcds.push({ left, right, cost: before - remaining,
        factor: factor === b ? right : factor === a ? left : snapshot(factor) });
      memo.space -= size;
    }
    return factor;
  }

  function commonFactor(a, b) {
    // Pseudo-remainders discard content, but either original operand can
    // also be the last nonzero remainder. Start with two primitive parts.
    const u = primitive(a), v = primitive(b);
    spend(2);
    const content = gcd(lead(a) / lead(u), lead(b) / lead(v));
    const factor = polynomialGcd(u, v);
    if (content === 1n) return factor;
    spend(factor.length);
    return factor.map(n => checked(n * content));
  }

  // The primitive gcd divides over Z by Gauss's lemma.
  function quotient(a, b) {
    if (a === b) {
      // The gcd returned the entire factor; one subtraction cancels it.
      spend(b.length);
      return [1n];
    }
    if (b.length === 1 && b[0] === 1n) {
      // Division by one removes one nonzero coefficient per iteration.
      for (const n of a) if (n) spend(1);
      return a;
    }
    const r = a.slice();
    const q = Array(a.length - b.length + 1).fill(0n);
    const divisor = lead(b);
    while (r.length >= b.length) {
      spend(b.length);
      const offset = r.length - b.length;
      if (divisor !== 1n && lead(r) % divisor) throw new Error("Inexact polynomial division.");
      const factor = q[offset] = divisor === 1n ? lead(r) : lead(r) / divisor;
      for (let i = 0; i < b.length - 1; i++) {
        r[i + offset] = checked(r[i + offset] - checked(factor * b[i]));
      }
      // Exact division makes the last product the already-checked lead(r).
      r.pop();
      trim(r);
    }
    if (r.length) throw new Error("Nonzero polynomial division remainder.");
    return q;
  }

  function derivative(p) {
    const d = [];
    for (let i = 1; i < p.length; i++) d.push(checked(p[i] * BigInt(i)));
    return primitive(d, true);
  }

  // Keep only the last nonlinear reduction in this chart. A bounded hit
  // repeats identical checked intermediates; charge its entire reduction
  // after normalizing this input's own content and sign.
  let previousPart, previousFactor, previousCost;
  function squarefree(p, auxiliary) {
    if (p.length < 2) return [1n];
    const a = positive(primitive(p));
    if (a.length === 2) {
      // Constant derivative: one gcd iteration, then division by one.
      spend(a[0] ? 3 : 2);
      return a;
    }
    if (bounded && previousPart?.length === a.length && previousPart.every((n, i) => n === a[i])) {
      spend(previousCost);
      return previousFactor;
    }
    const before = remaining;
    let divisor;
    if (auxiliary && bounded) {
      // The Sturm recurrence is Euclid with signed rows. Negating either
      // operand only changes remainder signs, not content, bounds or cost.
      // For a squarefree auxiliary keep the rows until its evaluator is
      // built, rather than doing the same derivative reduction twice.
      const chain = sturmCoefficients(a, false, true);
      divisor = positive(lead(chain));
      if (divisor.length === 1 && bounded) {
        auxiliary.chain = chain;
        auxiliary.cost = before - remaining;
      }
    } else divisor = polynomialGcd(a, derivative(a));
    const factor = quotient(a, divisor);
    previousPart = a;
    previousFactor = factor;
    previousCost = before - remaining;
    return factor;
  }

  function union(a, b, lines) {
    if (b.length === 1) return a;
    if (bounded && (a === b || (a.length === 2 && b.length === 2 && a[0] === b[0] && a[1] === b[1]))) {
      // Equal factors: one cancelling pseudo-division, quotient by the
      // entire factor, then union with one. Both products fit in 16001 bits.
      spend(3 * a.length);
      return a;
    }
    const extra = quotient(b, polynomialGcd(a, b));
    const degree = a.length + extra.length - 2;
    if (degree > 24) throw new Error("Squarefree union degree exceeds 24.");
    spend(a.length * extra.length);
    if (extra.length === 2) lines.push(extra);
    if (a.length === 1) return extra;
    if (extra.length === 1) return a;
    const p = Array(degree + 1).fill(0n);
    for (let i = 0; i < a.length; i++) {
      for (let j = 0; j < extra.length; j++) {
        p[i + j] = checked(p[i + j] + checked(a[i] * extra[j]));
      }
    }
    return p;
  }

  // Homogeneous Horner evaluation gives q^degree * p(x/q), q > 0.
  function sign(p, point) {
    spend(p.length + 1);
    if (!p.length) return 0;
    if (p.length === 1) return p[0] < 0n ? -1 : 1;
    const x = point[0], q = point[1];
    // Inputs have <=256 bits; all coefficient growth passes through checked.
    // Dyadic depth <=768 (+2 for gaps/samples), |x/q| <= bound+1 < 2^257.
    // A rational candidate uses a factor's leading coefficient, which divides
    // an input leading coefficient. Thus |x|, q < 2^1027. Every partial
    // product or sum below is bounded by 25 * 2^(8000 + 24*1027) < 2^32768.
    if (bounded && p.length <= 25) {
      if (!x) return p[0] < 0n ? -1 : p[0] > 0n ? 1 : 0;
      if (q === 1n) {
        let value = lead(p);
        for (let i = p.length - 2; i >= 0; i--) value = value * x + p[i];
        return value < 0n ? -1 : value > 0n ? 1 : 0;
      }
      let power = q;
      let value = lead(p) * x + p[p.length - 2] * q;
      for (let i = p.length - 3; i >= 0; i--) {
        power *= q;
        value = value * x + p[i] * power;
      }
      return value < 0n ? -1 : value > 0n ? 1 : 0;
    }
    let power = checked(q);
    let value = checked(checked(lead(p) * x) + checked(p[p.length - 2] * power));
    for (let i = p.length - 3; i >= 0; i--) {
      power = checked(power * q);
      value = checked(checked(value * x) + checked(p[i] * power));
    }
    return value < 0n ? -1 : value > 0n ? 1 : 0;
  }

  let primaryRow, primaryCenter;
  function isolatedSign(p, point, line, side) {
    if (!line && primaryRow && bounded) {
      const x = primaryCenter ? point[0] - primaryCenter * point[1] : point[0];
      return rowSign(primaryRow, p, point, Number(x), Number(point[1]));
    }
    if (!line || !bounded) return sign(p, point);
    // Inside this box the union and the line flip at the same unique root.
    spend(p.length + 1);
    const value = line[1] * point[0] + line[0] * point[1];
    return value < 0n ? side : value > 0n ? -side : 0;
  }

  function rowSign(a, p, point, x, q) {
    let value = lead(a), power = 1, magnitude = Math.abs(value);
    for (let j = a.length - 2; j >= 0; j--) {
      power *= q;
      const term = a[j] * power;
      value = value * x + term;
      magnitude = magnitude * Math.abs(x) + Math.abs(term);
    }
    // All finite intermediates are integral (no underflow). A term with
    // q^k has at most 2k roundings for q conversions and products, one
    // coefficient conversion, one addition and at most 3*(24-k) further
    // roundings for x conversions, multiplies and additions. With unit
    // roundoff 2^-53 its relative perturbation is < 2^-46 even for a
    // nondyadic root candidate. Thus 2^-45 times the computed
    // absolute sum covers the error, including that sum's own rounding.
    // Overflow/NaN and uncertain signs fall back to exact evaluation.
    if (!(Math.abs(value) > magnitude * 2 ** -45)) return sign(p, point);
    spend(a.length + 1);
    return value < 0 ? -1 : 1;
  }

  function sampleSign(p, point, row) {
    return row && bounded ? rowSign(row, p, point, Number(point[0]), Number(point[1])) : sign(p, point);
  }

  // Near a translated cluster the unshifted Horner sums can cancel almost
  // completely. Form a(x + center) by exact synthetic divisions for the
  // floating filter only. With |center| <= 2^32 even the partial sums are
  // bounded by 25 * 2^(8000 + 24 + 32*24) using the binomial expansion.
  // Uncertain signs still evaluate the original row at the original point.
  function shiftedRow(a, center) {
    const row = a.slice();
    for (let i = 0; i < row.length - 1; i++) {
      for (let j = row.length - 2; j >= i; j--) row[j] += center * row[j + 1];
    }
    return row.map(Number);
  }

  function sturmCoefficients(p, primary, reducing = false) {
    const entries = bounded && memo ? (primary ? memo.primary : memo.auxiliary) : null;
    if (entries) {
      for (const { chain, cost } of entries) {
        if (cost <= remaining && sameCoefficients(chain[0], p)) {
          spend(cost);
          return chain;
        }
      }
    }
    const before = remaining;
    const chain = [p, derivative(p)];
    while (lead(chain).length > 1) {
      const next = negate(remainder(chain.at(-2), lead(chain)));
      if (!next.length) {
        if (reducing) return chain; // Nonconstant gcd; not an isolation chain.
        throw new Error("Expected a squarefree isolation polynomial.");
      }
      chain.push(next);
    }
    // Guarded chains often repeat a quadratic or cubic primary union even
    // as the individual columns change. Keep the higher threshold for the
    // more numerous auxiliary rows and gcds.
    if (entries && bounded && before - remaining >= (primary ? 16 : minMemoWork) && entries.length < (primary ? 4 : 8)) {
      const size = chain.reduce((n, row) => n + row.length, 0); // First row is also the key.
      if (size <= memo.space) {
        entries.push({ chain: chain.map(snapshot), cost: before - remaining });
        memo.space -= size;
      }
    }
    return chain;
  }

  function sturm(p, lines, auxiliary) {
    if (!lines && bounded && p.length === 2) {
      // Auxiliary endpoints always request a cut. For a positive-leading
      // line the primitive derivative is +1; keep its gcd and both charges.
      spend(1);
      return point => {
        const s = sign(p, point);
        if (!s) return undefined;
        spend(3 + 2);
        return s < 0 ? 1 : 0;
      };
    }
    let chain;
    if (auxiliary?.chain && bounded) {
      spend(auxiliary.cost);
      chain = auxiliary.chain;
    } else chain = sturmCoefficients(p, !!lines);
    // Always build the evaluator for this chart. Under sign's bit
    // bound, counting distinct positive-leading lines to the right gives
    // the same variation differences without evaluating the chain.
    if (bounded && lines?.length === p.length - 1) {
      const cost = chain.reduce((sum, a) => sum + a.length + 1, 0);
      return ([x, q], cut) => {
        if (!cut) {
          // Only the initial endpoints ±bound omit the cut check.
          spend(cost);
          return x < 0n ? lines.length : 0;
        }
        spend(p.length + 1);
        let count = 0;
        for (const line of lines) {
          const value = line[1] * x + line[0] * q;
          if (!value) return undefined; // Retry a cut on a root.
          if (value < 0n) count++;
        }
        spend(cost);
        return count;
      };
    }
    // Amortize conversion over the cuts of a nontrivial chain.
    let center = 0n;
    if (bounded && lines && p.length >= 6) {
      const mean = -p[p.length - 2] / (BigInt(p.length - 1) * lead(p));
      if (abs(mean) >= 8n && abs(mean) <= 1n << 32n) center = mean;
    }
    const rows = bounded && p.length >= 3 && p.length <= 25
      ? chain.map(a => center ? shiftedRow(a, center) : a.map(Number)) : null;
    if (lines && rows) {
      primaryRow = rows[0]; // Auxiliary chains must not replace the union.
      primaryCenter = center;
    }
    return (point, cut) => {
      const small = rows && bounded && point[0] !== 0n;
      let x, q;
      if (small) {
        x = Number(center ? point[0] - center * point[1] : point[0]);
        q = Number(point[1]);
      }
      let previous = 0, changes = 0;
      for (let i = 0; i < chain.length; i++) {
        const current = small ? rowSign(rows[i], chain[i], point, x, q)
          : sign(chain[i], point);
        if (!i && cut) {
          if (!current) return undefined;
          spend(p.length + 1); // Charge the cut sign again without recomputing it.
        }
        if (!current) continue;
        if (previous && previous !== current) changes++;
        previous = current;
      }
      return changes;
    };
  }

  return {
    pair, squarefree, polynomialGcd, commonFactor, quotient, union, sign, sampleSign, isolatedSign, sturm, spend,
    isBounded: () => bounded,
  };
}

export function reduceFraction(numerator, denominator) {
  const [a, b] = denseInputs([numerator, denominator]);
  if (!b.length) throw new Error("Expected a nonzero polynomial denominator.");
  const variable = [...numerator.keys(), ...denominator.keys()].find(Boolean)?.[0] ?? "";
  function sparse(p) {
    if (p.length > 33) throw new Error("Reduced polynomial degree exceeds 32.");
    const terms = new Map();
    for (let i = 0; i < p.length; i++) {
      if (abs(p[i]) > maxCoefficient) throw new Error("Reduced polynomial coefficient exceeds 256 bits.");
      if (p[i]) terms.set(variable.repeat(i), p[i]);
    }
    return terms;
  }
  if (b.length === 1 && b[0] === 1n) return { numerator: sparse(a), denominator: sparse(b), factor: sparse([1n]) };
  if (!a.length) return { numerator: new Map(), denominator: sparse([1n]), factor: sparse(b) };
  const math = arithmetic();
  const factor = math.commonFactor(a, b);
  if (!factor.length) throw new Error("Expected a nonzero common factor.");
  return {
    numerator: sparse(math.quotient(a, factor)),
    denominator: sparse(math.quotient(b, factor)),
    factor: sparse(factor),
  };
}

// A strict Cauchy bound on each input avoids an unnecessarily large
// starting interval when the union has large product coefficients.
function rootBound(inputs) {
  let bound = 1n;
  for (const p of inputs) {
    for (let i = 0; i < p.length - 1; i++) {
      const candidate = 2n + abs(p[i]) / abs(lead(p));
      if (candidate > bound) bound = candidate;
    }
  }
  return bound;
}

function compactRootBound(inputs) {
  let bound = 1n;
  for (const p of inputs) {
    const n = p.length - 1;
    if (n < 1) continue;
    // Bit lengths give |a_i| <= |a_n| B^(n-i) for B = 2^exponent.
    // At |x| >= 2B the lower terms relative to the leading term sum
    // to at most 1/2 + ... + 1/2^n < 1, so 2B is a strict bound.
    const bits = abs(lead(p)).toString(2).length;
    let exponent = 0;
    for (let i = 0; i < n; i++) {
      if (!p[i]) continue;
      const difference = abs(p[i]).toString(2).length - bits + 1;
      exponent = Math.max(exponent, Math.ceil(difference / (n - i)));
    }
    const geometric = 2n << BigInt(exponent);
    const cauchy = rootBound([p]);
    const candidate = geometric < cauchy ? geometric : cauchy;
    if (candidate > bound) bound = candidate;
  }
  return bound;
}

// Isolation endpoints always have power-of-two denominators.
function midpoint([a, b], [c, d]) {
  if (b === d) return [a + c, 2n * b];
  return b > d ? [a + c * (b / d), 2n * b] : [a * (d / b) + c, 2n * d];
}

function alignedNumerator(point, q) {
  return q === point[1] ? point[0] : point[0] * (q / point[1]);
}

function nextDepth(depth) {
  if (depth >= 768) throw new Error("Real root isolation depth limit exceeded.");
  return depth + 1;
}

function isolate(p, bound, { sturm, spend }, lines) {
  const left = [-bound, 1n], right = [bound, 1n];
  if (p.length === 2) {
    // A positive-leading primitive line has one root strictly inside the
    // bound. The reduced root's numerator and denominator have at most 256
    // bits by the rational root theorem, so endpoint products fit easily.
    // Charge the derivative gcd and both evaluations of the two-term chain.
    spend(1 + 2 * (3 + 2));
    return [{ left, right, depth: 0 }];
  }
  const variations = sturm(p, lines);
  const stack = [{ left, right, lo: variations(left), hi: variations(right), depth: 0 }];
  const roots = [];
  while (stack.length) {
    let { left, right, lo, hi, depth } = stack.pop();
    if (lo - hi <= 1) {
      if (lo !== hi) roots.push({ left, right, depth });
      continue;
    }
    // Align once per subtree. Keep the original endpoint pairs (including
    // unreduced denominators) for refinement and its exact work charges.
    let q = left[1] > right[1] ? left[1] : right[1];
    let x = alignedNumerator(left, q), y = alignedNumerator(right, q);
    // A tight cluster can take many cuts before the first actual split.
    // Continue on the nonempty side without stacking either empty tails
    // or the left child; visit the same cuts in the same depth-first order.
    while (lo - hi > 1) {
      // Never count with a root as endpoint. At most degree many distinct
      // consecutive interior candidates can be roots.
      let z = y, cut, at;
      do {
        depth = nextDepth(depth);
        z += x;
        q += q;
        x += x;
        y += y;
        cut = [z, q];
        at = variations(cut, true);
      } while (at === undefined);
      if (at === lo) {
        left = cut;
        x = z;
      } else {
        if (at !== hi) stack.push({ left: cut, right, lo: at, hi, depth });
        right = cut;
        y = z;
        hi = at;
      }
    }
    roots.push({ left, right, depth });
  }
  return roots;
}

function refine(p, box, denominator, isolatedSign, side, line) {
  let { left, right, depth } = box;
  let q = left[1] > right[1] ? left[1] : right[1];
  let x = alignedNumerator(left, q), y = alignedNumerator(right, q);
  // Each bisection doubles q while preserving y - x on the common grid.
  const width = (y - x) * denominator;
  // Move both endpoints inward to leave strict gaps between boxes.
  // By the rational root theorem, denominator * root is integral for
  // every rational root of the selected primitive factor.
  while (left === box.left || right === box.right || width > q) {
    depth = nextDepth(depth);
    q += q;
    const mid = [x + y, q];
    const s = isolatedSign(p, mid, line, side);
    if (!s) return { left: midpoint(left, mid), right: midpoint(mid, right), point: mid, depth: depth + 1 };
    if (s === side) {
      left = mid;
      x = mid[0];
      y += y;
    } else {
      right = mid;
      y = mid[0];
      x += x;
    }
  }
  const n = (y * denominator - (y < 0n ? q - 1n : 0n)) / q; // floor, including negatives
  const candidate = [n, denominator];
  const point = n * q > x * denominator && !isolatedSign(p, candidate, line, side) ? candidate : undefined;
  return { left, right, point, depth };
}

function auxiliaryEvaluator(p, a, math, row) {
  const { sign, sampleSign } = math;
  let factor, common, variations;
  function at(endpoint) {
    return variations(endpoint, true);
  }
  return ({ left, right, point, depth }, side) => {
    if (point) return sampleSign(a, point, row);
    if (a.length < 2) return sign(a, left);
    let reduction;
    factor ??= math.squarefree(a, reduction = {});
    common ??= math.polynomialGcd(p, factor);
    // The gcd divides the squarefree primary union, so only the isolated
    // root can make it flip. The auxiliary itself may have many roots here.
    if (common.length > 1 && sign(common, left) !== sign(common, right)) return 0;

    if (!variations) {
      variations = math.sturm(factor, undefined, reduction);
    }
    let lo = at(left), hi = at(right);
    // Refine local endpoints only. Equal signs alone can hide two roots;
    // require nonzero endpoints and an exact zero Sturm count.
    while (lo === undefined || hi === undefined || lo !== hi) {
      depth = nextDepth(depth);
      const mid = midpoint(left, right);
      const s = math.isolatedSign(p, mid, undefined, side);
      if (!s) return sampleSign(a, mid, row);
      if (s === side) lo = at(left = mid);
      else hi = at(right = mid);
    }
    return sampleSign(a, left, row);
  };
}

export function signChart(polys, memo) {
  return buildChart(denseInputs(polys), undefined, memoData(memo));
}

export function signChartWithAuxiliary(polys, auxiliaryIndices, memo) {
  const inputs = denseInputs(polys);
  if (!(auxiliaryIndices instanceof Set)) throw new Error("Expected a Set of auxiliary indices.");
  for (const i of auxiliaryIndices) {
    if (!Number.isInteger(i) || i < 0 || i >= inputs.length) throw new Error("Invalid auxiliary index.");
  }
  return buildChart(inputs, auxiliaryIndices, memoData(memo));
}

function buildChart(inputs, auxiliaryIndices, memo) {
  const math = arithmetic(memo);
  const { sign, pair } = math;
  const factors = inputs.map((a, i) => auxiliaryIndices?.has(i) ? null : math.squarefree(a));
  const lines = [];
  let p = [1n];
  for (const factor of factors) if (factor) p = math.union(p, factor, lines);
  const polynomial = p.slice().reverse().map(String);
  const boxes = p.length > 1 ? isolate(p, auxiliaryIndices
    ? compactRootBound(inputs.filter((_, i) => factors[i])) : rootBound(inputs), math, lines) : [];
  const auxiliary = [], rows = [];
  if (auxiliaryIndices) {
    for (const i of auxiliaryIndices) {
      const a = inputs[i];
      if (boxes.length && math.isBounded() && a.length >= 3 && a.length <= 25) rows[i] = a.map(Number);
      auxiliary.push([i, auxiliaryEvaluator(p, a, math, rows[i])]);
    }
  }
  function interval(x, adjacent) {
    const sample = pair(x);
    const signs = inputs.map((a, i) => {
      // A nonzero sign at the adjacent root holds throughout this interval.
      // Higher-degree inputs still need the intermediate checks at the sample.
      if (factors[i] && adjacent?.[i] && a.length <= 25) {
        math.spend(a.length + 1);
        return adjacent[i];
      }
      return rows[i] ? math.sampleSign(a, x, rows[i]) : sign(a, x);
    });
    return { kind: "interval", sample, signs };
  }
  if (!boxes.length) return [interval([0n, 1n])];

  const chart = [];
  // A positive-leading squarefree union flips sign at every isolated root.
  let side = boxes.length % 2 ? -1 : 1;
  const rightSigns = [];
  let previous, lastCut;
  for (const box of boxes) {
    // Every squarefree factor divides the union, so it has at most one
    // root in this box and changes sign iff that root belongs to it.
    let denominator = lead(p), line;
    const signs = factors.map((factor, i) => {
      if (!factor) return undefined; // Fill auxiliary columns after refinement.
      if (factor === p) {
        // Isolation already checked both endpoints of the union. It changes
        // sign here, and its leading coefficient cannot lower denominator.
        math.spend(2 * (p.length + 1));
        return 0;
      }
      // No factor has roots in the gaps or tails. Positive leading signs
      // fix both tails, and a line stays positive once it crosses its root.
      // Outside the fast bit bound only reuse an already-checked endpoint.
      const bounded = math.isBounded();
      let left;
      if (bounded || box.left === lastCut) {
        math.spend(factor.length + 1);
        left = lastCut ? rightSigns[i] : (factor.length % 2 ? 1 : -1);
      } else left = sign(factor, box.left);
      if (bounded && (box === lead(boxes) || (factor.length === 2 && left > 0))) {
        math.spend(factor.length + 1);
        rightSigns[i] = 1;
      } else rightSigns[i] = sign(factor, box.right);
      if (left === rightSigns[i]) {
        // Equal degrees imply a nonzero scalar multiple (no repeated
        // roots). Only its leading sign differs from the primitive factor.
        if (inputs[i].length !== factor.length) return sign(inputs[i], box.left);
        math.spend(factor.length + 1);
        return lead(inputs[i]) < 0n ? -left : left;
      }
      if (factor.length === 2) line = factor;
      if (lead(factor) < denominator) denominator = lead(factor);
      return 0;
    });
    math.spend(p.length + 1); // Isolation already evaluated the left endpoint.
    const refined = refine(p, box, denominator, math.isolatedSign, side, line);
    const { left, right, point } = refined;
    for (const [i, evaluate] of auxiliary) signs[i] = evaluate(refined, side);
    side = -side;
    chart.push(interval(previous ? midpoint(previous, left) : [left[0] - left[1], left[1]], signs));
    const root = { kind: "root", lower: pair(left), upper: pair(right), polynomial, signs };
    if (point) root.point = pair(point);
    chart.push(root);
    previous = right;
    lastCut = box.right;
  }
  chart.push(interval([previous[0] + previous[1], previous[1]], lead(chart).signs));
  return chart;
}
