// Rubik's Cube solver — three-axis Kociemba two-phase search.
//
// Written from the kit's published cubie model (program/generator/subject/
// cube.mjs, cubejs BASIC quarter-turns) and the two-phase algorithm's
// coordinate description. All move tables are built at startup by composing
// those quarter-turns; all pruning tables are built by breadth-first search
// from the solved state. Deterministic: fixed node budgets only, no clock,
// no randomness, no network, no environment read except the input/output
// directory convention the kit documents.
//
// Idea: a two-phase solution depends only on which axis is "up". The same
// cube is therefore solved under all three axes (UD, RL, FB as up), and the
// shortest verified solution wins. Inside one axis, phase 1 enumerates many
// candidates, ranks them by their phase-2 lower bound, and phase 2 is solved
// optimally per candidate; a branch-and-bound loop then keeps asking for a
// total one move shorter until the node budget runs out.
import * as fs from "node:fs";

const FACE_LETTER = "URFDLB";
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (const s of ["", "2", "'"]) MOVE_NAME.push(FACE_LETTER[f] + s);
// Phase-2 move indices: U,U2,U',R2,F2,D,D2,D',L2,B2 (quarter turns of U/D,
// half turns of the other faces).
const P2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

// ---- Kit BASIC quarter-turns (cube.mjs): dest-indexed cubie maps. ----
// cp[to] = corner now at `to` came from cp[to]; co[to] is added (mod 3).
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Compose "apply a, then b" for cubie maps: src[to] = a.src[b.src[to]],
// add[to] = a.add[b.src[to]] + b.add[to] (mod 3 corners / mod 2 edges).
function composeMove(aCp, aCo, aEp, aEo, bCp, bCo, bEp, bEo) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let t = 0; t < 8; t++) { const s = bCp[t]; cp[t] = aCp[s]; co[t] = (aCo[s] + bCo[t]) % 3; }
  for (let t = 0; t < 12; t++) { const s = bEp[t]; ep[t] = aEp[s]; eo[t] = (aEo[s] + bEo[t]) % 2; }
  return [cp, co, ep, eo];
}
// All 18 moves: move m = face*3 + power, power 0 = quarter, 1 = half, 2 = prime.
const C_SRC = new Uint8Array(18 * 8), C_ADD = new Uint8Array(18 * 8);
const E_SRC = new Uint8Array(18 * 12), E_ADD = new Uint8Array(18 * 12);
for (let m = 0; m < 18; m++) {
  const f = (m / 3) | 0, p = m % 3;
  let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k <= p; k++) {
    const r = composeMove(cp, co, ep, eo, BASIC_CP[f], BASIC_CO[f], BASIC_EP[f], BASIC_EO[f]);
    cp = r[0]; co = r[1]; ep = r[2]; eo = r[3];
  }
  for (let t = 0; t < 8; t++) { C_SRC[m * 8 + t] = cp[t]; C_ADD[m * 8 + t] = co[t]; }
  for (let t = 0; t < 12; t++) { E_SRC[m * 12 + t] = ep[t]; E_ADD[m * 12 + t] = eo[t]; }
}

