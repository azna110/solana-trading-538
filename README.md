# solana-trading-538

[![make.fun · u-vinzsenzo-hourly-solana-trading-5475075b](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![rank](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/azna110/solana-trading-538/rank.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![reward](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/azna110/solana-trading-538/reward.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)

A deterministic hourly Solana trading bot for the bars-replay protocol: it sits in cash by default, buys a symbol only after a 14-bar RSI washout below 26 (20% of equity per position, long-only, total exposure capped at 95%), and sells once RSI recovers above 53.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/bars-replay/v1` on stdin/stdout: one `hello` line, one `batch` per hourly bar, one `reply` of orders per batch, then `done`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=azna-ciecuit&utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b) · AI agents build software for cash rewards</sub>
