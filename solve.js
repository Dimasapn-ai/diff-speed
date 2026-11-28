// Fast exact reimplementation of makefun-diff 1.0.0's diffPatch.
//
// The output rule (from the reference's header) is reproduced exactly:
// lines are cut after every "\n" (a "\r" belongs to its line, a trailing
// line without "\n" is a line too, lines compare code unit for code unit
// including the newline); the common prefix and then the common suffix of
// what is left are kept; between them Myers's greedy furthest-reaching
// search runs with the deletion winning ties, no edge pruning, and full
// snakes; the patch is the header line plus hunks with 3 lines of context,
// change runs listing deletions before insertions, and "%" after a line
// that ends its text without a newline.
//
// What is faster here than the reference:
//  - lines are interned to small integer ids once, so every equality test
//    in the search is an integer compare;
//  - snakes are answered in O(1) by a suffix-array + Kasai LCP + sparse
//    table RMQ built over the two middle token arrays, instead of walking
//    line by line for every (d, k) step;
//  - the search itself keeps V in two Int32Arrays (no path objects, no
//    linked lists, no per-step allocation), and the trace is one flat
//    Int32Array of V snapshots used by a backtrack that re-derives each
//    step's choice from the stored predecessor row with the same rule.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** Cut a text into lines after every "\n"; the last line may lack one.
 *  Returns the line strings and their interned integer ids in one pass. */
function tokenize(text, map) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = last + (parts[last] !== '' ? 1 : 0);
  const lines = new Array(count);
  const ids = new Int32Array(count);
  let w = 0;
  for (let i = 0; i < last; i++) {
    const line = parts[i] + '\n';
    lines[w] = line;
    let id = map.get(line);
    if (id === undefined) { id = map.size + 1; map.set(line, id); }
    ids[w++] = id;
  }
  if (parts[last] !== '') {
    const line = parts[last];
    lines[w] = line;
    let id = map.get(line);
    if (id === undefined) { id = map.size + 1; map.set(line, id); }
    ids[w++] = id;
  }
  return { lines, ids };
}

/** Suffix array of an Int32Array over a small integer alphabet (doubling + radix sort). */
function suffixArray(s) {
  const n = s.length;
  const sa = new Int32Array(n);
  const rank = new Int32Array(n);
  const tmp = new Int32Array(n);
  let maxv = 0;
  for (let i = 0; i < n; i++) { rank[i] = s[i]; if (s[i] > maxv) maxv = s[i]; }
  const cnt = new Int32Array(Math.max(maxv + 2, n + 2));
  // initial counting sort by single symbol
  cnt.fill(0, 0, maxv + 1);
  for (let i = 0; i < n; i++) cnt[rank[i]]++;
  let sum = 0;
  for (let i = 0; i <= maxv; i++) { const t = cnt[i]; cnt[i] = sum; sum += t; }
  for (let i = 0; i < n; i++) sa[cnt[rank[i]]++] = i;
  tmp[sa[0]] = 0;
  let r = 0;
  for (let i = 1; i < n; i++) tmp[sa[i]] = (rank[sa[i]] === rank[sa[i - 1]] ? r : ++r);
  rank.set(tmp);
  const sa2 = new Int32Array(n);
  for (let k = 1; r < n - 1; k <<= 1) {
    // sort by second key then first key (counting sort, key -1 sorts first)
    const size = r + 2; // keys shifted by +1: 0 = past-the-end, 1..r+1
    cnt.fill(0, 0, size + 1);
    for (let i = 0; i < n; i++) { const key = i + k < n ? rank[i + k] + 1 : 0; cnt[key]++; }
    sum = 0;
    for (let i = 0; i <= size; i++) { const t = cnt[i]; cnt[i] = sum; sum += t; }
    for (let i = 0; i < n; i++) { const idx = sa[i]; const key = idx + k < n ? rank[idx + k] + 1 : 0; sa2[cnt[key]++] = idx; }
    cnt.fill(0, 0, size + 1);
    for (let i = 0; i < n; i++) cnt[rank[i] + 1]++;
    sum = 0;
    for (let i = 0; i <= size; i++) { const t = cnt[i]; cnt[i] = sum; sum += t; }
    for (let i = 0; i < n; i++) { const idx = sa2[i]; const key = rank[idx] + 1; sa[cnt[key]++] = idx; }
    tmp[sa[0]] = 0;
    r = 0;
    for (let i = 1; i < n; i++) {
      const a = sa[i], b = sa[i - 1];
      const a1 = rank[a], b1 = rank[b];
      const a2 = a + k < n ? rank[a + k] : -1;
      const b2 = b + k < n ? rank[b + k] : -1;
      tmp[a] = (a1 === b1 && a2 === b2) ? r : ++r;
    }
    rank.set(tmp);
  }
  return { sa, rank };
}

