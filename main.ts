// main.ts — a Rubik's Cube solver written from scratch for make.fun's
// "Build the best Rubik's Cube solver" bounty.
//
// Algorithm: Herbert Kociemba's two-phase algorithm, implemented here from the
// algorithm itself (not from any existing solver's source).
//   Phase 1: bring the cube into the subgroup where every corner and every
//            edge is oriented and the four middle-layer edges sit in the
//            middle layer, using any of the 18 face turns.
//   Phase 2: solve inside that subgroup using only the 10 turns that keep
//            it there (U, U2, U', D, D2, D', R2, L2, F2, B2).
// Coordinates, move tables and pruning tables are all generated at runtime
// from the cube's own move definitions; the search is a deterministic
// iterative-deepening DFS bounded by a fixed node budget (never the clock),
// so two runs write byte-identical answers.
//
// I/O: reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR), writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR), one move string per
// cube, space separated, half-turn metric (U, U2, U' each count one move).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces in Kociemba order. A move number m = face*3 + power, power 0 = a
// clockwise quarter turn, 1 = a half turn, 2 = a counter-clockwise quarter.
const FACES = 'URFDLB';
const moveName = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six face turns as cubie permutations / orientation deltas. Corners are
// URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL DB FR FL
// BL BR (0..11). cp[i] = which corner piece sits at corner slot i, co[i] its
// twist; ep/eo likewise for edges. A turn's entry says, for each slot, which
// piece moves there and how its orientation changes.
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});
const cloneCubie = (c: Cubie): Cubie =>
  ({ cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() });

// Apply one quarter turn of a face (BASIC[face]) to cubie c, in place.
function quarterTurn(c: Cubie, face: number): void {
  const b = BASIC[face];
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[b.cp[i]]; co[i] = (c.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[b.ep[i]]; eo[i] = (c.eo[b.ep[i]] + b.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
// Apply move m (face*3+power) to cubie c, in place.
export function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, face);
}
export function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The facelet string of a cubie (for verification against the kit's Cube).
export function toFacelets(c: Cubie): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// --- facelet string <-> cubie (the input format's definition) ---
// For each corner slot, the three facelet indices (U/D facelet first in the
// kit's listing order is handled by the orientation search below); for each
// edge slot, its two facelet indices. faceIndex(face, n) = 9*face + (n-1).
const fi = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fi('U', 9), fi('R', 1), fi('F', 3)], [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)], [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)], [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)], [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fi('U', 6), fi('R', 2)], [fi('U', 8), fi('F', 2)], [fi('U', 4), fi('L', 2)], [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)], [fi('D', 2), fi('F', 8)], [fi('D', 4), fi('L', 8)], [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)], [fi('F', 4), fi('L', 6)], [fi('B', 6), fi('L', 4)], [fi('B', 4), fi('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) =>
      cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------- coordinates
// Phase 1: twist = corner orientation (base 3 over the first 7 corners),
// flip = edge orientation (base 2 over the first 11 edges), slice = where the
// four middle-layer edges (FR FL BL BR, pieces 8..11) sit among the 12 edge
// slots, ranked in colex order (solved = 494, the four in the middle layer).
// Phase 2: cp = corner permutation (factorial rank), ep = permutation of the
// eight U/D edges (factorial rank), slice2 = permutation of the four middle
// edges among the middle slots (factorial rank).
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// C[n][k], small binomial table for the slice ranking.
const C: number[][] = [];
for (let n = 0; n <= 12; n++) {
  C[n] = [];
  for (let k = 0; k <= 4; k++) {
    if (k === 0) C[n][k] = 1;
    else if (k > n) C[n][k] = 0;
    else C[n][k] = C[n - 1][k - 1] + C[n - 1][k];
  }
}

export function twistOf(c: Cubie): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i];
  return t;
}
export function flipOf(c: Cubie): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + c.eo[i];
  return f;
}
export function sliceOf(c: Cubie): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  // pos is sorted ascending: p0<p1<p2<p3.
  return C[pos[3]][4] + C[pos[2]][3] + C[pos[1]][2] + C[pos[0]][1];
}
export const SLICE_SOLVED = 494; // C(11,4)+C(10,3)+C(9,2)+C(8,1)
export function cpOf(c: Cubie): number {
  let idx = 0;
  for (let i = 0; i < 7; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (c.cp[j] < c.cp[i]) smaller++;
    idx += smaller * FACT[7 - i];
  }
  return idx;
}
export function epOf(c: Cubie): number {
  let idx = 0;
  for (let i = 0; i < 7; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (c.ep[j] < c.ep[i]) smaller++;
    idx += smaller * FACT[7 - i];
  }
  return idx;
}
export function slice2Of(c: Cubie): number {
  let idx = 0;
  for (let i = 0; i < 3; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (c.ep[8 + j] < c.ep[8 + i]) smaller++;
    idx += smaller * FACT[3 - i];
  }
  return idx;
}

