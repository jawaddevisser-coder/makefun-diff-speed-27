// A fast drop-in for makefun-diff 1.0.0.
//
// The same patch, by the same rule the house states in its header: lines are
// cut after every "\n"; the common prefix is kept, then the common suffix of
// what is left; between them Myers's greedy search, which on each diagonal
// keeps the path furthest into the old text and takes the deletion when a
// deletion and an insertion reach the same point, never moves past either
// text's end, prunes no edge diagonal, and follows every run of equal lines
// as far as it goes; the first path to reach both ends is the script. The
// patch is then written with up to 3 kept lines of context around each run
// of changes, runs at most 6 kept lines apart sharing a hunk, deletions
// before insertions, and a "%" line after a line that ends its text with no
// newline. Identical texts are the header line alone.
//
// How this one is faster: the house code keeps, for every diagonal at every
// depth, a path object with a linked list of its whole history, and builds a
// new one at every step. This one keeps no history at all while searching:
// each line is interned once to a small integer (equal lines share one id,
// so the search compares integers), and the search records only, per depth,
// the furthest old position reached on each diagonal, in one flat Uint32Array
// reused across cases. The script is recovered afterwards by walking that
// trace backwards, re-deciding each step with the same rule the forward
// search used, so the script it recovers is the same one the house search
// would have kept.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** A diagonal with no path at this depth: the largest uint32, so the bounds checks below fail for it on their own. */
const NO = 0xFFFFFFFF;

/** Run kinds: kept, deleted, inserted. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * The trace of one search: depth d's diagonals live at flat indices
 * base(d) + k + d, base(d) = d * (d + 2), with two guard slots holding NO
 * between one depth's diagonals and the next, so a read just past either
 * end of a depth's diagonals finds NO instead of another depth's value.
 * (Depth d's diagonals span base(d) .. base(d) + 2d; the reads at depth d
 * reach one slot past each end of depth d - 1, which is exactly where the
 * guards sit.) The guards are written when their depth is first reached,
 * never by filling the buffer, and one buffer is kept and grown as needed,
 * so no search allocates.
 */
let traceBuf = new Uint32Array(1 << 25);

/** Make sure the trace buffer holds the diagonals up to depth maxD, growing by doubling and keeping what it holds. */
function ensureTrace(maxD) {
  const need = (maxD + 2) * (maxD + 2);
  if (need <= traceBuf.length) return;
  let size = traceBuf.length;
  while (size < need) size *= 2;
  const grown = new Uint32Array(size);
  grown.set(traceBuf);
  traceBuf = grown;
}

/**
 * The runs of the edit script of the middle region (A's N lines against
 * B's M lines, compared by their interned ids; A[N] and B[M] are sentinels
 * that differ from every id and from each other, so a snake stops at
 * either text's end with no bounds check), in order, each [kind, count].
 */
