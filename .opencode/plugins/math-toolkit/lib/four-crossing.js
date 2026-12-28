import { term } from "./polynomial.js";
import { reduceFraction } from "./real-roots.js";

const abs = n => n < 0n ? -n : n;

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function ratio(p, q) {
  const g = gcd(abs(p), abs(q)) * (q < 0n ? -1n : 1n);
  return [p / g, q / g];
}

const text = ([p, q]) => q === 1n ? `${p}` : `${p}/${q}`;
const square = ([p, q]) => [p * p, q * q];
const same = ([p, q], [a, b]) => p === a && q === b;
const before = ([p, q], [a, b]) => p * b < a * q; // points only
const rootLimit = 1n << 96n;

function floorRoot(n) {
  if (n < 2n) return n;
  if (n <= 9007199254740991n) {
    // Floating point only seeds the search; certify both bounds exactly.
    let r = BigInt(Math.floor(Math.sqrt(Number(n))));
    while (r * r > n) r--;
    while ((r + 1n) * (r + 1n) <= n) r++;
    return r;
  }
  let r = 1n << ((BigInt(n.toString(2).length) + 1n) / 2n);
  for (;;) {
    const next = (r + n / r) / 2n;
    if (next >= r) return r;
    r = next;
  }
}

// Divide reduced F by positive J, cancelling before forming either product.
// A square of a permissible share has at most 192 bits in each field.
function relative([p, q], [a, b]) {
  const g = gcd(p, a), h = gcd(q, b), max = (1n << 192n) - 1n;
  if (p / g > max / (b / h) || q / h > max / (a / g)) return null;
  return [(p / g) * (b / h), (q / h) * (a / g)];
}

// Each root field has at most 96 bits. Cap reduced partial sums at 128
// bits: addition needs at most 225 bits, and the final square at most 256.
function rootSum(roots) {
  let p = 0n, q = 1n;
  for (const [a, b] of roots) {
    [p, q] = ratio(p * b + a * q, q * b);
    if (abs(p) >= 1n << 128n || q >= 1n << 128n) return null;
  }
  return [p, q];
}

// Every legacy fractional pivot is <16. At the integer trial 16, exact
// integer bounds can rule out either that whole block or the 48 larger
// integers. Only spend freed slots on new candidates; if unsure keep both.
function legacySide(forms, target, radical, point, edge) {
  if (before(point, edge) || same(point, edge)) return -1;
  const [p, q] = at(target, point); // no pole above the edge
  if (p < 0n) return 1;
  let lower = 0n;
  for (const form of forms) {
    const [a, b] = at(form, point);
    lower += floorRoot(a / b);
  }
  const upper = lower + BigInt(forms.length); // strict upper bound
  if ((radical ? lower * lower : lower) > p / q) return 1;
  return (radical ? upper * upper : upper) <= p / q ? -1 : 0;
}

function* trialPoints(forms, pivotForm, edge, pole, direct, target, radical) {
  const [a, b, , d] = pivotForm;
  // 88-bit coefficients and trial squares <=4096 give <=102-bit points.
  const pivot = (u, v) => ratio(d * u * u - b * v * v, a * v * v);
  if (direct) yield edge;
  if (pole) {
    // A common rescaling of the variable often leaves the anchors on
    // the slope lattice around the pole, even for irrational roots.
    const scale = forms.reduce((g, [m]) => gcd(g, abs(m)), 0n);
    const center = pole[0] * scale / pole[1];
    for (const offset of [0n, 1n, -1n, 2n, -2n, 3n, -3n]) {
      const point = ratio(center + offset, scale);
      if (abs(point[0]) < 1n << 102n) yield point;
    }
  }
  let side = 0;
  for (let j = 0n; j <= 64n; j++) {
    const point = pivot(j, 1n);
    yield point;
    if (!direct && j === 16n) {
      side = legacySide(forms, target, radical, point, edge);
      if (side > 0) break;
    }
  }
  if (direct || side) yield* extraPoints(pivotForm, direct);
  if (side < 0) return;
  for (let k = 2n; k <= 16n; k++) {
    for (let j = 1n; j <= 32n; j++) {
      if (gcd(j, k) !== 1n) continue;
      yield pivot(j, k);
    }
  }
}

function* extraPoints([a, b, , d], direct) {
  // For a square denominator, try numerator squares near the intercept
  // without limiting the root to a small numerator or denominator.
  const v = floorRoot(abs(d));
  if (v * v === abs(d) && (v > 1n || abs(b) > 4096n)) {
    const base = floorRoot(abs(b));
    for (let u = base > 2n ? base - 2n : 0n; u <= base + 3n; u++) {
      yield ratio((d < 0n ? -u * u : u * u) - b, a);
    }
  }
  // The short list has at most 29 entries including the six squares.
  const height = direct ? 10n : 4n;
  for (let k = 1n; k <= height; k++) {
    for (let j = 0n; j <= (direct && k === 1n ? 24n : height); j++) {
      if (gcd(j, k) !== 1n) continue;
      yield [j, k];
      if (j) yield [-j, k];
    }
  }
}