// ---- Permutation ranks (factorial number system) ----
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function rankPerm(a) {
  const n = a.length; let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0; for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
function unrankPerm(r, n) {
  const rem = []; for (let i = 0; i < n; i++) rem.push(i);
  const a = new Array(n);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; a[i] = rem.splice((r / f) | 0, 1)[0]; r %= f; }
  return a;
}
function binom(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  let r = 1; for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}
// Slice coordinate: rank of the 4 sorted positions of the slice edges
// (FR,FL,BL,BR = pieces 8..11), reversed so solved {8,9,10,11} is 0.
function sliceRank(pos) {
  const q = [11 - pos[3], 11 - pos[2], 11 - pos[1], 11 - pos[0]];
  return binom(q[0], 1) + binom(q[1], 2) + binom(q[2], 3) + binom(q[3], 4);
}
function sliceUnrank(r) {
  const q = [0, 0, 0, 0]; let rem = r;
  for (let i = 3; i >= 0; i--) {
    let chosen = i;
    for (let cand = i + 1; cand < 12; cand++) { if (binom(cand, i + 1) <= rem) chosen = cand; else break; }
    q[i] = chosen; rem -= binom(chosen, i + 1);
  }
  return [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
}

// ---- Coordinate move tables (built by unpacking, moving, repacking) ----
const P3 = [1, 3, 9, 27, 81, 243, 729];
const twistMove = new Uint16Array(2187 * 18);
for (let c = 0; c < 2187; c++) {
  const tw = new Array(8); let s = 0;
  for (let i = 0; i < 7; i++) { tw[i] = ((c / P3[i]) | 0) % 3; s += tw[i]; }
  tw[7] = (3 - (s % 3)) % 3;
  for (let m = 0; m < 18; m++) {
    let nc = 0;
    for (let d = 0; d < 7; d++) nc += ((tw[C_SRC[m * 8 + d]] + C_ADD[m * 8 + d]) % 3) * P3[d];
    twistMove[c * 18 + m] = nc;
  }
}
const flipMove = new Uint16Array(2048 * 18);
for (let c = 0; c < 2048; c++) {
  const fl = new Array(12); let s = 0;
  for (let i = 0; i < 11; i++) { fl[i] = (c >> i) & 1; s += fl[i]; }
  fl[11] = s % 2;
  for (let m = 0; m < 18; m++) {
    let nc = 0;
    for (let d = 0; d < 11; d++) nc |= ((fl[E_SRC[m * 12 + d]] + E_ADD[m * 12 + d]) % 2) << d;
    flipMove[c * 18 + m] = nc;
  }
}
const sliceMove = new Uint16Array(495 * 18);
for (let c = 0; c < 495; c++) {
  const pos = sliceUnrank(c);
  // Rebuild a full edge arrangement from the slice positions: slice edges
  // (8..11) sit on `pos` in increasing order, UD edges (0..7) fill the rest.
  const ep = new Array(12).fill(0);
  let si = 0, ui = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) { ep[i] = 8 + si; si++; } else { ep[i] = ui; ui++; }
  }
  for (let m = 0; m < 18; m++) {
    const npos = [];
    for (let d = 0; d < 12; d++) if (ep[E_SRC[m * 12 + d]] >= 8) npos.push(d);
    sliceMove[c * 18 + m] = sliceRank(npos);
  }
}
const cornerMove2 = new Uint16Array(40320 * 10);
const edgeMove2 = new Uint16Array(40320 * 10);
const slicePermMove2 = new Uint8Array(24 * 10);
for (let mi = 0; mi < 10; mi++) {
  const m = P2[mi];
  for (let c = 0; c < 40320; c++) {
    const cp = unrankPerm(c, 8), ncp = new Array(8);
    for (let d = 0; d < 8; d++) ncp[d] = cp[C_SRC[m * 8 + d]];
    cornerMove2[c * 10 + mi] = rankPerm(ncp);
    const ep = unrankPerm(c, 8), nep = new Array(8);
    for (let d = 0; d < 8; d++) nep[d] = ep[E_SRC[m * 12 + d]];
    edgeMove2[c * 10 + mi] = rankPerm(nep);
  }
  for (let c = 0; c < 24; c++) {
    const sp = unrankPerm(c, 4), nsp = new Array(4);
    for (let d = 0; d < 4; d++) nsp[d] = sp[E_SRC[m * 12 + 8 + d] - 8];
    slicePermMove2[c * 10 + mi] = rankPerm(nsp);
  }
}

// ---- Pruning tables: BFS distances from solved (255 = unreached) ----
function bfsPair(moveA, sizeA, moveB, sizeB, nMoves, getMove) {
  const N = sizeA * sizeB, dist = new Uint8Array(N); dist.fill(255);
  const q = new Int32Array(N); let head = 0, tail = 0;
  dist[0] = 0; q[tail++] = 0;
  while (head < tail) {
    const idx = q[head++], d = dist[idx], a = (idx / sizeB) | 0, b = idx % sizeB;
    for (let mi = 0; mi < nMoves; mi++) {
      const ni = getMove(a, b, mi);
      if (dist[ni] === 255) { dist[ni] = d + 1; q[tail++] = ni; }
    }
  }
  return dist;
}
const prunTwistSlice = bfsPair(twistMove, 2187, sliceMove, 495, 18, (a, b, mi) => twistMove[a * 18 + mi] * 495 + sliceMove[b * 18 + mi]);
const prunFlipSlice = bfsPair(flipMove, 2048, sliceMove, 495, 18, (a, b, mi) => flipMove[a * 18 + mi] * 495 + sliceMove[b * 18 + mi]);
const prunCornerSlice = bfsPair(cornerMove2, 40320, slicePermMove2, 24, 10, (a, b, mi) => cornerMove2[a * 10 + mi] * 24 + slicePermMove2[b * 10 + mi]);
const prunEdgeSlice = bfsPair(edgeMove2, 40320, slicePermMove2, 24, 10, (a, b, mi) => edgeMove2[a * 10 + mi] * 24 + slicePermMove2[b * 10 + mi]);

