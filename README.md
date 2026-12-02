# stocks-race-24h-grid

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/trevor-for-f/stocks-race-24h-grid/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/trevor-for-f/stocks-race-24h-grid/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A long-only breakout bot for make.fun's 24-hour tokenized-stock race. It trades the four xStocks (NVDAX, QQQX, SPYX, TSLAX) against USDC on 1-minute bars: it buys when a symbol's close breaks above its trailing 240-bar high, pyramids in three tranches as the move extends, scales out in three tranches as the position gains, and exits on a 100 bps trailing stop, a 400 bps take-profit, or a break below the trailing 240-bar low. Every decision is a deterministic function of the bars seen so far — no clock, no randomness, no network.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=94h0zb9b&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