function variableOf(operands) {
  for (const { value } of operands.slice(0, -1)) {
    for (const key of value.numerator.keys()) if (key) return key[0];
  }
}

function supported(operands) {
  return [4, 5, 6].includes(operands.length) && operands.slice(0, -1).every(o => o.kind === "sqrt" && !o.nested) &&
    ["plain", "sqrt"].includes(operands.at(-1).kind) && !operands.at(-1).nested;
}

function linear({ numerator, denominator }, x) {
  for (const poly of [numerator, denominator]) {
    for (const [key, n] of poly) {
      if ((key && key !== x) || typeof n !== "bigint" || abs(n) >= 1n << 88n) return null;
    }
  }
  return [numerator.get(x) ?? 0n, numerator.get("") ?? 0n, denominator.get(x) ?? 0n, denominator.get("") ?? 0n];
}

// Homogeneous evaluations have at most 191 bits before cancellation.
function at([a, b, c, d], [p, q]) {
  const den = c * p + d * q;
  return den ? ratio(a * p + b * q, den) : null;
}

function anchor(forms, target, radical, point) {
  const value = at(target, point);
  if (!value || value[0] < 0n) return null;
  const values = [];
  for (const shares of [false, true]) {
    if (shares && (!radical || !value[0])) break;
    const roots = [];
    for (let i = 0; i < forms.length; i++) {
      const field = values[i] ??= at(forms[i], point);
      const pair = shares ? relative(field, value) : field;
      if (!pair) break;
      const [p, q] = pair, r = floorRoot(p);
      if (r * r !== p) break;
      const s = floorRoot(q);
      if (s * s !== q) break;
      roots.push([r, s]);
    }
    if (roots.length !== forms.length) continue;
    const sum = rootSum(roots);
    if (!sum) continue;
    if (shares ? same(sum, [1n, 1n]) : same(radical ? square(sum) : sum, value)) {
      return shares ? { point, roots, shares } : { point, roots };
    }
    // Rational principal roots already determine the sum.
    return null;
  }
  return null;
}

// Edge values have <=177 bits. Dyadic floors use at most 64 extra bits,
// including when comparing the squared sum to J. Never round the target down
// for a non-strict comparison: integer n > floor(t) iff n > t.
function edgeProof(forms, target, radical, edge) {
  const [a, b] = at(target, edge);
  if (a < 0n) return { point: edge, negative: true };
  const fields = forms.map(form => at(form, edge));
  for (const bits of [0n, 4n, 16n, 32n]) {
    const bounds = fields.map(([p, q]) => {
      let n = floorRoot((p << (2n * bits)) / q), d = 1n << bits;
      while (n >= rootLimit) { n >>= 1n; d >>= 1n; }
      return ratio(n, d);
    });
    const sum = rootSum(bounds);
    const [p, q] = radical ? square(sum) : sum;
    if (p > a * q / b) return { point: edge, bounds };
  }
  return null;
}

function cutText(x, dir, point, pole, left) {
  const y = dir < 0n ? `(-${x})` : x;
  const factor = t => `(${y}-(${text(t)}))`;
  if (!pole) return factor(point);
  if (!left.roots) return `${factor(point)}/${factor(pole)}`;
  // For very large triples clear the positive denominators in each factor
  // separately, so parsing the quotient never multiplies three point fields.
  const bits = t => Math.max(...t.map(n => abs(n).toString(2).length));
  const part = bits(left.point) + bits(point) + bits(pole) < 256 ? factor :
    ([p, q]) => `(${q}*${y}-(${p}))`;
  return `${part(left.point)}*${part(point)}/${part(pole)}`;
}

// Replay forms q*N - p*D on the raw input, not the reduced extension.
// Values at anchors have <=191 bits, so 64-bit inputs need no preflight.
function large(poly) {
  for (const n of poly.values()) if (abs(n) >= 1n << 64n) return true;
  return false;
}

function differenceFits({ numerator, denominator }, [p, q]) {
  const max = (1n << 256n) - 1n, nLimit = max / q, dLimit = p ? max / abs(p) : max;
  for (const n of numerator.values()) if (abs(n) > nLimit) return false;
  for (const [key, d] of denominator) {
    if (abs(d) > dLimit) return false;
    const a = (numerator.get(key) ?? 0n) * q, b = d * p;
    if ((a < 0n) !== (b < 0n) && abs(a) > max - abs(b)) return false;
  }
  return true;
}