// ---- Facelet -> cubie parsing (kit facelet tables) ----
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ["URF", "UFL", "ULB", "UBR", "DFR", "DLF", "DBL", "DRB"];
const EDGE_COLOR = ["UR", "UF", "UL", "UB", "DR", "DF", "DL", "DB", "FR", "FL", "BL", "BR"];
const cornerByColors = new Map(), edgeByColors = new Map();
for (let i = 0; i < 8; i++) cornerByColors.set(CORNER_COLOR[i].split("").sort().join(""), i);
for (let i = 0; i < 12; i++) edgeByColors.set(EDGE_COLOR[i].split("").sort().join(""), i);
function parseCube(str) {
  const s = str.replace(/\s+/g, "");
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i], cols = [s[fl[0]], s[fl[1]], s[fl[2]]];
    cp[i] = cornerByColors.get(cols.slice().sort().join(""));
    co[i] = 0;
    for (let j = 0; j < 3; j++) if (cols[j] === "U" || cols[j] === "D") { co[i] = j; break; }
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i], cols = [s[fl[0]], s[fl[1]]];
    ep[i] = edgeByColors.get(cols.slice().sort().join(""));
    const primary = EDGE_COLOR[ep[i]][0];
    eo[i] = cols[0] === primary ? 0 : 1;
  }
  let twist = 0; for (let i = 0; i < 7; i++) twist += co[i] * P3[i];
  let flip = 0; for (let i = 0; i < 11; i++) flip |= eo[i] << i;
  const spos = []; for (let i = 0; i < 12; i++) if (ep[i] >= 8) spos.push(i);
  return { cp, co, ep, eo, twist, flip, slice: sliceRank(spos) };
}
function applyMovesToState(st, moves) {
  const cp = st.cp.slice(), co = st.co.slice(), ep = st.ep.slice(), eo = st.eo.slice();
  for (const m of moves) {
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let d = 0; d < 8; d++) { const s = C_SRC[m * 8 + d]; ncp[d] = cp[s]; nco[d] = (co[s] + C_ADD[m * 8 + d]) % 3; }
    for (let d = 0; d < 12; d++) { const s = E_SRC[m * 12 + d]; nep[d] = ep[s]; neo[d] = (eo[s] + E_ADD[m * 12 + d]) % 2; }
    for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
    for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
  }
  return { cp, co, ep, eo };
}
function isSolvedState(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}
// Phase-2 coordinates of a state whose twist/flip/slice are already 0.
function phase2Coords(st) {
  const spos = [];
  for (let i = 0; i < 12; i++) if (st.ep[i] >= 8) spos.push(i);
  return [rankPerm(st.cp), rankPerm(st.ep.slice(0, 8)), rankPerm(st.ep.slice(8, 12).map((v) => v - 8))];
}

