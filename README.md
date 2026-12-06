# Rubik's Cube Solver

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Hellboys87/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Hellboys87/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

An original two-phase (Kociemba-style) Rubik's Cube solver, written by hand for
make.fun's ["Build the best Rubik's Cube solver, 6 December 2026" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
($150 in USDC).

## How it works

`main.ts` (Node 22+, no dependencies) reads `/input/<id>/cube.txt` — a 54-letter
Kociemba facelet string, faces U,R,F,D,L,B — for every instance and writes
`/output/<id>/solution.txt` with the solving moves separated by whitespace
(half-turn metric: `U`, `U2`, `U'` each count as one move).

The solver:

1. **Converts facelets to cubie coordinates** — corner twist, edge flip,
   UD-slice edge positions, corner permutation, UD-edge permutation and
   middle-edge permutation — using move tables for all 18 moves derived by hand
   from the six face turns.
2. **Phase 1** searches all 18 moves with IDA* until the cube is in the
   subgroup G1 (everything oriented, UD-slice edges in the slice), guided by
   pruning tables built at runtime by BFS (slice×twist and slice×flip).
3. **Phase 2** searches only the 10 moves that stay inside G1 until solved,
   guided by runtime-built pruning tables (corner×middle-edge and
   UD-edge×middle-edge).
4. It samples many phase-1 solutions across several depths and all 18 first
   moves, ranks them by phase-1 length plus the phase-2 lower bound, and keeps
   the shortest complete solution.

All pruning tables are generated at runtime — no data files are shipped, and
the repo stays well under 1 MiB.

## Determinism

All work is budgeted by a fixed **node count**, never by the wall clock: no
`Date`, no randomness, no environment-dependent branching in the search. Two
runs on the same input produce byte-identical output.

## Practice results

On the kit's 10 practice cubes (scrambles of 16–18 moves, par 14–16):

| cube | moves | cube | moves |
|------|-------|------|-------|
| i001 | 21 | i006 | 21 |
| i002 | 20 | i007 | 21 |
| i003 | 21 | i008 | 19 |
| i004 | 21 | i009 | 20 |
| i005 | 19 | i010 | 20 |

Practice score **640,600** out of 1,000,000, all 10 instances answered, in
~11 s on the local machine (limit is 60 s for the whole set).

## Run it

```sh
MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=<output-dir> node main.ts
```

## License

MIT — see [LICENSE](LICENSE).
