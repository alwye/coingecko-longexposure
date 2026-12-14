# Long Exposure: method and reference

The detail behind the [README](../README.md): how the photograph is made, what is left out, every limit, each Coingecko call and Solana read in full, running it live, the data API, the settings and the code.

- [How the photograph is made](#how-the-photograph-is-made)
- [What is left out](#what-is-left-out)
- [Known limits](#known-limits)
- [Coingecko API calls in full](#coingecko-api-calls-in-full)
- [Solana reads in full](#solana-reads-in-full)
- [Running it live](#running-it-live)
- [Data API](#data-api)
- [Settings](#settings)
- [Code](#code)

## How the photograph is made

Each token is one line:

- **Angle**: time of day, UTC. 00:00 at the top, clockwise, one turn a day.
- **Line**: from the token's birth (its first pool's creation) to its last trade before midnight UTC. A token that traded in the hour after midnight runs to the top. A token that traded once still draws a short dash. Where a pool's last trade was not found, the pool's newest transaction stands in for it: on 6 December, for the 21 of 43,831 read pools without a usable trade end, and for 178 more whose trade end did not settle it. 153 of those 178 pools traded in the hour after midnight, so their tokens' lines run to midnight anyway. If more than a tenth of a day's read pools have no usable trade end, the page and the images say "newest transaction" for that day instead of "last trade".
- **Distance from the centre**: a fixed place for each token, from a hash of its mint (FNV-1a), spread evenly over the disc's area, as stars keep their places in a night sky. The place carries no meaning; it keeps the lines apart.
- **Brightness**: the token's transactions in each five minutes from its birth, spread over those minutes, with a five-minute afterglow: brightness = 0.1 + min(rate, 45 a minute)^1.3. A quiet stretch keeps the floor, 0.1, and shows as a faint thread.
- **Colour**: pump.fun curve amber (`#ff9f55`), after the move to PumpSwap blue (`#a9c8ff`), other launchpads pale gold (`#ffd08a`), a pool made directly white (`#eef0ff`), on a night sky from `#05080f` to `#0b1426`.
- **Sort the sky**: every line moves, over 2.2 seconds, to a distance set by its rank in transactions of the day (ties by Coingecko volume, then by mint): the quietest gather in the centre and the busiest form the rim. The light keeps the day's one exposure.

**Film.** The light adds up as it does on film. Every line goes into a float film in linear RGB: a half-float framebuffer with additive blending in WebGL2, a `Float32Array` on the server. Then the whole frame is developed once: a soft blur; bloom (0.14 of a 5 px blur plus 0.05 of a 28 px blur, at poster scale); one exposure for the frame, 2.0 over the 99.9th percentile of lit pixels; a tone map, 1 − exp(−E·Y) on luminance, that keeps each colour's hue; highlights above 0.75 blended 60% toward white; a vignette and grain. Every constant is in `public/style.js`, which the browser and the server both import, so the page and the poster match.

**The time-lapse.** On load a clock hand sweeps 00:00 to 24:00 in 20 seconds. Each frame adds the new piece of every line alive at that moment, at its brightness then; the film never clears, so the picture develops as a long exposure does. The exposure is measured on the whole day first, so the time-lapse develops at the final brightness. Each live line has a head that flares at its birth and fades after its last trade. Under the circle, the counters give the tokens born so far and those yet to go quiet.

**The landing beat.** When the hand lands on a finished day, the photograph holds for 0.9 seconds. Then every line but those of the tokens that traded in the hour after midnight dims to 4% of its light for 1.8 seconds, while the line under the circle says which tokens stay lit and a counter gives their number. Then the whole photograph comes back with the median. "Save time-lapse" records the same develop and beat as a 1080 x 1350 video (MP4 where the browser can, else WebM), with the date, the numbers and the attribution in every frame.

Without WebGL2 and float render targets the page draws with Canvas2D (`?renderer=2d` forces it). With reduced motion, or `?still`, it opens on the finished photograph.

**Server images.** The server draws the poster (2400 x 3000), the share card (1200 x 630) and a card for each token (1200 x 630: the day dimmed, the token lit) with the same film, in worker threads. The 6 Dec poster takes 2.8 seconds on an Apple M4 Pro. Text comes from glyph atlases of Newsreader and Hanken Grotesk, made once with headless Chrome (`scripts/make-atlas.mjs`), so the server needs no browser and no image library. PNGs are encoded with `node:zlib`. Every image carries "Powered by Coingecko API" and "Transactions read on Solana".

## What is left out

- **Listed coins.** A token with a `coingecko_coin_id` on any of its pools has a Coingecko coin page, so it was not born that day (41 on 6 Dec).
- **pump.fun's moves of older tokens.** A token whose first pool in the data is pump.fun's own PumpSwap pool was born before the day (44).
- **Older tokens with a new pool.** A token whose first pool is an ordinary pool, and whose mint has a signature from before that pool's UTC day (65).
- **SOL, USDC and USDT** as the base token of a pool.
- **Failed transactions.** Only signatures with no error count.
- **Transactions after a token's last trade.** Fee sweeps, fee claims, liquidity moves and any other transaction after the end of a token's line (its last trade, or midnight) add nothing to its line, its light or its counts, except one in the same minute as the last trade: counts are kept per minute. On 6 December, 26,104 tokens had at least one before midnight.
- **The 24-hour burn.** About a day after their birth, many tokens get one transaction from the program `MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e`. It burns one holder's balance of several tokens at once; it is not trading. In the first build of 6 December, 4,360 of the tokens then counted as active after midnight had this burn as their newest signature, 24 to 25 hours after their birth. Counted, it would say that thousands of tokens were still active a day later. So a signature 23.5 to 25.5 hours after a token's birth that would count for the hour after midnight is read with `getTransaction`, and if it calls that program it counts nowhere: not as activity, not in the counts, not in the hour after midnight.

The hour after midnight is a fixed window, 00:00 to 01:00 UTC, for every token. An open-ended "after midnight" depended on when each token's read came up in the queue.

## Known limits

- **Counts with a + are floors.** A read stops at its page limit. When a read of one of a token's pools stops before it reaches the previous read or the pool's creation, the stretch before the oldest signature it reached is not known: it adds no light (the line stays at the floor there, nothing is guessed) and the token's counts show a +, on the page, in search and in the images. A count is also a floor where the token's line runs past its pool's newest read, as when its last trade came after that read. Live, a read pages back at most 5 pages of 1,000 signatures, so a pool with more than 5,000 transactions between two reads is capped.
- **The busiest tokens' share of the transactions is not given.** It depends on how deep each pool was read, so the sorted sky names how many tokens are the busiest 1%, not how much they made.
- **6 December 2026 was read before this server ran.** Each pool was read once after the day, from 7 Dec about 04:00 UTC, with the newest 100 signatures for pools that had under $2,000 of 24 h volume when `new_pools` listed them, and 1,000 for the rest. Pools whose read stopped after midnight were read again into the day. Then the unread stretch of 347 capped pools of that day was read again back to each pool's creation, at most 300 pages of 1,000 signatures: the 300 pools with the most unread activity, and 47 more of tokens that could be among the busiest. 330 reached their creation. 17 pools of 10 very busy tokens (Blip, LAURA, Pinu, クマ, Cockroach, Clavicular, TEST, APE, ECSTASY and Singularity) stopped at 300 pages and keep their +. In all, 15,692 of the 40,764 tokens (38%) still have a + (median count 83): most were small pools read once with 100 signatures. Their lines are darker than the day was where their reads did not reach. Births come from Coingecko, and last trades and the hour after midnight from the trade ends (next item), so the headline numbers do not depend on these floors.
- **6 December's trade ends** were read on publicnode on 7 December, from 13:19 to 15:36 UTC, by a one-off job, not in this repo, with the same two methods and limits as `scripts/trade-ends.mjs`: one line per pool, before the first block at or after 01:00 UTC on 7 December. For a pump.fun curve it read the signatures of the curve's token account for the mint, which only trades, the create and the move to PumpSwap touch. For any other pool it read the newest 200 signatures and checked them with `getTransaction`, newest first, by their instruction names, at most 8 for the hour after midnight and 8 for the day. 43,810 of the 43,831 read pools got a usable line. The other 21 (12 curves whose token account had no successful signature, and 9 pools created after 01:00 UTC on 7 December) fall back to their reads. So does the last trade of 178 lines that did not settle it, 153 of them on pools that traded in the hour after midnight.
- **Trade ends of other pools.** A transaction that names no instruction counts as a trade, and so does every transaction on a pool whose DEX is `raydium` in `new_pools`. A check on chain of 6 December's trade ends (7 Dec, by balance changes; its records are not in this repo) found all 71 curve lines it checked right. On other pools it found lines that ended late, at a bot transaction that touched the pool without trading or at a liquidity withdrawal: 11 of 15 lines whose last trade named no instruction, and 2 of 8 `raydium` lines, by 2 seconds to 4 hours. At most 114 tokens (0.28%) take their last trade only from such a line or from a pool's read.
- **6 December's reads** count transactions per minute, so a time taken from them, such as a pool's newest transaction where its last trade was not read, can show up to 59 seconds early. A last trade has its block time. The recorded 6 December in `replay/` has no first-day volume.
- **9 December 2026's trade ends are partial.** A bug held the trade-end reads back in the queue until the day was finished at 12:00 UTC (fixed in 53de88c). They were read on 10 Dec, 12:39 to 22:42 UTC, with `scripts/trade-ends.mjs`, when publicnode no longer had the day's first hours: 30,393 of 46,944 pools got a trade end, and 1,955 of those did not settle the last trade. The rest end at their newest transaction, so the page and the images say "newest transaction" for that day, and its median, 9.2 minutes, does not compare with the other days.
- **10 December 2026: a late transaction on most pump.fun curves.** In the stored reads, 30,647 of the 40,349 pump.fun curves with a transaction that day have their newest transaction between 23:30 and 24:00 UTC, against 1,764 to 2,529 on 7, 8 and 11 Dec. In the trade ends, which read each curve's token account, 1,597 curves have their last trade in that half hour, against 1,500 to 2,083 on 7, 8 and 11 Dec (both counted 12 Dec). What those transactions were was not checked. Counted to the last transaction of any kind, the day's median is 5.2 hours; counted to the last trade, as the lines are, it is 2.3 minutes.
- **13 December 2026's trade ends were finished after the fact.** The server finishes a day at 12:00 UTC the day after at the latest, with or without its trade ends. At that time on 14 Dec, 45,841 of the day's 51,329 read pools (89%) had a trade end. The pump.fun curves were done by 06:45 UTC, but the other pools were then read at about 10 a minute, against about 120 a minute the morning before, and `/healthz` counted 980 RPC errors on publicnode from 10:00 to 12:04 UTC. Under 90%, the page and the images said "newest transaction" for the day. `scripts/trade-ends.mjs` read the missing trade ends on publicnode from 12:04 to 14:50 UTC, before the same anchor block, and the server built the day again at 14:51 UTC: 51,323 of the 51,329 read pools have a trade end, and 159 of those did not settle the last trade. The median went from 2.1 to 2.0 minutes.
- **The first day after a cold start** is read after the fact, once per pool, back at most 5,000 signatures from the time of the read. A pool with more transactions than that since the day ended is not read back into the day: its token shows no transaction of the day (0+). On publicnode, transactions older than 31 to 38 hours at the time of the read (measured 7 to 11 Dec 2026) are not returned, and the read takes the short page for the pool's whole history: such a token shows too few transactions, with no +. Run the server through a whole day for a full record.
- **Graduation.** Only pump.fun's move to PumpSwap is claimed. Other launchpads' moves are not checked on chain. "Moved to PumpSwap" counts moves before midnight; a later move shows as "after midnight".
- **Births.** A pool that `new_pools` did not list is missing. Births the server could not read within the API's 48 hours are lost, and the day says so on its page, poster and share card ("Births from HH:MM to HH:MM UTC were not read"). 6 December has no such gap.
- A token not read by the time its day is finished counts as born, not read, and draws no line; the page says how many. Every token of 6 December was read.
- Times are UTC. A day is finished after its reads at 01:00 UTC the next day and its trade ends, at 12:00 UTC at the latest.

## Coingecko API calls in full

Each call, as summed up under [How Coingecko API is used](../README.md#how-coingecko-api-is-used).

| Endpoint | Parameters | What for | Calls a day |
| --- | --- | --- | --- |
| `GET /onchain/networks/solana/new_pools` | `include=base_token,dex`, `page=N` | Births. Every new Solana pool, newest first, 20 a page, with its base token (mint, ticker, name, image, `coingecko_coin_id`), DEX, creation time and 24 h volume. Polled every 3 minutes from page 1 until a page holds only stored pools (at most 40 pages a poll). On start, and after a gap, paged back one page at a time to the stored rows, within the 48 hours the API keeps. | About 2,900. Computed: 6 Dec 2026 had 44,036 new Solana pools, 480 polls a day. |
| `GET /onchain/networks/solana/pools/multi/{addresses}` | up to 50 pool addresses | First-day volume. Each pool of a born token is read once when it is 24 hours old: `volume_usd.h24` and `transactions.h24`. Shown in the token card and as first-day volume by launchpad. | About 1,050. Computed: 43,831 pools of 6 Dec's tokens, 50 a call, every 5 minutes. |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | `include_inactive_source=true`, `page=1` | The age of a token whose first pool is an ordinary pool and whose mint is too busy to page back to its first signature: a pool created before the day makes it an older token. | 41 for 6 Dec's tokens (by the mint-age records, which are not in this repo). |

## Solana reads in full

Each read, as summed up under [How Solana is used](../README.md#how-solana-is-used).

| Method | Parameters | What for |
| --- | --- | --- |
| `getSignaturesForAddress` on each pool | `limit: 1000`, `commitment: confirmed`; `before` to page back | Every pool of every token. Successful signatures (`err` null) give the last transaction, the count per minute and the activity that sets brightness. A read pages back until it meets the previous read's newest signature, reaches the pool's creation (a short page), or has read 5 pages; past that the pool is capped and its token's counts show a +. Every read of a pool is kept, and the reads are merged per minute. |
| `getSignaturesForAddress` on a mint | the same, at most 3 pages | Whether a token whose first pool is not a launchpad curve is older than the day: a signature from before that pool's UTC day says so. |
| `getMultipleAccounts` | `encoding: base64`, `dataSlice: {offset: 0, length: 211}`, up to 100 accounts a call (10 on publicnode, which refuses more) | Each new PumpSwap pool (program `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`), once. After the 8-byte discriminator the decoder reads the creator (byte 11) and the base mint (byte 43). A pool whose creator is pump.fun's `pool-authority` address for its mint (seeds `pool-authority` and the mint under `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P`) is pump.fun's own migration pool. As a token's first pool, it means an older token moved, and the token is left out. After a pump.fun curve, it is that token's move to PumpSwap. |
| `getSignaturesForAddress` for trade ends | `before` the first signature of the first block at or after 01:00 UTC the next day (found with `getSlot`, `getBlockTime` and `getBlock`); `limit: 1000` on a curve's token account, `limit: 200` on other pools | Each pool's last trade before midnight, and whether it traded in the hour after midnight, read once. A pump.fun curve: the curve's token account for the mint, which only trades touch (and the create and migrate transactions), so its successful signatures are the trades. Other pools: the newest signatures, newest first, each read with `getTransaction` (at most 8 for the hour after midnight and 8 for the day) until a trade. A transaction is a trade when one of its `Program log: Instruction:` names has Buy, Sell, Swap or Route in it and not Fee, Claim, Collect or Sweep. Every transaction on a pool whose DEX is `raydium` in `new_pools`, and a transaction with no instruction names, count as trades. A pool without a usable line, or whose line did not settle its last trade, keeps its read's newest transaction. |
| `getTransaction` | `encoding: json`, `maxSupportedTransactionVersion: 1`, `commitment: confirmed` | The burn check. A signature 23.5 to 25.5 hours after a token's birth that would count for the hour after midnight is read in full; if it calls `MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e`, top level or inner, it counts nowhere. Version 1 is needed: some of these transactions are version 1, which a request for version 0 rejects. At most 10 checks a token read. The trade ends of pools other than pump.fun curves use the same call. |

**When.** Each token is read 20 minutes, 2 hours and 8 hours after its birth, until it is settled: its newest transaction is more than 2 hours older than the read. At 01:00 UTC the next day every token of the day, settled or not, gets one more read, which sees the hour after midnight. From 01:02 UTC each pool's trade end is read, once. The day is finished when those reads and trade ends are done (12 hours after midnight at the latest). A new pool of a known token, such as its PumpSwap pool, is read with the token. When the queue is behind: checks first, then the day-end reads, then the 20-minute reads, then the rest, newest births first. Trade ends wait behind every read until 06:00 UTC, then go before the 2-hour and 8-hour reads.

**Rates.** Each URL in `SOLANA_RPC_URLS` is a lane with its own rate (`SOLANA_RPC_RATES`, requests a second) and up to that many calls in flight. On HTTP 429 the lane pauses 3 seconds and the call goes back in the queue, at most 4 tries in all; a 5xx or a network error is tried again the same way after 1 second, and a block page (HTTP 403 with no JSON-RPC error in it) after 1 minute, so a blocked lane sends a few calls a minute until it is let in again.

## Running it live

**Solana load**, computed from 6 Dec's reads with this schedule: about 145,000 token reads and 160,000 `getSignaturesForAddress` calls on pools, about 10,000 on mints, about 300 `getMultipleAccounts` (3,175 new PumpSwap pools, 10 a call) and about 800 `getTransaction` (the 6 Dec re-read of the hour after midnight made 776 checks, measured 7 Dec, logs not kept; 389 of them were the burn, by the re-read records, which are not in this repo). That is about 2 calls a second on average. The day-end reads, about 44,000 calls due at 01:00 UTC, take about an hour and a half at the default 7.5 requests a second. The trade ends of 6 Dec's 43,822 pools are about 59,600 calls more (about 36,000 signature reads on pump.fun curves, 8,097 on other pools and 15,544 `getTransaction`, counted from that day's trade-end records, which are not in this repo), about 2.2 hours at 7.5 a second.

**History.** publicnode keeps a moving window of signatures: 31 to 38 hours, measured 7 to 11 Dec 2026 (about 37.6 h on 7 Dec, 31 h on 10 Dec, 34 h on 11 Dec). For anything older it returns a short page, with no error. So a day's first trades can drop out of it from about 07:00 UTC the next day, and the trade ends, read from 01:02 UTC, must reach the day's oldest pools by then. They go ahead of the 2-hour and 8-hour reads from 06:00 UTC, and the day is finished at 12:00 UTC in any case; a pool without a trade end by then keeps its read's newest transaction. On 7, 8, 10, 11 and 12 Dec the trade ends were read from about 04:00 to 08:15 UTC, and each day was finished between 07:47 and 08:35 UTC.

### Docker

Not tested: the image has not been built yet (there was no Docker on the machine it was written on). Build from this folder: the Dockerfile stops a build whose context is another folder, or that lets an env file or `data/` in.

```sh
docker build -t longexposure .
docker run -p 3000:3000 longexposure node src/server.js --replay           # replay: no key, no volume
read -rs COINGECKO_API_KEY && export COINGECKO_API_KEY                      # live: paste the key; nothing is shown
docker run -e COINGECKO_API_KEY -p 3000:3000 -v longexposure-data:/data longexposure
```

The image is `node:22-alpine` with `HOST=0.0.0.0`, `PORT=3000` and `DATA_DIR=/data`. The entrypoint gives `/data` to the `node` user and runs the server as `node`.

Hosting on Fly.io, live or replay only, also not tested: see [Fly.io](#flyio).

### Fly.io

Not tested: neither `fly.toml` nor `fly.replay.toml` has been deployed yet. `fly.toml` runs one machine that never stops (`shared-cpu-2x`, 2 GB, for the poster render), with a 5 GB volume at `/data` (a day takes about 150 to 180 MB, measured 7 to 11 Dec 2026, so about four weeks fit) and a health check on `/livez`. Put your app name, a region and `PUBLIC_URL` in place of its placeholders first.

```sh
fly apps create <name>
read -rs KEY && printf 'COINGECKO_API_KEY=%s\n' "$KEY" | fly secrets import && unset KEY
fly deploy
```

`fly secrets import` reads the key from stdin, so it stays off the screen and out of the shell history. A hosted live server also serves the recorded days in `replay/` that its data folder does not have, read only and labelled "Recorded data", so 6 December stays up next to the days it records itself. `/healthz` answers 503 when births were not polled in the last 10 minutes; it is for monitoring, not for Fly's check.

Replay-only host: `fly.replay.toml` runs the same image with `node src/server.js --replay`, so it serves the recorded days in `replay/` with no key, no volume and no outbound calls. Put your app name, a region and `PUBLIC_URL` in place of its placeholders first.

```sh
fly apps create <name>
fly deploy -c fly.replay.toml
```

## Data API

Every route answers GET and HEAD. Against a local server:

```sh
curl -s http://127.0.0.1:3000/api/days
curl -s http://127.0.0.1:3000/api/day/2026-12-06 -o day.json
curl -s http://127.0.0.1:3000/api/day/2026-12-06/names -o names.json
curl -s 'http://127.0.0.1:3000/api/find?q=bobby'
curl -s http://127.0.0.1:3000/api/token/8ERK51D5QQV8zsUSsmLB7KuHwV8Q6Ahptw3SiHx6pump
curl -s -o poster.png http://127.0.0.1:3000/img/2026-12-06.png
```

- `/api/days`: `{days: [{day, complete, born, asOf}]}`, newest first.
- `/api/day/YYYY-MM-DD`: the day model, 550 KB gzipped for 6 December. Parallel arrays, one entry per token sorted by birth: `born` and `end` (tenths of a minute from 00:00 UTC, 0 to 14400; `end` is the line's end, -1 for a token not read), `past` (1: a trade in the hour after midnight), `group`, `venue`, `grad` (the move to PumpSwap, -1 for none), `tx`, `capped` (1: the count is a floor), `act` (transactions in 5-minute bins from birth, as `[bin, count, bin, count, ...]`), `sky` and `order` (the place in the sky and in the sorted sky, 0 to 1000). Then `stats`: `born`, `read`, `pumpfun`, `graduated`, `pastMidnight`, `pastWindowMin`, `quiet10`, `quiet60`, `medianMin`, `capped`, `ends` (`pools`: read pools with a usable trade end, `readPools`: read pools), `afterTrade` (the same day counted to each token's last transaction of any kind: `tokens`, those with a transaction after their last trade and before midnight; `medianMinTx`, the median in minutes; `pastTx`, those with a transaction in the hour after midnight; and `byGroup`), `byGroup`, `survival`, `busiest`, `volume`, `leftOut`, and `birthGaps` when births were not read.
- `/api/day/YYYY-MM-DD/names`: `mint`, `sym` and `name`, parallel to the day's arrays.
- `/api/today`: today's model so far (live only).
- `/api/token/<mint>`: one token: `day`, `index`, `mint`, `sym`, `name`, `img`, `group`, `venue`, `born`, `lastTx` (its last trade before midnight, or its newest transaction before midnight where no trade end was read), `readAt`, `pastMidnight`, `graduatedAt`, `tx`, `capped`, `firstDayVolumeUsd`, `pools` and links to GeckoTerminal and Solscan.
- `/api/find?q=`: up to 10 tokens by exact mint, ticker, or ticker or name prefix, over every stored day.
- Images: `/img/YYYY-MM-DD.png` (poster), `/img/YYYY-MM-DD-og.png` (share card), `/img/t/<mint>.png` (token card). Add `?download=1` to save one under a plain name.
- Pages: `/`, `/d/YYYY-MM-DD`, `/t/<mint>`, `/today` and `/about`. Day and token pages carry `og:` and X card tags, so a shared link shows the share card or the token card.
- `/healthz` (calls and credits per endpoint, RPC lanes with their 429 and block-page counts, the last poll, the read backlog by class, the trade ends, the days) and `/livez`. Live, `tracker.ends` has the pools still without a trade end by day (`backlog`), `inFlight`, `waiting` (to be tried again), each day's anchor block (`anchors`), `lastFailure`, and in `days`, from 01:02 UTC the next day, each day's counts: `pools`, `lines` (pools with a line the model uses; of them, `lastUnknown` and `pastUnknown` left the last trade or the hour after midnight to the read), `empty`, `failed`, `unread` and `complete` (with `forced` when the day was finished at 12:00 UTC with something still due). `tracker.reads` counts `ends`, `endsFailures` and `endsRpcCalls`. A finished day's pools that fell back to their reads are listed in `ends/YYYY-MM-DD.fallback.json` in the data folder.

Every JSON body starts with `attribution` ("Powered by Coingecko API"), `attributionUrl` (https://www.coingecko.com/en/api/) and `mode` (`live` or `replay`). Day files carry an ETag and are gzipped when the client accepts it. Show the attribution wherever you show this data.

## Settings

All optional, except the key for a live run. Variables already set in the environment win over the env file. `.env.example` lists them all.

| Variable | Default | What it does |
| --- | --- | --- |
| `ENV_FILE` | `.env` | The env file a live run reads (set it in the environment). Replay reads none. |
| `COINGECKO_API_KEY` | none | Coingecko API key, paid plan. A live run stops without it. |
| `CG_BASE_URL` | `https://pro-api.coingecko.com/api/v3` | Coingecko API base URL |
| `CG_DAILY_CAP` | `6000` | Coingecko calls a UTC day, errors and retries included. Past it, calls stop until the next UTC day. |
| `SOLANA_RPC_URLS` | `https://solana-rpc.publicnode.com,https://api.mainnet-beta.solana.com` | Solana JSON-RPC URLs, comma-separated; each is a lane |
| `SOLANA_RPC_RATES` | `6,1.5` | Requests a second for each URL, in the same order (a missing rate takes the last one) |
| `DATA_DIR` | `./data` | Folder for births, reads and the finished days, relative to this folder |
| `HOST` | `127.0.0.1` | Address to listen on (`0.0.0.0` in a container) |
| `PORT` | `3000` | Port to listen on |
| `PUBLIC_URL` | none | The site's public address, for `og:url` and `og:image`; without it, links use the request's host |
| `BACKFILL_MAX_PAGES` | `0` | Development only: stop a births backfill after this many pages (0: no cap) |

## Code

Node 22, ESM, no dependencies, no build step.

- `src/server.js`: starts the server live (`npm start`) or in replay (`npm run replay -- [folder]`), and stops it cleanly on SIGTERM.
- `src/app.js`: one data folder's parts (store, days, images, tracker), and the replay app.
- `src/config.js`: settings from the environment and the env file.
- `src/routes.js`: pages with their share tags, the JSON API, images, fonts, `/healthz`, `/livez` and the security headers.
- `src/tracker.js`: the live pipeline: births polls and backfills, birth gaps, checks, the read queue, burn checks, first-day volume, day builds and finishing a day.
- `src/births.js`: `new_pools` pages to rows, and `tokens/{mint}/pools`.
- `src/tokens.js`: rows to tokens: what is left out, groups, the move to PumpSwap, mint ages.
- `src/reads.js`: one paged read of a pool, the read schedule, and merging a pool's reads.
- `src/ends.js`: trade ends: a pool's last trade before midnight and whether it traded in the hour after midnight.
- `src/solana.js`: JSON-RPC lanes, base58, program-derived addresses, the PumpSwap decoder, the burn check.
- `src/volume.js`: first-day volume from `pools/multi`.
- `src/day.js`: the day model (pure): the arrays, the stats, survival, the busiest.
- `src/days.js`: the days from a data folder, a replay bundle or both, search, and the token payload.
- `src/store.js`: the data folder: append-only JSONL, atomic writes, reads merged per pool.
- `src/images.js`: the poster, share card and token cards behind the render queue, and where they are kept.
- `src/render/`: `film.js` (the float film and the develop), `exposure.js` (lines of light, the token view), `index.js` (poster, share card and token card layouts), `text.js` (text from the glyph atlases), `draw.js`, `png.js`, and `queue.js` with `worker.js` (render workers).
- `src/replay.js`: writes the replay bundle. `src/offline.js`: blocks the network in replay.
- `src/cg.js`: the Coingecko client: pacing, retries, counts per endpoint and the daily cap.
- `src/log.js`: log lines with the key and RPC URL secrets taken out. `src/util.js`: small helpers.
- `public/index.html` and `public/about.html`: the page shell and how it is made.
- `public/app.js`: the page: loads a day, runs the time-lapse and the landing beat, hover, cards, Sort the sky, today.
- `public/gl.js`: the WebGL2 light engine. `public/canvas2d.js`: the Canvas2D fallback.
- `public/style.js`: every visual constant and mapping, shared by the page and the server.
- `public/find.js`: hover, search and the token card. `public/findings.js`: the numbers, the survival chart, the table and the busiest trails below the photograph. `public/share.js`: the X post, the poster as a JPEG and the time-lapse video.
- `public/site.css`, `public/favicon.svg`.
- `scripts/snapshot.mjs`: writes the replay bundle from a data folder (`npm run snapshot -- <data folder>`).
- `scripts/draw-images.mjs`: draws the poster and share card of each complete day in a data folder whose stored ones are missing or drawn by older code, into the folder (`node scripts/draw-images.mjs <data folder>`), with no key and no network.
- `scripts/import-prototype.mjs`: how 6 December was built: the prototype's recorded births and reads, plus the re-reads on Solana.
- `scripts/trade-ends.mjs`: reads the trade ends of a finished day into a data folder (`node scripts/trade-ends.mjs --data <folder> --day YYYY-MM-DD`), 3 calls a second by default; 6 December's were read by a one-off job with the same methods. `scripts/deep-reread-2026-12-06.mjs`: the 6 December re-read of the capped pools, as it was run.
- `scripts/make-atlas.mjs`: draws the glyph atlases in `assets/atlas` with headless Chrome, once.
- `assets/fonts`: Newsreader and Hanken Grotesk. `assets/atlas`: their glyph atlases.
- `replay/`: the recorded days. `docs/`: the README's pictures, this method file, and `docs/days/`, the stats of each day from 7 December on.
- `Dockerfile`, `docker-entrypoint.sh`, `fly.toml`, `fly.replay.toml`, `.env.example`.
- `SPEC.md`: the build spec, with the changes made during the build at its top.
