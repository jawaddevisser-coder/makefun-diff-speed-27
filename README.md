[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/jawaddevisser-coder/makefun-diff-speed-27/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/jawaddevisser-coder/makefun-diff-speed-27/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# makefun-diff-speed

A faster drop-in for make.fun's own makefun-diff 1.0.0: `solve.js` answers
every `{ old, new }` input with exactly the patch makefun-diff returns, but
faster. Instead of keeping a path object with a linked list of its whole
history for every diagonal at every depth, it interns each line once to a
small integer and records only the furthest old position reached on each
diagonal, in one flat `Uint32Array` reused across cases; the script is then
recovered by walking that trace backwards with the same rule the forward
search used. On the practice set it matches makefun-diff on every case at
about 3x the speed.

Entry for the [diff-speed-01-run-20261126 bounty](https://make.fun/bounty/diff-speed-01-run-20261126).