function middleRuns(A, B, N, M) {
  let V = traceBuf;
  // Depth 0: the snake from the first lines of the region.
  let fx = 0;
  let fy = 0;
  while (A[fx] === B[fy]) {
    fx++;
    fy++;
  }
  V[0] = fx;
  let D = -1;
  let kEnd = 0;
  if (fx === N && fy === M) {
    D = 0;
  } else {
    for (let d = 1; d <= N + M; d++) {
      // The trace grows with the depth actually reached, never to N + M up front.
      ensureTrace(d);
      V = traceBuf;
      const prevBase = (d - 1) * (d + 1);
      const curBase = d * (d + 2);
      // The two guards before this depth's diagonals: the reads at this
      // depth reach one slot past each end of depth d - 1, which is here.
      V[curBase - 2] = NO;
      V[curBase - 1] = NO;
      let done = false;
      // One diagonal's insertion candidate is the next diagonal's deletion
      // candidate two steps on, so each step reads one new value and
      // carries the other; the write and read indices walk by 2 as well.
      let aCur = V[prevBase - 2];
      let bPrev = V[prevBase];
      let ri = prevBase + 2;
      let wi = curBase;
      for (let k = -d; k <= d; k += 2) {
        // The deletion's path comes from diagonal k - 1, the insertion's
        // from diagonal k + 1, both at depth d - 1. A move past the end of
        // either text is no candidate (NO fails both bounds on its own).
        const xDelPrev = aCur;
        const xInsPrev = bPrev;
        const canDel = xDelPrev < N;
        const canIns = xInsPrev - k <= M;
        if (!canDel && !canIns) {
          V[wi] = NO;
        } else {
          // Whichever move reaches further into the old text; the deletion
          // when both reach the same point.
          const afterDel = canDel ? xDelPrev + 1 : -1;
          const afterIns = canIns ? xInsPrev : -1;
          let x = afterDel >= afterIns ? afterDel : afterIns;
          let y = x - k;
          while (A[x] === B[y]) {
            x++;
            y++;
          }
          V[wi] = x;
          if (x === N && y === M) {
            D = d;
            kEnd = k;
            done = true;
            break;
          }
        }
        aCur = bPrev;
        bPrev = V[ri];
        ri += 2;
        wi += 2;
      }
      if (done) break;
    }
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the trace backwards. At each depth the step is re-decided from the
  // trace with the same rule the forward search used, so the recovered
  // script is the forward search's own. The snake of a step is whatever the
  // path advanced past its move. The steps are recorded in reverse, kind
  // and count in two flat arrays, then reversed and merged.
  const revKind = new Int32Array(2 * D + 2);
  const revCount = new Int32Array(2 * D + 2);
  let revLen = 0;
  let x = V[D * (D + 2) + kEnd + D];
  let k = kEnd;
  for (let d = D; d >= 1; d--) {
    const prevBase = (d - 1) * (d + 1);
    const xDelPrev = V[prevBase + k + d - 2];
    const xInsPrev = V[prevBase + k + d];
    const canDel = xDelPrev < N;
    const canIns = xInsPrev - k <= M;
    const afterDel = canDel ? xDelPrev + 1 : -1;
    const afterIns = canIns ? xInsPrev : -1;
    let xBefore;
    let move;
    if (afterDel >= afterIns) {
      xBefore = afterDel;
      move = DELETE;
    } else {
      xBefore = afterIns;
      move = INSERT;
    }
    const kept = x - xBefore;
    if (kept > 0) {
      revKind[revLen] = KEEP;
      revCount[revLen] = kept;
      revLen++;
    }
    revKind[revLen] = move;
    revCount[revLen] = 1;
    revLen++;
    x = move === DELETE ? xDelPrev : xInsPrev;
    k = move === DELETE ? k - 1 : k + 1;
  }
  const kept0 = V[0];
  if (kept0 > 0) {
    revKind[revLen] = KEEP;
    revCount[revLen] = kept0;
    revLen++;
  }

  const runs = [];
  for (let i = revLen - 1; i >= 0; i--) {
    const kind = revKind[i];
    const count = revCount[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, parts, i) {
  return i < parts.length - 1 ? op + parts[i] + '\n' : op + parts[i] + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }

  // Split both texts into lines. A line is interned by its text without the
  // newline, plus one bit for whether it ends in one (only the last line of
  // a text can lack it), so equal lines share one id and the search
  // compares integers. The shared map gives one id per distinct line.
  const aParts = input.old.split('\n');
  const bParts = input.new.split('\n');
  const n = aParts[aParts.length - 1] === '' ? aParts.length - 1 : aParts.length;
  const m = bParts[bParts.length - 1] === '' ? bParts.length - 1 : bParts.length;
  const ids = new Map();
  let nextId = 0;
  const aIds = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = aParts[i];
    let j = ids.get(s);
    if (j === undefined) {
      j = nextId++;
      ids.set(s, j);
    }
    aIds[i] = j * 2 + (i < aParts.length - 1 ? 0 : 1);
  }
  const bIds = new Int32Array(m);
  for (let i = 0; i < m; i++) {
    const s = bParts[i];
    let j = ids.get(s);
    if (j === undefined) {
      j = nextId++;
      ids.set(s, j);
    }
    bIds[i] = j * 2 + (i < bParts.length - 1 ? 0 : 1);
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  // The middle region's ids, copied with a sentinel past each end, so the
  // search's snakes stop at either end with no bounds check.
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  const A = new Int32Array(N + 1);
  const B = new Int32Array(M + 1);
  A.set(aIds.subarray(prefix, prefix + N));
  B.set(bIds.subarray(prefix, prefix + M));
  A[N] = -1;
  B[M] = -2;

  // The runs of the whole script: the prefix, the middle region's, the suffix.
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  pushRun(KEEP, prefix);
  if (N > 0 || M > 0) {
    for (const r of middleRuns(A, B, N, M)) pushRun(r[0], r[1]);
  }
  pushRun(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r[0] === KEEP) {
      o += r[1];
      p += r[1];
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r[0] === DELETE) {
      c.dels += r[1];
      o += r[1];
      deleted += r[1];
    } else {
      c.ins += r[1];
      p += r[1];
      inserted += r[1];
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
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
      for (; at < c.o; at++) out.push(written('=', aParts, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aParts, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bParts, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aParts, at));
  }
  return out.join('');
}