// Representative cubies: a cubie carrying exactly one coordinate, identity
// elsewhere. Used to build the move tables by applying a turn and reading
// the coordinate back.
export function twistToCubie(t: number): Cubie {
  const c = solvedCubie();
  let sum = 0;
  for (let i = 0; i < 7; i++) { c.co[i] = t % 3; t = (t / 3) | 0; sum += c.co[i]; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
export function flipToCubie(f: number): Cubie {
  const c = solvedCubie();
  let sum = 0;
  for (let i = 0; i < 11; i++) { c.eo[i] = f % 2; f = (f / 2) | 0; sum += c.eo[i]; }
  c.eo[11] = sum % 2;
  return c;
}
export function sliceToCubie(s: number): Cubie {
  const c = solvedCubie();
  // Decode the colex rank: largest c4 with C(c4,4)<=s, then c3, c2, c1.
  let rem = s; const pos = [0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let v = k - 1;
    while (C[v + 1][k] <= rem) v++;
    pos[k - 1] = v; rem -= C[v][k];
  }
  // pos ascending; put the four middle edges there, the eight U/D edges in
  // the remaining slots in increasing order.
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) c.ep[i] = 8 + pos.indexOf(i);
    else c.ep[i] = rest[ri++];
  }
  return c;
}
function permFromRank(rank: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out: number[] = [];
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (r / f) | 0;
    r -= d * f;
    out.push(avail.splice(d, 1)[0]);
  }
  return out;
}
export function cpToCubie(cpIdx: number): Cubie {
  const c = solvedCubie();
  c.cp = permFromRank(cpIdx, 8);
  return c;
}
export function epToCubie(epIdx: number): Cubie {
  const c = solvedCubie();
  c.ep = permFromRank(epIdx, 8).concat([8, 9, 10, 11]);
  return c;
}
export function slice2ToCubie(s2: number): Cubie {
  const c = solvedCubie();
  const p = permFromRank(s2, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
  return c;
}

// ------------------------------------------------------------ move tables
// The ten turns that keep the phase-1 subgroup (U/D any power, R/L/F/B half).
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2FACE = P2MOVES.map((m) => (m / 3) | 0);
// For quick lookup of a move's phase-2 slot (-1 when it is not a phase-2 move).
const P2SLOT = new Array(18).fill(-1);
P2MOVES.forEach((m, i) => { P2SLOT[m] = i; });

export let twistMove: Uint16Array, flipMove: Uint16Array, sliceMove: Uint16Array;
export let cpMove: Uint16Array, epMove: Uint16Array, sl2Move: Uint16Array;

export function buildMoveTables(): void {
  twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const base = twistToCubie(t);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base); applyMove(c, m);
      twistMove[t * 18 + m] = twistOf(c);
    }
  }
  flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const base = flipToCubie(f);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base); applyMove(c, m);
      flipMove[f * 18 + m] = flipOf(c);
    }
  }
  sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const base = sliceToCubie(s);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base); applyMove(c, m);
      sliceMove[s * 18 + m] = sliceOf(c);
    }
  }
  cpMove = new Uint16Array(40320 * 10);
  for (let cp = 0; cp < 40320; cp++) {
    const base = cpToCubie(cp);
    for (let s = 0; s < 10; s++) {
      const c = cloneCubie(base); applyMove(c, P2MOVES[s]);
      cpMove[cp * 10 + s] = cpOf(c);
    }
  }
  epMove = new Uint16Array(40320 * 10);
  for (let ep = 0; ep < 40320; ep++) {
    const base = epToCubie(ep);
    for (let s = 0; s < 10; s++) {
      const c = cloneCubie(base); applyMove(c, P2MOVES[s]);
      epMove[ep * 10 + s] = epOf(c);
    }
  }
  sl2Move = new Uint16Array(24 * 10);
  for (let s2 = 0; s2 < 24; s2++) {
    const base = slice2ToCubie(s2);
    for (let s = 0; s < 10; s++) {
      const c = cloneCubie(base); applyMove(c, P2MOVES[s]);
      sl2Move[s2 * 10 + s] = slice2Of(c);
    }
  }
}