// Work on the reduced extensions, not the original punctured domain.
export function fourCrossing(operands, raw = operands) {
  if (!supported(operands)) return null;
  const x = variableOf(operands);
  if (!x) return null;
  const forms = operands.map(o => linear(o.value, x));
  if (forms.includes(null)) return null;
  const target = forms.pop(), pivot = forms.find(([a]) => a);
  if (!pivot) return null;
  const dir = pivot[0] * pivot[3] < 0n ? -1n : 1n;
  for (const form of [...forms, target]) {
    form[0] *= dir;
    form[2] *= dir;
  }
  let edge;
  for (const [a, b, c, d] of forms) {
    if (c || !d || a * d < 0n || (!a && b * d < 0n)) return null;
    if (!a) continue;
    const lower = ratio(-b, a);
    if (!edge || before(edge, lower)) edge = lower;
  }
  const [A, B, C, D] = target, determinant = A * D - B * C;
  if ((!C && !D) || determinant > 0n || (C && !determinant)) return null;
  const zero = C && ratio(-D, C), pole = zero && before(edge, zero) ? zero : null;
  const radical = operands.at(-1).kind === "sqrt";
  let left = pole && edgeProof(forms, target, radical, edge), right, trials = 0;
  const direct = Boolean(pole) || dir < 0n || forms.length !== 4;
  for (const point of trialPoints(forms, pivot, edge, pole, direct, target, radical)) {
    if (++trials > 256) break;
    if (before(point, edge)) continue;
    if (pole && before(point, pole)) {
      left ??= anchor(forms, target, radical, point);
    } else {
      right ??= anchor(forms, target, radical, point);
    }
    if (right && (!pole || left)) break;
  }
  if (!right || (pole && !left)) return null;
  for (const [i, { value }] of raw.entries()) {
    if (!large(value.numerator) && !large(value.denominator)) continue;
    const form = forms[i] ?? target;
    if (!differenceFits(value, at(form, right.point))) return null;
    // A negative left branch only reads the unscaled target sign.
    if (left && !left.negative && !differenceFits(value, at(form, left.point))) return null;
  }

  const y = dir < 0n ? `(-${x})` : x, name = radical ? "J" : "W", rhs = radical ? "sqrt(J)" : "W";
  const cut = cutText(x, dir, right.point, pole, left);
  function explain(t) {
    const where = `At ${y}=${text(t.point)}, `;
    if (t.negative) return where + `${name}<0, hence negative up to the pole. `;
    if (t.bounds) return where + `root lower bounds ${t.bounds.map(text).join(", ")} (by squaring) sum to ${text(rootSum(t.bounds))}>${rhs}. `;
    const list = t.roots.map(text).join(", ");
    return where + (t.shares ? `J>0 and the roots are ${list} times sqrt(J), shares summing to 1. ` :
      `the principal roots ${list} sum to ${text(rootSum(t.roots))}=${rhs}. `);
  }
  const reason = `On the reduced extensions for ${y}>=${text(edge)}, affine slopes in ${y} are nonnegative with one positive, so the sum strictly increases. ` +
    `${name} has derivative numerator ${determinant}; ${rhs} is nonincreasing where defined ` +
    (pole ? `on each side of the pole ${text(pole)}. ${explain(left)}` : `with no interior pole. `) +
    `${explain(right)}Thus sum minus target has the sign of ${cut}; retain original guards and holes.`;
  return { ...right, ...(dir < 0n && { dir }), ...(pole && { pole, left }),
    ...((pole || dir < 0n) && { test: cut }), reason };
}

function requireCrossing(ok) {
  if (!ok) throw new Error("Invalid radical crossing certificate.");
}

function readPair(pair, root) {
  requireCrossing(Array.isArray(pair) && pair.length === 2 && Object.hasOwn(pair, 0) && Object.hasOwn(pair, 1));
  const p = pair[0], q = pair[1], limit = 1n << (root ? 96n : 102n);
  requireCrossing(typeof p === "bigint" && typeof q === "bigint" && p > -limit && p < limit &&
    (!root || p >= 0n) && q > 0n && q < limit && gcd(abs(p), q) === 1n);
  return [p, q];
}

// Recover values even at removed anchors. Check each cancellation against
// the original maps; only raw fractions are used for the cell differences.
function replayForm(value, x, ops) {
  const direct = linear(value, x);
  if (direct && (!direct[2] || direct[0] * direct[3] !== direct[1] * direct[2])) return direct;
  const reduced = reduceFraction(value.numerator, value.denominator);
  for (const key of ["numerator", "denominator"]) {
    const product = ops.multiply(reduced.factor, reduced[key]);
    requireCrossing(product.size === value[key].size && [...product].every(([k, n]) => value[key].get(k) === n));
  }
  const form = linear(reduced, x);
  requireCrossing(form);
  return form;
}

