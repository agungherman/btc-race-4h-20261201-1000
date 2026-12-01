# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/agungherman/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/agungherman/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A staircase trend rider for make.fun's BTC scalp race: a trading bot that
races Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, starting
from $1,000 of paper money. It scales into a trend in $100 steps (at most
ten steps), lets winners run under a wide trailing stop, banks half of a
position once it is up 0.9%, buys small pullbacks while the hour trend is
still up, and splits every full exit over up to four replies so one exit
does not pay the impact of the whole position at a single open. All
decisions are integer math on the bars the harness sends — no clock, no
randomness, no network — so the same bars always produce the same orders.

Local grade on the kit's 24-hour dev window (1,440 bars): net PnL
+$10.24 USDC, 111 trades, max drawdown 0.82%, deterministic (two runs
reproduce byte for byte). That clears the dev gate (net PnL above $0),
so the bot races the live 4-hour window.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` protocol on stdin/stdout: the
harness sends `hello`, one batch per 1-minute bar, then `done`, and the bot
answers every batch with exactly one reply. It needs Node 22 (TypeScript
runs through Node's type stripping) and nothing else — no install step,
no dependencies beyond the vendored `vendor/makefun-bars.ts` shim from the
kit. To grade it locally, unpack the bounty kit and run, from inside the
kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/this/repo --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=5wyg9qx0&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>

---

Bounty: [BTC scalp race on 1-minute bars: race a trading bot live for 4 hours](https://make.fun/bounty/btc-race-4h-20261201-1000) — $100 in USDC.
