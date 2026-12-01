# Open research workspace acceptance

The home feed is ordered by publication sequence. The directory lists the names submitted by contributors once a canonical record is published in that field. The theorem, paper and conjecture forms all submit to the registry API. [Independent GPT-6.2-Astra release review](independent.md)

| Warm loopback on a one-million-row synthetic catalogue | p50 | p95 | p99 | Requests/s |
| --- | ---: | ---: | ---: | ---: |
| Home page with 24 records | 2.050 ms | 4.527 ms | 5.258 ms | 3,094 |
| Field directory API with an eight-field page | 0.976 ms | 2.374 ms | 3.259 ms | 6,612 |

Apple M3, 24 GiB, macOS arm64, Node 22.16. Each operation had 40 warmups and 512 timed HTTP requests at concurrency eight. The server's peak RSS was 89.59 MiB. The synthetic fixture included 937,500 canonical records and 10 fields. The directory performed a covering-index seek for each field on the page and looked up its count by primary key. Opening the clone and applying all outstanding schema changes took 3.940 seconds. The first lookup of all ten fields populated their counts in 77.170 ms. The harness restored the preexisting kind totals on the fixture copy because synthetic rows were originally bulk-loaded. [Measured data and Worker digest](million-home.json)

To reproduce, run `npm ci`, `npm run build` and `node tools/benchmark.mjs --skip-lean --sizes=1000000 --keep --work-dir=/tmp --report-dir=/tmp/lemmafield-scale-results`. Then run `node audits/open-workspace/measure-home.mjs /path/to/bench-synthetic-1000000.sqlite /tmp/lemmafield-home.json`. The script works on a temporary copy. These workload measurements cover HTTP reads on a local synthetic catalog.

A separate Chrome 158 trace on the small local reference catalog measured a cold largest-contentful paint of 73 ms in the desktop session and 72 ms in a 390 × 844 mobile emulation. Each of these single loads recorded a cumulative layout shift of zero. The viewport tests at 1440 × 900 and 390 × 844 showed no horizontal overflow. During a 700 CSS-pixel mobile scroll exercise with 120 frame intervals, p95 was 16.7 ms and no interval exceeded 25 ms. The device ran at normal CPU speed without network throttling. Physical phones, high-refresh-rate displays and public network load were outside this measurement.