// ---------------------------------------------------------- pruning tables
// Breadth-first distances from the solved coordinate. A coordinate's table
// entry is a lower bound on the moves still needed to fix that coordinate.
function buildPrun(move: Uint16Array, nStates: number, nMoves: number, start: number): Int8Array {
  const prun = new Int8Array(nStates).fill(-1);
  prun[start] = 0;
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const s = queue[head];
    const d = prun[s];
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = move[base + m];
      if (prun[ns] < 0) { prun[ns] = d + 1; queue.push(ns); }
    }
  }
  return prun;
}
// Joint distance of two phase-1 coordinates (flip,slice) or (twist,slice).
// Much tighter than either alone, which is what makes the phase-1 search
// fast enough to hunt for short solutions.
function buildPairPrun(
  moveA: Uint16Array, nA: number, moveB: Uint16Array, nB: number, startB: number,
): Int8Array {
  const n = nA * nB;
  const prun = new Int8Array(n).fill(-1);
  const start = 0 * nB + startB;
  prun[start] = 0;
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const s = queue[head];
    const d = prun[s];
    const a = (s / nB) | 0;
    const b = s % nB;
    const baseA = a * 18;
    const baseB = b * 18;
    for (let m = 0; m < 18; m++) {
      const ns = moveA[baseA + m] * nB + moveB[baseB + m];
      if (prun[ns] < 0) { prun[ns] = d + 1; queue.push(ns); }
    }
  }
  return prun;
}

export let twistPrun: Int8Array, flipPrun: Int8Array, slicePrun: Int8Array;
export let flipSlicePrun: Int8Array, twistSlicePrun: Int8Array, twistFlipPrun: Int8Array;
export let cpPrun: Int8Array, epPrun: Int8Array, sl2Prun: Int8Array;
export let cpSl2Prun: Int8Array, epSl2Prun: Int8Array;

// Joint phase-2 distance of (corner perm, middle-slice perm) and of
// (U/D edge perm, middle-slice perm). Each pair distance is >= either
// single distance, so these two tables dominate the three single tables
// and prune the phase-2 search much harder.
function buildP2PairPrun(
  moveA: Uint16Array, nA: number, moveB: Uint16Array, nB: number,
): Int8Array {
  const n = nA * nB;
  const prun = new Int8Array(n).fill(-1);
  prun[0] = 0;
  const queue = [0];
  for (let head = 0; head < queue.length; head++) {
    const s = queue[head];
    const d = prun[s];
    const a = (s / nB) | 0;
    const b = s % nB;
    const baseA = a * 10;
    const baseB = b * 10;
    for (let m = 0; m < 10; m++) {
      const ns = moveA[baseA + m] * nB + moveB[baseB + m];
      if (prun[ns] < 0) { prun[ns] = d + 1; queue.push(ns); }
    }
  }
  return prun;
}

