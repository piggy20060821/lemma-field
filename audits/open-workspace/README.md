# Open research workspace acceptance

The home feed is ordered by publication sequence. The directory lists the names submitted by contributors once a canonical record is published in that field. The theorem, paper and conjecture forms all submit to the registry API. [Independent GPT-6.2-Astra release review](independent.md)

| Warm loopback on a one-million-row synthetic catalogue | p50 | p95 | p99 | Requests/s |
| --- | ---: | ---: | ---: | ---: |
| Home page with 24 records | 1.854 ms | 3.994 ms | 4.587 ms | 3,489 |
| Field directory API with an eight-field page | 0.798 ms | 1.717 ms | 2.495 ms | 8,871 |

Apple M3, 24 GiB, macOS arm64, Node 22.16. Each operation had 40 warmups and 512 timed HTTP requests at concurrency eight. The server's peak RSS was 89.86 MiB. The synthetic fixture included 937,500 canonical records and 10 fields. The directory performed an indexed primary-key seek. Opening the fixture copy and applying all outstanding schema migrations took 1.022 seconds. The harness rebuilt the two publication summaries on the fixture copy because synthetic rows were originally bulk-loaded. [Measured data and Worker digest](million-home.json)

To reproduce, run `npm ci`, `npm run build` and `node tools/benchmark.mjs --skip-lean --sizes=1000000 --keep --work-dir=/tmp --report-dir=/tmp/lemmafield-scale-results`. Then run `node audits/open-workspace/measure-home.mjs /path/to/bench-synthetic-1000000.sqlite /tmp/lemmafield-home.json`. The script works on a temporary copy. These workload measurements cover HTTP reads on a local synthetic catalog.

A separate Chrome 158 trace on the small local reference catalog measured a cold largest-contentful paint of 233 ms in the desktop session and 63 ms in a 390 × 844 mobile emulation. Each of these single loads recorded a cumulative layout shift of zero. The viewport tests at 1440 × 900 and 390 × 844 showed no horizontal overflow. During a 700 CSS-pixel mobile scroll exercise with 120 frame intervals, p95 was 16.7 ms and no interval exceeded 25 ms. The device ran at normal CPU speed without network throttling. Physical phones, high-refresh-rate displays and public network load were outside this measurement.