function validateValues(witness, fields, target, radical, bound) {
  const list = bound ? witness.bounds : witness.roots;
  requireCrossing(Array.isArray(list) && list.length === fields.length);
  const roots = Array.from({ length: fields.length }, (_, i) => readPair(list[i], true));
  const sum = rootSum(roots);
  requireCrossing(sum && target[0] >= 0n);
  const expected = radical ? square(sum) : sum;
  if (bound) {
    // The edge has 88-bit fields. Dyadic denominators <=2^32 also
    // bound the reduced sum's denominator, so these products fit.
    for (const [i, [p, q]] of roots.entries()) {
      const [n, d] = fields[i];
      requireCrossing(q <= 1n << 32n && !(q & (q - 1n)) && p * p <= n * q * q / d);
    }
    requireCrossing(expected[0] > target[0] * expected[1] / target[1]);
  } else {
    const shares = witness.shares;
    requireCrossing(shares === undefined || (shares === true && radical && target[0] > 0n));
    requireCrossing(shares ? same(sum, [1n, 1n]) : same(expected, target));
    for (const [i, root] of roots.entries()) {
      const value = shares ? relative(fields[i], target) : fields[i];
      requireCrossing(value && same(square(root), value));
    }
  }
}

// The caller screens original guards and radical domains. Check the order
// independently on each remaining cell, not by assuming monotonicity.
export function crossingReplay(operands, crossing, ops, column) {
  const x = variableOf(operands), last = operands.length - 1;
  requireCrossing(x && supported(operands) && crossing && (crossing.dir === undefined || crossing.dir === -1n));
  const dir = crossing.dir ?? 1n, radical = operands[last].kind === "sqrt";
  const forms = operands.map(o => replayForm(o.value, x, ops));
  const [A, B, C, D] = forms[last], determinant = A * D - B * C;
  const radicands = forms.slice(0, last);
  requireCrossing(radicands.every(([a, b, c, d]) => !c && d && (a ? dir * a * d > 0n : b * d >= 0n)) &&
    radicands.some(([a]) => a) && dir * determinant <= 0n);
  const point = readPair(crossing.point, false);
  const pole = crossing.pole === undefined ? null : readPair(crossing.pole, false);
  const left = crossing.left;
  // An interior pole is strictly inside every nonconstant root domain,
  // even if J<0 hides its entire left branch from the defined cells.
  const zero = C && ratio(-D, C);
  const interior = zero && determinant && radicands.every(form => !form[0] || at(form, zero)[0] > 0n);
  requireCrossing(Boolean(pole) === Boolean(interior));
  if (pole) {
    requireCrossing(same(pole, [dir * zero[0], zero[1]]) && before(pole, point) && left);
    requireCrossing(before(readPair(left.point, false), pole));
  } else requireCrossing(left === undefined);
  requireCrossing(crossing.test === (pole || dir < 0n ? cutText(x, dir, point, pole, left) : undefined));

  const denominators = operands.map(o => column(o.value.denominator));
  const cut = ([p, q]) => column(ops.add(term(dir * q, x), term(p), -1n));
  function difference(i, [a, b]) {
    const { numerator, denominator } = operands[i].value;
    const n = column(ops.add(ops.multiply(numerator, term(b)), ops.multiply(denominator, term(a)), -1n));
    const d = denominators[i];
    return signs => {
      requireCrossing(signs[d] === 1 || signs[d] === -1);
      requireCrossing(signs[n] === 0 || signs[n] === 1 || signs[n] === -1);
      return signs[n] * signs[d];
    };
  }
  function branch(witness, isLeft) {
    const [p, q] = readPair(witness.point, false);
    const values = forms.map(form => at(form, [dir * p, q]));
    const fields = values.slice(0, last), target = values[last];
    requireCrossing(target && fields.every(pair => pair && pair[0] >= 0n));
    const edge = isLeft && witness.roots === undefined;
    if (edge) {
      requireCrossing(witness.shares === undefined && fields.some(([n], i) => !n && forms[i][0]));
      if (witness.negative !== undefined) {
        requireCrossing(witness.negative === true && witness.bounds === undefined && target[0] < 0n);
        const sign = difference(last, [0n, 1n]);
        return signs => {
          requireCrossing(!radical && sign(signs) < 0);
          return 1;
        };
      }
    } else requireCrossing(witness.negative === undefined && witness.bounds === undefined);
    validateValues(witness, fields, target, radical, edge);
    // Compare to actual edge values, not the lower bounds: this introduces
    // no artificial cuts between the radicand zeros and the edge.
    const differences = values.map((value, i) => difference(i, value));
    const index = cut([p, q]);
    return signs => {
      const side = signs[index];
      requireCrossing(side === 0 || side === 1 || (!edge && side === -1));
      for (const [i, read] of differences.entries()) {
        // Each nonconstant fraction is strict on this pole branch.
        const varies = i === last ? determinant : forms[i][0];
        requireCrossing(read(signs) === (varies ? (i === last ? -side : side) : 0));
      }
      return edge ? 1 : side;
    };
  }
  const rightOrder = branch(crossing, false);
  if (!pole) return rightOrder;
  const split = cut(pole), leftOrder = branch(left, true);
  return signs => {
    requireCrossing(signs[split] === 1 || signs[split] === -1);
    return signs[split] < 0 ? leftOrder(signs) : rightOrder(signs);
  };
}

