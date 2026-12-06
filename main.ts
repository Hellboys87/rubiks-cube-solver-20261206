// main.ts — an original two-phase (Kociemba-style) Rubik's Cube solver,
// written by hand for make.fun's "Build the best Rubik's Cube solver, 6 December 2026".
//
// Reads /input/<id>/cube.txt (a 54-letter Kociemba facelet string, faces U,R,F,D,L,B)
// for every instance directory and writes /output/<id>/solution.txt with the
// solving moves separated by whitespace (half-turn metric: U, U2, U' each count one).
//
// Method: the cube is converted to cubie coordinates (corner twist, edge flip,
// UD-slice edge positions, corner permutation, UD-edge permutation, middle-edge
// permutation). Phase 1 searches all 18 moves until the cube is in the subgroup G1
// (everything oriented, UD-slice edges in the slice). Phase 2 searches only the
// 10 moves that keep the cube inside G1 until solved. Both phases use IDA* with
// pruning tables built at runtime by BFS, so no data files are shipped. All work
// is budgeted by a fixed node count, never by the wall clock, so two runs produce
// byte-identical output.
//
// Node 22+, erasable TypeScript only (this file is plain JavaScript).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- notation
const FACES = 'URFDLB';
const MOVE_NAMES = [
  'U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'",
  'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'",
];
// Move index m = face * 3 + power, power 0 = quarter turn, 1 = half, 2 = counter.
// Opposite face of face f: U<->D, R<->L, F<->B.
const OPP = [3, 4, 5, 0, 1, 2];

// ------------------------------------------------- the six face turns
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB (0..7);
// edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR (0..11).
// Each turn lists, for every cubie position, which cubie moves there (cp/ep)
// and how its orientation changes (co/cw, eo/flip).
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];

// Compose two moves: apply a, then b. (State s, after a: cp'[to] = s.cp[a.cp[to]];
// after b: cp''[to] = s.cp[a.cp[b.cp[to]]].)
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: for each face, quarter, half, counter-quarter.
const MV_CP = [];
const MV_CO = [];
const MV_EP = [];
const MV_EO = [];
for (let f = 0; f < 6; f++) {
  const base = { cp: BASIC_CP[f], co: BASIC_CO[f], ep: BASIC_EP[f], eo: BASIC_EO[f] };
  const half = composeMove(base, base);
  const counter = composeMove(half, base);
  MV_CP.push(base.cp, half.cp, counter.cp);
  MV_CO.push(base.co, half.co, counter.co);
  MV_EP.push(base.ep, half.ep, counter.ep);
  MV_EO.push(base.eo, half.eo, counter.eo);
}

