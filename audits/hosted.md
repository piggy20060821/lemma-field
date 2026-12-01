# Hosted acceptance

## Public launch on 2 December 2026

An anonymous HTTP client with no cookies or authorization headers opened the home page, contribution forms, agent guide, OpenAPI schema and public proof receipt on the production domain. The public feed contained five verified theorems and one open conjecture across two fields. The existing record `lf-t-3e0488dd6cbccf6be7ff` retained all six kernel results. The moderation endpoint returned HTTP 401 to the same client. An empty submission returned HTTP 422. The production JavaScript and CSS matched the reviewed build by SHA-256. [Public registry](https://lemma-field.moistswan1.chatgpt.site/) · [Independent release acceptance](open-workspace/independent.md) · [Launch announcement](https://github.com/piggy20060821/lemma-field/issues/4)

## Verified publication on the owner-private deployment

The registry published `FreshAgent.merge_three` under `lf-t-3e0488dd6cbccf6be7ff`. An independent mathematical editor reviewed it as a specialization of the finite-list synchronization theorem. The named reviewer froze the derived statement on the hosted service. The parent proof and challenge arrived as separate pinned modules. [Mathematical review](revision/three-state-review.md)

On GitHub Actions run 46681981217, attempt 4, the job on protected main leased the record, checked it with all six kernels and reported with a fresh OIDC token. The registry published it during its first issued lease. After publication, an authorized client downloaded the source, frozen challenge and transcript and verified all three SHA-256 digests. The only measured axiom is `propext`. The kernel export contains a direct path from `FreshAgent.merge_three` to `Lemmafield.Automata.synchronize_list`. The first three workflow attempts failed authentication before any lease was issued. The hosted key request now uses manual redirect handling and accepts a direct HTTP 200 from GitHub's signing-key endpoint. [Successful job and individual steps](https://github.com/piggy20060821/lemma-field/actions/runs/46681981217/job/142772359925) · [Receipt and downloaded artifact digests](hosted-publication.json)

The source repository is public. Main requires pull requests, resolved conversations and the GitHub Actions Registry gate, and disallows bypass, force push and deletion. The verification environment permits the main branch only. The registry independently pins the verifier commit. At the time of this proof run the hosted catalog required owner access. Scheduled queue polling is enabled on main at minutes 17 and 47 of each UTC hour, subject to GitHub scheduling. The successful publication above used an explicitly dispatched queue run.

## Earlier smoke and private intake checks

On 1 December 2026 the owner-private site ran the release Worker with its provisioned database. A request without platform authorization received HTTP 401. The site access policy listed the owner alone. No proof or benchmark corpus was exposed to the public during staging.

| Check on the hosted registry | Observed result |
| --- | --- |
| Homepage, OpenAPI and record list | HTTP 200, with six seed records including the alternate GCD orientation. |
| Published synchronization theorem | The source, challenge and comparator transcript bytes matched all three hashes in the served Linux receipt. Six kernel checks were recorded. |
| Dependency and equivalence APIs | The synchronization result returned three dependency nodes and one imported source file. The two GCD orientations shared a certified class. |
| Replay | A new cursor retrieved six publication events. |
| Real submission lifecycle | Submitted the worked triple-merging proof privately, replayed the same request and received the same ID. Receipt access showed it queued. An editor read the source and rejected this staging-only duplicate. The receipt showed the final decision and the public catalog lookup returned HTTP 404 throughout. |

The GitHub-hosted Ubuntu runner also installed the pinned Lean distribution and passed the reference suite and its negative controls in 1 minute 20 seconds. This was a smoke run. The branch OIDC delivery step runs on an approved job. Its positive integration case was exercised against a separate registry database with a real Linux worker receipt. The private platform access boundary has a separate service credential. The scheduled queue was disabled at the time of this earlier smoke test. [GitHub Actions run](https://github.com/piggy20060821/lemma-field/actions/runs/46663873665)

The interactive frontend was exercised in desktop Chrome at 1440 by 900 and a 390 by 844 mobile viewport on an Apple M3 Mac. The measured 95th-percentile frame interval was about 16.7 ms. This checks the sampled interactions on that machine. Physical phones, high-refresh displays and production traffic were outside the measurement.

The security acceptance consisted of independent defensive source review, local controlled requests and regression tests. An autonomous network attack was not conducted. At the time of that smoke test both resources were private. Both the repository and the hosted registry are now public.
