# LionLog

LionLog v0.6.0 opens to a plate. A student picks a dining hall, answers one question ("Anything you don’t eat?") and sees a drawing of a balanced meal from today’s menu, with the foods and counters to visit. No targets or nutrition knowledge are needed. Numbers stay hidden until asked for, and students who track macros can still set exact targets.

**Another plate** offers a different meal. Tap a food to swap it, change the amount or keep it. **Get this plate** turns it into a checklist by counter. Allergy and diet filters use both Penn State’s labels and the ingredient text, and hide undocumented foods. They cannot establish that a food is safe. Answers, stations and plates stay on this device. There are no accounts or consumption logs. See [how plates are chosen](docs/everyday-plates.md) and [exact targets](docs/suggested-plates.md).

See the [December 16 field check](docs/menu-recovery.md) for the provisional food list, offline menu recovery, hall hours and field test plan.

The PWA does not scrape Penn State. Manual ingestion retrieves and parses source HTML outside React, validates a versioned JSON snapshot, and stores it under the ignored `work/` cache. A separate manual export validates that output again and writes a static catalog and independently loadable snapshots. Browser-delivered JavaScript and JSON are public and contain no client secret.

Menu and nutrition information is sourced from Penn State Campus Dining's [public Daily Menu](https://www.absecom.psu.edu/menus/user-pages/daily-menu.cfm). LionLog is independent and is not affiliated with or endorsed by Penn State. It does not use an official Penn State API and does not claim a partnership or supported private integration.

The PWA distinguishes `live`, `cached`, `stale`, `sample`, and `unavailable` states. Missing or expired publications remain unavailable; sample foods are never substituted automatically. The activated daily route can prepare, publish and verify fresh menus using the owner-approved production revision. A code merge does not promote a new revision. See [daily publication](docs/daily-publication-activation.md) and [the external dispatcher](docs/discussions-dispatcher-cutover.md).

## Requirements

- Node.js 22.13 or newer within the Node 22 LTS line (Node 23+ is not currently supported)

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

The static root build is:

```bash
npm run build
```

A GitHub project-site artifact is built with:

```bash
LIONLOG_BASE_PATH=/lionlog \
LIONLOG_PUBLIC_ORIGIN=https://crunchybrunch.github.io \
npm run build
```

The result is emitted beneath `dist/client/`. The ordinary review-artifact workflow does not deploy and cannot contact Penn State. Candidate preparation, Pages promotion and signed checkpoint advancement use separate workflows. Production rollout requires owner approval. See the [deployment handoff](docs/github-pages-deployment.md).

## Verify

```bash
npm test
npm run lint
```

Automated tests use frozen sanitized fixtures and do not contact Penn State.

## Manual PSU ingestion proof of concept

```bash
LIONLOG_ALLOW_PSU_NETWORK=I_UNDERSTAND_THIS_CONTACTS_PSU npm run ingest:psu -- --date=2026-08-31 --hall=11 --meal=Lunch
npm run export:psu-static -- --cache-dir=work/psu-ingestion --output-dir=public
```

Validated snapshots and nutrition cache entries are written beneath `work/psu-ingestion`. Repeat the same command to refresh the menu while reusing still-fresh nutrition entries. The browser reads `./menu-data/v2/catalog.json` from its own origin; a missing publication is shown as unavailable, and sample data appears only when sample mode is selected. Version 2 snapshots carry independently validated complete/partial coverage metadata. The production-shaped field-release process and narrowly bounded invalid-name quarantine are documented in the [Alpha 4 implementation notes](docs/psu-live-menu/implementation-alpha-4.md).

The project is a React, Vite, and TypeScript site built with vinext for static-first Sites deployment. Domain contracts live in `domain/`, application coordination in `application/`, and the replaceable sample provider in `infrastructure/`.

## Licensing

No project license has been selected. The public repository is readable, but public visibility does not grant general reuse rights. A permissive license such as MIT is the recommended default if the owner wants broad reuse; selecting or adding a license remains an explicit owner decision. Third-party packages and assets remain governed by their own licenses.

## Security

See the [security plan](docs/security.md) for controls, dependency rules and alert response.

## Architecture audits

- [`v0.2.0-alpha.1` PSU live-menu source and architecture audit](docs/psu-live-menu/README.md)