// Phase 2 moves only: U, U2, U', D, D2, D', R2, L2, F2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ------------------------------------------- facelet string <-> cubie state
// Facelet indices: face f occupies 9*f .. 9*f+8, rows read left to right, top to
// bottom, as the face is seen from outside (U up for R, F, L, B; F at the bottom
// of U's picture and at the top of D's).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === a && CORNER_COLOR[k][1] === b && CORNER_COLOR[k][2] === c) { j = k; break; }
    }
    if (j < 0 || seenC[j]) return null;
    seenC[j] = true;
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; break; }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; break; }
      }
      o = 1;
    }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = true;
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply one move to a cubie state, returning a fresh state.
function applyMoveState(st, m) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const mcp = MV_CP[m];
  const mco = MV_CO[m];
  const mep = MV_EP[m];
  const meo = MV_EO[m];
  for (let i = 0; i < 8; i++) {
    cp[i] = st.cp[mcp[i]];
    co[i] = (st.co[mcp[i]] + mco[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = st.ep[mep[i]];
    eo[i] = (st.eo[mep[i]] + meo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

function applySequence(st, moves) {
  let cur = st;
  for (const m of moves) cur = applyMoveState(cur, m);
  return cur;
}

// ------------------------------------------------------------ coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner twist: base-3 number of co[0..6] (co[7] follows from the twist sum).
function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
// Edge flip: base-2 number of eo[0..10].
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
// UD-slice coordinate: which 4 of the 12 edge slots hold the slice edges
// (FR, FL, BL, BR = pieces 8..11), ranked combinatorially, 0..494.
function sliceOf(ep) {
  let idx = 0;
  let k = 0;
  for (let p = 0; p < 12; p++) {
    if (ep[p] >= 8) {
      idx += binom(p, k + 1);
      k++;
    }
  }
  return idx;
}
// Lehmer code of a permutation of 0..n-1, 0..n!-1.
function permIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    out[i] = avail.splice(c, 1)[0];
  }
  return out;
}
function slicePositions(idx) {
  // Inverse of sliceOf: the 4 slot positions, ascending.
  const pos = new Array(4);
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (binom(p + 1, k) <= idx) p++;
    pos[k - 1] = p;
    idx -= binom(p, k);
  }
  return pos;
}

// ------------------------------------------- coordinate move tables
// Each table is built by taking a representative cube for every coordinate
// value, applying the move, and reading the resulting coordinate.
const ID_CP = [0, 1, 2, 3, 4, 5, 6, 7];
const ID_EP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const ZERO8 = [0, 0, 0, 0, 0, 0, 0, 0];
const ZERO12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

function buildTwistMove() {
  const tab = new Uint16Array(2187 * 18);
  for (let v = 0; v < 2187; v++) {
    let x = v;
    const co = new Array(8).fill(0);
    let sum = 0;
    for (let i = 6; i >= 0; i--) {
      co[i] = x % 3;
      sum += co[i];
      x = (x / 3) | 0;
    }
    co[7] = (3 - (sum % 3)) % 3;
    const st = { cp: ID_CP.slice(), co, ep: ID_EP.slice(), eo: ZERO12.slice() };
    for (let m = 0; m < 18; m++) tab[v * 18 + m] = twistOf(applyMoveState(st, m).co);
  }
  return tab;
}
function buildFlipMove() {
  const tab = new Uint16Array(2048 * 18);
  for (let v = 0; v < 2048; v++) {
    let x = v;
    const eo = new Array(12).fill(0);
    let sum = 0;
    for (let i = 10; i >= 0; i--) {
      eo[i] = x % 2;
      sum += eo[i];
      x = (x / 2) | 0;
    }
    eo[11] = sum % 2;
    const st = { cp: ID_CP.slice(), co: ZERO8.slice(), ep: ID_EP.slice(), eo };
    for (let m = 0; m < 18; m++) tab[v * 18 + m] = flipOf(applyMoveState(st, m).eo);
  }
  return tab;
}
function buildSliceMove() {
  const tab = new Uint16Array(495 * 18);
  for (let v = 0; v < 495; v++) {
    const pos = slicePositions(v);
    const ep = new Array(12);
    let k = 0;
    let other = 0;
    for (let p = 0; p < 12; p++) {
      if (k < 4 && pos[k] === p) {
        ep[p] = 8 + k;
        k++;
      } else {
        ep[p] = other++;
      }
    }
    const st = { cp: ID_CP.slice(), co: ZERO8.slice(), ep, eo: ZERO12.slice() };
    for (let m = 0; m < 18; m++) tab[v * 18 + m] = sliceOf(applyMoveState(st, m).ep);
  }
  return tab;
}
function buildCpMove() {
  const tab = new Uint16Array(40320 * 10);
  for (let v = 0; v < 40320; v++) {
    const st = { cp: permFromIndex(v, 8), co: ZERO8.slice(), ep: ID_EP.slice(), eo: ZERO12.slice() };
    for (let j = 0; j < 10; j++) tab[v * 10 + j] = permIndex(applyMoveState(st, P2_MOVES[j]).cp, 8);
  }
  return tab;
}
function buildEpUdMove() {
  const tab = new Uint16Array(40320 * 10);
  for (let v = 0; v < 40320; v++) {
    const ep = permFromIndex(v, 8).concat([8, 9, 10, 11]);
    const st = { cp: ID_CP.slice(), co: ZERO8.slice(), ep, eo: ZERO12.slice() };
    for (let j = 0; j < 10; j++) tab[v * 10 + j] = permIndex(applyMoveState(st, P2_MOVES[j]).ep.slice(0, 8), 8);
  }
  return tab;
}
function buildEpMMove() {
  const tab = new Uint8Array(24 * 10);
  for (let v = 0; v < 24; v++) {
    const mid = permFromIndex(v, 4).map((x) => x + 8);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(mid);
    const st = { cp: ID_CP.slice(), co: ZERO8.slice(), ep, eo: ZERO12.slice() };
    for (let j = 0; j < 10; j++) {
      tab[v * 10 + j] = permIndex(applyMoveState(st, P2_MOVES[j]).ep.slice(8).map((x) => x - 8), 4);
    }
  }
  return tab;
}

// ------------------------------------------------------------ pruning tables
// BFS distances from the solved coordinate, over the move tables. `start` is
// the solved state's index (0 for most coordinates, but the solved UD-slice
// index is 494: the slice edges sit in slots 8..11).
function bfsSingle(size, move, nMoves, start) {
  const d = new Int8Array(size);
  d.fill(-1);
  const q = new Int32Array(size);
  d[start] = 0;
  q[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const nd = d[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = move[base + m];
      if (d[ns] < 0) {
        d[ns] = nd;
        q[tail++] = ns;
      }
    }
  }
  return d;
}
// BFS over a product of two coordinates (exact joint distance from the
// solved pair (startA, startB)).
function bfsCombined(sizeA, sizeB, moveA, moveB, nMoves, startA, startB) {
  const size = sizeA * sizeB;
  const d = new Int8Array(size);
  d.fill(-1);
  const q = new Int32Array(size);
  const start = startA * sizeB + startB;
  d[start] = 0;
  q[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const nd = d[s] + 1;
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const ba = a * nMoves;
    const bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[ba + m] * sizeB + moveB[bb + m];
      if (d[ns] < 0) {
        d[ns] = nd;
        q[tail++] = ns;
      }
    }
  }
  return d;
}

