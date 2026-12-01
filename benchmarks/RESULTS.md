# Lemmafield registry benchmark

These measurements cover local retrieval using the release Worker bundle, the project’s SQLite adapter and its normal HTTP server. Every tier uses its own private fixture database.

## Setup

- macOS 26.5 (Darwin 25.5.0), Apple M3 (8 logical cores, 24 GiB), arm64, Node v22.16.0, SQLite 3.49.1.
- The run began 2026-12-01T13:57:04.805Z. All tiers use the same deterministic input sequence and a fresh process. Warm serial distributions use 512 calls per endpoint after 48 warmups. Times include request creation, Worker dispatch, SQL, response serialization and reading the JSON response.
- Each mixed run rotates through the tested endpoints for 1024 requests at eight in flight. The HTTP column measures cleartext loopback TCP, including the project’s server and the HTTP client. Production ingress, TLS and regional network latency require independent measurement.
- Primary-key, specific-name, signature, closure and deep-cursor requests rotate across deterministic data positions. The common text query reuses one prefix. A distinct absent prefix exercises the empty-result path. Pages contain up to 24 records. Fresh-database FTS plans are captured before ANALYZE and checked for a temporary sort. The timed runs use ANALYZE statistics, a SQLite cache of 2000 KiB and a warm OS file cache.
- The harness RSS peak includes fixture generation and queries. The HTTP server reports its separate process high-water RSS at shutdown. Fixture-load time measures direct SQLite insertion with a 64 MiB write cache. Public submission intake, Lean checks and semantic normalization are separate workloads.

## Populations

| Population | Catalog rows | Fixture rows added | Edges | Structural rows | Events | SQLite MiB | Peak harness RSS MiB | Peak HTTP server RSS MiB | Fixture load s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Published reference corpus | 6 | 0 | 5 | 5 | 6 | 0.22 | 119.86 | 81.81 | 0 |
| Lean Init / Std metadata | 51189 | 51183 | 5 | 5 | 51189 | 114.59 | 268.52 | 83.7 | 1.65 |
| 10,000 total | 10000 | 9994 | 11949 | 9999 | 10000 | 20.13 | 175.02 | 95.83 | 0.21 |
| 100,000 total | 100000 | 99994 | 119528 | 99999 | 100000 | 198.89 | 235.89 | 90.14 | 2.79 |
| 1,000,000 total | 1000000 | 999994 | 1195309 | 999999 | 1000000 | 1990.81 | 254.44 | 109.22 | 48.54 |

All tiers retain the six real reference records (one alternate orientation and one open conjecture). Synthetic rows carry fixture markers and zero Lean proof bodies. Every sixteenth synthetic record shares a structural lookup key with its predecessor. The “invariant” token occurs in half the synthetic records, and a per-row token supplies rare prefix searches. Each 256-row graph block has a chain and a second parent at every fifth position. The hierarchy is a benchmark topology.

The installed Lean 4.35.0 release supplied 51,183 public theorem names and elaborated types (27,320 Init, 23,863 Std). The extractor walks the imported environment and selects theorem declarations by owner module. The sorted corpus digest is `cc0c60e3592a62317dd298eb2ceede6b7805643a7a6e2a2a1c44949f9d454ffb`. These records are metadata-only benchmarking input. Their proof DAG and equivalence certificates were not imported.

Every one of the 51,183 real names returned its own ID through `GET /declarations?name=…`. For all 50,438 names containing a dot, ordinary `q=…` search placed the matching record first. Coverage checks run outside timed samples.

## Warm handler timings

Each latency is in milliseconds. Serial throughput is total calls divided by elapsed wall time.