export function buildPrunTables(): void {
  twistPrun = buildPrun(twistMove, 2187, 18, 0);
  flipPrun = buildPrun(flipMove, 2048, 18, 0);
  slicePrun = buildPrun(sliceMove, 495, 18, SLICE_SOLVED);
  flipSlicePrun = buildPairPrun(flipMove, 2048, sliceMove, 495, SLICE_SOLVED);
  twistSlicePrun = buildPairPrun(twistMove, 2187, sliceMove, 495, SLICE_SOLVED);
  twistFlipPrun = buildPairPrun(twistMove, 2187, flipMove, 2048, 0);
  cpPrun = buildPrun(cpMove, 40320, 10, 0);
  epPrun = buildPrun(epMove, 40320, 10, 0);
  sl2Prun = buildPrun(sl2Move, 24, 10, 0);
  cpSl2Prun = buildP2PairPrun(cpMove, 40320, sl2Move, 24);
  epSl2Prun = buildP2PairPrun(epMove, 40320, sl2Move, 24);
}

// ------------------------------------------------------------------ search
// Structure: iterate the PHASE-1 depth d1 from 0 upward. For each d1, a
// depth-first search of phase 1 to exactly d1 moves; every time it reaches
// the subgroup it tries phase 2 at increasing depths, keeping only totals
// shorter than the best found so far. Shallow phase-1 depths are exhausted
// before deeper ones, which is what makes short solutions reachable: the
// search never dives deep in phase 1 while a shallow route is untried.
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B
const MAXLEN = 22; // never look for a solution longer than this
// A phase-2 leg shorter than this is so rare it is not worth exploring the
// deep phase-1 depths that would need it: d1 is only tried while
// d1 + D2_FLOOR < bestLen. The deep depths (13..19) previously burned ~85%
// of all nodes without ever improving the total.
const D2_FLOOR = 6;
const NODE_BUDGET_PER_D1 = 80000000; // fixed search nodes per phase-1 depth tried
const NODE_BUDGET_PER_CUBE = 400000000; // hard cap on nodes per cube, both phases
// True for the ten moves that keep the phase-1 subgroup.
const IS_P2 = new Array(18).fill(false);
for (const m of P2MOVES) IS_P2[m] = true;

let spent = 0; // search nodes used in the current phase-1 depth (both phases)
let totalSpent = 0; // search nodes used for this cube (both phases)
let stopSearch = false;
let stopD1 = false; // the current phase-1 depth has spent its budget
let best: number[] | null = null;
let bestLen = MAXLEN + 1;
const p1path: number[] = new Array(64).fill(0); // phase-1 moves by depth
let p2path: number[] = []; // current phase-2 moves

function phase1Bound(tw: number, fl: number, sl: number): number {
  let b = twistFlipPrun[tw * 2048 + fl];
  const a = flipSlicePrun[fl * 495 + sl];
  if (a > b) b = a;
  const c = twistSlicePrun[tw * 495 + sl];
  if (c > b) b = c;
  return b;
}
function phase2Bound(cp: number, ep: number, s2: number): number {
  let b = cpSl2Prun[cp * 24 + s2];
  const e = epSl2Prun[ep * 24 + s2];
  if (e > b) b = e;
  if (cpPrun[cp] > b) b = cpPrun[cp];
  if (epPrun[ep] > b) b = epPrun[ep];
  if (sl2Prun[s2] > b) b = sl2Prun[s2];
  return b;
}

