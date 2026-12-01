# Lemmafield registry benchmark

These measurements cover local retrieval using the release Worker bundle, the project’s SQLite adapter and its normal HTTP server. Every tier uses its own private fixture database.

## Setup

- macOS 26.5 (Darwin 25.5.0), Apple M3 (8 logical cores, 24 GiB), arm64, Node v22.16.0, SQLite 3.49.1.
- The run began 2026-12-01T15:56:16.127Z. All tiers use the same deterministic input sequence and a fresh process. Warm serial distributions use 512 calls per endpoint after 48 warmups. Times include request creation, Worker dispatch, SQL, response serialization and reading the JSON response.
- Each mixed run rotates through the tested endpoints for 1024 requests at eight in flight. The HTTP column measures cleartext loopback TCP, including the project’s server and the HTTP client. Production ingress, TLS and regional network latency require independent measurement.
- Primary-key, specific-name, signature, closure and deep-cursor requests rotate across deterministic data positions. The common text query reuses one prefix. A distinct absent prefix exercises the empty-result path. Pages contain up to 24 records. Fresh-database FTS plans are captured before ANALYZE and checked for a temporary sort. The timed runs use ANALYZE statistics, a SQLite cache of 2000 KiB and a warm OS file cache.
- The harness RSS peak includes fixture generation and queries. The HTTP server reports its separate process high-water RSS at shutdown. Fixture-load time measures direct SQLite insertion with a 64 MiB write cache. Public submission intake, Lean checks and semantic normalization are separate workloads.

## Populations

| Population | Catalog rows | Fixture rows added | Edges | Structural rows | Events | SQLite MiB | Peak harness RSS MiB | Peak HTTP server RSS MiB | Fixture load s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Published reference corpus | 6 | 0 | 5 | 10 | 6 | 0.29 | 122.09 | 81.7 | 0 |
| Lean Init / Std metadata | 51189 | 51183 | 5 | 10 | 51189 | 114.65 | 267.81 | 82.75 | 1.76 |
| 10,000 total | 10000 | 9994 | 11949 | 10004 | 10000 | 20.2 | 173.94 | 91.41 | 0.22 |
| 100,000 total | 100000 | 99994 | 119528 | 100004 | 100000 | 198.95 | 242.44 | 94.14 | 2.98 |
| 1,000,000 total | 1000000 | 999994 | 1195309 | 1000004 | 1000000 | 1990.88 | 255.53 | 109.19 | 52.12 |

All tiers retain the six real reference records (one alternate orientation and one open conjecture). Synthetic rows carry fixture markers and zero Lean proof bodies. Every sixteenth synthetic record shares a structural lookup key with its predecessor. The “invariant” token occurs in half the synthetic records, and a per-row token supplies rare prefix searches. Each 256-row graph block has a chain and a second parent at every fifth position. The hierarchy is a benchmark topology.

The installed Lean 4.35.0 release supplied 51,183 public theorem names and elaborated types (27,320 Init, 23,863 Std). The extractor walks the imported environment and selects theorem declarations by owner module. The sorted corpus digest is `cc0c60e3592a62317dd298eb2ceede6b7805643a7a6e2a2a1c44949f9d454ffb`. These records are metadata-only benchmarking input. Their proof DAG and equivalence certificates were not imported.

Every one of the 51,183 real names returned its own ID through `GET /declarations?name=…`. For all 50,438 names containing a dot, ordinary `q=…` search placed the matching record first. Coverage checks run outside timed samples.

## Warm handler timings

Each latency is in milliseconds. Serial throughput is total calls divided by elapsed wall time.

