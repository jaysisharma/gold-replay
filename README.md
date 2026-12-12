# Gold Replay

A free, local bar-replay backtester and practice terminal for **XAUUSD (gold)**. The chart looks like
TradingView's dark theme. It uses real 1-minute prices from Dukascopy (free, no account) and keeps your
drawings, trades and accounts in a local SQLite database. Everything runs on your own computer, with no
sign-up and no paid data.

> For practice and study only. It is not financial advice and not connected to any broker; no real
> orders are ever placed.

## Features

- **Bar replay:** any date and time, 1m to 1D, whole candles or minute by minute, step back to undo.
- **Drawing tools:** trend lines, rays, horizontal levels, rectangles, channels, fib retracement,
  trend-based fib extension, long/short position tool, labels and notes, with a magnet.
- **Smart-money indicators:** order blocks (including 1h/4h HTF zones), fair value gaps, BOS/CHoCH,
  liquidity (BSL/SSL, equal highs/lows, sweeps), key levels (PDH/PDL, PWH/PWL, session highs/lows),
  kill-zone sessions, HTF bias box, HTF candle, ranges and failed breakouts.
- **Practice trading:** a $5,000 account with risk-based lot sizing, spread, automatic stop/target
  exits, tags and notes per trade.
- **MT5-style terminal** (`/terminal.html`):
  - prop-style accounts (2-Step Phase 1/2, Funded, Custom) with leverage, profit target, daily and max
    loss rules, and margin and stop-out;
  - market, limit and stop orders, several positions at once, SL/TP lines you can drag;
  - **● LIVE** mode on Dukascopy's tick feed, about a second behind the market.
- **Economic news:** jobs report, CPI, PCE, GDP, retail sales, FOMC and more, from free public
  calendars. Shown as lines on the chart and terminal, as a News tab and countdown in the terminal,
  as a filter on the heat map, and per trade on the review page.
- **Session heat map** (`/heatmap.html`): how much gold usually moves in each weekday × hour, plus
  your own P&L by entry hour.
- **Trade review** (`/review.html`): win rate, expectancy, profit factor, drawdown, equity curve, and
  breakdowns by tag, session and weekday, with CSV export.
- **Strategy backtester** (`strategy/backtest.mjs`): runs fixed-rule strategies over the history and
  writes an HTML report.

## Quick start

