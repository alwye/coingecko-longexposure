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

Each finished day the server has recorded on the author's Mac, from that day's `day.json` (read 14 Dec 2026). That data folder is not in this repo; `npm run replay` has 6 December only. The hosted site serves every day in the table: each date links to its page there. The `stats` of each day from 7 December on are in [docs/days/](docs/days/), the source of this table and of the volume figures below; 6 December's are in `replay/`.

| Day | Born | Half went quiet within (to the last trade) | Traded in the hour after midnight | Pools with a trade end |
| --- | ---: | ---: | ---: | ---: |
| [6 Dec](https://longexposure.darkarbs.com/d/2026-12-06) ¹ | 40,764 | 2.7 min | 1,559 (3.8%) | 43,810 of 43,831 |
| [7 Dec](https://longexposure.darkarbs.com/d/2026-12-07) ² | 45,165 | 2.1 min | 1,593 (3.5%) | 48,241 of 48,260 |
| [8 Dec](https://longexposure.darkarbs.com/d/2026-12-08) | 47,152 | 2.3 min | 1,655 (3.5%) | 50,243 of 50,257 |
| [9 Dec](https://longexposure.darkarbs.com/d/2026-12-09) ³ | 44,039 | 9.2 min | 1,494 (3.4%) | 30,393 of 46,944 |
| [10 Dec](https://longexposure.darkarbs.com/d/2026-12-10) ⁴ | 45,828 | 2.3 min | 1,496 (3.3%) | 49,471 of 49,476 |
| [11 Dec](https://longexposure.darkarbs.com/d/2026-12-11) | 50,664 | 2.0 min | 1,698 (3.4%) | 54,498 of 54,511 |
| [12 Dec](https://longexposure.darkarbs.com/d/2026-12-12) | 51,582 | 1.7 min | 1,656 (3.2%) | 55,496 of 55,507 |
| [13 Dec](https://longexposure.darkarbs.com/d/2026-12-13) ⁵ | 48,183 | 2.0 min | 1,582 (3.3%) | 51,323 of 51,329 |

1. Read after the day from the prototype's records, with fewer signatures per pool (see [Known limits](docs/METHOD.md#known-limits)). This is the day in `replay/`.
2. Partly read after the fact: the server first ran at 07:28 UTC on 7 Dec, and was down from 07:50 to 11:57 and from 13:18 to 15:41 UTC.
3. A bug held the trade ends back (fixed in 53de88c). They were read late on 10 Dec, when publicnode no longer had the day's first hours, so about 18,500 pools (16,551 with no trade end and 1,955 whose trade end did not settle it) end at their newest transaction. The median is longer, and the hour-after-midnight count is partly from reads.
4. Most pump.fun curves had a transaction between 23:30 and 24:00 UTC that day. The columns count to the last trade, and the trade ends show no such rise (see [Known limits](docs/METHOD.md#known-limits)).
5. Its trade ends were finished after the fact. When the server finished the day, at 12:00 UTC on 14 Dec, 5,488 pools had none yet: after the pump.fun curves, the other pools were read at about 10 a minute, against about 120 the day before. `scripts/trade-ends.mjs` read the missing trade ends from 12:04 to 14:50 UTC, and the day was built again (see [Known limits](docs/METHOD.md#known-limits)).

8, 10, 11, 12 and 13 December were recorded through by this server, 10 December with two restarts of under 5 minutes and 12 December with one of under 10 seconds. Volume in each pool's first 24 hours, from Coingecko `pools/multi`, added up to $1.82B on 7 Dec, $1.95B on 8 Dec, $1.76B on 9 Dec, $1.80B on 10 Dec, $1.75B on 11 Dec and $1.45B on 12 Dec, read for every pool of those days but one on 11 Dec.

[Powered by Coingecko API](https://www.coingecko.com/en/api/) · transactions read on Solana

![The findings of 6 December](docs/findings-2026-12-06.jpg)

Below the photograph, 6 December's findings: the two medians, counted to the last transaction and to the last trade, and the share of tokens that still traded at each age, by where they were born.

![The landing beat](docs/landing-beat.jpg)

When the hand lands, only the 1,559 tokens that traded in the hour after midnight stay lit, for about two seconds, and the line under the circle says "Still lit: the tokens that traded in the hour after midnight." The counter reads 1,559 · 3.8%. Then the whole photograph comes back with "Half went quiet within 2.7 minutes."

![A token's card on a phone](docs/phone-token.jpg)

A token's card on a phone: ARK, born 05:16 UTC, last trade 05:17 UTC (under a minute from birth to last trade), 87 transactions. The day is dimmed and the token's line is lit, with a ring at its last trade.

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

**Solana.** By default the server reads two public endpoints: `https://solana-rpc.publicnode.com` at 6 requests a second and `https://api.mainnet-beta.solana.com` at 1.5 (`SOLANA_RPC_URLS`, `SOLANA_RPC_RATES`). Public endpoints throttle and may block heavy use, and a day of reads and trade ends is about 230,000 calls (see **Solana load** under [Running it live](docs/METHOD.md#running-it-live)). To read only publicnode, or a keyed RPC, set `SOLANA_RPC_URLS`, for example `SOLANA_RPC_URLS=https://solana-rpc.publicnode.com`. A user and password in a URL go into an Authorization header, and the user, password, path and query values of every RPC URL are kept out of logs and `/healthz`.

`npm run snapshot -- data` writes the finished days of a data folder into `replay/`, gzipped, with their posters (at most 20 MB in all). `npm run replay -- data` serves a data folder's days as recorded, without the tracker. Replay reads every day before it listens and keeps them all in memory, so no page waits for a day to load: about 40 MB of heap a day (269 MB for 6 to 12 Dec 2026, measured 13 Dec 2026). A day added while it runs is read on the first request that lists the days; restart it to read the day before any request. Replay keeps the images it draws in memory only, so it draws a day's missing or outdated poster and share card again at every start; `node scripts/draw-images.mjs data` draws them into the folder once.

### Docker

Not tested: the image has not been built yet. The commands, and Fly.io settings for a live host and a replay host (also not tested): [docs/METHOD.md](docs/METHOD.md#docker).

## How Coingecko API is used

`new_pools` is the census: without it there is no list of the day's births. A token's first pool in it gives its birth time and its place on the circle, its DEX (which sets its colour), its ticker, name and logo, and, through `coingecko_coin_id`, whether it is a listed coin, which is left out. `pools/multi` gives each pool's first-day volume.

Only the server calls the API, on its onchain endpoints for Solana. Calls run at most 3 at a time, 250 ms apart (240 a minute at most), and are retried twice after HTTP 429, a 5xx or a network error.

| Endpoint | Parameters | What for | Calls a day |
| --- | --- | --- | --- |
| `GET /onchain/networks/solana/new_pools` | `include=base_token,dex`, `page=N` | Births: every new Solana pool, newest first, with its base token, DEX, creation time and 24 h volume. Polled every 3 minutes, and paged back after a gap ([full text](docs/METHOD.md#coingecko-api-calls-in-full)). | About 2,900. Computed: 6 Dec 2026 had 44,036 new Solana pools, 480 polls a day. |
| `GET /onchain/networks/solana/pools/multi/{addresses}` | up to 50 pool addresses | First-day volume. Each pool of a born token is read once when it is 24 hours old: `volume_usd.h24` and `transactions.h24`. Shown in the token card and as first-day volume by launchpad. | About 1,050. Computed: 43,831 pools of 6 Dec's tokens, 50 a call, every 5 minutes. |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | `include_inactive_source=true`, `page=1` | The age of a token whose first pool is an ordinary pool and whose mint is too busy to page back to its first signature: a pool created before the day makes it an older token. | 41 for 6 Dec's tokens (by the mint-age records, which are not in this repo). |

The ticker, name and image go on the hover label, the card, the poster labels and the token image. The 24 h volume breaks ties in Sort the sky.

## How Solana is used

Everything after a token's birth is read on Solana: each pool's transactions, its last trade before midnight, whether it traded in the hour after midnight, and pump.fun's moves to PumpSwap.

Plain JSON-RPC, no SDK: `src/solana.js` has base58, program-derived addresses (with the ed25519 curve check) and the PumpSwap pool decoder.

| Method | Parameters | What for |
| --- | --- | --- |
| `getSignaturesForAddress` on each pool | `limit: 1000`, `commitment: confirmed`; `before` to page back | Every pool of every token. Its successful signatures give the last transaction, the count per minute and the brightness. A read pages back at most 5 pages; if that does not reach the previous read or the pool's creation, the token's counts show a + ([full text](docs/METHOD.md#solana-reads-in-full)). |
| `getSignaturesForAddress` on a mint | the same, at most 3 pages | Whether a token whose first pool is not a launchpad curve is older than the day: a signature from before that pool's UTC day says so. |
| `getMultipleAccounts` | `encoding: base64`, `dataSlice: {offset: 0, length: 211}`, up to 100 accounts a call (10 on publicnode, which refuses more) | Each new PumpSwap pool, once: whether it is pump.fun's own migration pool. After a pump.fun curve, that is the token's move to PumpSwap; as a token's first pool, an older token that moved, which is left out ([full text](docs/METHOD.md#solana-reads-in-full)). |
| `getSignaturesForAddress` for trade ends | `before` the first signature of the first block at or after 01:00 UTC the next day (found with `getSlot`, `getBlockTime` and `getBlock`); `limit: 1000` on a curve's token account, `limit: 200` on other pools | Each pool's last trade before midnight, and whether it traded in the hour after midnight, read once: on a pump.fun curve from the curve's token account, on other pools from the newest transactions and their instruction names ([full text](docs/METHOD.md#solana-reads-in-full)). |
| `getTransaction` | `encoding: json`, `maxSupportedTransactionVersion: 1`, `commitment: confirmed` | The burn check: a signature 23.5 to 25.5 hours after a token's birth that calls the 24-hour burn program counts nowhere ([full text](docs/METHOD.md#solana-reads-in-full)). The trade ends of pools other than pump.fun curves use the same call. |

When each token and pool is read, and the rates of the RPC lanes: [Solana reads in full](docs/METHOD.md#solana-reads-in-full).

The load a day and how long publicnode keeps signatures are under [Running it live](docs/METHOD.md#running-it-live).

## Known limits

- [Counts with a + are floors](docs/METHOD.md#known-limits). A read stops at its page limit. Where it did not reach, the line adds no light and the token's counts show a +.
- [6 December was read after the day](docs/METHOD.md#known-limits), before this server ran, with fewer signatures per pool. 15,692 of its 40,764 tokens (38%) still have a +. Births come from Coingecko, and last trades and the hour after midnight from the trade ends, so the headline numbers do not depend on these floors.
- [9 December's trade ends are partial](docs/METHOD.md#known-limits), so its median, 9.2 minutes, does not compare with the other days. [On 10 December](docs/METHOD.md#known-limits) most pump.fun curves had a transaction between 23:30 and 24:00 UTC; counted to the last trade, as the lines are, its median is 2.3 minutes.
- [Trade ends of other pools](docs/METHOD.md#known-limits) can end late, at a transaction that touched the pool without trading or at a liquidity withdrawal. At most 114 tokens (0.28%) take their last trade only from such a line or from a pool's read.
- [The first day after a cold start](docs/METHOD.md#known-limits) is read after the fact. Run the server through a whole day for a full record.

All the limits: [docs/METHOD.md](docs/METHOD.md#known-limits). What is left out, and why: [What is left out](docs/METHOD.md#what-is-left-out).

## Tests

`npm test` runs 312 tests with `node:test`, with no dependencies and no outbound calls. All 312 pass on Node 22.23.2 and 26.11.1 (13 Dec 2026). The fixtures in `test/fixtures` are cut from real Coingecko replies, real Solana replies and the 6 Dec reads, and `_source` in each says where it came from (`names-sample.json` goes with `day-sample.json`). `test/fixtures/render-hashes.json` pins the pixels of the server's renders; the hashes are the same on both Node versions.

## More

[docs/METHOD.md](docs/METHOD.md): how the photograph is made, what is left out, every limit, each Coingecko call and Solana read in full, running it live, the data API, the settings and the code.

## Licence

MIT. See `LICENSE`. The fonts in `assets/fonts` are under the SIL Open Font License 1.1 (their `OFL.txt`).