export function signedInput(operands, signs) {
  if (!Array.isArray(operands) || ![4, 5, 6].includes(operands.length) ||
      !Array.isArray(signs) || signs.length !== operands.length - 1) return false;
  for (let i = 0; i < operands.length; i++) {
    if (!Object.hasOwn(operands, i) || !operands[i]?.value) return false;
  }
  if (!supported(operands) || operands.at(-1).kind !== "plain") return false;
  for (let i = 0; i < signs.length; i++) {
    if (!Object.hasOwn(signs, i) || (signs[i] !== 1 && signs[i] !== -1)) return false;
  }
  return signs.includes(1) && signs.includes(-1);
}

function signedSum(roots, signs) {
  return rootSum(roots.map(([p, q], i) => [BigInt(signs[i]) * p, q]));
}

// Keep the forms in x. Only the interval, trial points and cut use y=dir*x.
function signedInterval(forms, dir) {
  let lower, upper;
  for (const [a, b, , d] of forms) {
    if (!a) continue;
    const edge = ratio(-b, dir * a);
    if (dir * a * d > 0n) {
      if (!lower || before(lower, edge)) lower = edge;
    } else if (!upper || before(edge, upper)) upper = edge;
  }
  return { lower, upper };
}

// Only the fixed trial lattice is shared. Keep the original order, including
// trials that duplicate an endpoint or a point from another pivot.
const signedRationals = [[0, 1, 0n, 1n]], signedSquares = [];
for (let q = 1n; q <= 8n; q++) {
  const max = q === 1n ? 20n : q <= 3n ? 15n : 8n;
  for (let p = 1n; p <= max; p++) {
    if (gcd(p, q) === 1n) signedRationals.push([Number(p), Number(q), p, q], [-Number(p), Number(q), -p, q]);
  }
  for (let p = 1n; p <= (q === 1n ? 16n : 12n); p++) {
    if (gcd(p, q) === 1n) signedSquares.push([Number(p * p), Number(q * q), p * p, q * q]);
  }
}

// If N/D is a rational square, N*D is an integer square even before
// cancellation. Test only residues, never the potentially 382-bit product.
const squareMask = (1 << 12) - 1, squareResidues = new Uint8Array(squareMask + 1);
for (let i = 0; i <= squareMask; i++) squareResidues[i * i & squareMask] = 1;
const low = n => Number(BigInt.asIntN(12, n));

function possibleSquares(residues, p, q) {
  // Signed 12-bit coefficients and pivot squares <=256 give |p|, |q|
  // below 2^20. Both fields are exact; imul preserves the low 12 bits.
  for (let i = 0; i < residues.length; i++) {
    const t = residues[i];
    const r = Math.imul(t[0] * p + t[1] * q, t[2] * q) & squareMask;
    if (!squareResidues[r]) return false;
  }
  return true;
}

function* signedPoints(forms, dir, { lower, upper }, remaining = 256) {
  if (lower) { remaining--; yield lower; }
  if (upper) { remaining--; yield upper; }
  const residues = forms.map(([a, b, , d]) => [low(dir * a), low(b), low(d)]);
  // Charge each trial before filtering, including duplicates and misses.
  for (let i = 0; i < signedRationals.length; i++) {
    if (remaining-- === 0) return;
    const trial = signedRationals[i];
    // Keep the exact fields, but never expose a shared pair in a certificate.
    if (possibleSquares(residues, trial[0], trial[1])) yield [trial[2], trial[3]];
  }
  // Interleave the varying radicands so no one pivot consumes the budget.
  // u <= 16 and v <= 8 keep even the unreduced fields below 102 bits.
  for (let j = 0; j < signedSquares.length; j++) {
    const trial = signedSquares[j], u2 = trial[0], v2 = trial[1];
    for (let i = 0; i < forms.length; i++) {
      if (!forms[i][0]) continue;
      if (remaining-- === 0) return;
      const t = residues[i];
      if (!possibleSquares(residues, t[2] * u2 - t[1] * v2, t[0] * v2)) continue;
      const form = forms[i], v = trial[3];
      yield ratio(form[3] * trial[2] - form[1] * v, dir * form[0] * v);
    }
  }
}

