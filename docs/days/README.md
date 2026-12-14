# Day stats, 7 to 13 December 2026

Each file is the `stats` object of one day's `day.json`, as the server built it, copied and pretty-printed: 7 to 11 December on 13 Dec 2026 at 17:12 UTC, 12 and 13 December on 14 Dec 2026 at 14:52 UTC. Nothing in them was changed or left out. The same object is `stats` in `/api/day/YYYY-MM-DD`; its fields are listed under [Data API](../METHOD.md#data-api).

They are the source of the day table and the volume figures in the [README](../../README.md#every-day-since). 6 December's stats are in its day model in `replay/2026-12-06.json.gz`.

The table's columns are `born`, `medianMin`, `pastMidnight` with its share of `read` (the same as `born` on each of these days), and `ends.pools` of `ends.readPools`.

The volume figures are `volume.usd`: each pool's volume in its first 24 hours, from Coingecko `pools/multi`, read when the pool is 24 hours old, added up. `volume.pools` counts the pools of the day's tokens, and `volume.firstDay` those whose first-day volume was read. In the 13 December file it was still coming in: 27,338 of 51,376 pools had it. In the 12 December file all 55,521 did, and in the 11 December file 54,547 of 54,548.

On 14 Dec 2026 each file matched `stats` in the hosted site's `/api/day/YYYY-MM-DD`.

[Powered by Coingecko API](https://www.coingecko.com/en/api/)
