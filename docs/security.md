# Security plan

Reviewed 2026-12-24. Review again after a security alert, a new workflow, or a new kind of stored data.

## What we protect

LionLog is a static site. It has no accounts, server, database or analytics. Food rules and plates stay in the student's browser. The assets worth attacking are:

1. **The published site.** Malicious script or false allergy data would reach students.
2. **The publication App key and workflow tokens.** They can write publication state or start a deployment.
3. **The build.** An npm package or an Action can change what ships.

## Recent attacks and our exposure

| Attack | Exposure here | Control |
| --- | --- | --- |
| [React Server Components remote code execution](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3) (critical, patched October 2026) | The lockfile held an affected version. The public site runs no React server, so the published pages were not exposed. | React packages are on 19.2.9, the patched release. |
| Hijacked npm releases with install scripts | The build uses several hundred packages. | Locked hashes, no install scripts, and a 7-day wait before new versions. |
| [Hijacked Action tags](https://thehackernews.com/2026/03/trivy-security-scanner-github-actions.html) (Trivy, March 2026) | Workflows use only `actions/*`. | Every Action is pinned to a full commit SHA. All pins matched upstream tags on the review date. |
| [Worm that plants AI agent settings](https://www.csoonline.com/article/4264509/shai-hulud-like-worm-targeting-ai-agents-via-github.html) (December 2026) | This repository is edited with AI agents. | No planted agent settings or unknown workflows were found on any pushed branch. Review such files as code. |

## Controls

- **Dependencies:** `.npmrc` blocks install scripts. It also makes npm 11.10 or later ignore versions less than 7 days old. Install with `npm ci --ignore-scripts`.
- **Actions:** `.github/dependabot.yml` proposes monthly updates for the pinned SHAs. Some tests and scripts repeat a pinned SHA. Update them in the same pull request.
- **Workflows:** Tokens are read-only unless a job needs more. No checkout stores its token. Pull requests from forks get no secrets. A Discussion comment starts publication only when it comes from the dispatcher bot.
- **Browser:** The exported page carries a Content Security Policy. It limits requests, scripts and workers to this site. Inline scripts stay allowed because the framework needs them. `worker-src` allows `blob:` because the release verifier needs it.
- **Menu data:** Schemas validate each snapshot. Links can go only to exact Penn State addresses.

## Respond to an alert

1. Run `npm audit`. Decide if the affected code reaches the build, the workflows or the published page.
2. Upgrade to the smallest patched version. Run the checks in `AGENTS.md`.
3. If the patch is less than 7 days old and the risk is active, use `--min-release-age=0` for that one install. Record the reason in the pull request.
4. If a workflow ran a malicious package or Action, treat every token it could read as stolen. Rotate the App key first.
5. A merge does not change the public site. Follow the [production publication runbook](psu-live-menu/production-publication-runbook.md).
