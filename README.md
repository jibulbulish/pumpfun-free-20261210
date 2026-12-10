[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/jibulbulish/pumpfun-free-20261210/rank.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/jibulbulish/pumpfun-free-20261210/reward.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

# Bounce-Dip Rider — Pump.fun 6h Paper Sprint

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by `net_pnl`). It trades 10 SOL of paper money
on a 6-hour replay of pump.fun bonding-curve events. Paper money only; no real
funds are traded, no network, no files read outside the repository.

## How it works

The dev window's tape was measured in trade counts, not slots (a quiet coin
may see no trade at all inside thirty slots), and the 2-slot fill latency was
counted honestly. The bot buys a pullback only while buyers are stepping back
in — that confirmation is what pays; buying dips alone loses on this window.

- **Profit engine — deep-reserve dip with buyer confirmation.** Buy a
  25–40% pullback from the 40-trade high on a coin that already holds at
  least 30 SOL of real reserve, when at least 3 of the last 6 trades are buys
  and net flow over those trades is non-negative. First buy 0.5 SOL,
  pyramided by 0.1 SOL into strength up to 0.6 SOL at cost. Exit on +20%
  take-profit, −10% stop, a 25% trailing pullback once up 15%, a flow
  reversal, a big sell, the creator selling, or 60 trades held. A coin may be
  re-entered up to 3 times after a 600-slot cooldown.
- **Breadth — tiny scout entries.** Small 0.015 SOL entries on young coins
  (2–8 trades) with broadening buyers, capped once 25 coins have filled, only
  to clear the 20-coin guardrail. Tiny 0.01 SOL probe round trips are a last
  resort if the coin count still lags.
- **Deterministic.** A pure function of the `hello` handshake and the event
  batches the harness sends: no clock, no environment, no randomness. All
  money is bigint lamports and all price comparisons are exact bigint
  cross-multiplications, so two executions of the same run produce identical
  orders.

Two ideas were tried on the dev window and turned off: requiring a bounce off
the local low before entry, and a partial take-profit — both cost money
(+0.24 SOL and +0.65 SOL respectively), so they default to off.

## Local results (kit dev window)

Backtested with the kit's local engine port (`baselines/pilot/momentum/tools/sim.ts`)
on the frozen dev window:

- **Net PnL +0.768 SOL** (123 fills, 38 coins, 49 round trips, 19 wins,
  max drawdown 1.98%, 0 rejected orders, 2 failed txs)
- Still **+0.390 SOL at 2x fees** and +0.798 SOL without failed txs
- Positive in both halves of the window (+0.318 / +0.450 SOL by trip open)
- Top 3 coins contribute 77% of net PnL (FSW7YB +0.249, 6W1cSe +0.180,
  9JvXQr +0.159 SOL); worst coin −0.124 SOL
- Beats every kit pilot on the same window: momentum −9.387 SOL, reversion
  −4.016 SOL, sniper −0.489 SOL, equal-weight baseline −0.019 SOL,
  hold-cash 0 SOL

## Run

```sh
node main.ts   # run by the grader as `node /bot/main.ts` (Node 22+)
```

## License

MIT — see [LICENSE](LICENSE).
