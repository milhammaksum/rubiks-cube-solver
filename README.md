# Rubik's Cube Solver

A Rubik's Cube solver written from scratch for make.fun's "Build the best
Rubik's Cube solver" bounty. It reads ten scrambled cubes and writes a short
move string for each, in the half-turn metric.

## How it works

The solver is an implementation of Herbert Kociemba's two-phase algorithm,
written here from the algorithm itself.

- **Phase 1** brings the cube into the subgroup where every corner and every
  edge is oriented and the four middle-layer edges sit in the middle layer,
  using any of the 18 face turns.
- **Phase 2** solves inside that subgroup using only the ten turns that keep
  it there (U, U2, U', D, D2, D', R2, L2, F2, B2).

The cube is kept in cubie form (corner/edge permutation plus orientation).
Each phase works on small integer coordinates derived from that form:

- Phase 1: corner orientation (2,187 values), edge orientation (2,048), and
  the positions of the four middle edges (495).
- Phase 2: corner permutation (40,320), permutation of the eight U/D edges
  (40,320), and permutation of the four middle edges (24).

For every coordinate a move table is generated at runtime by applying each
turn to a representative cubie and reading the coordinate back. Pruning
tables are built by breadth-first search from the solved coordinate,
including the joint tables that make the bounds tight enough to hunt for
short solutions: phase 1 uses (twist x flip, flip x slice, twist x slice),
and phase 2 uses (corner perm x middle-slice perm, U/D edge perm x
middle-slice perm), which dominate the single-coordinate distances.

The search iterates the phase-1 depth d1 from 0 upward. For each d1 a
depth-first search of phase 1 runs to exactly d1 moves; every time it
reaches the subgroup it tries phase 2 at increasing depths, keeping only
totals shorter than the best found so far. Shallow phase-1 depths are
exhausted before deeper ones, which is what makes short solutions reachable.
A depth is only tried while even a very short phase-2 leg could still beat
the best total (d1 + 6 < bestLen), because the deepest depths otherwise
burn most of the budget looking for a leg of 6 moves or fewer that almost
never exists. Each phase-1 depth gets its own fixed node budget, so no
single depth can starve the others, and there is a hard cap per cube. The
budget is counted in search nodes, never in wall-clock time, so two runs
write byte-identical answers.

## Running it

Node 22 (or newer) runs it with no packages to install and no network:

```
node main.ts
```

It reads `/input/<id>/cube.txt` for each instance id (or
`$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt` (or
`$MAKEFUN_OUTPUT_DIR`), one space-separated move string per cube.

## Practice results

On the kit's ten practice cubes it scores **6,875.7 / 10,000** (average
19.3 moves per cube), against the house baseline's 5,854 — see RESULTS.md
for the per-cube table and the optimization history. A full run takes about
40 seconds on one CPU, inside the 60-second wall budget.
