# GitHub Pages deployment handoff

Date: 2026-09-17
Expected project URL: `https://crunchybrunch.github.io/lionlog/`

## Supported architecture

The manual production workflow uses GitHub's supported Pages actions:

validated retained candidate → `actions/upload-pages-artifact` → protected `github-pages` approval → `actions/deploy-pages` → exact public inventory and mobile/offline verification → one flat retained receipt.

LionLog does not create Pages deployments, request OIDC tokens, or poll Pages status itself. Those responsibilities belong to the pinned official action. The removed custom adapter, deployment ledgers, partial-approval tokens, and automatic first-release recovery are not part of this workflow. Manual Project Manager approval has an exact digest-bound expiry; automatic promotion has a short execution deadline under the reviewed standing policy. Both require 30 minutes of headroom before staging and 15 minutes immediately before submission.

## Safety boundary

- The deployment workflow itself accepts only `workflow_dispatch`. The separately gated daily scheduler may dispatch its pinned production revision after owner activation; there is no push or pull-request deployment trigger.
- Top-level permissions are `{}`. Validation and public verification have only `contents: read` and `actions: read`. Only the protected deploy job receives `pages: write` and `id-token: write`.
- The manual path runs for `CrunchyBrunch/lionlog`, `refs/heads/main`, and attempt 1, at an operator-supplied exact workflow SHA. The inactive automatic path requires the exact approved production ref/SHA and standing policy. Its shared production lock is exactly `github-pages-production` with cancellation disabled; operators must let any run using the predecessor lock finish before merging this lock-name migration.
- Candidate run, artifact, wrapper digest, manifest digest, release ID, source SHA, service date, exact-source CI, expiry, freshness/retention, complete inventory, catalog/snapshots, marker, and `/lionlog/` paths are revalidated.
- The official staged artifact has the unique name `lionlog-pages-<run>-<attempt>`, is uploaded once without overwrite, then downloaded again by numeric ID. Its wrapper digest and every tar path, size, and hash must match the approved candidate.
- The authorization binds either the exact currently published release ID or the explicit `NONE_FIRST_PUBLICATION` sentinel. The public marker is checked before staging and re-observed after protected approval.
- The deployment job repeats source, run, CI, candidate, artifact, staged-artifact, authorization-deadline, freshness/retention, public-predecessor, and attempt-specific unresolved-submission checks immediately before the official deploy action. Manual mode follows protected human approval; automatic mode requires an explicitly configured standing policy (`COMPLETE_COVERAGE_V1`, `BOUNDED_INVALID_NAME_V1`, or `BOUNDED_INVALID_NAME_V2`) and the owner-configured `github-pages-automatic` environment. GitHub cannot make a shell check and the later action-internal HTTP submission one atomic operation, so a stopped or ambiguous action remains unresolved rather than being inferred safe.
- Promotion never builds, runs candidate code, contacts PSU, changes Pages settings, modifies DNS, or changes repository visibility.
- A successful official action is not enough for `knownGood`: the exact public marker and full inventory must match, and a 390×844 Chrome check must render an approved non-empty hall/date/meal snapshot with the exact shell revision, item count, and first item online and after a service-worker-backed offline reload. Sample fallback, console warnings/errors, and horizontal overflow fail verification.

Official actions are pinned to immutable commits:

- `actions/upload-pages-artifact` v5: `fc324d3547104276b827a68afc52ff2a11cc49c9`
- `actions/deploy-pages` v5: `368f82528645a54fb793d4d04e342629a3f51346`

## Operation

For manual promotion, do not dispatch until the workflow is reviewed, merged, exact-source CI succeeds, the candidate remains retained, and a human has reviewed the candidate receipt and inventory. The prepared automatic path uses the approved production pin and complete-coverage standing policy after owner activation.

Promotion inputs identify one exact fresh live candidate, exact public predecessor, and approval deadline. Rollback uses the same workflow and exact retained candidate bytes, plus the flat receipt artifact ID/digest from a prior fully verified `knownGood` deployment. Rollback never rebuilds or re-scrapes. Automated first-release recovery is intentionally absent; a first-release incident requires a separately reviewed change and authorization. Candidate construction still retains the existing first-release recovery artifact as reviewed recovery material, but the supported deployment workflow neither consumes nor promotes it automatically; removing that candidate-build artifact is deferred to a separately scoped change.

The `github-pages` environment must restrict deployment to `main` and require reviewer approval. GitHub Pages must separately be configured to use GitHub Actions. Workflow YAML does not create or attest those settings.

## Failed and uncertain attempts

Artifact metadata and ZIP contents can become visible at different times. Daily workflow downloads retry the same numeric GitHub GET after 2, 4 and 8 seconds on HTTP 404, 408, 500, 502, 503 or 504 within one two-minute budget. The signed storage redirect receives no GitHub credential. A successful read still has to pass the original digest, provenance and inventory checks. Invalid content, permission errors and exhausted reads stop the job.

The workflow never retries a deployment. History collection uses bounded, attempt-specific run/job and uniquely named receipt evidence. A fully verified `knownGood` attempt or a receipted final-gate failure with skipped submission and deploy steps can clear automatically.

For automatic publication after a signed checkpoint, one other outcome can precede a **newer producer**. The first attempt failed specifically at staged readback after successful validation and upload. GitHub must show the complete expected staging sequence, exactly one matching staged artifact, and both downstream jobs completed as skipped with empty step lists and no runner. The final gate and checkpoint writer each verify that evidence. The failure cannot become a checkpoint or authorize the same candidate again. See [the December 17 failed job](https://github.com/CrunchyBrunch/lionlog/actions/runs/50033672126/job/154237654926). A missing receipt alone proves nothing.

Cancellation, interruption, missing evidence, incomplete jobs, and ambiguous multi-attempt history remain unresolved and block a later submission. A source-reviewed incident-history entry is required to resolve historical uncertainty from authoritative evidence.

Legacy run `35221481720` is reconciled once in `infrastructure/publication/pages-incident-history.json` as `resolved-unknown-no-publication`: retained evidence did not establish a completed publication and the public marker remained absent. The record preserves uncertainty and does not infer non-submission merely from missing custom-ledger data.

## Scope

This handoff does not itself authorize a workflow dispatch, environment approval, deployment, ingestion, schedule activation, GitHub Pages/settings change, DNS/hosting change, repository visibility change, or optimizer work. The precise owner steps for the prepared daily route are in [daily publication activation](daily-publication-activation.md).
