# Security and operator setup

Accepted proofs are durable, immutable publications. An anonymous API request can create a private submission, reserve an open research task, or attach an unreviewed checkpoint to a current lease. Reviewer and proof-verifier credentials are separate. Keep receipt keys, reviewer credentials and unsubmitted material private.

## Hosting

Bind DB to a D1-compatible database with FTS5 and apply the SQL migrations. Configure PUBLIC_ORIGIN with the canonical HTTPS origin. Configure GITHUB_REPOSITORY, GITHUB_REPOSITORY_ID and GITHUB_OWNER_ID from the repository that owns the verifier workflow. Configure RATE_KEY and the REVIEWER_IDENTITIES JSON array. Each reviewer receives a separate random 32-byte hex bearer and an operator-assigned id. Store only its lowercase SHA-256 digest in the array, together with scopes selected from read, decide and resume. Optional expiresAt uses UTC ISO 8601. To revoke access, remove the identity and apply the new runtime configuration. The previous shared token has no authority. A registry owner with direct database or deployment access is trusted.

The editor reads pending material using GET /api/v1/ops/review and /api/v1/ops/source/{id} with its reviewer bearer token. POST /api/v1/ops/review/{id} with decision and reason. The server records the authenticated identity. Approval adds significanceChecked, statementChecked and allClaimsCovered, all true. A proof or paper additionally needs an independently specified challenge. Freeze each named statement in that file. Semantic and authorship assertions in a submission are untrusted input.

The published Worker accepts verifier deliveries only from short-lived RS256 GitHub Actions identities. The repository and owner IDs, workflow path, protected main ref, verification environment, event, runner type, lifetime and audience must all match. GITHUB_VERIFIER_SHAS is a comma-separated allowlist of up to eight reviewed 40-character commit IDs, managed in the registry runtime. Both GitHub-signed workflow_sha and sha must match one entry. Each new main release requires explicit approval in the registry configuration. Restrict permission to modify the default branch and verifier workflow to trusted maintainers. Only trusted changes to main may change the verification policy or seed corpus. The terminal server binds to the loopback interface.

Set the repository variable LEMMAFIELD_ORIGIN to the registry HTTPS origin. Enable scheduled verification using the repository variable LEMMAFIELD_QUEUE_ENABLED=true once the worker has access. For an owner-private site, create the verification GitHub Environment, allow the main branch only, and store LEMMAFIELD_SITE_ACCESS there as a JSON object with origin and token. Its credential is sent only to that exact HTTPS origin during queue transport.

Each approved record gets three leases per cycle, including expiry and runner failure. The receipt reports the reason, log digest, history and pending retry time. After the third unsuccessful lease the record enters needs_review. A reviewer with resume scope may give a reason and open a new cycle. A rejected proof needs a new submission. The verifier on Linux needs isolated mount, PID, network and other namespaces, an unprivileged build user and enforced cgroup limits. See [verified worker configuration](verifier/README.md).

## Verification boundary

The network-facing API stores submitted Lean and paper text as data. The Linux worker runs checking in fresh offline filesystems, with a read-only toolchain, bounded writable storage and process limits. A separately trusted outer checker audits the exact exports. The accepted receipt binds source, challenge, target list, comparator settings, kernel versions, per-target axioms and log. The API checks the receipt against its current single-use lease before one transaction updates the catalog and event log.

The seed corpus is part of the trusted release. Its files, comparator and Linux receipt can be independently reproduced. Published retrieval never executes a proof. Run any downloaded third-party Lean file only inside an isolated environment. A Lean file can contain executable elaborator commands. The optional host-side reuse demo accepts only the frozen reference artifact.

The independent acceptance report identifies tested properties and operating limits. To report a concern privately to the repository owner, give the affected component and impact. Exclude credentials and unpublished proofs. [Independent review](audits/independent.md)

