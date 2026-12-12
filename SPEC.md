# Long Exposure: build spec

The spec the code was built from, kept as a record. Files it names outside this repo belong to the prototype.

## Changes after the build started (05:05 UTC, 7 Dec) — these override the sections below

1. **Radius is no longer log(tx).** Tests on the real day showed hard artificial rings at capped counts. The day model gains two parallel arrays of integers 0..1000:
   - `sky`: each token's fixed place in the sky, area-uniform from a hash of its mint: `round(1000 * sqrt(fnv1a32(mint) / 2^32))` (FNV-1a 32-bit over the mint string's char codes). This is the default view: it looks like a real star-trail photograph.
   - `order`: area-uniform rank, `round(1000 * sqrt(rank / (n - 1)))`, ranking by `tx` ascending, ties by Coingecko volume ascending, then by mint. Used by the "Sort the sky" view.
   - Radius in any renderer: `rIn + (rOut - rIn) * value / 1000`. `style.js` exports `radiusOf(value, rIn, rOut)`; drop `radiusUnit(tx)`.
2. **"Sort the sky"** (web): a control that smoothly moves every trail from its `sky` radius to its `order` radius (about 2 s, eased) and back, redrawing all trails each frame (not the progressive buffer): quiet tokens gather in the centre, the busiest form the outer rim, and a small scale shows "fewer transactions" at the centre and "more" at the edge. Only after the develop time-lapse has finished.
3. Server images use `sky` (the poster, og and token images).
4. **Tuned look (06:30 UTC, on the full day): keep these values in `public/style.js`.** `ACTIVITY.floor = 0.01`, `ACTIVITY.gamma = 1` (linear, `rateCap` 30), `DEVELOP.percentile = 0.999`, `DEVELOP.exposureTarget = 2.2`, bloom as before, `sky` placement area-uniform (`sqrt`). Reference render: E.png from the tuning run (kept outside this repo). The web view must match it. (Values and reference superseded by 7a.)
5. **Full 6 Dec reads are done** (`lifespans.log` ends with "done ok 37071"; 43,860 pool summaries). Prototype stats for a cross-check: born 40,798, read 40,798, pump.fun 35,694, quiet within 10 min 11,687, within 60 min 26,869, a transaction after midnight 7,796, moved to PumpSwap 546, median 17.9 minutes. Say "had a transaction after midnight", not "still trading". (Superseded by 6b.)
6. **Data rules after the review (08:20 UTC, 7 Dec). These override 5 and the sections below.** The review found that 4,360 of 6 Dec's "after midnight" tokens had, as their newest signature, one BurnTokens transaction of program `MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e` 24 to 25 h after birth (it burns one holder's balance of several mints at once; it is not trading), and that the after-midnight result depended on queue order.
   a. **The day is the photograph.** `tx`, `act`, `last` and `end` use only successful signatures before D+1 00:00 UTC.
   b. **After midnight is a fixed window**: `past = 1` when the token had a successful transaction in [D+1 00:00, D+1 01:00) UTC that is not the burn. Then `end` = midnight; otherwise `end` = the newest in-day transaction. `stats.pastMidnight` keeps its name with this meaning; add `stats.pastWindowMin: 60`. Copy: "had a transaction in the hour after midnight".
   c. **The burn**: a signature 23.5 to 25.5 h after the token's birth that would count for `past` is checked with `getTransaction` (`maxSupportedTransactionVersion: 1`: some of these transactions are version 1, which a request for version 0 rejects); if it invokes that program (top-level or inner), it is not activity anywhere.
   d. **Reads on live days**: every token of the day, settled or not, gets one day-end read due at D+1 01:00; the day is finalized once those reads are done (`FINALIZE_LATEST_S` stays as a backstop). A read pages back with `before` until it reaches the previous read's newest signature or the pool's creation, up to a page cap; past the cap the pool is capped. The store keeps every read of a pool and merges their minute bins (per-minute maximum), not only the latest read.
   e. **Unknown spans** (before the oldest signature of a capped read) are not filled: they stay at the floor, like a quiet stretch, and the token's counts carry "+" (f). (Lead decision 10:55 UTC: the earlier fill at the pool's in-day peak supplied 47% of the day's light and drew activity nobody measured.)
   f. **`capped`**: a new per-token array in the day model, 1 when any pool read of the token stopped early. Every count of a capped token shows "+" (hover, find, card, busiest list, poster labels, token image). Sort the sky and the busiest list rank on the in-day count.
   g. **Graduations**: `grad` stays capped at 14400; show "after midnight" when `grad >= 14400`. `stats.graduated` counts graduations before midnight only.
   h. **Survival**: age a is observed when born + a <= D+1 00:00 on a complete day, or <= the token's newest read on a day in progress; a settled token counts as observed at every age.
   i. **Birth gaps**: when `stats.birthGaps` ([{from, to}] ISO) is not empty, the day page, the poster and the og image say "Births from HH:MM to HH:MM UTC were not read."
   j. **6 Dec** is rebuilt with these rules from `lifespans.jsonl` plus `day1206/window6dec.jsonl` (the lead's re-read of the window: one line per pool `{pool, mint, born, t, kind: 'early'|'capped', pages, reachedMid, full, win: [[blockTime, burn]], inday?: {n, last, prof}}`, burn 1/0/null = burn / checked, not the burn / not checked because outside 23.5-25.5 h). For pools not in that file, the window comes from the stored minute bins of `lifespans.jsonl`. The 33 busiest capped pools were paged back to their creation (up to 400 pages); 10 lines carry `historyShort: true`: those pools were created after midnight (PumpSwap pools of 6 Dec tokens, 00:04 to 03:47 on 7 Dec), so they have no in-day span. 6 Dec times from the prototype reads come from per-minute counts: a last in-day transaction can be up to 59 s early.
   k. **Copy**: the develop counter "trading now" becomes "yet to go quiet" (it counts born <= t <= end); "born so far" becomes "tokens born so far".
   l. **6 Dec deep re-read (lead, 11:00 to 11:47 UTC, 7 Dec).** Without the fill, the busiest capped pools were drawn far too dark (bobby: 94+ measured, at least 39,690 on chain). The lead read again on Solana the unread in-day stretch of the 300 capped 6 Dec pools with the most unread activity (ranked by the old fill's estimate) and the 47 other pools of the 156 tokens whose old drawing passed the busiest-12 cut. `getSignaturesForAddress` was paged back with `before` set to the last signature of the first block at or after the next 15-minute mark past the unread stretch (`before` takes any transaction signature) down to the pool's creation, at most 300 pages of 1,000, on publicnode. Each pool gives one read line `{pool, mint, dex, t, at: that block's time, n, ok, full, limit, last, oldest, prof, src: 'deep2', pages, anchorSlot}` appended to `reads/2026-12-06.jsonl` and merged like any read. 330 of 347 pools reached their creation; 17 pools of 10 tokens (Blip, LAURA, Pinu, クマ, Cockroach, Clavicular, TEST, APE, ECSTASY, Singularity) stopped at 300 pages and keep "+". Measured in-day transactions went from 8,358,282 to 21,213,701; tokens with a floor from 15,942 to 15,692; the headline numbers did not change. The script, as it was run: `scripts/deep-reread-2026-12-06.mjs`.
7. **Polish step (to 11:10 UTC, 7 Dec), from the two polish agents' notes.** These override 4 and the sections below where they differ.
   a. **Look.** `ACTIVITY` floor 0.1, gamma 1.3, rateCap 45; `DEVELOP` exposureTarget 2.0, bloomMid 0.14, bloomWide 0.05, highlightMix 0.6 (percentile 0.999, highlightStart 0.75 and the sigmas unchanged). Tuned on the rebuilt 6 Dec day without the fill. E.png is no longer the reference: its richness came from the old burn-inflated data. The web view and the server images use these same constants.
   b. **No fill**, as shipped (6e): an unknown span (before the oldest signature of a capped read) adds no light; the trail stays at the floor there and the counts show "+". about.html says so. `stats.partialActivity` is gone.
   c. **Token image** (`renderToken`), lit like the web token view: E = `TOKEN_VIEW.perRate` x width x sqrt(2π), with width = sqrt(`TOKEN_VIEW.width`^2 + 1/6). The activity line sits over a thin floor line that reaches `TOKEN_VIEW.floorLevel` after the tone map. Its colour is the group colour mixed 0.55 toward white (`TOKEN_WHITE` in `src/render/exposure.js`), with no bloom and no white blend on the token's light; the day is dimmed by `dimLight(TOKEN_VIEW.dim)`. `TOKEN_VIEW.target`, `tokenCurve` and `TOKEN_TRAIL` are removed; exposure.js exports `tokenLight(width, col)`. `src/images.js` passes the `/api/token` payload as `renderToken`'s 4th argument.
   d. **The landing beat** (web, finished days only): once the hand lands, the photograph holds 0.9 s, every trail but those of tokens with `past = 1` dims to 4% of its light over 0.7 s and stays so for 1.8 s with the line "<N> had a transaction in the hour after midnight.", then everything comes back over 0.8 s and the finding line shows. The recorded time-lapse has the same beat. It is skipped on a day in progress, on /today, on skip and with reduced motion. `gl.js` exports `BEAT`, `beatAt(k)` and `pastList(prep)`; `prepareDay` gains `past`; both renderers gain `select(list)` and `show({ only: 0..1 })`; `findings.js` exports `pastLine(model)`.
   e. **Token X post**: the span is written as the card writes it, e.g. "last transaction 2 h 51 min later." ("4 min later" for short ones).
   f. **Live mode also serves the recorded days** in `replay/` that the data folder lacks (`LayeredDays` in `src/days.js`), read only and labelled recorded; days in the data folder win. `find()` returns `capped` per match.
   g. **Births backfill** reads `new_pools` pages one at a time; an empty page ends it only near the API's 48-hour reach, otherwise the gap stays open with its page hint.
   h. **USDT mint** corrected to `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB`; 6 Dec `leftOut.listed` is 41.
   i. **The replay bundle** takes a day image only when it was drawn from the bundled build (its `images.json` asOf equals the model's); otherwise replay draws it at start. From 12 Dec, `images.json` also records `render` (`IMAGE_RENDER` in `src/days.js`), and an image recorded with another version, or none, is drawn again: the images of 7 to 11 Dec still carried the old credit.
8. **Trade ends (7 Dec). These override 6a, 6b, 7d, 7e and the sections below where they differ.** A token's line runs from its birth to its last trade before D+1 00:00 UTC, or to midnight when it traded in [D+1 00:00, D+1 01:00). A trade is a buy, sell or swap; fee sweeps, fee claims, liquidity moves, migrations and the 24 h burn are not trades. `tx` and `act` count the successful signatures from the token's birth to the end of its line, by the minute (a signature in the minute of the end still counts).
   a. **Ends lines** (`src/ends.js`; `ends/D.jsonl`, the last line for a pool wins): `{pool, mint, dex, at, anchorSlot, via: 'vault'|'tail', prog?, n, nDay, full, last, lastKnown, past, pastKnown, checked?}`, read before the first signature of the first block at or after D+1 01:00. A pump.fun curve: the signatures of the curve's token account for the mint, which only trades, the create and the migrate touch. Other pools: the newest 200 signatures, read newest first with `getTransaction` and judged by their instruction names, at most 8 for the window and 8 for the day. A pool without a usable line (`usableEnds`), or whose line did not settle its last trade or the window, keeps its read's newest transaction or window there.
   b. **Live**: the tracker reads a day's ends from D+1 01:02 UTC, one line per pool. They wait below every read in the RPC queue until D+1 06:00, then go before the 2-hour and 8-hour reads (`PRIORITY.endsUrgent`, after the day-end and 20-minute reads). The anchor's few calls go at `PRIORITY.endsUrgent` from the start: a queued call keeps its place, and on 9 Dec 2026 the anchor's first call, queued below the reads at 01:02, waited until the day was finalized at 12:00 with no ends (no failure, so no retry). A blank curve line (`empty`, or no successful signature with a block time) settles its pool. The day is finalized once its day-end reads and its ends are done (12 h after its end in any case). publicnode keeps a moving window of signatures (about 37.6 h on 7 Dec 2026, about 31 h on 10 Dec) and returns a short page, with no error, past that, so a day's first trades drop out from about D+1 07:00 (31 h): the ends read the day's oldest pools first and must reach them by then. 9 Dec's ends were read after the fact with `scripts/trade-ends.mjs` from 10 Dec 12:40 (30,394 of 46,935 pools; curves born before about 11:15 came back empty), and the day was finalized again with them. `scripts/trade-ends.mjs` reads a finished day's ends in one batch, 3 calls a second by default.
   c. **`stats.ends`** `{pools, readPools}`: read pools with a usable line, and read pools. The copy says "last trade" and "traded" when `pools >= 0.9 * readPools`, otherwise (a day in progress, or a day finished without its ends) "newest transaction" and "had a transaction": on the page, in the meta tags and in the images.
   d. **`stats.afterTrade`** `{tokens, medianMinTx, pastTx, byGroup}`: the same day counted to each token's last transaction of any kind, where a trade counts as a transaction too: the tokens with a transaction after their last trade and before midnight, the median minutes to the newest transaction, and the tokens with a transaction in the window.
   e. **`capped`** is also 1 when a token's line runs past the newest read of one of its pools (a last trade after that read, or a trade in the window): the count stops at the read.
   f. **Copy**: "traded in the hour after midnight". The landing beat's line is "Still lit: the tokens that traded in the hour after midnight." and the counter gives their number. The card, the token image and the token X post say "last trade" ("last trade 4 min later.").
   g. **6 Dec** under this rule (ends read on publicnode on 7 Dec, 13:19 to 15:36 UTC, by a one-off job, not in this repo, with the same two methods and limits as `scripts/trade-ends.mjs`; the replay bundle built at 18:46 UTC): 43,810 of 43,831 read pools have a usable line. The other 21 are 12 curve lines with no successful signature and 9 pools created after the window closed. Of the usable lines, 178 left the last trade to the read (`lastKnown: false`; 153 of them on pools that traded in the window) and 1 the window. Median 2.7 min, 25,380 quiet within 10 min, 32,378 within an hour, 1,559 traded in the window, 570 moved to PumpSwap, 15,692 tokens with a floor for a count. Counted to the last transaction of any kind: median 15 min, 2,021 had a transaction in the window, and 26,104 tokens had a transaction after their last trade. The build before trade ends, from the same reads, had median 15 min, 13,863 quiet within 10 min, 30,881 within an hour and 2,012 with a transaction in the window.
   h. **Chain check of 6 Dec's trade ends (7 Dec, 16:21 UTC).** A trade was judged by balances (the pool's holding of the mint one way, its SOL or other token the other), not by instruction names. Curve lines: 71 of 71 right. Other pools: a transaction with no instruction names, and every transaction on a `raydium` pool, counts as a trade, and that made lines late, at a bot transaction that touched the pool without trading or at a liquidity withdrawal: 11 of 15 checked lines whose last trade named no instruction, and 2 of 8 checked `raydium` lines (CPMM pools, which do log names), by 2 s to 4 h. A swap logged by another pool in the same transaction can also pass for a trade. At most 114 tokens (0.28%) take their last trade only from such a line or from a read. Every successful transaction after the last trade and before midnight of 40 tokens (a seeded random sample: 24 pump.fun, 8 other launchpad and 8 direct tokens with such a transaction and a last trade after 06:00), 47 in all: 35 fee sweeps (all sent by `FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT` at about :08, :23, :38 and :53), 9 fee claims and 3 liquidity withdrawals; the page shows these counts (`AFTER_CHECK` in `public/findings.js`) as "In a sample of 47 such transactions from 40 tokens of 6 Dec (checked 7 Dec), ...". The signatures were not kept; the records of the trade-end checks above are not in this repo either. Open: judge unnamed transactions and `raydium` pools by name or by balances.
9. **Survival on a day in progress (review F10). Overrides 6h where they differ.** Still trading at age a: a trade at or after birth + a; a trade in the hour after midnight counts at every age. Before the day's midnight the chart stops at 1 h (`OPEN_AGE_MAX` in `src/day.js`): the later ages are not yet seen for most of its tokens. From midnight on, while the last reads and trade ends come in (up to 12 h), every age is shown, as on a finished day.

Every token born on Solana in one UTC day, drawn as one long-exposure photograph. Each token is a trail of light around a 24-hour circle, from its first pool to its last trade. Tens of thousands of trails a day: most are short dashes, a few run to midnight.

Track: Analytics, Data & Media. The track's lens: "is the insight original and accurate, and would people share it?" and "Show what the numbers mean, not just the numbers." Judges also score usefulness, Coingecko data at work, execution (runs from the README), Solana integration, design and a 3-minute demo.

The finding we want people to see: how many tokens are born on Solana each day, and how few still trade by midnight. Measured on 6 Dec 2026: 40,798 tokens born, 87% on pump.fun (the prototype's count; the final build, 8g, has 40,764 and 88%).

Working prototype (port it, do not import from it), in a folder outside this repo:
- `backfill.mjs`: pages Coingecko `new_pools` back to a UTC start.
- `prep.mjs`: rows to tokens (exclusions, PumpSwap canonical check, graduation).
- `lifespans.mjs`: Solana `getSignaturesForAddress` per pool, summarised to last transaction plus per-minute counts.
- `film.mjs`: the HDR light engine (splat, arcs, blur, tone map, PNG writer).
- `render.mjs`: the "exposure" style (and two discarded styles).
- `poster.mjs`: poster layout in HTML (prototype only; production draws text itself).
- Data: `day1206/tokens.json`, `day1206/pools.jsonl`, `day1206/lifespans.jsonl` (reads still running when this spec was written), `births-all.jsonl` (51,437 new_pools rows, 6 Dec 00:00 to 7 Dec 03:55 UTC).

Shared helpers were copied from Tollbooth, the author's Trading entry: `src/solana.js` (lanes, b58, `decodePool`, `poolAuthority`, `PUMP_AMM`), `src/cg.js` (key handling and credit accounting), `src/log.js` (key redaction), `src/offline.js` (network block for replay).

## Ground rules

- Node 22.4 or later, ESM, **no npm dependencies**, no build step. Tests: `node --test 'test/*.test.js'`, no network, small real fixtures with a `_source` field.
- The Coingecko key is `COINGECKO_API_KEY`, loaded from `ENV_FILE` (default `.env`). Never print, log or copy it. It goes only in the `x-cg-pro-api-key` header. Never send it to the browser. All Coingecko calls are server-side. Base URL `https://pro-api.coingecko.com/api/v3`.
- Every Coingecko HTTP attempt costs a credit (errors and retries too). Count calls per endpoint in `usage.json`; daily cap `CG_DAILY_CAP` (default 6000).
- Attribution: "Powered by Coingecko API", linked to https://www.coingecko.com/en/api/, on every page that shows data and inside every image the server makes. Every JSON body starts with `attribution`, `attributionUrl` and `mode` (`live` or `replay`).
- Copy: short plain sentences that say what the chain shows. No advice or verdict words (safe, buy, sell, avoid, scam, rug, profit, moon, dead). Use "went quiet" for a token with no more transactions.
- Solana RPC: lanes from `SOLANA_RPC_URLS` (comma-separated, default `https://solana-rpc.publicnode.com,https://api.mainnet-beta.solana.com`) with per-lane rates from `SOLANA_RPC_RATES` (default `6,1.5` requests a second). On HTTP 429, pause that lane 3 s and retry the item later (at most 4 tries). Every `getTransaction` (if any) uses `maxSupportedTransactionVersion: 1`. Do not use `getTokenLargestAccounts`.
- Plain, crafted visuals: no emoji, no glass cards, no stock gradients, no template look. The photograph is the product.

## Data pipeline (server)

### Births: Coingecko `new_pools`
- `GET /onchain/networks/solana/new_pools?include=base_token,dex&page=N`, 20 pools a page, newest first, about 41 s of Solana pools a page, reaches back 48 h.
- Poll every 3 minutes: page from 1 until a page holds only pools already stored (cap 40 pages a poll). Keep every row (dedupe by pool address).
- On start, backfill from the newest stored row, or from 00:00 UTC of yesterday if the store is empty (never past 48 h). About 2,600 calls a day of births.
- Row kept (same as the prototype): `{pool, dex, t, mint, quote, sym, name, img, cgId, vol:{m5,h1,h6,h24}, tx24, fdv, mcap, res, price, readAt}`; `t` is pool creation in unix seconds, `mint` the base token address without `solana_`.

### Tokens (pure, `src/tokens.js`)
Group rows by base mint. For each mint, the first pool (lowest `t`) is its birth.
- Skip rows whose base mint is SOL, USDC or USDT.
- Skip a mint if any row has a `coingecko_coin_id` (a listed coin, not born that day).
- Skip a mint whose first pool is a canonical PumpSwap pool: pump.fun's migration of a token born before the window. Canonical = pool creator equals pump's pool authority for the mint (Tollbooth `decodePool().canonical`, read with `getMultipleAccounts`, 100 a call, `dataSlice {offset 0, length 211}`).
- If the first pool is not a launchpad curve, read the mint's signatures (`getSignaturesForAddress(mint, {limit: 1000})`); if the oldest one returned is older than the start of the pool's UTC day, the token is older: skip it. (Transfers name the mint, so a busy old token never reaches its first signature; older-than-day is enough.)
- Launchpad curves: `pump-fun, meteora-dbc, raydium-launchlab, letsbonk-fun, bags-fm, moonit, moonshot, stonkfun`. Colour groups: `pump` (pump-fun), `launchpad` (the other curves), `direct` (a token whose first pool is an ordinary pool).
- Graduation: only pump.fun to PumpSwap is claimed: the token's first canonical PumpSwap pool created after its pump-fun pool. `grad` = that pool's creation time. Nothing else is called a graduation.

### Reads: last transaction on Solana (`src/reads.js`)
For every pool of every token: `getSignaturesForAddress(pool, {limit: 1000})`, newest first. Summary: `last` = blockTime of the newest signature with `err == null`; per-minute counts of successful signatures; `full` = fewer than 1000 returned; `oldest` = blockTime of the last one returned.
- Schedule by token age (from its birth): reads at 20 min, 2 h and 8 h. After a read, a token is **settled** when its newest successful transaction (over all its pools) is more than 2 h older than the read; a settled token is not read again.
- After 00:00 UTC, every token of the previous day that is not settled gets one more read (to see whether it traded after midnight), once it has had its 20-minute read.
- New pools of an already known token (for example its PumpSwap pool) join the token and get read at the token's next read.
- Priority when behind: day-end reads first, then 20-minute reads, then the rest; newest births first within a class.
- Expected load: about 65k reads a day, under 1 a second on average.

### Volume (Coingecko)
- `GET /onchain/networks/solana/pools/multi/{addresses}` (50 a call) for every pool once it is 24 h old: keep `volume_usd.h24` as the pool's first-day volume and `transactions.h24`. About 900 calls a day. Shown in the token card and in per-launchpad sums. Volume read earlier (`vol.h24` at birth-poll time) is not first-day volume; label it as "volume in the 24 h before it was read".

### Day finalization
- A day D is complete when every token born on D has had its 20-minute read and every unsettled token has had its after-midnight read, and the time is at least 01:00 UTC on D+1. Then: build the day model, write `days/D/day.json`, `names.json`, `tokens.json` (details), render `poster.png` (2400x3000) and `og.png` (1200x630), and mark it complete. Today's day model is rebuilt every 2 minutes (not rendered to PNG more than every 15 minutes).

### Storage (`DATA_DIR`, default `./data`)
```
births/YYYY-MM-DD.jsonl      new_pools rows by pool creation day
reads/YYYY-MM-DD.jsonl       read summaries by token birth day, append-only (latest per pool wins)
ends/YYYY-MM-DD.jsonl        trade ends by token birth day, one line a pool (change 8; the last line wins)
ends/YYYY-MM-DD.fallback.json  when the day is finalized: its ends counts and the pools that ran to their reads
canonical.json               PumpSwap pool -> true/false
mintage.json                 mint -> oldest signature time seen (for direct-pool tokens)
volume/YYYY-MM-DD.jsonl      first-day volume reads
days/YYYY-MM-DD/             day.json, names.json, tokens.json, poster.png, og.png, complete
state.json, usage.json, events.jsonl
```
Writes are atomic (write temp, rename). JSONL files are append-only; a half line at the end is ignored on load.

## Day model (pure, `src/day.js`)

Built from tokens + reads for one day. Minutes are counted from 00:00 UTC of the day, stored as integer tenths of a minute (0 to 14400).

`/api/day/:day` body:
```json
{
  "attribution": "Powered by Coingecko API",
  "attributionUrl": "https://www.coingecko.com/en/api/",
  "mode": "live",
  "day": "2026-12-06",
  "complete": true,
  "asOf": "2026-12-07T01:30:00Z",
  "groups": ["pump", "launchpad", "direct"],
  "venues": ["pump-fun", "meteora-dbc", "pumpswap", "..."],
  "stats": { "...": "see below" },
  "n": 40798,
  "born":  [0, 3, 3, 12],
  "end":   [55, 3, 14400, -1],
  "past":  [0, 0, 1, 0],
  "group": [0, 0, 2, 1],
  "venue": [0, 0, 2, 1],
  "grad":  [-1, -1, -1, -1],
  "tx":    [14, 1, 1000, 0],
  "act":   [[0, 9, 1, 5], [0, 1], [0, 220, 1, 140, 2, 97], []]
}
```
- Arrays are parallel, one entry per token, sorted by `born`.
- `end`: the last trade before midnight over all the token's pools, or 14400 (midnight) when the token traded in the hour after midnight (change 8); `-1` when the token has not been read yet (draw nothing for it, count it as not read).
- `past`: 1 when the token traded in the hour after midnight.
- `tx`: successful transactions counted from the reads, summed over pools, each pool capped at 1000.
- `act`: activity in 5-minute bins counted from the token's birth: flat pairs `[bin, count, bin, count, ...]`, bins with no transactions left out. When a pool's read was not `full`, bins before its `oldest` signature are unknown: mark them by repeating the highest known count (and set `stats.partialActivity` to how many tokens this applies to).
- `names.json` (`/api/day/:day/names`): `{attribution, attributionUrl, mode, mint: [], sym: [], name: []}` parallel to the day arrays.

`stats`:
- `born`, `read`, `pumpfun` (born on pump-fun), `graduated` (moved to PumpSwap), `pastMidnight`.
- `quiet10`, `quiet60`: read tokens whose last trade came within 10 / 60 minutes of birth (uncapped).
- `medianMin`: median minutes from birth to the last trade over read tokens.
- `byGroup`: for each group: `born`, `read`, `medianMin`, `quiet60`, `pastMidnight`, and for `pump` also `graduated`.
- `survival`: for t in 1, 5, 15, 30, 60, 120, 240, 480 minutes and each group plus `all`: share of tokens still trading at t (last trade at or after birth + t, or a trade in the hour after midnight), among tokens observed for at least t (birth + t at or before their last read). Include the counts behind each share.
- `ends`, `afterTrade`: see change 8.
- `busiest`: the 12 tokens with the most transactions: index, `sym`, `tx`, `end`, `past` (for labels on the image).

## Server renderer (`src/render/`)

Port `film.mjs` and the `exposure` style of `render.mjs` from the prototype. One shared style module, `public/style.js` (ESM, imported by both server and browser), holds every visual constant and mapping:
- Geometry for the poster (2400x3000): centre `(W/2, 0.52W)`, outer radius `0.44W`, inner `0.05W`. Angle: 0 at the top, clockwise, 1440 minutes a turn.
- Radius: `rIn + (rOut - rIn) * min(1, log10(1 + tx) / 3)`.
- Colours (linear light from sRGB hex): pump `#ff9f55`, launchpad `#ffd08a`, after the move to PumpSwap `#a9c8ff`, direct `#eef0ff`; sky `#05080f` to `#0b1426`.
- Brightness along a trail: activity with a 5-minute afterglow (`glow = max(count, glow * exp(-1/5))` per minute), `0.12 + sqrt(glow)`; a token's trail ends at `end` (or midnight).
- Develop: softness blur sigma 0.7, bloom `0.18 * blur(5) + 0.10 * blur(28)`, exposure `2.6 / p99.7` of lit pixels, luminance tone map `1 - exp(-E*Y)` keeping hue, highlights blend to white above 0.75, vignette, grain 2.2/255.
These constants will be tuned after the full 6 Dec render; keep them in `style.js` only.

Images:
- `poster.png` 2400x3000: the circle; hour labels 00:00, 06:00, 12:00, 18:00 outside it; header "LONG EXPOSURE" and "SOLANA · 6 DECEMBER 2026 · 00:00–24:00 UTC"; under the circle the finding in a serif ("40,798 tokens were born on Solana on 6 December 2026."), a second line with the median and the count still trading after midnight, a colour key, one line on how to read it, and "Powered by Coingecko API · Transactions read on Solana". Labels for the 5 busiest trails (ticker, small, beside the trail end).
- `og.png` 1200x630: the circle on the left (full height), on the right the date, the big number and one finding, and the credit in two lines ("Powered by Coingecko API", then "Transactions read on Solana"; the token image has the same two lines). Must read well at 600x315.
- Token image `/img/t/:mint.png` 1200x630: the day's photograph dimmed to 25%, the token's trail drawn bright with its head, ticker and facts (born, last transaction, minutes it traded, transactions), attribution. Rendered on demand, cached on disk.
- Text: no font engine exists in Node. Bundle two OFL fonts (`Newsreader` for serif, `Hanken Grotesk` for sans; from github.com/google/fonts, keep their OFL.txt) and generate glyph atlases once with headless Chrome (`scripts/make-atlas.mjs`, Chrome at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`): printable ASCII plus `· – — → ° ×`, at the sizes the layouts use, saved as PNG (alpha mask) + metrics JSON in `assets/atlas/`. `src/render/text.js` lays out and blits glyphs (with kerning-free advance widths) into the final RGB image. Commit the atlases; the server never needs Chrome.
- PNG encoder (and the decoder the atlas needs) in `src/render/png.js` using `node:zlib`.
- Renders run off the request path (worker thread or queued); a 2400x3000 render of 40k tokens must finish in under 15 s on a laptop.

## API

All JSON bodies start with `attribution`, `attributionUrl`, `mode`; gzip when the client accepts it; ETag on day files.
- `GET /api/days` → `{days: [{day, complete, born, asOf}]}` newest first.
- `GET /api/day/:day`, `GET /api/day/:day/names` (formats above). `/api/today` is today's partial model (`complete: false`).
- `GET /api/token/:mint` → `{day, index, mint, sym, name, img, group, venue, born, lastTx, pastMidnight, graduatedAt, tx, firstDayVolumeUsd, pools: [{address, dex, createdAt, lastTx, full}], links: {geckoterminal, solscan}}` with ISO times.
- `GET /api/find?q=` → up to 10 matches by ticker, name prefix or exact mint over the stored days.
- Images: `/img/:day.png`, `/img/:day-og.png`, `/img/t/:mint.png`.
- Pages: `/` (latest complete day), `/today`, `/d/:day`, `/t/:mint`, `/about`. Pages are one HTML shell; the server injects `<title>`, `og:*` and `twitter:card=summary_large_image` meta for `/d/:day` and `/t/:mint` so X shows the preview images.
- `/healthz` (calls and credits per endpoint, RPC lanes with 429 counts, last poll, read backlog by class, days complete; 200 when births were polled in the last 10 minutes, always 200 in replay) and `/livez`.
- CSP: `default-src 'self'; img-src 'self' data: https://assets.geckoterminal.com https://coin-images.coingecko.com https://assets.coingecko.com; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.

## Web (`public/`)

The page is the photograph. Full-bleed near-black, the circle as large as the viewport allows, very little chrome.

1. **Time-lapse on load (the wow).** WebGL2, progressive accumulation into a half-float framebuffer: a clock hand sweeps 00:00 to 24:00 in about 20 s. Each frame draws the new piece of every trail alive in that time step (born ≤ t, end ≥ t) with its brightness at t; the accumulation never clears, so the photograph develops exactly as a long exposure does. Every live trail also gets a bright head (a soft sprite at its current position, not accumulated), so new tokens flare and fade. Display pass: the same tone map and bloom as the server (style.js), plus heads. Counters under the circle count up in step: tokens born so far, trading now. When the hand reaches midnight the heads go out and the finished photograph stays. A Canvas2D fallback (`lighter` compositing) when WebGL2 or float buffers are missing. 60 fps on a laptop; cap device pixel ratio at 2.
2. **Read it.** Hover (or tap) finds the nearest trail (index by radius bins, then birth time): a small label with ticker, born HH:MM, last transaction HH:MM, minutes it traded, transactions. Click goes to `/t/:mint`.
3. **Find your token.** A search field (ticker, name or mint, via `/api/find`). The match's trail is redrawn bright over the dimmed photograph, with a card: ticker, image, the facts above, links to GeckoTerminal and Solscan, and Share.
4. **Share.** "Post to X" (intent URL with the page link; the page's og image does the rest), "Download poster" (the server PNG), "Save time-lapse" (MediaRecorder on the canvas, MP4 when `MediaRecorder.isTypeSupported('video/mp4')`, else WebM; 1080x1350, plays the 20 s develop with the date, the numbers and the attribution drawn into the frame).
5. **Findings, below the photograph.** Three big numbers with one plain sentence each (born; half went quiet within N minutes; still trading after midnight), then a survival chart (share still trading by age, log time axis, one line per group, same colours as the trails), and a small table by group (born, median minutes, quiet within an hour, after midnight, moved to PumpSwap). Every number comes from `stats`.
6. **Days.** Previous and next day, `/today` (live: the photograph so far, refreshed every 2 minutes, with a line saying trails extend as tokens are read), and the archive list.
7. **About.** How it is made, in plain words: births from Coingecko `new_pools`, reads on Solana, the read schedule and what "went quiet" means, what is left out (listed coins, migrations of older tokens, tokens older than the day) and the known limits.
8. Footer on every page: "Powered by Coingecko API" (linked) and "Transactions read on Solana".
9. Mobile: the circle fits the width; controls stack; the time-lapse still runs (lower resolution if needed).

## Replay (no key, no network)

`npm run replay` serves the bundled recorded days from `replay/` (day model, names, token details, posters) with the network blocked (`src/offline.js`), `mode: "replay"` in every body and a visible "Recorded data" label. `scripts/snapshot.mjs` writes the bundle (each day gzipped, total under 20 MB). Ship 6 Dec 2026 (and 7 Dec once complete).

## Files and owners (parallel build)

- **Pipeline and server:** `src/server.js, app.js, routes.js, cg.js, solana.js, births.js, tokens.js, reads.js, volume.js, store.js, day.js, tracker.js, replay.js, offline.js, log.js`, `scripts/import-prototype.mjs` (turns the prototype's `births-all.jsonl` + `day1206/lifespans.jsonl` into the store so 6 Dec does not have to be read again), `scripts/snapshot.mjs`, `package.json`, `.env.example`, `Dockerfile`, `fly.toml`.
- **Renderer:** `src/render/*.js`, `public/style.js`, `assets/fonts/*`, `assets/atlas/*`, `scripts/make-atlas.mjs`. Exports `renderPoster(model, names)`, `renderOg(model)`, `renderToken(model, names, index)` → PNG `Buffer`.
- **Web:** `public/index.html, app.js, gl.js, canvas2d.js, find.js, share.js, findings.js, about.html, site.css, fonts` (served from `assets/fonts` via a route). Develop against `test/fixtures/day-sample.json` + `names-sample.json` until the server is up.
- Tests in `test/` named after the module.

## Acceptance

- `npm test` passes; `npm run replay` shows 6 Dec with the time-lapse, hover, search, findings and all images, with no key and no network.
- Live: `ENV_FILE=/path/to/.env npm start` polls births, reads on Solana, and serves today and the completed days; `/healthz` is green.
- Every number on screen and in images comes from the day model; no invented values anywhere, including demos and screenshots.
- No key in any committed file or browser response (run the secret scan before every commit).