| Population | Operation | p50 | p95 | p99 | Serial req/s |
| --- | --- | --- | --- | --- | --- |
| Published reference corpus | record_by_id | 0.0557 | 0.0927 | 0.1692 | 16239.3 |
| Published reference corpus | exact_declaration | 0.0417 | 0.0632 | 0.1648 | 20940.6 |
| Published reference corpus | common_fts | 0.0623 | 0.1048 | 0.1704 | 14338.3 |
| Published reference corpus | rare_fts | 0.0417 | 0.0517 | 0.1326 | 21889 |
| Published reference corpus | fts_miss | 0.0362 | 0.0452 | 0.1375 | 24504.9 |
| Published reference corpus | deep_keyset_page | 0.0442 | 0.077 | 0.2094 | 19159.9 |
| Published reference corpus | incremental_changes | 0.0392 | 0.0517 | 0.1951 | 22505.4 |
| Published reference corpus | exact_structural_bucket | 0.0407 | 0.055 | 0.1008 | 22120.2 |
| Published reference corpus | dependency_closure_3 | 0.1011 | 0.1387 | 0.3431 | 9009.9 |
| Lean Init / Std metadata | record_by_id | 0.0417 | 0.0541 | 0.0895 | 21980.7 |
| Lean Init / Std metadata | exact_declaration | 0.0484 | 0.0603 | 0.1078 | 18663.6 |
| Lean Init / Std metadata | common_fts | 0.1452 | 0.1688 | 0.2255 | 6559.2 |
| Lean Init / Std metadata | rare_fts | 0.0499 | 0.0562 | 0.07 | 18846.8 |
| Lean Init / Std metadata | fts_miss | 0.048 | 0.0561 | 0.0954 | 18831.8 |
| Lean Init / Std metadata | deep_keyset_page | 0.1492 | 0.175 | 0.4254 | 6524 |
| Lean Init / Std metadata | incremental_changes | 0.0574 | 0.0683 | 0.1087 | 16210.3 |
| 10,000 total | record_by_id | 0.0343 | 0.0435 | 0.1227 | 26891.2 |
| 10,000 total | exact_declaration | 0.0439 | 0.0578 | 0.1443 | 20183.4 |
| 10,000 total | common_fts | 0.1754 | 0.2108 | 0.3126 | 5457 |
| 10,000 total | rare_fts | 0.054 | 0.0648 | 0.1176 | 16911.3 |
| 10,000 total | fts_miss | 0.0515 | 0.0577 | 0.0643 | 18079 |
| 10,000 total | deep_keyset_page | 0.0847 | 0.1135 | 0.2221 | 10972.2 |
| 10,000 total | incremental_changes | 0.0556 | 0.0721 | 0.2082 | 15959.1 |
| 10,000 total | exact_structural_bucket | 0.0358 | 0.0434 | 0.0776 | 25124.9 |
| 10,000 total | dependency_closure_32 | 0.2722 | 0.3855 | 0.4747 | 3492.3 |
| 10,000 total | dependency_closure_256 | 1.7908 | 2.1202 | 2.3887 | 545 |
| 100,000 total | record_by_id | 0.0366 | 0.0516 | 0.2294 | 23851.6 |
| 100,000 total | exact_declaration | 0.0468 | 0.0549 | 0.0953 | 19462.4 |
| 100,000 total | common_fts | 0.7685 | 0.8619 | 0.9924 | 1274.4 |
| 100,000 total | rare_fts | 0.0573 | 0.0654 | 0.0795 | 16333.5 |
| 100,000 total | fts_miss | 0.0538 | 0.0598 | 0.0711 | 17508.3 |
| 100,000 total | deep_keyset_page | 0.0871 | 0.1033 | 0.2568 | 10720.5 |
| 100,000 total | incremental_changes | 0.0586 | 0.0777 | 0.2442 | 14949.5 |
| 100,000 total | exact_structural_bucket | 0.0405 | 0.0507 | 0.0907 | 22341.7 |
| 100,000 total | dependency_closure_32 | 0.284 | 0.3256 | 0.537 | 3401 |
| 100,000 total | dependency_closure_256 | 1.818 | 2.2603 | 2.6443 | 526.1 |
| 1,000,000 total | record_by_id | 0.036 | 0.0517 | 0.2033 | 23244.2 |
| 1,000,000 total | exact_declaration | 0.046 | 0.0493 | 0.0566 | 20711.6 |
| 1,000,000 total | common_fts | 6.375 | 6.5583 | 6.6246 | 156.2 |
| 1,000,000 total | rare_fts | 0.0667 | 0.0708 | 0.0827 | 14284.1 |
| 1,000,000 total | fts_miss | 0.058 | 0.0614 | 0.0651 | 16452.5 |
| 1,000,000 total | deep_keyset_page | 0.0863 | 0.0964 | 0.1172 | 11044.8 |
| 1,000,000 total | incremental_changes | 0.0571 | 0.0647 | 0.0801 | 16488.3 |
| 1,000,000 total | exact_structural_bucket | 0.0384 | 0.0447 | 0.0599 | 23931.3 |
| 1,000,000 total | dependency_closure_32 | 0.2814 | 0.3109 | 0.6199 | 3402.4 |
| 1,000,000 total | dependency_closure_256 | 1.7918 | 2.2203 | 2.8763 | 533.2 |

## Mixed requests

