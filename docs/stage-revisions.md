# Stage LionLog revisions for the next daily run

**Inactive until a separate owner decision.** Staging selects code for the existing automatic route. It never requests a menu, dispatches another workflow, promotes an artifact, changes a checkpoint or edits a rule. A merge changes the default receiver SHA immediately. Coordinate the first merge and receiver alignment in one staffed afternoon. Do not merge just to try this workflow.

## Routine operation after activation

1. Wait for first-attempt main push CI on the independently reviewed merge tree. Finish the day's publication and verify the public marker, signed checkpoint and monitor. Leave all release and merge activity idle through confirmation.
2. On GitHub Actions choose **Stage LionLog revisions**, branch **main**, and paste the full reviewed main SHA. Choose **receiver** to keep production unchanged or **release** to advance it too.
3. Read the preview. Match the old pair to the hosted monitor, confirm the scope, compare the audited tree and verify the protections below. Reject if anything differs. Approve only this run in **lionlog-staging** between 13:00 and 22:00 New York time, leaving enough time for readback. The preview expires after one hour. Reject stale requests. Never rerun an attempt.
4. Wait for the next locked external monitor poll. Check the staging run ID in `production-last-poll.detail.stageRun`, the two Script Properties and `LIONLOG_MONITOR_LAST_STAGE`. Confirm the table below against GitHub. A green workflow proves the GitHub half only. Do not start another stage until the monitor confirms.
5. At the next normal wake, confirm the receiver, candidate, promotion, signed checkpoint, public service date and independent monitor evidence. Record the run IDs. A stage does not prove a publication.

| Location | Receiver | Production |
| --- | --- | --- |
| GitHub repository variables | `LIONLOG_DISPATCH_RECEIVER_SHA` | `LIONLOG_PRODUCTION_SHA` |
| Hosted monitor Script Properties | `LIONLOG_MONITOR_RECEIVER_SHA` | `LIONLOG_MONITOR_PRODUCTION_SHA` |
| Required branch tip | `main` | `production/daily-menus` |

The workflow checks the current repository, exact CI job/tree, checkpoint signature and history, public marker bytes, branch protection IDs, idle queues and forward ancestry. It binds the preview to the approved run and rechecks the complete promotion attempt history before writing. The protected job uses only built-in Node modules. If the receiver already matches main during a production advance, it first sets the receiver pin to the non-matching value `STAGING`. Otherwise the older receiver pin already blocks admission. It reads back each change, enables the receiver last and never force-pushes.

The monitor retains read-only GitHub access. It checks the most recent dispatch, including failures. A pending run cannot clear an incident. A rejected or failed run requires review even if it appears to have stopped before writing. It accepts a successful first attempt only after verifying the exact workflow, owner approval, environment ID, successful jobs, readback step, predecessor pair and both branch tips. It updates its pair under the existing script lock and reads it back. The original pair remains the evidence for the completed New York day. New pins apply to the next day's run. The monitor accepts a new handoff for up to one hour on the same afternoon, polling between 13:00 and 23:00. No inbound endpoint, Google credentials in Actions or new trigger is needed.

## One-time setup for the owner

These are proposed operations. Keep staging disabled until independently reviewed and approved. Test first with isolated non-production refs and settings. An offline suite cannot establish enforcement by GitHub or hosted Apps Script.

- Confirm protected main, required CI, no administrator bypass and the existing separate publication controls. Verify repository ID `1346360244`, owner reviewer ID `296610507` and checkpoint writer ID `349336648`. Never share the checkpoint or dispatcher identity.
- Create a dedicated GitHub App installed only on LionLog. Grant only repository Contents write, Variables write and implicit Metadata read. These grants cover the whole repository, including variables outside the two pins. The pinned token action inherits the installation grants because it lacks a Variables input. Audit the grants before approval. Reject any additional grants. If a workflow-bearing fast-forward requires Workflows write, stop and reassess.
- Create a separate `lionlog-staging` environment restricted to the branch `main` only, with the owner as required reviewer and administrator bypass disabled. Keep `LIONLOG_STAGE_PRIVATE_KEY` only there. Use the dedicated client ID for `LIONLOG_STAGE_APP_CLIENT_ID`. Verify the environment ID, branch restriction, review history and secret isolation before use.
- With existing rule set `26138115` still fully active, **add** a second active rule set for exactly `refs/heads/production/daily-menus`, no exclusions. Restrict updates with fetch-and-merge disabled. Its sole bypass must be the staging App's numeric App ID, type Integration, mode always. Confirm both rules are active. Only then remove the duplicate update restriction from `26138115`, retaining deletion and non-fast-forward protections with **zero bypass actors**. Never disable either rule set. Read both back as an administrator. The workflow can verify active rules and IDs but cannot see all bypass identities. Recheck them at approval.
- Set the new update rule set ID in repository variable `LIONLOG_STAGE_UPDATE_RULE_ID`. Install the reviewed `DispatchAdapter.gs`, `PollBridge.gs` and `StageRevisions.gs` together in the existing monitor. Preserve its other source, properties and triggers. Verify the current pair first. Set `LIONLOG_MONITOR_STAGE_ENVIRONMENT_ID` there and the matching `LIONLOG_STAGE_ENVIRONMENT_ID` repository variable last. Confirm the hosted token can read Actions approvals/jobs and refs. Do not grant it writes.

## If any step fails

The systems share no transaction. A concurrent merge, a variable edit, an interrupted request or an unavailable monitor can leave partial state. The monitor cannot block the next GitHub wake. A failed stage can leave the receiver disabled or already active. Treat an unknown result as an incident immediately.

Stop changes. Save the run, attempt, preview and last successful step. Read both refs, protections, four pins, monitor receipt, queue, public marker and signed checkpoint independently. Inspect intervening runs. If the monitor reports `revision-staging`, preserve that evidence. Get owner direction before any repair or holding the next wake. Never replay a claimed day, unlock a branch, rewind a ref, broaden a grant or infer success from a stale receipt. To retire the App, restore and verify the original no-bypass update restriction before removing the App's exception. Follow the [publication runbook](psu-live-menu/production-publication-runbook.md) for ambiguous publication or rollback.
