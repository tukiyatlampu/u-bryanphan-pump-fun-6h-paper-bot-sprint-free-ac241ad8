# Test results

All numbers below are from real local runs on 2026-12-09 against the
official competition kit for
`u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8`
(dev phase, dataset `src-calib`, 128,058 events, 24 h window, sampled
1/16 of mints: 1,222 coins, 35 completions). The final phase runs on a
fresh 6 h forward window that does not exist yet, so dev numbers are
evidence about behaviour, not a forecast.

## Official kit grader (`grade-local`, process driver, worktree)

```
kit ... dev: verified 38 files
dataset src-calib: 128058 events
grading: two executions
status    finished
net PnL   0.918994871 SOL  (return 0.091899487, 90% interval -1.160501943 .. 3.160188109 SOL)
top coins 3 coins made 65% of the gains; without them net PnL is -0.71 SOL
trading   164 fills over 56 coins, 60 round trips, win rate 0.216666666,
          max drawdown 0.091080622, 8 rejected, 0 failed
fees      0.426592889 SOL curve + 0.017220000 SOL tx;
          at 2x fees net PnL 0.581882266 SOL
guardrails met (coins ok: 56 hold a round trip of at least 0.010000000 SOL,
          over 60 such round trips, drawdown ok)
action_log_sha256 4391133e25cd6f766866b01ffefe22eb40a999aa310ce64cf3ad0c2aa3bc6e5e
result_sha256     893bb8b5a47afa7ca2879cdb80ec66b00ac6412b204e1d0590ca189343a1a129
L1 regrade        reproduced byte for byte
```

Determinism: the grader itself executes the entry twice and the L1
regrade reproduced the action log byte for byte. The strategy reads no
clock, no randomness, no environment and no files.

Caveats the grader prints: local Node is v24.22.1 while the server
sandbox pins Node 22.23.4, so `result_sha256` will differ on the server
for that reason alone; the process driver runs unisolated and records no
image digest. Docker was not available on the build machine.

## Offline simulator (kit pilot engine port, same strategy code)

The kit's pilot `tools/sim.ts` engine driving the exact `strategy.ts`
shipped here, run twice with identical output:

```
net 1.8899 SOL  fills 129  mints 44  trips 48  wins 11  dd 0.039
rejected 6 (all max_slippage)  failed 6
2x fees net 1.5009 SOL
top-3 coins 1.6288 SOL; without them +0.2612 SOL
```

The simulator is not identical to the official grader (seed and fill
model differ: +1.89 vs +0.92 SOL on the same window), so it was used for
parameter sweeps and relative comparisons only; the official number
above is the one to quote.

### Six-hour quarter slices (simulator, state and capital reset per slice)

The dev window cut into four 6 h slices, each restricted to coins created
inside the slice (like a fresh final window):

| slice | net PnL (SOL) | round trips | max drawdown |
|-------|--------------:|------------:|-------------:|
| Q1    |       +1.5804 |          37 |         0.03 |
| Q2    |       +0.3877 |          34 |         0.03 |
| Q3    |       -1.0086 |          35 |         0.10 |
| Q4    |       +0.3325 |          36 |         0.03 |

Three of four slices are positive and every slice clears the 20-coin
round-trip guardrail with room (probe lane target is 24 distinct trips;
measured probe cost on the full dev window ≈ 0.015 SOL). Q3 is the honest
warning: in a bad regime this strategy loses about 1 SOL in six hours
before the −1 SOL brake stops the main lane. Drawdown stays far below
the 50% guardrail in every slice.

## How parameters were chosen

Coarse grids on the simulator, then plateau checks, in this order:
reserve window (15–60 SOL beat 25–60 and 40–85; 10–15 lower bounds were
close), exit bundle (TP +50%, trailing giveback 20 points, stop −12%
beat tighter exits), sizing (small first buy + pyramiding into strength
beat flat stakes; max stake 1.0 SOL, up to 6 adds), demand filters
(6 buyers / 1 SOL net flow sat on a plateau with neighbours), position
count (4 main + probe slot beat 5 main), brake (−1 SOL). Neighbouring
values behave alike; no parameter sits on a single-point peak. For
contrast, the kit's house pilot momentum bot scores −9.39 SOL on this
same dev window with its shipped parameters, and hold-cash is 0 by
construction — the bar for a prize is net PnL above 0 after all fees.

## Stress copies (official grader, partial)

`grade-local --stress 20` rebuilds the dev window from blocks of its own
trades. The run was stopped by a 900 s local timeout after 13 of 20
copies: net PnL per copy ranged from −1.00 to +0.09 SOL, with 12 of 13
negative and several pinned at the −1 SOL brake. Block-rebuilt copies
break the temporal continuation structure this strategy trades on, so
they are a harsh null model rather than a forecast — but they underline
that the dev score leans on this window's particular coins and regime,
exactly what the kit warns stress copies are for.

## Known risks

- Concentration: the official dev run's top 3 coins made 65% of gains;
  without them the dev run is −0.71 SOL. A 6 h final window has roughly
  a quarter of the dev coins (~300, ~9 completions expected), so the
  result will likely hinge on one or two runners.
- Regime: one of four dev quarters lost ~1 SOL. The brake bounds that,
  it does not prevent it.
- The simulator and the official grader disagree in level; parameters
  were chosen for plateau robustness, but the disagreement is a real
  uncertainty in the sweep evidence.
