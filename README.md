# Long Exposure

Every token born on Solana in a day, as one long-exposure photograph: about 40,000 to 52,000 a day, and half make their last trade of the day within 3 minutes.

Each token is a line of light around a 24-hour circle, from its first pool to its last trade of the day, brighter where it traded more. Births come from the Coingecko API; every pool's transactions and last trade are read on Solana. [Powered by Coingecko API](https://www.coingecko.com/en/api/)

For writers and researchers who need a daily, citable number and a picture to post.

Live: https://longexposure.darkarbs.com. It replays the days recorded since 6 December 2026 and opens on the newest. 6 December, the day described below, is at https://longexposure.darkarbs.com/d/2026-12-06.

Run the recorded day with no key: `npm run replay` (see [Run it](#run-it)).

Built for Long Tail (Coingecko API x Superteam), Analytics, Data & Media, after its 1 Dec 2026 start: a prototype recorded 6 December 2026, and this repo's first commit is from 7 Dec 2026.

![The poster of 6 December 2026](docs/poster-2026-12-06.jpg)

The poster of 6 December 2026 as the server draws it (2400 x 3000 at `/img/2026-12-06.png`; full size in `replay/2026-12-06.poster.png`). Five of the busiest tokens are named. A count with a + is a floor.

## What 6 December 2026 shows

From `/api/day/2026-12-06` in the replay (built 7 Dec 2026 18:46 UTC):

- **40,764 tokens were born on Solana** (their first pool was created that UTC day), about one every 2 seconds: 35,725 on pump.fun (88%), 2,354 on other launchpads, 2,685 in a pool made directly. 81% of them shared a ticker with another token born that day.
- **Half went quiet within 2.7 minutes**: the median time from a token's first pool to its last trade of the day. A trade is a buy, sell or swap; fee sweeps, fee claims and liquidity moves are not trades. 25,380 went quiet within 10 minutes, 32,378 (79%) within an hour.
- **1,559 (3.8%) traded in the hour after midnight**, 00:00 to 01:00 UTC on 7 December. Their lines run to the top of the circle.
- **Last transaction or last trade.** Counted to their last transaction of any kind, half went quiet within 15 minutes; counted to their last trade, within 2.7 minutes. 26,104 tokens, 64% of those read, had a transaction after their last trade and before midnight. In a sample of 47 such transactions from 40 tokens of 6 Dec (checked 7 Dec), 35 were fee sweeps, 9 fee claims and 3 liquidity withdrawals. The signatures were not kept. In the hour after midnight, 2,021 tokens had a transaction and 1,559 traded.
- 34% of the tokens traded 15 minutes or more after their birth, 21% an hour or more after, 8.7% 8 hours or more after (among tokens observed that long). The day's sharpest cluster of last trades: 497 tokens had their last trade in the same 5 minutes, 6 hours after birth. That is about 99 a minute, against a median of at most 6 a minute in the half hour on each side. 341 of them had no transaction in the 4 hours before their last trade.
- 570 moved from pump.fun to PumpSwap before midnight.
- 21,182,720 transactions were measured on the day's lines. The busiest tokens: Blip 1,205,222+, LAURA 1,118,486+, Pinu 941,433+, クマ 650,993+, Cockroach 637,254+.
- Left out: 41 listed coins, 44 pump.fun moves of older tokens and 65 older tokens with a new pool.

### Every day since

Each finished day the server has recorded on the author's Mac, from that day's `day.json` (read 13 Dec 2026). That data folder is not in this repo; `npm run replay` has 6 December only. The hosted site serves every day in the table: each date links to its page there. The `stats` of each day from 7 December on are in [docs/days/](docs/days/), the source of this table and of the volume figures below; 6 December's are in `replay/`.

| Day | Born | Half went quiet within (to the last trade) | Traded in the hour after midnight | Pools with a trade end |
| --- | ---: | ---: | ---: | ---: |
| [6 Dec](https://longexposure.darkarbs.com/d/2026-12-06) ¹ | 40,764 | 2.7 min | 1,559 (3.8%) | 43,810 of 43,831 |
| [7 Dec](https://longexposure.darkarbs.com/d/2026-12-07) ² | 45,165 | 2.1 min | 1,593 (3.5%) | 48,241 of 48,260 |
| [8 Dec](https://longexposure.darkarbs.com/d/2026-12-08) | 47,152 | 2.3 min | 1,655 (3.5%) | 50,243 of 50,257 |
| [9 Dec](https://longexposure.darkarbs.com/d/2026-12-09) ³ | 44,039 | 9.2 min | 1,494 (3.4%) | 30,393 of 46,944 |
| [10 Dec](https://longexposure.darkarbs.com/d/2026-12-10) ⁴ | 45,828 | 2.3 min | 1,496 (3.3%) | 49,471 of 49,476 |
| [11 Dec](https://longexposure.darkarbs.com/d/2026-12-11) | 50,664 | 2.0 min | 1,698 (3.4%) | 54,498 of 54,511 |
| [12 Dec](https://longexposure.darkarbs.com/d/2026-12-12) | 51,582 | 1.7 min | 1,656 (3.2%) | 55,496 of 55,507 |

1. Read after the day from the prototype's records, with fewer signatures per pool (see [Known limits](#known-limits)). This is the day in `replay/`.
2. Partly read after the fact: the server first ran at 07:28 UTC on 7 Dec, and was down from 07:50 to 11:57 and from 13:18 to 15:41 UTC.
3. A bug held the trade ends back (fixed in 53de88c). They were read late on 10 Dec, when publicnode no longer had the day's first hours, so about 18,500 pools (16,551 with no trade end and 1,955 whose trade end did not settle it) end at their newest transaction. The median is longer, and the hour-after-midnight count is partly from reads.
4. Most pump.fun curves had a transaction between 23:30 and 24:00 UTC that day. The columns count to the last trade, and the trade ends show no such rise (see [Known limits](#known-limits)).

8, 10, 11 and 12 December were recorded through by this server, 10 December with two restarts of under 5 minutes and 12 December with one of under 10 seconds. Volume in each pool's first 24 hours, from Coingecko `pools/multi`, added up to $1.82B on 7 Dec, $1.95B on 8 Dec, $1.76B on 9 Dec and $1.80B on 10 Dec, read for every pool of those days.

[Powered by Coingecko API](https://www.coingecko.com/en/api/) · transactions read on Solana

![The findings of 6 December](docs/findings-2026-12-06.jpg)

Below the photograph, 6 December's findings: the two medians, counted to the last transaction and to the last trade, and the share of tokens that still traded at each age, by where they were born.

![The landing beat](docs/landing-beat.jpg)

When the hand lands, only the 1,559 tokens that traded in the hour after midnight stay lit, for about two seconds, and the line under the circle says "Still lit: the tokens that traded in the hour after midnight." The counter reads 1,559 · 3.8%. Then the whole photograph comes back with "Half went quiet within 2.7 minutes."

## Run it

Needs Node 22.4 or later (tested on 22.23.2 and 26.11.1, 13 Dec 2026). There are no npm dependencies and no build step, so there is nothing to install.

### Replay: no key, no network

```sh
git clone https://github.com/alwye/coingecko-longexposure.git
cd coingecko-longexposure
npm run replay
```

Open http://127.0.0.1:3000 (for another port: `PORT=3001 npm run replay`). The server prints:

```
... info Long Exposure on http://127.0.0.1:3000 (replay). replay of .../coingecko-longexposure/replay (bundle): 2026-12-06. No network.
```

It serves the recorded days in `replay/`: 6 December 2026 as `2026-12-06.json.gz` (day model, names and token details, 4.9 MB) with its poster and share card. The page says "Recorded data". It works as live does: the time-lapse, hover, search, Sort the sky, token cards and pages, the findings, the poster and the token images, which a worker thread draws on demand. `/today` leads back to the recorded day.

Before any other module loads, the replay server blocks its own network: fetch, sockets, DNS (except localhost), UDP, child processes, and worker threads, which start with the same block. `/healthz` counts any attempt under `blocked`. Replay reads no env file and needs no key. The browser still asks Coingecko's image hosts for token logos when it is online; offline, the card shows no logo.

### Live

Needs a Coingecko API key on a paid plan (the Pro API: `https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`). The three endpoints it calls are on every paid plan, Basic included (Coingecko's endpoint overview, 7 Dec 2026). What decides the plan is volume: about 4,000 calls a day, about 124,000 in a 31-day month (see [How Coingecko API is used](#how-coingecko-api-is-used)). We run it on the Analyst plan, which has 500,000 credits a month. Check your plan's monthly credits at https://www.coingecko.com/en/api/pricing.

```sh
cp .env.example .env    # then put your key after COINGECKO_API_KEY= in .env
npm start               # http://127.0.0.1:3000
```

Without a key, `npm start` stops with `COINGECKO_API_KEY is not set. Copy .env.example to .env and add your key, or run npm run replay.` The key is read from `.env` (or the file `ENV_FILE` names), sent only in the `x-cg-pro-api-key` header with redirects refused, kept out of logs and never sent to the browser.

**A cold start.** In an empty data folder (`DATA_DIR`, default `data/` in this folder) the server reads `new_pools` back to 00:00 UTC yesterday, one page at a time. That is 24 to 48 hours of pools at about 93 pages an hour, so about 2,200 to 4,500 calls, depending on the hour (6 Dec 00:00 to 7 Dec 03:55 UTC took 2,604 pages; measured 7 Dec, logs not kept). Then it reads every pool of yesterday's and today's tokens on Solana. Yesterday is finished, with its poster, once each of its tokens has been read and its trade ends are done, or at 12:00 UTC in any case. So start it before 12:00 UTC: after that, yesterday is finished at once, with its tokens born but not read. Until the data folder has a finished day of its own, `/` shows the recorded 6 December from `replay/`. `/today` shows today so far, rebuilt every 2 minutes.

**Every day after.** About 4,000 Coingecko calls a day. `CG_DAILY_CAP` (default 6,000) stops Coingecko calls for the rest of the UTC day; the Solana reads go on. At the cap, a 31-day month costs at most 186,000 credits. The server counts every HTTP attempt, errors and retries included, in `usage.json` and on `/healthz`. Coingecko's docs say only successful calls (HTTP 200) use credits, so the count is on the safe side.

**Solana.** By default the server reads two public endpoints: `https://solana-rpc.publicnode.com` at 6 requests a second and `https://api.mainnet-beta.solana.com` at 1.5 (`SOLANA_RPC_URLS`, `SOLANA_RPC_RATES`). Public endpoints throttle and may block heavy use, and a day of reads and trade ends is about 230,000 calls (see **Solana load** under [Running it live](#running-it-live)). To read only publicnode, or a keyed RPC, set `SOLANA_RPC_URLS`, for example `SOLANA_RPC_URLS=https://solana-rpc.publicnode.com`. A user and password in a URL go into an Authorization header, and the user, password, path and query values of every RPC URL are kept out of logs and `/healthz`.

`npm run snapshot -- data` writes the finished days of a data folder into `replay/`, gzipped, with their posters (at most 20 MB in all). `npm run replay -- data` serves a data folder's days as recorded, without the tracker.

### Docker

Not tested: the image has not been built yet (there was no Docker on the machine it was written on). Build from this folder: the Dockerfile stops a build whose context is another folder, or that lets an env file or `data/` in.

```sh
docker build -t longexposure .
docker run -p 3000:3000 longexposure node src/server.js --replay           # replay: no key, no volume
read -rs COINGECKO_API_KEY && export COINGECKO_API_KEY                      # live: paste the key; nothing is shown
docker run -e COINGECKO_API_KEY -p 3000:3000 -v longexposure-data:/data longexposure
```

The image is `node:22-alpine` with `HOST=0.0.0.0`, `PORT=3000` and `DATA_DIR=/data`. The entrypoint gives `/data` to the `node` user and runs the server as `node`.

Hosting on Fly.io, live or replay only, also not tested: see [Running it live](#running-it-live).

## How Coingecko API is used

`new_pools` is the census: without it there is no list of the day's births. A token's first pool in it gives its birth time and its place on the circle, its DEX (which sets its colour), its ticker, name and logo, and, through `coingecko_coin_id`, whether it is a listed coin, which is left out. `pools/multi` gives each pool's first-day volume.

Only the server calls the API, on its onchain endpoints for Solana. Calls run at most 3 at a time, 250 ms apart (240 a minute at most), and are retried twice after HTTP 429, a 5xx or a network error.

| Endpoint | Parameters | What for | Calls a day |
| --- | --- | --- | --- |
| `GET /onchain/networks/solana/new_pools` | `include=base_token,dex`, `page=N` | Births. Every new Solana pool, newest first, 20 a page, with its base token (mint, ticker, name, image, `coingecko_coin_id`), DEX, creation time and 24 h volume. Polled every 3 minutes from page 1 until a page holds only stored pools (at most 40 pages a poll). On start, and after a gap, paged back one page at a time to the stored rows, within the 48 hours the API keeps. | About 2,900. Computed: 6 Dec 2026 had 44,036 new Solana pools, 480 polls a day. |
| `GET /onchain/networks/solana/pools/multi/{addresses}` | up to 50 pool addresses | First-day volume. Each pool of a born token is read once when it is 24 hours old: `volume_usd.h24` and `transactions.h24`. Shown in the token card and as first-day volume by launchpad. | About 1,050. Computed: 43,831 pools of 6 Dec's tokens, 50 a call, every 5 minutes. |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | `include_inactive_source=true`, `page=1` | The age of a token whose first pool is an ordinary pool and whose mint is too busy to page back to its first signature: a pool created before the day makes it an older token. | 41 for 6 Dec's tokens (by the mint-age records, which are not in this repo). |

The ticker, name and image go on the hover label, the card, the poster labels and the token image. The 24 h volume breaks ties in Sort the sky.

## How Solana is used

Everything after a token's birth is read on Solana: each pool's transactions, its last trade before midnight, whether it traded in the hour after midnight, and pump.fun's moves to PumpSwap.

Plain JSON-RPC, no SDK: `src/solana.js` has base58, program-derived addresses (with the ed25519 curve check) and the PumpSwap pool decoder.

| Method | Parameters | What for |
| --- | --- | --- |
| `getSignaturesForAddress` on each pool | `limit: 1000`, `commitment: confirmed`; `before` to page back | Every pool of every token. Successful signatures (`err` null) give the last transaction, the count per minute and the activity that sets brightness. A read pages back until it meets the previous read's newest signature, reaches the pool's creation (a short page), or has read 5 pages; past that the pool is capped and its token's counts show a +. Every read of a pool is kept, and the reads are merged per minute. |
| `getSignaturesForAddress` on a mint | the same, at most 3 pages | Whether a token whose first pool is not a launchpad curve is older than the day: a signature from before that pool's UTC day says so. |
| `getMultipleAccounts` | `encoding: base64`, `dataSlice: {offset: 0, length: 211}`, up to 100 accounts a call (10 on publicnode, which refuses more) | Each new PumpSwap pool (program `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`), once. After the 8-byte discriminator the decoder reads the creator (byte 11) and the base mint (byte 43). A pool whose creator is pump.fun's `pool-authority` address for its mint (seeds `pool-authority` and the mint under `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P`) is pump.fun's own migration pool. As a token's first pool, it means an older token moved, and the token is left out. After a pump.fun curve, it is that token's move to PumpSwap. |
| `getSignaturesForAddress` for trade ends | `before` the first signature of the first block at or after 01:00 UTC the next day (found with `getSlot`, `getBlockTime` and `getBlock`); `limit: 1000` on a curve's token account, `limit: 200` on other pools | Each pool's last trade before midnight, and whether it traded in the hour after midnight, read once. A pump.fun curve: the curve's token account for the mint, which only trades touch (and the create and migrate transactions), so its successful signatures are the trades. Other pools: the newest signatures, newest first, each read with `getTransaction` (at most 8 for the hour after midnight and 8 for the day) until a trade. A transaction is a trade when one of its `Program log: Instruction:` names has Buy, Sell, Swap or Route in it and not Fee, Claim, Collect or Sweep. Every transaction on a pool whose DEX is `raydium` in `new_pools`, and a transaction with no instruction names, count as trades. A pool without a usable line, or whose line did not settle its last trade, keeps its read's newest transaction. |
| `getTransaction` | `encoding: json`, `maxSupportedTransactionVersion: 1`, `commitment: confirmed` | The burn check. A signature 23.5 to 25.5 hours after a token's birth that would count for the hour after midnight is read in full; if it calls `MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e`, top level or inner, it counts nowhere. Version 1 is needed: some of these transactions are version 1, which a request for version 0 rejects. At most 10 checks a token read. The trade ends of pools other than pump.fun curves use the same call. |

**When.** Each token is read 20 minutes, 2 hours and 8 hours after its birth, until it is settled: its newest transaction is more than 2 hours older than the read. At 01:00 UTC the next day every token of the day, settled or not, gets one more read, which sees the hour after midnight. From 01:02 UTC each pool's trade end is read, once. The day is finished when those reads and trade ends are done (12 hours after midnight at the latest). A new pool of a known token, such as its PumpSwap pool, is read with the token. When the queue is behind: checks first, then the day-end reads, then the 20-minute reads, then the rest, newest births first. Trade ends wait behind every read until 06:00 UTC, then go before the 2-hour and 8-hour reads.

**Rates.** Each URL in `SOLANA_RPC_URLS` is a lane with its own rate (`SOLANA_RPC_RATES`, requests a second) and up to that many calls in flight. On HTTP 429 the lane pauses 3 seconds and the call goes back in the queue, at most 4 tries in all; a 5xx or a network error is tried again the same way after 1 second, and a block page (HTTP 403 with no JSON-RPC error in it) after 1 minute, so a blocked lane sends a few calls a minute until it is let in again.

The load a day and how long publicnode keeps signatures are under [Running it live](#running-it-live).

## How the photograph is made

Each token is one line:

- **Angle**: time of day, UTC. 00:00 at the top, clockwise, one turn a day.
- **Line**: from the token's birth (its first pool's creation) to its last trade before midnight UTC. A token that traded in the hour after midnight runs to the top. A token that traded once still draws a short dash. Where a pool's last trade was not found, the pool's newest transaction stands in for it: on 6 December, for the 21 of 43,831 read pools without a usable trade end, and for 178 more whose trade end did not settle it. 153 of those 178 pools traded in the hour after midnight, so their tokens' lines run to midnight anyway. If more than a tenth of a day's read pools have no usable trade end, the page and the images say "newest transaction" for that day instead of "last trade".
- **Distance from the centre**: a fixed place for each token, from a hash of its mint (FNV-1a), spread evenly over the disc's area, as stars keep their places in a night sky. The place carries no meaning; it keeps the lines apart.
- **Brightness**: the token's transactions in each five minutes from its birth, spread over those minutes, with a five-minute afterglow: brightness = 0.1 + min(rate, 45 a minute)^1.3. A quiet stretch keeps the floor, 0.1, and shows as a faint thread.
- **Colour**: pump.fun curve amber (`#ff9f55`), after the move to PumpSwap blue (`#a9c8ff`), other launchpads pale gold (`#ffd08a`), a pool made directly white (`#eef0ff`), on a night sky from `#05080f` to `#0b1426`.
- **Sort the sky**: every line moves, over 2.2 seconds, to a distance set by its rank in transactions of the day (ties by Coingecko volume, then by mint): the quietest gather in the centre and the busiest form the rim. The light keeps the day's one exposure.

![A token's card on a phone](docs/phone-token.jpg)

A token's card on a phone: ARK, born 05:16 UTC, last trade 05:17 UTC (under a minute from birth to last trade), 87 transactions. The day is dimmed and the token's line is lit, with a ring at its last trade.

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
- **The first day after a cold start** is read after the fact, once per pool, back at most 5,000 signatures from the time of the read. A pool with more transactions than that since the day ended is not read back into the day: its token shows no transaction of the day (0+). On publicnode, transactions older than 31 to 38 hours at the time of the read (measured 7 to 11 Dec 2026) are not returned, and the read takes the short page for the pool's whole history: such a token shows too few transactions, with no +. Run the server through a whole day for a full record.
- **Graduation.** Only pump.fun's move to PumpSwap is claimed. Other launchpads' moves are not checked on chain. "Moved to PumpSwap" counts moves before midnight; a later move shows as "after midnight".
- **Births.** A pool that `new_pools` did not list is missing. Births the server could not read within the API's 48 hours are lost, and the day says so on its page, poster and share card ("Births from HH:MM to HH:MM UTC were not read"). 6 December has no such gap.
- A token not read by the time its day is finished counts as born, not read, and draws no line; the page says how many. Every token of 6 December was read.
- Times are UTC. A day is finished after its reads at 01:00 UTC the next day and its trade ends, at 12:00 UTC at the latest.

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

## Tests

`npm test` runs 303 tests with `node:test`, with no dependencies and no outbound calls. All 303 pass on Node 22.23.2 and 26.11.1 (13 Dec 2026). The fixtures in `test/fixtures` are cut from real Coingecko replies, real Solana replies and the 6 Dec reads, and `_source` in each says where it came from (`names-sample.json` goes with `day-sample.json`). `test/fixtures/render-hashes.json` pins the pixels of the server's renders; the hashes are the same on both Node versions.

## Running it live

**Solana load**, computed from 6 Dec's reads with this schedule: about 145,000 token reads and 160,000 `getSignaturesForAddress` calls on pools, about 10,000 on mints, about 300 `getMultipleAccounts` (3,175 new PumpSwap pools, 10 a call) and about 800 `getTransaction` (the 6 Dec re-read of the hour after midnight made 776 checks, measured 7 Dec, logs not kept; 389 of them were the burn, by the re-read records, which are not in this repo). That is about 2 calls a second on average. The day-end reads, about 44,000 calls due at 01:00 UTC, take about an hour and a half at the default 7.5 requests a second. The trade ends of 6 Dec's 43,822 pools are about 59,600 calls more (about 36,000 signature reads on pump.fun curves, 8,097 on other pools and 15,544 `getTransaction`, counted from that day's trade-end records, which are not in this repo), about 2.2 hours at 7.5 a second.

**History.** publicnode keeps a moving window of signatures: 31 to 38 hours, measured 7 to 11 Dec 2026 (about 37.6 h on 7 Dec, 31 h on 10 Dec, 34 h on 11 Dec). For anything older it returns a short page, with no error. So a day's first trades can drop out of it from about 07:00 UTC the next day, and the trade ends, read from 01:02 UTC, must reach the day's oldest pools by then. They go ahead of the 2-hour and 8-hour reads from 06:00 UTC, and the day is finished at 12:00 UTC in any case; a pool without a trade end by then keeps its read's newest transaction. On 7, 8, 10, 11 and 12 Dec the trade ends were read from about 04:00 to 08:15 UTC, and each day was finished between 07:47 and 08:35 UTC.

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
- `scripts/import-prototype.mjs`: how 6 December was built: the prototype's recorded births and reads, plus the re-reads on Solana.
- `scripts/trade-ends.mjs`: reads the trade ends of a finished day into a data folder (`node scripts/trade-ends.mjs --data <folder> --day YYYY-MM-DD`), 3 calls a second by default; 6 December's were read by a one-off job with the same methods. `scripts/deep-reread-2026-12-06.mjs`: the 6 December re-read of the capped pools, as it was run.
- `scripts/make-atlas.mjs`: draws the glyph atlases in `assets/atlas` with headless Chrome, once.
- `assets/fonts`: Newsreader and Hanken Grotesk. `assets/atlas`: their glyph atlases.
- `replay/`: the recorded days. `docs/`: the pictures in this file.
- `Dockerfile`, `docker-entrypoint.sh`, `fly.toml`, `fly.replay.toml`, `.env.example`.
- `SPEC.md`: the build spec, with the changes made during the build at its top.

## Licence

MIT. See `LICENSE`. The fonts in `assets/fonts` are under the SIL Open Font License 1.1 (their `OFL.txt`).
