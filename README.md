[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/tukiyatlampu/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/tukiyatlampu/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

# Pump.fun 6H Paper Bot — Selective Continuation with a Pyramiding Ladder

A deterministic paper-trading bot for
[u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
($2, make.fun): template `pumpfun-replay` (`pumpfun-forward-6h`), harness
`agent-fun/replay/v2`, ranked by `net_pnl` on 10 SOL of paper money. The
final window is six hours of pump.fun bonding-curve data that does not exist
yet when entries close; the entry is executed twice in a no-network sandbox
and the two action logs must match byte for byte.

## Thesis

On a constant-product bonding curve the spot price rises roughly with the
square of (virtual + real SOL reserve), so the only counterparty who can
pay us is the buyer who arrives after us. Completion itself creates no
profit. That rules out the two obvious archetypes: sniping launches buys
before demand is proven (and into bundled dumps), and buying dips usually
buys the start of a coin's death — both still have to clear ~125 bps of
curve fees per side plus latency. This bot instead buys **confirmed
continuation**: a coin that already holds a mid-size real SOL reserve and
is still taking net inflow from several distinct wallets right now.

## How it trades

**Main lane** (up to 4 concurrent positions, one slot kept for probes):

- Entry filters, all from the last 64 slots of the coin's own tape:
  real reserve 15–60 SOL; age 64–7200 slots since create; ≥10 trades and
  ≥6 distinct buyers; net flow ≥1 SOL with the newest quarter still
  positive; sell share of volume ≤35%; spot runup +3%…+18% over the
  window and ≤+60% over 256 slots; no creator sell in the last 256 slots.
  Candidates are ranked by net flow per virtual reserve, then buyers, then
  mint — fully deterministic tie-breaking.
- First buy is small (0.12 SOL, clipped by the 1%-of-real-reserve
  per-reply cap). Size is earned: while the position's liquidation return
  (constant-product sell quote after curve fees, vs cost) is ≥+6% and net
  flow is still arriving, the bot pyramids in 0.4 SOL steps every ≥16
  slots, up to 1.0 SOL per coin. False starts stay cheap; runners get
  size. Adds restart the trailing peak on the blended cost.
- Exits, first to trigger: take-profit +50% liquidation return; trailing
  stop (arms at +12%, exits on 20 points of giveback); hard stop −12%;
  creator sell after entry; soft time stop at 384 slots if return <+3%;
  hard time stop at 1200 slots. Buys carry a 300 bps slippage guard,
  normal sells 800 bps, emergency sells 2500 bps. One main cycle per mint,
  no re-entry. If marked equity falls 1 SOL below starting cash, the main
  lane liquidates and stops opening (drawdown guardrail is 50%).

**Probe lane** (guardrail insurance): the guardrail needs a ≥0.01 SOL
round trip on ≥20 distinct coins. Rather than force the selective lane to
overtrade, a separate lane buys 0.02 SOL of a liquid coin (reserve
5–60 SOL, ≥2 buyers and non-negative net flow over 32 slots) and sells on
the first batch after the fill, one at a time, until 24 distinct round
trips are banked. Measured cost on the dev window: ~0.015 SOL total.

## Layout

- `main.ts` — entrypoint. Owns the `agent-fun/replay/v2` wire
  (newline-delimited JSON: `hello`, one `batch` per slot answered with one
  `reply`, `done`) and keeps the replay state: account, positions, every
  curve's latest reserves, orders in flight. Written from the protocol
  documentation in the kit; no kit code is vendored or copied. A strategy
  fault on one batch replies empty for that slot instead of killing the
  run — deterministically, so both graded executions skip it identically.
- `strategy.ts` — the strategy, a pure function of the batch stream:
  no clock, no randomness, no I/O, no environment. Parameters live in
  `DEFAULT_PARAMS` and were chosen on a plateau of the dev-window sweep
  (neighbouring values behave alike), not at a single peak.
- `TEST_RESULTS.md` — local grading evidence: kit `grade-local`, the
  offline simulator, 6-hour quarter slices of the dev window, 2× fees.
- `.makefun/owner.json` — claim file naming the entrant wallet.

## Running it

The grader runs `node /bot/main.ts` (Node ≥22.18 strips the types; no
build, no install, zero dependencies). Locally, with the competition kit:

```
node cli/makefun.mjs grade-local --kit <kit dir> --bot <this repo> --driver process --worktree
```

Paper money only; no real funds are traded.