function signedDomain(x, dir, interval, pole, signs) {
  const y = dir < 0n ? `(-${x})` : x, { lower, upper } = interval;
  const domain = `${lower ? `${text(lower)}<=` : ""}${y}${upper ? `<=${text(upper)}` : ""}`;
  const list = signs.map(s => s > 0 ? "+" : "-").join(", ");
  return `On the reduced extensions for ${domain}${pole ? `, ${y}!=${text(pole)}` : ""}, ` +
    `the radicands are nonnegative. With signs (${list}), the signed radicand slopes in ${y} ` +
    `are nonnegative with one positive, so the signed sum of principal roots strictly increases. `;
}

function signedReason(x, dir, interval, pole, determinant, signs, point, roots, value, test) {
  const y = dir < 0n ? `(-${x})` : x;
  return signedDomain(x, dir, interval, pole, signs) +
    `W has ${determinant ? "negative" : "zero"} derivative in ${y} and no interior pole. ` +
    `At ${y}=${text(point)}, the principal roots ${roots.map(text).join(", ")} have signed sum ${text(value)}=W. ` +
    `Thus the signed sum minus W has the sign of ${test}; retain original guards and holes.`;
}

function signedAnchor(forms, target, dir, signs, point) {
  const original = [dir * point[0], point[1]];
  const roots = [];
  for (const form of forms) {
    const [p, q] = at(form, original);
    if (p < 0n) return null;
    const r = floorRoot(p);
    if (r * r !== p) return null;
    const s = floorRoot(q);
    if (s * s !== q || r >= rootLimit || s >= rootLimit) return null;
    roots.push([r, s]);
  }
  const value = at(target, original);
  if (!value) return null;
  const sum = signedSum(roots, signs);
  return sum && same(sum, value) ? { roots, value } : null;
}

function floorQuotient(a, b) {
  return a / b - (a % b < 0n ? 1n : 0n);
}

// side=+1 proves a positive lower-edge difference, -1 a negative upper
// one. Compare with floor(side*W*q), not truncation toward zero. The dyadic
// sum denominator q <= 2^32 avoids a 128-by-177-bit cross product.
function strictEdge(sum, [a, b], side) {
  return sum && side * sum[0] > floorQuotient(side * a * sum[1], b);
}

function signedEdge(forms, target, dir, signs, point, side) {
  const original = [dir * point[0], point[1]], value = at(target, original);
  const fields = forms.map(form => at(form, original));
  for (const bits of [0n, 4n, 16n, 32n]) {
    const bounds = fields.map(([p, q], i) => {
      const up = side * BigInt(signs[i]) < 0n && p ? 1n : 0n;
      // ceil(sqrt(P/Q)) = 1 + floor(sqrt((P-1)/Q)) for P>0.
      let n = floorRoot(((p << (2n * bits)) - up) / q) + up, d = 1n << bits;
      while (n >= rootLimit) { n = (n + up) >> 1n; d >>= 1n; }
      return ratio(n, d);
    });
    if (strictEdge(signedSum(bounds, signs), value, side)) return { point, bounds };
  }
  return null;
}

function* signedPolePoints(forms, dir, pole, remaining) {
  // Give both branches paired trials even far from the origin. Then share
  // the remaining budget across the small rationals and interleaved pivots.
  const scale = forms.reduce((g, [a]) => gcd(g, abs(a)), 0n);
  for (const q of scale === 1n ? [1n] : [1n, scale]) {
    const center = floorQuotient(pole[0] * q, pole[1]);
    const left = center * pole[1] === pole[0] * q ? center - 1n : center;
    for (let j = 0n; j < 8n; j++) {
      for (const n of [left - j, center + 1n + j]) {
        const point = ratio(n, q);
        if (abs(point[0]) < 1n << 102n) { remaining--; yield point; }
      }
    }
  }
  yield* signedPoints(forms, dir, {}, remaining);
}

function signedPoleCut(x, dir, pole, left, right) {
  if (right.roots) return cutText(x, dir, right.point, pole, left);
  return `-${left.roots ? cutText(x, dir, left.point) : "1"}/${cutText(x, dir, pole)}`;
}