// ---- Whole-cube axis change: re-express the cube in a rotated frame ----
// A different "up" axis means re-reading the same physical cube with the
// faces renamed: the face the rotation brings up becomes U, and so on.
// That is done on the facelet string: slot j of the new frame is the old
// slot the rotation maps there, and each letter is renamed by the face map.
// (Rotating the stickers without renaming gives a state whose centres moved,
// which no face sequence can solve; renaming is what makes it a real state.)
function cubeToFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACE_LETTER[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
  return out.join("");
}
// Facelet-slot centres (x = R+, y = U+, z = F+) and outward normals,
// from the kit's net (F at the bottom of U's picture, F at the top of D's).
function slotCentre(i) {
  const f = (i / 9) | 0, k = i % 9, r = (k / 3) | 0, c = k % 3;
  if (f === 0) return [c - 1, 1, r - 1];
  if (f === 1) return [1, 1 - r, 1 - c];
  if (f === 2) return [c - 1, 1 - r, 1];
  if (f === 3) return [c - 1, -1, 1 - r];
  if (f === 4) return [-1, 1 - r, c - 1];
  return [1 - c, 1 - r, -1];
}
const SLOT_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function slotIndexByGeom(p, n) {
  for (let i = 0; i < 54; i++) {
    const c = slotCentre(i);
    if (c[0] === p[0] && c[1] === p[1] && c[2] === p[2]) {
      const nn = SLOT_NORMAL[(i / 9) | 0];
      if (nn[0] === n[0] && nn[1] === n[1] && nn[2] === n[2]) return i;
    }
  }
  return -1;
}
// Rotations: axis 0 identity; axis 1 brings R up (rotZ +90); axis 2 brings
// F up (rotX -90). LAMBDA[ax][oldFace] = new face name for that face.
const ROT_FNS = [
  (v) => [v[0], v[1], v[2]],
  (v) => [-v[1], v[0], v[2]],
  (v) => [v[0], v[2], -v[1]],
];
const LAMBDA = [
  [0, 1, 2, 3, 4, 5],
  [4, 0, 2, 1, 3, 5], // U->L, R->U, F->F, D->R, L->D, B->B
  [5, 1, 0, 2, 4, 3], // U->B, R->R, F->U, D->F, L->L, B->D
];
const LAMBDA_INV = LAMBDA.map((lam) => { const inv = new Array(6); lam.forEach((nv, ov) => { inv[nv] = ov; }); return inv; });
function axisSlotPerm(ax) {
  const R = ROT_FNS[ax], perm = new Array(54);
  for (let j = 0; j < 54; j++) {
    const c = slotCentre(j), n = SLOT_NORMAL[(j / 9) | 0];
    perm[j] = slotIndexByGeom(R(c), R(n));
  }
  return perm;
}
const AXIS_PERM = [axisSlotPerm(0), axisSlotPerm(1), axisSlotPerm(2)];
const AXIS_INV_PERM = AXIS_PERM.map((perm) => { const inv = new Array(54); perm.forEach((p, j) => { inv[p] = j; }); return inv; });
function rotateState(st, ax) {
  if (ax === 0) return st;
  const s = cubeToFacelets(st), lam = LAMBDA[ax], perm = AXIS_INV_PERM[ax];
  const t = new Array(54);
  for (let j = 0; j < 54; j++) t[j] = FACE_LETTER[lam[FACE_LETTER.indexOf(s[perm[j]])]];
  return parseCube(t.join(""));
}
// Map a move found in the rotated frame back: the same physical turn, so
// the face is renamed by the inverse face map (verified by a round-trip
// test: a new-frame move, mapped back and applied, then re-rotated, must
// equal the new-frame move applied to the rotated state — true for all 18
// moves on every axis; and rotating the solved state stays solved).
function mapMovesBack(moves, ax) {
  const inv = LAMBDA_INV[ax];
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

// ---- Search: work-budgeted, deterministic (node caps, never the clock) ----
const budget = { p1: 0, p2: 0, t1: 0, t2: 0 };
let P1_CAP = 0, P2_CAP = 0, p1Abort = false, p2Abort = false;

function phase1Bound(twist, flip, slice) {
  const a = prunTwistSlice[twist * 495 + slice], b = prunFlipSlice[flip * 495 + slice];
  return a > b ? a : b;
}
function phase2Bound(cp, ep, sp) {
  const a = prunCornerSlice[cp * 24 + sp], b = prunEdgeSlice[ep * 24 + sp];
  return a > b ? a : b;
}

// Depth-first phase-1 enumeration: collects up to maxSols solved-coordinate
// paths of exactly `target` moves. `path` is a shared scratch array.
function dfs1(twist, flip, slice, depth, target, prevFace, path, sols, maxSols) {
  budget.p1++; budget.t1++;
  if (budget.p1 > P1_CAP) { p1Abort = true; return; }
  if (sols.length >= maxSols) return;
  if (depth === target) { if (twist === 0 && flip === 0 && slice === 0) sols.push(path.slice(0, depth)); return; }
  if (phase1Bound(twist, flip, slice) > target - depth) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    // Canonical order for commuting opposite-face pairs (kit baseline's
    // rule: U D, R L, F B only): after D, L or B, the opposite face is
    // forbidden; the other order is allowed and gives the same state.
    if (prevFace >= 3 && face === prevFace - 3) continue;
    path[depth] = m;
    dfs1(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth + 1, target, face, path, sols, maxSols);
    if (p1Abort || sols.length >= maxSols) return;
  }
}
function collectPhase1(st, d1, cap, maxSols) {
  budget.p1 = 0; P1_CAP = cap; p1Abort = false;
  const sols = [];
  dfs1(st.twist, st.flip, st.slice, 0, d1, -1, new Array(d1), sols, maxSols);
  return sols;
}