// Tables are built once, lazily, at startup.
let TWIST_MOVE;
let FLIP_MOVE;
let SLICE_MOVE;
let CP_MOVE;
let EPUD_MOVE;
let EPM_MOVE;
let SLICE_TWIST; // [slice * 2187 + twist]
let SLICE_FLIP; // [slice * 2048 + flip]
let CP_M; // [cornerPerm * 24 + midEdgePerm]
let EPUD_M; // [udEdgePerm * 24 + midEdgePerm]

function buildTables() {
  TWIST_MOVE = buildTwistMove();
  FLIP_MOVE = buildFlipMove();
  SLICE_MOVE = buildSliceMove();
  CP_MOVE = buildCpMove();
  EPUD_MOVE = buildEpUdMove();
  EPM_MOVE = buildEpMMove();
  SLICE_TWIST = bfsCombined(495, 2187, SLICE_MOVE, TWIST_MOVE, 18, 494, 0);
  SLICE_FLIP = bfsCombined(495, 2048, SLICE_MOVE, FLIP_MOVE, 18, 494, 0);
  CP_M = bfsCombined(40320, 24, CP_MOVE, EPM_MOVE, 10, 0, 0);
  EPUD_M = bfsCombined(40320, 24, EPUD_MOVE, EPM_MOVE, 10, 0, 0);
}

// ------------------------------------------------------------ search budget
// Deterministic: work is bounded by node counts, never by the clock.
const TOTAL_NODE_BUDGET = 900000000;
const PER_CUBE_NODE_CAP = 120000000;
const ENUM_CALL_CAP = 600000;
const PHASE2_PER_SOLUTION_CAP = 250000;
const PHASE1_MAX_DEPTH = 13;
const PHASE2_MAX_DEPTH = 18;

let nodes = 0; // nodes visited across the whole run
let budgetEnd = 0; // absolute node cap for the current search
let aborted = false; // set when a search runs out of budget

// ------------------------------------------------------------ phase 1 search
// IDA* over (twist, flip, slice) with all 18 moves. Collects up to
// maxSolutions distinct solutions at exactly maxDepth.
const p1Path = [];
let p1Solutions = [];
let p1MaxSolutions = 0;

function dfs1(t, f, s, depth, maxDepth, prevFace) {
  if (aborted) return;
  nodes++;
  if (nodes > budgetEnd) {
    aborted = true;
    return;
  }
  const rem = maxDepth - depth;
  if (rem === 0) {
    // G1: everything oriented (twist 0, flip 0) and the slice edges in the
    // slice slots (slice index 494).
    if (t === 0 && f === 0 && s === 494) p1Solutions.push(p1Path.slice());
    return;
  }
  const h = Math.max(SLICE_TWIST[s * 2187 + t], SLICE_FLIP[s * 2048 + f]);
  if (h > rem) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
    p1Path.push(m);
    dfs1(TWIST_MOVE[t * 18 + m], FLIP_MOVE[f * 18 + m], SLICE_MOVE[s * 18 + m], depth + 1, maxDepth, face);
    p1Path.pop();
    if (aborted) return;
    if (p1Solutions.length >= p1MaxSolutions) return;
  }
}