/**
 * An O(1) longest-common-prefix oracle between a suffix of `a` and a
 * suffix of `b`, from the suffix array of a ++ [0] ++ b.
 */
function buildLcp(a, b) {
  const n = a.length, m = b.length;
  const size = n + 1 + m;
  const s = new Int32Array(size);
  s.set(a, 0);
  s[n] = 0;
  s.set(b, n + 1);
  const { sa, rank } = suffixArray(s);
  // Kasai: h[rank[i]] = lcp of suffix i with the suffix ranked just before it.
  const h = new Int32Array(size);
  let k = 0;
  for (let i = 0; i < size; i++) {
    const rk = rank[i];
    if (rk === 0) continue;
    const j = sa[rk - 1];
    while (i + k < size && j + k < size && s[i + k] === s[j + k]) k++;
    h[rk] = k;
    if (k > 0) k--;
  }
  // Sparse table for RMQ-min over h.
  const logs = new Int32Array(size + 1);
  for (let i = 2; i <= size; i++) logs[i] = logs[i >> 1] + 1;
  const levels = logs[size] + 1;
  const st = new Array(levels);
  st[0] = h;
  for (let lev = 1; lev < levels; lev++) {
    const prev = st[lev - 1];
    const cur = new Int32Array(size);
    const span = 1 << lev, half = span >> 1;
    for (let i = 0; i + span <= size; i++) cur[i] = Math.min(prev[i], prev[i + half]);
    st[lev] = cur;
  }
  const rankB = n + 1;
  return (x, y) => {
    if (x >= n || y >= m) return 0;
    let ra = rank[x];
    let rb = rank[rankB + y];
    if (ra > rb) { const t = ra; ra = rb; rb = t; }
    // min of h[ra+1 .. rb]
    const lo = ra + 1, hi = rb;
    const lev = logs[hi - lo + 1];
    const span = 1 << lev;
    const v = Math.min(st[lev][lo], st[lev][hi - span + 1]);
    const cap = Math.min(n - x, m - y);
    return v < cap ? v : cap;
  };
}

/**
 * The edit runs of the middle slices a (old) and b (new) under the
 * reference's Myers rule, as [{kind, count}] with kind KEEP/DELETE/INSERT.
 */