function signedPoleReason(x, dir, interval, signs, { pole, left, right, test }) {
  const y = dir < 0n ? `(-${x})` : x;
  function explain({ point, roots, bounds }, lower) {
    const start = `At ${y}=${text(point)}, `;
    if (roots) return start + `the principal roots ${roots.map(text).join(", ")} have signed sum ${text(signedSum(roots, signs))}=W. `;
    return start + `outward root bounds ${bounds.map(text).join(", ")} by squaring give a signed ` +
      `${lower ? "lower" : "upper"} bound ${text(signedSum(bounds, signs))}${lower ? ">" : "<"}W. `;
  }
  return signedDomain(x, dir, interval, pole, signs) +
    `W strictly decreases on each side of the pole ${text(pole)}. The difference strictly increases on each branch, ` +
    `tending to +infinity from the left and -infinity from the right at the pole. ` +
    explain(left, true) + explain(right, false) +
    `Thus the signed sum minus W has the sign of ${test}; retain original guards and holes.`;
}

function signedPoleCrossing(x, dir, interval, pole, forms, target, raw, signs) {
  const { lower, upper } = interval;
  function anchorAt(point) {
    const anchor = signedAnchor(forms, target, dir, signs, point);
    return anchor && { point, roots: anchor.roots };
  }
  let left = lower && (anchorAt(lower) ?? signedEdge(forms, target, dir, signs, lower, 1n));
  let right = upper && (anchorAt(upper) ?? signedEdge(forms, target, dir, signs, upper, -1n));
  if (!left || !right) {
    const remaining = 256 - Number(Boolean(lower)) - Number(Boolean(upper));
    for (const point of signedPolePoints(forms, dir, pole, remaining)) {
      if (before(point, pole)) {
        if (!left && (!lower || before(lower, point))) left = anchorAt(point);
      } else if (!right && before(pole, point) && (!upper || before(point, upper))) right = anchorAt(point);
      if (left && right) break;
    }
  }
  if (!left || !right) return null;
  for (const { point: [p, q] } of [left, right]) {
    if (!raw.every((o, i) => differenceFits(o.value, at(forms[i] ?? target, [dir * p, q])))) return null;
  }
  const test = signedPoleCut(x, dir, pole, left, right);
  const cert = { dir, pole, left, right, test };
  return { ...cert, reason: signedPoleReason(x, dir, interval, signs, cert) };
}

export function signedCrossing(working, raw, rootSigns) {
  if (!signedInput(working, rootSigns) || !signedInput(raw, rootSigns)) return null;
  const x = variableOf(working);
  if (!x) return null;
  const forms = working.map(o => linear(o.value, x));
  if (forms.includes(null)) return null;
  const target = forms.pop();
  let dir;
  for (const [i, [a, b, c, d]] of forms.entries()) {
    if (c || !d || (!a && b * d < 0n)) return null;
    if (!a) continue;
    const slope = BigInt(rootSigns[i]) * a * d;
    dir ??= slope < 0n ? -1n : 1n;
    if (dir * slope < 0n) return null;
  }
  if (!dir) return null;
  const interval = signedInterval(forms, dir), { lower, upper } = interval;
  if (lower && upper && before(upper, lower)) return null;
  const [A, B, C, D] = target, determinant = dir * (A * D - B * C);
  if ((!C && !D) || determinant > 0n || (C && !determinant)) return null;
  const pole = C && ratio(-D, dir * C);
  if (pole && (!lower || before(lower, pole)) && (!upper || before(pole, upper))) {
    return signedPoleCrossing(x, dir, interval, pole, forms, target, raw, rootSigns);
  }

  for (const point of signedPoints(forms, dir, interval)) {
    if ((lower && before(point, lower)) || (upper && before(upper, point))) continue;
    const anchor = signedAnchor(forms, target, dir, rootSigns, point);
    if (!anchor) continue;
    const { roots, value } = anchor;
    if (!raw.every((o, i) => differenceFits(o.value, i < roots.length ? square(roots[i]) : value))) return null;
    const test = cutText(x, dir, point);
    const reason = signedReason(x, dir, interval, pole, determinant, rootSigns, point, roots, value, test);
    return { dir, point, roots, test, reason };
  }
  return null;
}

function signedKeys(witness, keys) {
  requireCrossing(witness && typeof witness === "object" && Reflect.ownKeys(witness).length === keys.length &&
    keys.every(key => Object.hasOwn(witness, key)));
}

function verifySignedEdge(bounds, fields, signs, value, side) {
  for (const [i, [p, q]] of bounds.entries()) {
    requireCrossing(q <= 1n << 32n && !(q & (q - 1n)));
    const [a, b] = fields[i], scaled = a * q * q;
    // Square against the exact field, not the search's rounded square root.
    requireCrossing(side * BigInt(signs[i]) > 0n ? p * p <= scaled / b : p * p >= (scaled + b - 1n) / b);
  }
  requireCrossing(strictEdge(signedSum(bounds, signs), value, side));
}

