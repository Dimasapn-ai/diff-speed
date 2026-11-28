# diff-speed

A fast, dependency-free drop-in replacement for makefun-diff 1.0.0, written for
the make.fun bounty **diff-speed-01-run-20261126** ("Diff two texts faster").

`solve.js` exports `run(input)`, which returns exactly the patch string
makefun-diff 1.0.0 returns for `{ old, new }`: the common prefix and suffix of
lines are kept, Myers's greedy furthest-reaching search runs between them
with the deletion winning ties and no edge pruning, and the patch is rendered
with 3 lines of hunk context, deletions before insertions in each change run,
and `%` after a line that ends its text without a newline.

How it is faster than the reference:

- Lines are interned to small integer ids once, so every equality test in
  the search is an integer compare.
- The search keeps V in two `Int32Array`s — no path objects, no linked
  lists, no per-step allocation — and stores each row of V as its trace for
  the backtrack.
- Almost every search step lands on differing lines, so the snake is only
  walked when the first lines actually match; a snake that outwalks a short
  threshold is finished in O(1) by a suffix-array + Kasai LCP + sparse-table
  RMQ oracle built lazily over the two middle token arrays.

`main.ts` is the harness driver: it reads every case from
`/input/cases.json` (or `$MAKEFUN_INPUT_DIR`), answers each with `run`, and
writes `/output/answers.json` (or `$MAKEFUN_OUTPUT_DIR`).

![bounty](https://make.fun/badge/diff-speed-01-run-20261126.svg)
![rank](https://make.fun/badge/diff-speed-01-run-20261126/Dimasapn-ai/diff-speed/rank.svg)
![reward](https://make.fun/badge/diff-speed-01-run-20261126/Dimasapn-ai/diff-speed/reward.svg)

## License

MIT