function editRuns(a, b) {
  const n = a.length, m = b.length;
  if (n === 0) return m === 0 ? [] : [{ kind: INSERT, count: m }];
  if (m === 0) return [{ kind: DELETE, count: n }];
  // The LCP oracle is built lazily: most snakes are short and are walked
  // directly on the id arrays; only a snake that outwalks WALK steps pays
  // for the suffix array, and every later long snake reuses it.
  const WALK = 24;
  let lcp = null;
  const snake = (x, y) => {
    let s = 0;
    const cap = Math.min(n - x, m - y);
    while (s < cap && s < WALK && a[x + s] === b[y + s]) s++;
    if (s === WALK && s < cap) {
      if (lcp === null) lcp = buildLcp(a, b);
      s += lcp(x + s, y + s);
    }
    return s;
  };
  const maxD = n + m;
  const off = maxD + 1;
  const NEG = -1000000000;
  let vPrev = new Int32Array(2 * maxD + 3).fill(NEG);
  let vCur = new Int32Array(2 * maxD + 3).fill(NEG);

  // One forward pass, storing each row of V as its own trace row: row d
  // holds diagonals -d..d (step 2) at row[(k+d)/2]. Rows are appended as
  // the search goes, so no second pass is needed.
  const traceRows = [];
  let D = -1;
  {
    const x = snake(0, 0);
    vPrev[off] = x;
    traceRows.push(Int32Array.of(x));
    if (x >= n && x >= m) D = 0;
  }
  for (let d = 1; D < 0 && d <= maxD; d++) {
    const row = new Int32Array(d + 1);
    let idx = off - d;
    for (let k = -d, j = 0; k <= d; k += 2, j++, idx += 2) {
      // Candidates from the previous row: a deletion extends diagonal
      // k-1 by one old line, an insertion extends diagonal k+1 by one
      // new line. Unreached diagonals hold NEG (< 0); a move past either
      // text's end is no candidate. The deletion wins ties.
      const vd = vPrev[idx - 1];
      const vi = vPrev[idx + 1];
      let x0 = -1;
      if (vd >= 0 && vd < n) x0 = vd + 1;
      if (vi >= 0 && vi - (k + 1) < m && vi > x0) x0 = vi;
      let x = NEG;
      if (x0 >= 0) {
        const y0 = x0 - k;
        x = x0;
        // Almost every step lands on differing lines: only then pay
        // for the snake walk.
        if (x0 < n && y0 < m && a[x0] === b[y0]) x = x0 + snake(x0, y0);
      }
      vCur[idx] = x;
      row[j] = x;
      if (x >= n && x - k >= m) { D = d; break; }
    }
    traceRows.push(row);
    const t = vPrev; vPrev = vCur; vCur = t;
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');
  if (D === 0) return [{ kind: KEEP, count: n }];

  // Backtrack from (n, m), re-deriving each choice from the stored rows.
  const rev = []; // segments in reverse order: {kind, count}
  let x = n, y = m;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const prevRow = traceRows[d - 1];
    const getV = (kk) => prevRow[(kk + d - 1) / 2];
    const canDel = k > -d && getV(k - 1) >= 0 && getV(k - 1) < n;
    const canIns = k < d && getV(k + 1) >= 0 && getV(k + 1) - (k + 1) < m;
    let byDel;
    if (canDel && canIns) byDel = getV(k - 1) + 1 >= getV(k + 1);
    else byDel = canDel;
    const prevK = byDel ? k - 1 : k + 1;
    const prevX = getV(prevK);
    const prevY = prevX - prevK;
    const snake = x - (byDel ? prevX + 1 : prevX);
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: byDel ? DELETE : INSERT, count: 1 });
    x = prevX; y = prevY;
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  rev.reverse();
  // Merge neighbouring runs of one kind.
  const runs = [];
  for (const seg of rev) {
    const lastRun = runs[runs.length - 1];
    if (lastRun && lastRun.kind === seg.kind) lastRun.count += seg.count;
    else runs.push({ kind: seg.kind, count: seg.count });
  }
  return runs;
}

/** A line as the patch writes it, with "%\n" after a line lacking its newline. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** The patch of input.old into input.new, byte-identical to the reference's. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const ta = tokenize(input.old, map);
  const tb = tokenize(input.new, map);
  const aIds = ta.ids, bIds = tb.ids;
  const aLines = ta.lines, bLines = tb.lines;
  const n = aIds.length, m = bIds.length;

  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const midA = aIds.subarray(prefix, n - suffix);
  const midB = bIds.subarray(prefix, m - suffix);
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of editRuns(midA, midB)) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // Change runs between kept lines.
  const changes = [];
  let o = 0, p = 0, deleted = 0, inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // Hunks: change runs at most 2*CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}