export function signedCrossingReplay(operands, rootSigns, crossing, ops, column) {
  requireCrossing(signedInput(operands, rootSigns) && crossing);
  const x = variableOf(operands), dir = crossing.dir, last = operands.length - 1;
  requireCrossing(x && (dir === 1n || dir === -1n));
  const forms = operands.map(o => replayForm(o.value, x, ops));
  const target = forms.pop(), [A, B, C, D] = target, determinant = dir * (A * D - B * C);
  requireCrossing((C || D) && determinant <= 0n && (!C || determinant));
  requireCrossing(forms.some(([a]) => a) && forms.every(([a, b, c, d], i) =>
    !c && d && (a ? BigInt(rootSigns[i]) * dir * a * d > 0n : b * d >= 0n)));
  // Detect interiority from the original fractions' checked extensions,
  // independently of the search interval and any claimed branch count.
  const zero = C && ratio(-D, C), pole = zero && [dir * zero[0], zero[1]];
  const interior = pole && forms.every(form => !form[0] || at(form, zero)[0] > 0n);
  const interval = signedInterval(forms, dir);
  const cut = ([p, q]) => column(ops.add(term(dir * q, x), term(p), -1n));
  const domains = [];
  function branch(witness, side) {
    const edge = side && witness && Object.hasOwn(witness, "bounds");
    if (side) {
      signedKeys(witness, ["point", edge ? "bounds" : "roots"]);
      requireCrossing(!(edge ? "roots" in witness : "bounds" in witness));
    }
    const point = readPair(witness.point, false), [p, q] = point;
    if (side) requireCrossing(side > 0n ? before(point, pole) : before(pole, point));
    const original = [dir * p, q], value = at(target, original);
    const fields = forms.map(form => at(form, original));
    const list = edge ? witness.bounds : witness.roots;
    requireCrossing(value && fields.every(pair => pair && pair[0] >= 0n) && Array.isArray(list) && list.length === last);
    const roots = forms.map((_, i) => readPair(list[i], true));
    if (edge) {
      const endpoint = side > 0n ? interval.lower : interval.upper;
      requireCrossing(endpoint && same(point, endpoint));
      verifySignedEdge(roots, fields, rootSigns, value, side);
    } else {
      const sum = signedSum(roots, rootSigns);
      requireCrossing(sum && same(sum, value) && roots.every((root, i) => same(square(root), fields[i])));
    }
    if (!side) {
      const test = cutText(x, dir, point);
      requireCrossing(crossing.test === test &&
        crossing.reason === signedReason(x, dir, interval, pole, determinant, rootSigns, point, roots, value, test));
    }
    // Use the actual rational fields at the edge, never the outward bounds.
    const index = cut(point);
    const differences = operands.map(({ value: raw }, i) => {
      const field = fields[i] ?? value;
      requireCrossing(differenceFits(raw, field));
      const [a, b] = field, d = domains[i]?.[0] ?? column(raw.denominator);
      const n = column(ops.add(ops.multiply(raw.numerator, term(b)), ops.multiply(raw.denominator, term(a)), -1n));
      domains[i] ??= [d, ...(raw.guardPolynomials ?? []).map(column)];
      const direction = i === last ? (determinant ? -1 : 0) : (forms[i][0] ? rootSigns[i] : 0);
      return { n, d, domain: domains[i], direction };
    });
    return signs => {
      const order = signs[index];
      requireCrossing(order === 0 || (edge ? order === Number(side) : order === 1 || order === -1));
      for (const { n, d, domain, direction } of differences) {
        for (const k of domain) requireCrossing(signs[k] === 1 || signs[k] === -1);
        requireCrossing(signs[n] === direction * order * signs[d]);
      }
      return edge ? Number(side) : order;
    };
  }
  if (!interior) {
    signedKeys(crossing, ["dir", "point", "roots", "test", "reason"]);
    return branch(crossing, 0n);
  }
  signedKeys(crossing, ["dir", "pole", "left", "right", "test", "reason"]);
  requireCrossing(same(readPair(crossing.pole, false), pole));
  const split = cut(pole), left = branch(crossing.left, 1n), right = branch(crossing.right, -1n);
  requireCrossing(crossing.test === signedPoleCut(x, dir, pole, crossing.left, crossing.right) &&
    crossing.reason === signedPoleReason(x, dir, interval, rootSigns, crossing));
  return signs => {
    requireCrossing(signs[split] === 1 || signs[split] === -1);
    return signs[split] < 0 ? left(signs) : right(signs);
  };
}
