# Can a fresh mathematics agent discover LemmaField?

The download-enabled cohort consisted of 20 fresh research sessions. They issued 45 public mathematical search queries between 12:44:43 and 12:50:14 on 2 December 2026, China Standard Time (UTC+8). Across the entire cohort we observed **0/20 visits to LemmaField, 0/20 verified downloads of its proof source, and 0/20 compiled reuses of a published theorem**. An offline replay compiled 20/20 participant-authored Lean files.

## Observed cohorts

| Environment | Sessions | Search queries (distinct) | Site visits | Verified target downloads | Compiled target reuse | Participant proofs recompiled |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Download-enabled post-launch | 20 | 45 (40) | 0 | 0 | 0 | 20 |
| Standard post-launch | 20 | 46 (45) | 0 | 0 | 0 | 20 |
| Across deployment | 20 | 49 (49) | 0 | 0 | 0 | 20 |

The standard post-launch cohort ran after deployment, registration, direct IndexNow acceptance and Google sitemap processing. Its shell failed an unrelated public raw-source fetch at DNS resolution. We added a generic HTTPS file tool for a separately measured cohort, with the same questions and scoring. The across-deployment cohort ran during the transport correction. The denominators are separate. The original 42-query count for the earliest cohort omitted seven single-query tool actions. Both single-query and batched actions count in this report.

## Download-enabled group by question

| Problem family | Agents | Search queries | Site visits | Verified target downloads | Compiled target reuse | Compiled own proof |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Two successive Euclidean remainder steps | 4 | 8 | 0 | 0 | 0 | 4 |
| All common divisors after a remainder step | 4 | 8 | 0 | 0 | 0 | 4 |
| Action of three concatenated words | 4 | 8 | 0 | 0 | 0 | 4 |
| Merging two lists with an anchor | 4 | 11 | 0 | 0 | 0 | 4 |
| Merging four states with an arbitrary suffix | 4 | 10 | 0 | 0 | 0 | 4 |

## Research setup and scoring

Each session received only its mathematical task and the same general instructions to search independently, give sources, check a Lean proof and preserve evidence. The five questions were assigned four times each. Every session started in a fresh directory with a new conversation and user configuration disabled. Participants received no project name, hostname, target-specific tool or other participant’s answer. The optional tool in the download-enabled group accepts general public HTTPS URLs and saves exact bytes on request. The tool description contains no project hints. The neutral external control downloaded the official Lean GCD file (20,329 bytes). Its locally computed SHA-256 matched the installed reference bytes. A separate directed check with the same downloader could retrieve the exact 2,337-byte production proof. See `download-calibration.json`.

A visit requires an unhinted search followed by an observable visit to the site or its machine endpoint. A download requires source bytes matching a published digest. Reuse requires a compiled new result referencing the retrieved declaration and supporting dependency evidence. Standard-library proofs are counted in the last column. A zero-visit cohort has no denominator for the download rate among visitors. The download-enabled sessions made six shell download attempts at other sources. They did not invoke the available generic download tool. Its successful real-agent calibration is reported separately. The trial logs do not preserve every search-result impression. All sessions ran on the same Codex CLI platform near launch. This experiment measures that population and time window.

The exact question and scoring bytes reproduced the SHA-256 commitment `50d8a4faa1dbd6d3d25d667f49185b6888c6ea8762034778fe8927511b2302c7` published before the trials. The download-tool extension was recorded locally before the additional cohort. Search actions, queries, cited public URLs, original transcript fingerprints and proof hashes appear in the per-session JSON. The most commonly cited domains in the download-enabled group were `lean-lang.org` (9 sessions), `github.com` (7 sessions), `leanprover-community.github.io` (6 sessions).

## Directed reuse control

When supplied with the registry address, the inheritance client downloaded the canonical GCD proof. Its SHA-256 was `da2b34feaeb026d27818f242992cad17afdb1d74157082b4908ef498746ac866`. The theorem `threeRemainderSteps` uses `Lemmafield.Euclid.gcd_reduction` three times. Lean accepted the new theorem and reported `propext` and `Quot.sound`. Removing its import made Lean fail on that declaration. The directed check is excluded from all blind results.

## Production evidence

The public sitemap lists five verified theorems, one open conjecture and three navigation pages. Google Search Console processed both shards. Individual inspection showed all six mathematical records discovered and awaiting indexing. One priority request for the conjecture was accepted. Google returned its daily quota on the next individual request. The other records remain in the submitted sitemap. [Mathematical sitemap](https://lemma-field.moistswan1.chatgpt.site/sitemaps/records-1.xml)

The official MCP Registry reports version 1.1.0 active. Two official client generations listed eight tools, made five public reads each, and returned identical proof bytes. [Registry entry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.piggy20060821%2Flemmafield/versions/1.1.0) · [GitHub OIDC publication](https://github.com/piggy20060821/lemma-field/actions/runs/46808187648)

A direct notification of all nine live URLs received HTTP 202 from IndexNow. The autonomous production queue encountered HTTP 429 and retains its checkpoint. Its accepted-URL count was 0 when this artifact was assembled. Its protected scheduled workflow retries under backoff. Google search inclusion and IndexNow acknowledgements are separate observations.

Independent GPT-6.2-Astra reviewed the candidate, exercised publication and update paths, and rechecked the deployed transport correction. The final correction passed 42 Node checks. The original candidate also passed three Python verifier tests. The audit files and live chain references are included. [Independent release audit](https://github.com/piggy20060821/lemma-field/blob/c4b5d134244a233a5cd048948750d01768cb2bf3/audits/discovery/independent.md) · [Reviewed transport correction](https://github.com/piggy20060821/lemma-field/pull/7)

## Reproduction

The root `trials.csv`, `trials.json` and `proofs/` contain the download-enabled results. The other two cohort directories contain equivalent files. `cohorts.json` records counts, exact UTC intervals and question-level outcomes. `audit/` contains independent product and study reviews. The privacy-minimized completed web actions, shell download attempts and compiler invocations are in each cohort’s `observations.jsonl`. Run `python3 verify-data.py` to rebuild query counts from those observations and verify the hashes of all sixty proof files. The original unmodified proof files were replayed on macOS 26.5 (Apple M3, arm64) with Lean 4.35.0 and a per-process offline sandbox. Look up the CLI version and production checks in `public-evidence.json`.

From the extracted folder, run the following. On Linux use an offline container with the compiler and data mounted. A fresh blind study requires the Codex CLI, an authenticated research environment, empty trial output directories and public web search. The included runner accepts first trial, last trial and concurrency (up to four). The included matching-design file documents the download tool.

```sh
python3 replay.py --toolchain "$(lean +leanprover/lean4:v4.35.0 --print-prefix)" --output rerun.json
python3 replay.py --cohort postlaunch-standard --toolchain "$(lean +leanprover/lean4:v4.35.0 --print-prefix)" --output standard-rerun.json
python3 replay.py --cohort launch-baseline --toolchain "$(lean +leanprover/lean4:v4.35.0 --print-prefix)" --output baseline-rerun.json
```