| Population | Handler req/s | Handler p95 ms | Loopback HTTP req/s | HTTP p50 ms | HTTP p95 ms | HTTP p99 ms |
| --- | --- | --- | --- | --- | --- | --- |
| Published reference corpus | 18356.9 | 0.6207 | 4778.5 | 1.4846 | 3.3323 | 3.9905 |
| Lean Init / Std metadata | 12979.1 | 0.7799 | 4954.8 | 1.383 | 3.2732 | 4.494 |
| 10,000 total | 3711.1 | 2.7708 | 2585.8 | 3.1241 | 5.7337 | 7.1614 |
| 100,000 total | 2960.9 | 3.4972 | 2203.1 | 3.4664 | 6.6005 | 7.9768 |
| 1,000,000 total | 1066 | 9.6784 | 965.2 | 8.0883 | 16.8752 | 18.1512 |

## Query plans

SQLite reported the following steps for the 1,000,000 total population. Plan capture uses the exact SQL and parameters observed at the database binding during a real endpoint request. The JSON report contains all plans.

**record_by_id**

```text
SEARCH catalog USING INDEX sqlite_autoindex_catalog_1 (id=?)
```

**exact_declaration**

```text
SEARCH d USING PRIMARY KEY (name=?)
SEARCH c USING INDEX sqlite_autoindex_catalog_1 (id=? AND rowid<?)
USE TEMP B-TREE FOR ORDER BY
```

**common_fts**

```text
SCAN search VIRTUAL TABLE INDEX 192:M1<
SEARCH c USING INTEGER PRIMARY KEY (rowid=?)
```

**rare_fts**

```text
SCAN search VIRTUAL TABLE INDEX 192:M1<
SEARCH c USING INTEGER PRIMARY KEY (rowid=?)
```

**fts_miss**

```text
SCAN search VIRTUAL TABLE INDEX 192:M1<
SEARCH c USING INTEGER PRIMARY KEY (rowid=?)
```

**deep_keyset_page**

```text
SEARCH c USING INDEX catalog_newest (is_alias=? AND seq<?)
```

**incremental_changes**

```text
SEARCH events USING INTEGER PRIMARY KEY (rowid>?)
```

**exact_structural_bucket**

```text
MERGE (UNION ALL)
LEFT
SEARCH forms USING INDEX forms_bucket (version=? AND hash=?)
RIGHT
SEARCH versioned_forms USING INDEX versioned_forms_bucket (version=? AND hash=?)
```

**dependency_closure_32**

```text
SEARCH catalog USING INDEX sqlite_autoindex_catalog_1 (id=?)
CO-ROUTINE walk
SETUP
SCAN CONSTANT ROW
RECURSIVE STEP
SCAN walk
SEARCH e USING PRIMARY KEY (source=? AND type=?)
SCAN walk
SEARCH c USING INDEX sqlite_autoindex_catalog_1 (id=?)
CO-ROUTINE walk
SETUP
SCAN CONSTANT ROW
RECURSIVE STEP
SCAN walk
SEARCH e USING PRIMARY KEY (source=? AND type=?)
SCAN walk
SEARCH e USING PRIMARY KEY (source=? AND type=?)
```

**dependency_closure_256**

```text
SEARCH catalog USING INDEX sqlite_autoindex_catalog_1 (id=?)
CO-ROUTINE walk
SETUP
SCAN CONSTANT ROW
RECURSIVE STEP
SCAN walk
SEARCH e USING PRIMARY KEY (source=? AND type=?)
SCAN walk
SEARCH c USING INDEX sqlite_autoindex_catalog_1 (id=?)
CO-ROUTINE walk
SETUP
SCAN CONSTANT ROW
RECURSIVE STEP
SCAN walk
SEARCH e USING PRIMARY KEY (source=? AND type=?)
SCAN walk
SEARCH e USING PRIMARY KEY (source=? AND type=?)
```

## Reproduce

Run from the project directory with Node 22.13+ and the Lean toolchain `leanprover/lean4:v4.35.0` installed. Plan several GiB of free disk for temporary databases. The separate historical results are preserved unless you pass their directory explicitly.

```sh
npm ci
npm run build
node tools/benchmark.mjs --work-dir=/tmp --report-dir=/tmp/lemmafield-results
```

`--sizes=10000,100000` selects smaller synthetic tiers. `--no-http` runs the handler measurements when loopback sockets are unavailable. `--skip-lean` omits the independent language-library corpus. Each run freezes the bundle, local adapter, schema and server together before measuring them. Their SHA-256 digests are in [results.json](results.json).