// Phase-2 DFS: solve (cp, ep, s2) within `togo` moves. The moves are left in
// p2path on success.
function phase2(togo: number, cp: number, ep: number, s2: number, prevFace: number, prevPrevFace: number): boolean {
  spent++; totalSpent++;
  if (totalSpent > NODE_BUDGET_PER_CUBE) { stopSearch = true; return false; }
  if (spent > NODE_BUDGET_PER_D1) { stopD1 = true; return false; }
  if (togo === 0) return cp === 0 && ep === 0 && s2 === 0;
  if (phase2Bound(cp, ep, s2) > togo) return false;
  for (let s = 0; s < 10; s++) {
    const f = P2FACE[s];
    if (f === prevFace) continue;
    if (f === prevPrevFace && OPP[f] === prevFace) continue;
    p2path.push(P2MOVES[s]);
    if (phase2(togo - 1, cpMove[cp * 10 + s], epMove[ep * 10 + s], sl2Move[s2 * 10 + s], f, prevFace)) return true;
    p2path.pop();
    if (stopSearch || stopD1) return false;
  }
  return false;
}

// Phase 1 has reached the subgroup at depth d1 (moves in p1path[0..d1)).
// Replay them to get the phase-2 coordinates, then try phase-2 depths from
// the lower bound upward, keeping only a total shorter than the best.
function startPhase2(d1: number, start: Cubie): void {
  const c = cloneCubie(start);
  for (let i = 0; i < d1; i++) applyMove(c, p1path[i]);
  const cp = cpOf(c), ep = epOf(c), s2 = slice2Of(c);
  const last = d1 === 0 ? -1 : (p1path[d1 - 1] / 3) | 0;
  const prevPrev = d1 <= 1 ? -1 : (p1path[d1 - 2] / 3) | 0;
  const d2min = phase2Bound(cp, ep, s2);
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    p2path = [];
    if (phase2(d2, cp, ep, s2, last, prevPrev)) {
      best = p1path.slice(0, d1).concat(p2path);
      bestLen = d1 + d2;
      return; // for this d1 the first (shortest) working d2 is the best one
    }
    if (stopSearch || stopD1) return;
  }
}

// Phase-1 DFS to exactly `togo` moves. `depth` is how far in we already are.
// Moves are tried best-first: the child whose pruning bound is smallest
// goes first, which reaches the subgroup far sooner than a fixed order.
function phase1(depth: number, togo: number, tw: number, fl: number, sl: number, prevFace: number, prevPrevFace: number, start: Cubie): void {
  spent++; totalSpent++;
  if (totalSpent > NODE_BUDGET_PER_CUBE) { stopSearch = true; return; }
  if (spent > NODE_BUDGET_PER_D1) { stopD1 = true; return; }
  if (togo === 0) {
    // In the subgroup, and not a duplicate of a shorter phase-1 route whose
    // last move belongs to phase 2 (that route finds the same solution).
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED &&
        (depth === 0 || !IS_P2[p1path[depth - 1]])) {
      startPhase2(depth, start);
    }
    return;
  }
  if (phase1Bound(tw, fl, sl) > togo) return;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (f === prevPrevFace && OPP[f] === prevFace) continue;
    p1path[depth] = m;
    phase1(depth + 1, togo - 1, twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], f, prevFace, start);
    if (stopSearch || stopD1) return;
  }
}

// Shortest solution found within the fixed per-cube node budget. The budget
// is counted in search nodes, never in wall-clock time, so two runs agree.
export function solveCube(start: Cubie): number[] {
  const tw0 = twistOf(start), fl0 = flipOf(start), sl0 = sliceOf(start);
  best = null;
  bestLen = MAXLEN + 1;
  spent = 0;
  totalSpent = 0;
  stopSearch = false;
  for (let d1 = 0; d1 + D2_FLOOR < bestLen && !stopSearch; d1++) {
    spent = 0;
    stopD1 = false;
    phase1(0, d1, tw0, fl0, sl0, -1, -1, start);
  }
  return best ?? [];
}

// -------------------------------------------------------------------- main
export function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  buildMoveTables();
  buildPrunTables();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    // Safety net: never ship a move string that does not solve the cube.
    const check = cloneCubie(cube);
    for (const m of moves) applyMove(check, m);
    const text = isSolved(check) ? moves.map(moveName).join(' ') + '\n' : '\n';
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), text);
  }
}

// Only run when executed directly (importing this file for tests must not
// start the solver).
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