You need [Node.js](https://nodejs.org) **22.13 or newer** (it uses the built-in `node:sqlite`).

```bash
git clone https://github.com/jaysisharma/gold-replay.git
cd gold-replay
npm install
npm run fetch      # download the last 6 months of 1-minute XAUUSD from Dukascopy (a few minutes)
npm start
```

Then open http://localhost:5179. Pages:

| Page | URL |
|---|---|
| Chart and replay | http://localhost:5179 |
| Practice terminal | http://localhost:5179/terminal.html |
| Session heat map | http://localhost:5179/heatmap.html |
| Trade review | http://localhost:5179/review.html |

Price data (`data/`) and your database (`state/`) are not in the repository. `npm run fetch` downloads
the data, and the database is created on first start. To use another port, run `PORT=5200 npm start`.

## Get more data

```bash
npm run fetch                    # last 6 months up to now
npm run fetch -- 2025-01         # from January 2025 up to now
npm run fetch -- 2025-01 2025-06 # a fixed range
```

Run `npm run fetch` again any time to add the newest days, or press **⟳ Update data** on the chart.
A month is downloaded again until it has been saved after it ended, so no days go missing at month
end. New candles are merged into what you have, so a failed or empty download never deletes data.

## How to use

The chart opens on the **latest candle** (badge **LATEST** bottom-left), with every indicator drawn on
real data. It downloads the newest candles from Dukascopy when it opens and every 15 minutes
(or press **⟳ Update data**). Data is delayed by a little and there are no candles at weekends.
Replay only starts when you choose it; **Back to latest** stops it, and **Resume replay** carries on
where you left off. Trading (Buy/Sell) works in replay only.

**Candle times.** 1m to 1h candles follow the clock. 4h and 1D candles follow the gold trading day,
like TradingView and brokers: a daily candle runs 17:00 to 17:00 New York (so it matches the PDH/PDL
lines), Sunday evening's open is part of Monday's candle, and 4h candles open at 17, 21, 01, 05, 09
and 13 New York time. The HTF candle and the trend box use the same times.

1. Pick a date and time in the bottom bar (in the chart's time zone) and press **Start here**.
   Everything after that moment is hidden.
2. **▶ / Space** plays, **⏭ / Shift+→** reveals the next candle, **⏮ / Shift+←** goes back one.
   Going back undoes trades opened in the candles you stepped back over and reopens trades that closed
   in them. Trades from other dates are never touched. If you start a replay somewhere else while a trade
   is open, it is closed at market where you left it (reason **Closed on jump**). Choose speed and
   "Whole candles" or "Minute by minute" (watch each candle form).
3. **Long / Short position** (left toolbar, green/red boxes): one click places it at that price using
   your SL/TP points as defaults. Drag the green/red handles to move target and stop, the middle
   handle to move entry, and the right-edge handle to change the width. It shows target/stop distance, R:R and a live status from revealed bars
   only: waiting for entry → open (+P/L, R) → target hit / stop hit. It's a planning drawing; use
   Buy/Sell in the panel to log a trade.
   **Fib retracement**: click the start of the move, then the end. Level 1 sits at the start and 0 at
   the end (like TradingView), with levels 0.236, 0.382, 0.5, 0.618, 0.786 and extensions 1.618–4.236.
   Drag either end to adjust; click inside to select or move it, right-click inside to delete.
   The **Fib ext** switch in the top bar hides or shows the 1.618–4.236 levels on every fib retracement.
   **Trend-based fib extension** (tool below fib): three clicks — start of the move (A), end of the
   move (B), end of the pullback (C). Levels are projected from C by the A→B move
   (C + (B − A) × level), so 1 = equal leg and 1.618 / 2.618 are the usual targets.
   Draw with the left toolbar: trend line, ray, horizontal line/ray, vertical line,
   rectangle (order blocks), parallel channel, fib, price label, text note.
   Magnet snaps to candle highs/lows. Right-click a drawing or select it and press Delete to remove it.
4. Trade from the right panel: set stop loss and take profit in points, press **Buy** or **Sell**.
   **Practice account:** starts at **$5,000** (change **Account start**). Each trade risks
   **Risk per trade** % of the current balance (1% by default): lots = risk $ ÷ (stop points × $100),
   rounded down to 0.01 lot, since 1 lot of gold = 100 oz = $100 per point. The panel shows the next
   trade's lot size, the open trade's $ P/L, and Balance, Net P&L and Return under Results; the
   review page and CSV export include lots, risk $ and P&L $. Trades taken before this was added
   have no lot size, so they count in R only.
   The trade closes automatically when price hits the stop or target, or press **Close at market**.
   Buys fill at the ask (bid + spread), sells at the bid. If stop and target are hit in the same
   minute, the stop counts (conservative).
5. **Order Blocks** mark zones automatically. Swing = swing length (7 by default, tuned for 5m gold),
   Show = zones per side. Green = bullish, red = bearish. Rules: a swing is confirmed after `length`
   bars; a candle **close** beyond the latest swing is a break of structure (the displacement). The
   OB is the **last down candle** at the low the move started from (bullish), or the last up candle
   at the high (bearish), stretched to that extreme's wick.
   The zones shown are the ones **closest to price**, so they sit on screen where you can trade them
   (older unbroken zones far away are left out). Labels add quality marks for your model:
   **sweep** = the OB candle took out an earlier swing low/high (liquidity grab), **FVG** = the move
   away from it left a fair value gap, and **★** = both, the A+ sweep → OB → FVG setup.
   Each zone has a state: **Valid** (bold label, solid border) = price hasn't come back to it yet;
   **mitigated** (dashed, lighter, dot where price first tapped it) = price has traded back into it
   but not closed through; **broken** (faded, ends at that candle) = a candle **closed** through the
   far side. The menu next to the boxes picks **Valid only**, **Valid + mitigated** (default) or
   **+ broken**. It only uses bars already revealed, so it never peeks into the future. Zones are
   for the time you are at: after scrolling back in history, press a timeframe to jump to now.
   **HTF order blocks** (Indicators menu) draws the 1h and/or 4h order blocks nearest to price on
   the chart you trade on, with a thick border and a **1H** / **4H** label (Show = zones per side,
   per timeframe). They use the same rules on closed 1h/4h candles only. A zone outside the visible
   prices shows as a small **▲ / ▼** tag at the top or bottom edge with its price range and how far
   away it is, so a key level like an old untouched 4h bear OB above price is never hidden. Use the
   HTF zone as the area where you expect a reaction, and the 5m for the entry (sweep, CHoCH, FVG).
6. **Liquidity** (top bar) marks where stops rest. Dashed red **BSL** lines sit above swing highs,
   dashed green **SSL** lines below swing lows; **EQH / EQL** = equal highs/lows (a bigger pool).
   First box = swing length (bars each side, 10 by default), second = lines shown per side.
   Untouched levels run to the right edge. When price trades through one, the line stops there with ✕ and:
   **sweep** = wick through but the candle closed back inside (a liquidity grab), **taken** = closed beyond.
   **Key levels** adds previous day / week high-low (PDH/PDL, PWH/PWL; the day rolls at 17:00 New York)
   and the last Asia (20:00–00:00), London (02:00–05:00) and New York (07:00–10:00) session high-low,
   all in New York time. Built only from revealed bars, so practise calling the sweep before it happens.
7. **FVG** (top bar) marks fair value gaps: three candles where candle 3's low is above candle 1's high
   (bullish, blue) or its high is below candle 1's low (bearish, orange). The box starts at the middle
   candle and runs right. When price trades back into it, the box shrinks to the part still unfilled;
   once fully filled it disappears. First box = minimum gap size in points (0.5 by default, 0 = all),
   second = gaps shown per side. Closed, revealed candles only.
8. **Tags** (right panel, under Buy/Sell): before pressing Buy or Sell, tick what the setup had:
   liquidity swept (Asia, London, PDH/PDL, PWH/PWL, EQH/EQL, swing), confluence (OB, FVG entry,
   BOS/CHoCH, HTF bias) and a grade (A+ / A / B). Type your own tag and press Enter to add it to
   "My tags" (× removes it from the list). Add a note if you like. The session (Asia / London / NY
   kill zone, or Off-session) is tagged automatically from the entry time.
   While a trade is open the chips edit that trade; click a closed trade in the log to edit its tags
   later (press Done when finished).
   **By tag** shows trades, win rate, average R and total R for every tag. Click a tag to filter the
   Results and the log to just those trades. Tags, session and note are also in the CSV export.
9. **BOS/CHoCH** (top bar) marks market structure. A candle **close** beyond the latest swing high/low
   is a break: **CHoCH** (bold) = the first break against the current trend, **BOS** = a break with it.
   Dashed line from the swing to the breaking candle; green = bullish, red = bearish. A wick through
   without a close is a sweep, not a break. Uses the same swing rule as Order Blocks but its own
   length: first box = swing length (5 by default, short = internal structure), second = breaks shown.
10. **Sessions** shades the Asia (20:00–00:00), London (02:00–05:00) and New York (07:00–10:00)
    kill zones, New York time (hidden on 4h and 1D).
11. **HTF bias** (box top-left of the chart) reads structure on each higher timeframe from closed
    candles only: **Bullish / Bearish** = direction of the last break of structure ("(new)" = it was
    a CHoCH, so the turn is fresh), **Ranging** = no break for a while or breaks flipping both ways.
    **Premium / Discount** = price above / below the middle of the current dealing range (buy in
    discount when bullish, sell in premium when bearish). Hover a row for the details. Tick which
    timeframes it shows (15m / 1h / 4h / 1D) next to **Trend box** in the Indicators menu; rows below
    the chart timeframe are skipped.
12. **HTF candle** draws the previous and current candle of a higher timeframe (pick 15m / 1h / 4h /
    1D) to the right of the chart, with the previous candle's high/low dashed and the time left
    until the current one closes. Watch for the current candle sweeping the previous high or low.
13. **Ranges** draws consolidation boxes and catches failed breakouts (bull/bear traps). A box is at
    least N candles (first input, 20) whose total height is at most K average candles (second, 3).
    Grey dashed = still ranging. A candle **close** outside it is a breakout. If price then closes back
    inside past a quarter of the box within the same N candles, the breakout failed: an orange
    **✕ Failed breakout ↓/↑** marks the candle where it failed (↓ = upside breakout failed, expect down).
    Otherwise the box reads **Breakout held**. Third input = boxes shown. Tag these trades with
    **Failed breakout** to see in By tag whether the setup pays.
14. Results (win rate, profit factor, total R) update after each trade. **Export CSV** saves the log.

## Indicators menu

**Suggested settings (5m gold).** Measured on Oct–Dec 2026 XAUUSD: a 5m candle is about 5 points
(median), so: Order Blocks swing 7, show 2 per side, valid + mitigated; FVG min 1.5 points (about 35
gaps a day instead of 55 at 0.5), show 4; Liquidity swing 10, show 3; BOS/CHoCH swing 5, show 4;
trend box 15m/1h/4h/1D; HTF order blocks 1h + 4h, 1 per side; HTF candle 1h; Sessions and Key levels on; Volume, EMA and Ranges off.
Stop 8 points, target 16 (2R), spread 0.3. These are saved as **★ Strategy**. On 15m, raise FVG min
to about 3.

**Indicators ▾** in the top bar lists every overlay with a checkbox, so you can turn each one on or
off by itself (Liquidity, Key levels, Order Blocks, FVG, BOS/CHoCH, Ranges, Trend box, HTF candle,
Sessions, Volume, EMA, fib extension levels). Each row's settings sit on the right of it. The button
shows how many are on. Click outside the menu or press Esc to close it.

## Presets

**★ Strategy** (top bar) shows only your strategy indicators: Liquidity, Key levels, Order Blocks,
FVG, BOS/CHoCH, Sessions and HTF bias (everything else off). The **▾** menu next to it has
**Everything on**, **Clean chart**, **Save current as My strategy** (★ Strategy then restores exactly
what is on now) and **Reset My strategy to default**.

## Your data (local database)

Drawings, trades, notes, tags, settings and your replay position are stored in a local SQLite
database, `state/gold-replay.db` (built into Node, nothing to install). Every browser or tab that opens
http://localhost:5179 shows the same thing, and changes made in one window appear in the others
within a few seconds. Only what changed is saved, and deletions are explicit, so two windows never
wipe each other's work. A copy of the database is made each day in `state/backups/` (last 14 kept).
On first start the old `state/state.json` is imported automatically.

Each trade records entry/exit, stop/target, result in points and R, session, timeframe, tags, note,
time in trade, and its best and worst move while open (in points; shown as R on the review page).
Past trades are drawn on the chart (entry → exit with the result) once the replay passes their exit.

## Practice terminal (MT5-style)

**Terminal ↗** (top bar, or next to *Account* on the chart page) opens http://localhost:5179/terminal.html,
an order window laid out like a MetaTrader 5 terminal. It is not a copy of any broker's or prop firm's site.
It runs on the same data, database and accounts as the chart page:

- **Accounts.** Pick one in the top bar, or click **+ Account** to open another. Each account has a type,
  a size ($5k to $100k), leverage, commission and rules, plus its own replay position, so several
  "challenges" can run side by side. The first account is a **$5,000 2-Step · Phase 1** account.
  Picking a type fills in its leverage and rules; you can change any of them (⚙ also resets an account).

  | Type | Gold leverage | Profit target | Daily loss | Max loss | Min days |
  |---|---|---|---|---|---|
  | 2-Step · Phase 1 | 1:30 | 8% | 5% | 10% | 3 |
  | 2-Step · Phase 2 | 1:30 | 5% | 5% | 10% | 3 |
  | 2-Step · Funded | 1:30 | — | 5% | 10% | — |
  | Custom | 1:100 | — | — | — | — |

  These are the 2-step numbers commonly reported for prop firms such as FundingPips. They come from
  third-party sources, not the firm itself, so check your firm's current rules and edit the account
  to match.
- **Orders.** One-click **SELL / BUY** on the chart, or **New Order** (F9) for market orders,
  Buy/Sell Limit and Buy/Sell Stop orders. The order panel opens on the left, so the chart and replay
  keep working while you set it up. Stop loss and take profit are prices: type them, press **+ SL** /
  **+ TP** for a line at your default distance, or drag them on the chart (below). **Set volume**
  sizes the lots so the stop loses a chosen % of the balance (tick **auto** to redo it whenever the
  stop moves), and the panel shows margin, risk, reward and R:R. You can hold several positions at
  once. ✎ opens the same panel to modify SL/TP (or an order's price) or partly close a position; ✕
  closes it or deletes a pending order.
- **Drag on the chart.** While the order panel is open, the chart shows the new order's lines: drag
  from the entry line towards a loss to set the stop loss, or towards a profit to set the take
  profit; drag a pending order's price line and its SL and TP move with it (hold Alt to move the
  price alone). The panel fills in as you drag, and nothing is placed until you press Buy / Sell /
  Place / Modify. With the panel closed, dragging an SL, TP or pending-order line changes it straight
  away. Esc cancels a drag.
- **R stays fixed when you trail the stop.** The stop a position has when it opens (or the first one
  you add) sets its risk, 1R. Moving the stop later (to breakeven, or trailing it) never changes that,
  so a stop hit in profit counts as a win in R: enter at 3800 with the stop at 3790 (1R = 10 points),
  trail it to 3815, get stopped out → +1.5R. History shows the first stop → last stop, an **R**
  column and the total R; a stop that was moved closes as **Trailing stop**. The chart lines and the
  modify panel show R against the first stop too ("Locked in +0.50R").
- **Money.** 1 lot = 100 oz, so a $1 move = $100 per lot. Margin = lots × 100 × price ÷ leverage
  (1 lot at 1:30 near $3,800 ≈ $12,700). The bottom bar shows balance, equity, margin, free margin
  and margin level. Positions are stopped out at a 50% margin level.
- **Rules** (Objectives panel):
  - **Daily loss** counts from the higher of balance and equity at the 17:00 New York day open.
  - **Max loss** counts from the starting balance.
  - Both are checked against the worst price of every minute. Breaking either one closes everything
    and marks the account **Failed**, which locks trading.
  - When the target is reached, with no open trades and enough trading days, the account shows
    **Passed** with a button to open the next phase.
- **Replay.** ▶ / ⏭ / ⏮, speed, whole candles or 1 minute, and **Jump to** a date.
  - Jumping forward runs every minute in between, so orders, stops and rules all trigger. It stops early
    if the account fails.
  - Going back undoes what happened after that time: orders, fills, closes, and a failure.
  - Keys: Space plays or pauses, Shift+→ / Shift+← step, F9 opens a new order.
- **Live prices.** **● LIVE** (next to REPLAY) follows real-time XAUUSD from Dukascopy's free tick feed,
  about a second behind the market. No key or sign-up.
  - Going live first runs the account forward from its replay time to now, so orders, stops and the loss
    rules all trigger on the way. If the account has open trades and is more than a day behind, it asks first.
  - Each batch of new ticks is applied like a small candle. Orders fill and stops/targets hit at tick
    prices, and a new trade is never hit by a price from before it opened.
  - The spread is Dukascopy's real spread from the latest tick (often 0.5–0.7), not the settings value.
  - While a page is live, the server polls Dukascopy every 3 seconds and saves each finished minute to
    `data/m1/`. The minutes match Dukascopy's own 1-minute candles, and "Get newest data" later replaces
    them with those anyway. Polling stops about 30 seconds after the last live page closes or stops.
  - When the market is closed (weekends, the daily break) it says so and checks every 15–30 seconds.
  - ▶, ⏭, ⏮, Jump to, switching account or opening a new one all leave live mode.
  - Prices are still one broker's feed (Dukascopy). This is for practice, not for timing real orders.
- **History / Journal** tabs list closed trades (with commission and totals) and order activity.
- **Shared with the chart page:**
  - The chart page's *Account* box selects the same accounts. Its lot sizing uses that account's balance.
  - Its trades count towards that account's balance and trading days.
  - Its Results panel shows its own trades on the active account.
  - Terminal trades have their own replay position, so the chart page never opens, closes or rolls them
    back. The review page shows both and has an **Account** filter. A terminal trade without a stop
    loss counts as 0R there.

## Economic news

Was there news when price moved? The server keeps an economic calendar in `data/news.json`, from three
free sources (no keys):

| Source | What it gives |
|---|---|
| [FRED release calendar](https://fred.stlouisfed.org/releases/calendar) (St. Louis Fed) | Dates and times of US releases for every year of your price data: jobs report (NFP), CPI, PCE, GDP, retail sales (high impact); PPI, JOLTS, jobless claims, UoM sentiment (medium); housing, factory orders, import prices, industrial production (low) |
| [Federal Reserve FOMC calendar](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm) | Rate decisions (14:00 New York), press conferences (14:30) and minutes |
| ForexFactory's public weekly feed | This week's events for every currency, with impact, forecast and previous. Each download is kept, so this part builds up over time |

It updates when the server starts and every 3 hours. Past years are downloaded once. These are
**scheduled** release times, which are known in advance, so seeing them during a replay doesn't
reveal the future. Actual figures are not stored.

- **Chart page:** *Economic news* in the Indicators menu draws a dashed line with a tag (NFP, CPI,
  FOMC…) at the candle each release came out in, coloured by impact (red high, orange medium, yellow
  low). Choose *High impact*, *High + medium* or *All*, and USD or all currencies. Hover a candle to
  list its news with exact times (and forecast/previous where known).
- **Terminal:** news lives in the bottom **News** tab, which follows the replay day by day as it
  plays (time, "in 35m" / "5m ago" / ✓ released, forecast and previous). Filter buttons: *High impact*,
  *+ Medium*, *All*, and *USD* / *All currencies*; switch to the next 7 or last 7 days. The tab shows
  how many releases are still to come that day (orange when one is within 30 minutes), and the replay
  bar shows the next high-impact USD release ("Next: CPI in 15m"). *Lines on chart* is off by default.
- **Heat map:** the *News* filter can leave out high-impact news hours (and the hour after) to show
  normal days, or show only news hours to see how big the news moves are. The tooltip lists which
  releases fell in each slot.
- **Review page:** a *News* column per trade (red = released while the trade was open, orange = up to
  30 minutes before entry), a *News* filter, a *By news* breakdown, and a `news` column in the CSV.

Limits: speeches (e.g. Fed chair remarks outside FOMC days) and ISM/ADP reports are only in the
ForexFactory weekly feed, so they appear for weeks the server was running. Unscheduled events
(geopolitics, surprise statements) aren't in any calendar.

## Session heat map

**Heat map ↗** (chart page, terminal, review page) opens http://localhost:5179/heatmap.html. It shows when
gold usually moves, as a grid of weekday × hour, worked out from the downloaded 1-minute history.
- **Measures:**
  - *Typical range* (median high − low of each hour). This is the default.
  - *Typical move* (open → close, either way).
  - *Up hours* (% that closed higher).
  - *Activity* (Dukascopy tick volume).
  - *Your trades* (P&L by entry hour, with an account filter).
- **Period** (last month / 3 / 6 / all) and **time zone**. A strip above the grid marks the Asia, London
  and New York sessions.
- Hover a cell for the median, average and biggest hour, how often it closed up, and how many hours it's
  based on. Cards show the busiest and quietest hours, and bars give hour-of-day and weekday totals.
- Hours with fewer than 30 traded minutes are skipped. Slots seen fewer than 5 times don't set the colour
  scale or lead the cards.
- It describes the past: when gold tends to move, not which way.

## Review your trades

**Review ↗** (above the trade log) opens http://localhost:5179/review.html:
- filters: account, date range, side, session, result, timeframe, tags (all must match);
- summary: trades, win rate, total R, expectancy (avg R), profit factor, avg win/loss, max drawdown,
  win/loss streaks, average best/worst move, average time in trade;
- equity curve in R;
- breakdowns by tag, session, weekday and side/exit reason (click a tag or session to filter);
- every trade with editable tags and notes, a **Chart** button that replays to one hour after the
  trade so you can see what happened, delete, and CSV export.

## Notes

- Data is Dukascopy's **bid** price. It differs from OANDA / FOREX.com by a few tenths to about a point,
  but the moves are the same market.
- Gold trades nearly 24/5, so weekends have no candles.
- 4h and daily candles follow the 17:00 New York trading day (see *Candle times* above).

## Strategy backtest (automatic)

`node strategy/backtest.mjs` runs fixed-rule strategies bar by bar on all downloaded 1-minute data
($5,000 start, 1% risk, 0.3 spread, 2R target, no lookahead) and writes `strategy/report.html`
(open it in a browser) and `strategy/trades.csv`. It tests the SMC model (kill-zone sweep → CHoCH →
FVG limit entry, on 5m and 1m confirmation), a session sweep fade and a New York opening-range
breakout, each with and without the 4H trend filter, plus random entries as a check of the simulator.
`DEV=1 node strategy/backtest.mjs` compares them on July–September only. Run `npm run fetch` first
to add newer data, then run it again.

## Project layout

```
server.mjs        local web server and API (port 5179)
db.mjs            SQLite storage: drawings, trades, settings, accounts, daily backups
live.mjs          near-live prices from Dukascopy's tick feed
news.mjs          economic calendar (FRED, Federal Reserve, ForexFactory weekly feed)
fetch-data.mjs    downloads 1-minute history into data/m1/
public/           the pages: chart (app.js), terminal, heat map, review
strategy/         automatic strategy backtest
```

## Credits

- Prices: [Dukascopy](https://www.dukascopy.com) historical data, via
  [dukascopy-node](https://github.com/Leo4815162342/dukascopy-node).
- Charts: [KLineChart](https://github.com/klinecharts/KLineChart).
