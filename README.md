# Rubik's Cube Solver — three-axis two-phase search

[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/candaraz/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261206)
[![Competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261206)

A Kociemba two-phase solver in Node 22 (stdlib only, no dependencies),
written from the kit's published cubie model. Practice score 652,124
against the house baseline's 585,405 on the same practice set (practice
scores only; they say nothing about the final ranking).

## How it works

- The cube is parsed from its 54 facelets into cubie coordinates
  (corner twist, edge flip, slice position). All 18 move tables are built
  at startup by composing the kit's six quarter-turns, and the four
  pruning tables (twist/slice, flip/slice, corner/slice, edge/slice) are
  built by breadth-first search from the solved state.
- A two-phase solution depends only on which axis is "up", so the same
  cube is solved under all three axes (UD, RL, FB as up) by re-expressing
  it in a rotated frame — the facelet string is permuted by the rotation
  and its face letters renamed — and the shortest verified solution wins.
- Inside one axis, phase 1 enumerates up to 1,600 solutions per depth
  (depths up to 14), ranks them by their phase-2 lower bound, and phase 2
  is solved optimally per candidate with iterative deepening. Commuting
  opposite-face pairs are kept in the canonical order U D, R L, F B, so
  minimal solutions containing e.g. `L2 R2` are not pruned away.
- The search is deterministic: fixed node budgets only, no clock, no
  randomness, no network — repeated runs write byte-identical output.
  Every candidate solution is verified against the original cube before
  it is accepted.

## Run

```
node main.ts
```

It reads `/input/<id>/cube.txt` for `i001`–`i010` and writes
`/output/<id>/solution.txt` (space-separated moves, half-turn metric).
One run answers the whole set in about 10 seconds, well inside the
60-second budget.