// Depth-first phase-2 search for a solution of exactly `target` moves.
function dfs2(cp, ep, sp, depth, target, prevFace, path) {
  budget.p2++; budget.t2++;
  if (budget.p2 > P2_CAP) { p2Abort = true; return false; }
  if (depth === target) return cp === 0 && ep === 0 && sp === 0;
  if (phase2Bound(cp, ep, sp) > target - depth) return false;
  for (let mi = 0; mi < 10; mi++) {
    const face = (P2[mi] / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 3 && face === prevFace - 3) continue;
    path[depth] = P2[mi];
    if (dfs2(cornerMove2[cp * 10 + mi], edgeMove2[ep * 10 + mi], slicePermMove2[sp * 10 + mi], depth + 1, target, face, path)) return true;
    if (p2Abort) return false;
  }
  return false;
}
// Optimal phase-2 for one state: tries depths from the lower bound upward.
function solvePhase2(cp, ep, sp, maxDepth, cap) {
  const h = phase2Bound(cp, ep, sp);
  for (let d = h; d <= maxDepth; d++) {
    budget.p2 = 0; P2_CAP = cap; p2Abort = false;
    const path = new Array(d);
    if (dfs2(cp, ep, sp, 0, d, -1, path)) return path.slice(0, d);
    if (p2Abort) return null;
  }
  return null;
}

// Score one phase-1 candidate: its phase-2 state and lower bound.
function candidateInfo(init, p1) {
  const st = applyMovesToState(init, p1);
  const c = phase2Coords(st);
  return { p1, cp: c[0], ep: c[1], sp: c[2], h2: phase2Bound(c[0], c[1], c[2]) };
}

// One axis, searched thoroughly: sweep phase-1 depths from the first that
// has any solution up to 13, and for the best candidates (by phase-2 lower
// bound) solve phase 2 optimally, keeping the shortest verified total.
// A shared per-cube node cap bounds the worst case deterministically.
const CUBE_NODE_CAP = 20000000;
function solveAxis(init) {
  const h1 = phase1Bound(init.twist, init.flip, init.slice);
  let best = null;
  for (let d1 = h1; d1 <= 14; d1++) {
    if (best && d1 >= best.length) break;
    if (budget.t1 + budget.t2 > CUBE_NODE_CAP) break;
    const sols = collectPhase1(init, d1, 2000000, 1600);
    if (!sols.length) continue;
    const seen = new Set();
    const cands = [];
    for (const s of sols) {
      const c = candidateInfo(init, s);
      const key = (c.cp * 40320 + c.ep) * 24 + c.sp;
      if (seen.has(key)) continue;
      seen.add(key); cands.push(c);
    }
    cands.sort((a, b) => (a.h2 - b.h2) || (a.p1.length - b.p1.length));
    for (const c of cands) {
      if (best && c.p1.length + c.h2 >= best.length) continue;
      if (budget.t1 + budget.t2 > CUBE_NODE_CAP) break;
      const p2 = solvePhase2(c.cp, c.ep, c.sp, best ? best.length - 1 - c.p1.length : 16, 1000000);
      if (p2) {
        const sol = c.p1.concat(p2);
        if ((!best || sol.length < best.length) && isSolvedState(applyMovesToState(init, sol))) best = sol;
      }
    }
  }
  return best;
}

function solveCube(init) {
  let best = null; // moves in the original frame
  for (let ax = 0; ax < 3; ax++) {
    if (budget.t1 + budget.t2 > CUBE_NODE_CAP) break;
    const rot = ax === 0 ? init : rotateState(init, ax);
    const found = solveAxis(rot);
    if (found) {
      const orig = ax === 0 ? found : mapMovesBack(found, ax);
      if (isSolvedState(applyMovesToState(init, orig)) && (!best || orig.length < best.length)) best = orig;
    }
  }
  return best;
}

// ---- Entry point ----
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const ids = fs.readdirSync(I).filter((n) => /^i\d+$/.test(n)).sort();
  for (const id of ids) {
    budget.p1 = 0; budget.p2 = 0; budget.t1 = 0; budget.t2 = 0;
    let sol = null;
    try {
      const txt = fs.readFileSync(I + "/" + id + "/cube.txt", "utf8");
      sol = solveCube(parseCube(txt));
    } catch (e) { sol = null; }
    const outDir = O + "/" + id;
    fs.mkdirSync(outDir, { recursive: true });
    const text = sol ? sol.map((m) => MOVE_NAME[m]).join(" ") + "\n" : "U\n";
    fs.writeFileSync(outDir + "/solution.txt", text, "utf8");
  }
}
main();
