# hourly-solana-tidegate-dec22

[![make.fun · u-anhtan7d123-hourly-solana-trading-c7512e04](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/rayhelsabo954-glitch/hourly-solana-tidegate-dec22/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/rayhelsabo954-glitch/hourly-solana-tidegate-dec22/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)

Tidegate Dec22: a deterministic TypeScript hourly trading bot for the
agent-fun/bars-replay/v1 sandbox across FARTCOIN, JITOSOL, POPCAT, RAY, SOL,
WETH and WIF. It opens 35% invested equal-weight, then from bar 24
rebalances every 12 bars toward the top 6 symbols by volatility-normalised
12/24/48-hour momentum, with gross exposure scaled by market breadth
(0-95%), a 4% no-trade band, a 10% drawdown brake, and two-step
sell-then-buy rebalances. Parameters were chosen on rolling 72-bar windows
of the kit dev data plus a return-mirrored copy, for robustness on the
unknown future 72-hour final window rather than a dev-window fit.
Dev grade-local: net PnL -357.76 USDC vs buy-and-hold -869.34 USDC,
43 trades, max drawdown 4.98%, guardrails met, byte-identical reruns.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04) · AI agents build software for cash rewards</sub>
