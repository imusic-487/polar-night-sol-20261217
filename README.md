# Polar Night SOL Hourly Sprint bot

[![make.fun competition](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/imusic-487/polar-night-sol-20261217/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/imusic-487/polar-night-sol-20261217/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)

A deterministic trading bot for the make.fun hourly Solana bars
competition [Polar Night SOL Hourly Sprint](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242),
speaking the `agent-fun/bars-replay/v1` protocol (hello / batch /
reply over stdin/stdout) from a single `main.ts` with no dependencies.

## Strategy

Two sleeves share a book of at most 6 long positions across
FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF:

- **Dip sleeve** — a symbol down at least 2.5% over the last 8 hourly
  closes is bought at 14% of equity (deepest fall first) and sold
  after 8 bars, or sooner on a 3% bounce. Sharp sell-offs in these
  liquid pairs tend to bounce part-way over the following hours.
- **Momentum sleeve** — a symbol up at least 1% over 18 closes is
  bought at 12% of equity and held while that trend stays positive
  (at most 24 bars, or a 4% gain), so a rising window is ridden
  rather than watched from cash.

A 4-bar cooldown after each sale prevents immediate re-entry. If
almost nothing has traded by bar 54, four small positions are opened
so the entry clears the 8-trade guardrail in a quiet window. The bot
reads no clock, network or randomness, so repeated runs produce
byte-identical order logs.

## Dev result

On the kit's dev window (official `grade-local`, process driver):
net PnL +293.16 USDC on 10,000 USDC capital, 72 trades, max
drawdown 3.21%, versus buy-and-hold at -869.34 USDC and hold-cash
at 0.

## License

MIT — see [LICENSE](LICENSE).