// Enumerate phase-1 solutions at one exact depth. Returns the depth when at
// least one solution was found, else -1.
function phase1AtDepth(t0, f0, s0, depth, maxSolutions) {
  p1Solutions = [];
  p1MaxSolutions = maxSolutions;
  p1Path.length = 0;
  aborted = false;
  dfs1(t0, f0, s0, 0, depth, -1);
  aborted = false;
  return p1Solutions.length > 0 ? depth : -1;
}

// Enumerate phase-1 solutions at an exact depth whose first move is forced
// to `firstMove` (any move when firstMove < 0). Returns depth or -1.
function phase1FromFirst(t0, f0, s0, depth, maxSolutions, firstMove) {
  p1Solutions = [];
  p1MaxSolutions = maxSolutions;
  p1Path.length = 0;
  aborted = false;
  if (firstMove < 0) {
    dfs1(t0, f0, s0, 0, depth, -1);
  } else {
    const face = (firstMove / 3) | 0;
    p1Path.push(firstMove);
    dfs1(TWIST_MOVE[t0 * 18 + firstMove], FLIP_MOVE[f0 * 18 + firstMove], SLICE_MOVE[s0 * 18 + firstMove], 1, depth, face);
    p1Path.pop();
  }
  aborted = false;
  return p1Solutions.length > 0 ? depth : -1;
}

// ------------------------------------------------------------ phase 2 search
// IDA* over (cornerPerm, udEdgePerm, midEdgePerm) with the 10 G1 moves.
const p2Path = [];
let p2Found = null;

function dfs2(cp, eu, em, depth, maxDepth, prevFace) {
  if (aborted || p2Found !== null) return;
  nodes++;
  if (nodes > budgetEnd) {
    aborted = true;
    return;
  }
  const rem = maxDepth - depth;
  if (rem === 0) {
    if (cp === 0 && eu === 0 && em === 0) p2Found = p2Path.slice();
    return;
  }
  const h = Math.max(CP_M[cp * 24 + em], EPUD_M[eu * 24 + em]);
  if (h > rem) return;
  for (let j = 0; j < 10; j++) {
    const m = P2_MOVES[j];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
    p2Path.push(m);
    dfs2(CP_MOVE[cp * 10 + j], EPUD_MOVE[eu * 10 + j], EPM_MOVE[em * 10 + j], depth + 1, maxDepth, face);
    p2Path.pop();
    if (aborted || p2Found !== null) return;
  }
}

// Shortest phase-2 solution (up to maxDepth), or null if none found inside
// the node cap. The cap is an absolute node count for this attempt.
function phase2Search(cp0, eu0, em0, capEnd, maxDepth) {
  const savedEnd = budgetEnd;
  budgetEnd = Math.min(capEnd, savedEnd);
  const lb = Math.max(CP_M[cp0 * 24 + em0], EPUD_M[eu0 * 24 + em0]);
  let found = null;
  for (let d = lb; d <= maxDepth; d++) {
    p2Found = null;
    p2Path.length = 0;
    aborted = false;
    dfs2(cp0, eu0, em0, 0, d, -1);
    if (p2Found !== null) {
      found = p2Found;
      break;
    }
    if (aborted) break;
  }
  aborted = false;
  budgetEnd = savedEnd;
  return found;
}