| Population | Operation | p50 | p95 | p99 | Serial req/s |
| --- | --- | --- | --- | --- | --- |
| Published reference corpus | record_by_id | 0.0532 | 0.0699 | 0.1483 | 17742.7 |
| Published reference corpus | exact_declaration | 0.0407 | 0.0459 | 0.1272 | 23038.3 |
| Published reference corpus | common_fts | 0.0609 | 0.0863 | 0.1579 | 15235.9 |
| Published reference corpus | rare_fts | 0.04 | 0.0445 | 0.1225 | 23523.4 |
| Published reference corpus | fts_miss | 0.0361 | 0.0383 | 0.126 | 25788.5 |
| Published reference corpus | deep_keyset_page | 0.0405 | 0.054 | 0.1725 | 22184.7 |
| Published reference corpus | incremental_changes | 0.0364 | 0.045 | 0.0904 | 24961.4 |
| Published reference corpus | exact_structural_bucket | 0.0312 | 0.0393 | 0.0913 | 29471 |
| Published reference corpus | dependency_closure_3 | 0.0947 | 0.1093 | 0.2761 | 10155.6 |
| Lean Init / Std metadata | record_by_id | 0.0392 | 0.046 | 0.0556 | 23732.6 |
| Lean Init / Std metadata | exact_declaration | 0.0457 | 0.0545 | 0.0866 | 20031.8 |
| Lean Init / Std metadata | common_fts | 0.1402 | 0.156 | 0.2337 | 6907.2 |
| Lean Init / Std metadata | rare_fts | 0.0487 | 0.0526 | 0.0635 | 19754.7 |
| Lean Init / Std metadata | fts_miss | 0.0468 | 0.0507 | 0.0604 | 20252.4 |
| Lean Init / Std metadata | deep_keyset_page | 0.1447 | 0.1634 | 0.3061 | 6869.1 |
| Lean Init / Std metadata | incremental_changes | 0.056 | 0.0655 | 0.0783 | 16741.3 |
| 10,000 total | record_by_id | 0.0317 | 0.0405 | 0.113 | 28816.2 |
| 10,000 total | exact_declaration | 0.042 | 0.0485 | 0.1329 | 21903 |
| 10,000 total | common_fts | 0.1694 | 0.2036 | 0.2831 | 5713.7 |
| 10,000 total | rare_fts | 0.0524 | 0.0554 | 0.0705 | 18002.2 |
| 10,000 total | fts_miss | 0.0515 | 0.0551 | 0.09 | 18427.9 |
| 10,000 total | deep_keyset_page | 0.079 | 0.0977 | 0.185 | 11948.7 |
| 10,000 total | incremental_changes | 0.0532 | 0.064 | 0.1704 | 17364.4 |
| 10,000 total | exact_structural_bucket | 0.03 | 0.037 | 0.0612 | 30068.4 |
| 10,000 total | dependency_closure_32 | 0.2429 | 0.2886 | 0.3979 | 3979.1 |
| 10,000 total | dependency_closure_256 | 1.631 | 1.8087 | 2.05 | 609.4 |
| 100,000 total | record_by_id | 0.0333 | 0.0413 | 0.0826 | 27483.4 |
| 100,000 total | exact_declaration | 0.0427 | 0.0506 | 0.0686 | 21263.8 |
| 100,000 total | common_fts | 0.7497 | 0.7961 | 0.8773 | 1320.3 |
| 100,000 total | rare_fts | 0.0557 | 0.0603 | 0.0726 | 16903.8 |
| 100,000 total | fts_miss | 0.0531 | 0.0559 | 0.0693 | 17942.3 |
| 100,000 total | deep_keyset_page | 0.0831 | 0.1005 | 0.2066 | 11446.2 |
| 100,000 total | incremental_changes | 0.0557 | 0.0653 | 0.1094 | 16451.8 |
| 100,000 total | exact_structural_bucket | 0.032 | 0.0378 | 0.0641 | 28386.4 |
| 100,000 total | dependency_closure_32 | 0.2584 | 0.2815 | 0.448 | 3794.6 |
| 100,000 total | dependency_closure_256 | 1.6645 | 2.0342 | 2.9238 | 580.3 |
| 1,000,000 total | record_by_id | 0.0356 | 0.0431 | 0.0618 | 26072 |
| 1,000,000 total | exact_declaration | 0.0463 | 0.051 | 0.0586 | 20178.7 |
| 1,000,000 total | common_fts | 6.45 | 6.6435 | 6.7867 | 154.4 |
| 1,000,000 total | rare_fts | 0.0664 | 0.0705 | 0.0857 | 14280.3 |
| 1,000,000 total | fts_miss | 0.0583 | 0.0621 | 0.0667 | 16586.1 |
| 1,000,000 total | deep_keyset_page | 0.0873 | 0.0999 | 0.1255 | 10990.6 |
| 1,000,000 total | incremental_changes | 0.0571 | 0.0667 | 0.082 | 16373 |
| 1,000,000 total | exact_structural_bucket | 0.0342 | 0.0393 | 0.0527 | 27074.1 |
| 1,000,000 total | dependency_closure_32 | 0.268 | 0.2885 | 0.5837 | 3626.9 |
| 1,000,000 total | dependency_closure_256 | 1.7038 | 2.0331 | 2.2279 | 576.7 |

## Mixed requests

| Population | Handler req/s | Handler p95 ms | Loopback HTTP req/s | HTTP p50 ms | HTTP p95 ms | HTTP p99 ms |
| --- | --- | --- | --- | --- | --- | --- |
| Published reference corpus | 20188.7 | 0.553 | 5794.4 | 1.2067 | 2.5979 | 3.1795 |
| Lean Init / Std metadata | 13628.2 | 0.7446 | 5356.7 | 1.225 | 2.8824 | 4.151 |
| 10,000 total | 4125.4 | 2.4475 | 2883 | 2.8566 | 5.1423 | 6.2644 |
| 100,000 total | 3205.7 | 3.1945 | 2380.4 | 3.2501 | 6.0544 | 7.8494 |
| 1,000,000 total | 1083.2 | 9.3423 | 959.1 | 8.7216 | 17.0344 | 18.2246 |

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
SEARCH forms USING INDEX forms_bucket (version=? AND hash=?)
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
