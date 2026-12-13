# Day stats, 7 to 12 December 2026

Each file is the `stats` object of one day's `day.json`, as the server built it, copied on 13 Dec 2026 at 17:12 UTC and pretty-printed. Nothing in them was changed or left out. The same object is `stats` in `/api/day/YYYY-MM-DD`; its fields are listed under [Data API](../../README.md#data-api).

They are the source of the day table and the volume figures in the [README](../../README.md#every-day-since). 6 December's stats are in its day model in `replay/2026-12-06.json.gz`.

`volume` is each pool's first 24 hours from Coingecko `pools/multi`, read when the pool is 24 hours old. In the 12 December file it was still coming in: 34,213 of 55,521 pools had it. In the 11 December file, 54,547 of 54,548 did.

On 13 Dec 2026 each file matched `stats` in the hosted site's `/api/day/YYYY-MM-DD`, except `volume` for 12 December: the site has an earlier copy of that day, with 16,372 pools.