// ------------------------------------------------------------ solve one cube
function solveCube(state, cubeEnd) {
  const t0 = twistOf(state.co);
  const f0 = flipOf(state.eo);
  const s0 = sliceOf(state.ep);
  if (t0 === 0 && f0 === 0 && s0 === 494 && permIndex(state.cp, 8) === 0 && permIndex(state.ep, 12) === 0) {
    return [];
  }
  budgetEnd = cubeEnd;
  let best = null; // { total, moves }
  const lb1 = Math.max(SLICE_TWIST[s0 * 2187 + t0], SLICE_FLIP[s0 * 2048 + f0]);

  // Phase-2 lower bound of a phase-1 end state, from its cubie coordinates.
  const phase2Bound = (p1moves) => {
    const end = applySequence(state, p1moves);
    const cp = permIndex(end.cp, 8);
    const eu = permIndex(end.ep.slice(0, 8), 8);
    const em = permIndex(end.ep.slice(8).map((x) => x - 8), 4);
    return { cp, eu, em, lb2: Math.max(CP_M[cp * 24 + em], EPUD_M[eu * 24 + em]) };
  };

  // Shallowest phase-1 depth that has any solution.
  let dStart = -1;
  for (let d = lb1; d <= PHASE1_MAX_DEPTH; d++) {
    if (phase1AtDepth(t0, f0, s0, d, 40) === d) {
      dStart = d;
      break;
    }
    if (nodes >= cubeEnd) break;
  }
  if (dStart < 0) return null;

  // Collect phase-1 solutions at several depths and rank them by the
  // optimistic total (phase-1 length + phase-2 lower bound). Enumeration gets
  // its own sub-budget so it can never starve the phase-2 sweep, and no
  // single enumeration call may spend more than ENUM_CALL_CAP nodes (a
  // first move with no solution at a shallow depth must not eat the cube).
  const candidates = [];
  const addCandidates = (sols) => {
    for (const p1 of sols) {
      const b = phase2Bound(p1);
      candidates.push({ p1, cp: b.cp, eu: b.eu, em: b.em, lb2: b.lb2 });
    }
  };
  const enumEnd = nodes + Math.floor((cubeEnd - nodes) * 0.5);
  // Reuse the shallowest-depth solutions found by the scan above.
  addCandidates(p1Solutions.slice());
  for (let depth = dStart + 1; depth <= dStart + 5 && nodes < enumEnd; depth++) {
    budgetEnd = Math.min(enumEnd, nodes + ENUM_CALL_CAP);
    phase1AtDepth(t0, f0, s0, depth, 1600);
    addCandidates(p1Solutions.slice());
  }
  // Spread samples over all first moves at the two most productive depths.
  for (const depth of [dStart + 2, dStart + 3]) {
    if (nodes >= enumEnd) break;
    for (let fm = 0; fm < 18 && nodes < enumEnd; fm++) {
      budgetEnd = Math.min(enumEnd, nodes + ENUM_CALL_CAP);
      phase1FromFirst(t0, f0, s0, depth, 200, fm);
      addCandidates(p1Solutions.slice());
    }
  }
  budgetEnd = cubeEnd;
  // Most promising first; ties broken by shorter phase 1, then by order.
  candidates.sort((a, b) => (a.p1.length + a.lb2) - (b.p1.length + b.lb2) || a.p1.length - b.p1.length);

  for (let i = 0; i < candidates.length; i++) {
    if (nodes >= cubeEnd) break;
    if (best !== null && best.total <= 18) break;
    const c = candidates[i];
    if (best !== null && c.p1.length + c.lb2 >= best.total) continue;
    const maxD2 = best === null ? PHASE2_MAX_DEPTH : best.total - c.p1.length - 1;
    if (maxD2 < c.lb2) continue;
    // The first attempt (no best yet) gets a generous cap; later attempts
    // are target-capped and cheap.
    const cap = best === null ? 400000 : PHASE2_PER_SOLUTION_CAP;
    const p2 = phase2Search(c.cp, c.eu, c.em, Math.min(cubeEnd, nodes + cap), maxD2);
    if (p2 !== null) {
      const total = c.p1.length + p2.length;
      if (best === null || total < best.total) best = { total, moves: c.p1.concat(p2) };
    }
  }
  return best === null ? null : best.moves;
}

// ------------------------------------------------------------------- driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();

const ids = readdirSync(INPUT_DIR).sort();
for (let i = 0; i < ids.length; i++) {
  const id = ids[i];
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const state = fromFacelets(facelets);
  const cubesLeft = ids.length - i;
  const remaining = TOTAL_NODE_BUDGET - nodes;
  const cubeBudget = Math.min(PER_CUBE_NODE_CAP, Math.max(0, Math.floor(remaining / cubesLeft)));
  const moves = state === null ? null : solveCube(state, nodes + cubeBudget);
  const text = moves === null ? '' : moves.map((m) => MOVE_NAMES[m]).join(' ');
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), text + '\n');
}
