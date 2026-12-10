# 0043. Optional usage analytics with Zählwerk: a module, off by default

- **Status:** Accepted
- **Date:** 2026-12-06
- **Since:** 0.33.0

## Context

Administrators ask four questions Steward cannot answer today:

- which areas are used;
- how runs start: by hand, on a schedule, by webhook, by a monitor or over MCP;
- how far set-up gets: vault unlocked, single sign-on, first platform, first process;
- what is never used.

Steward has no usage analytics. [ARCHITECTURE.md](../ARCHITECTURE.md) says nothing in it calls home, and error reports and traces are off by default ([PRIVACY.md](../PRIVACY.md)).

[Zählwerk](https://github.com/vxrz/zaehlwerk) is an embedded analytics library that stores events in the host's own database.

- **Profiles:** privacy is a profile, enforced in its query layer.
- **`internal-betrvg`** is made for tools used by employees in Germany:
  - no IP addresses, user agents, raw URLs or user ids are stored;
  - visitor hashes are salted per day, and the salt is deleted at day close;
  - raw events live only until day close, and only daily rollups are kept;
  - numbers below k are hidden, and rows below k are left out;
  - every query can be logged.
- **`product`** keeps raw events for 30 days and hourly rollups.
- **Acceptance:** Steward is the application Zählwerk is accepted against.

**Works council.** In Germany, a technical device suitable for monitoring employees' behaviour or performance is subject to the works council's co-determination (§ 87 (1) no. 6 BetrVG). Whether aggregated, anonymous usage figures fall under it depends on the case; data-protection law (GDPR) applies as well, and other countries have their own rules. This record is not legal advice. It follows that analytics must never be on by default, and that turning it on is the operator's decision, made with its works council where one exists.

**Optional.** Steward must install, build, run and pass its tests without Zählwerk.

## Decision

### A module, off by default, offered only when Zählwerk is installed

- **Registry entry.** Usage analytics is the module `analytics` in the registry ([ADR 0016](0016-module-registry.md)): `shared/src/modules.ts`, `defaultOn: false` like the data products ([ADR 0036](0036-data-products-module.md)). Its route prefix is `/api/analytics`, its page `/system/analytics`, and its job is `analytics`. It is not restrictable to selected users (`access: { restrictable: false }`, [ADR 0034](0034-module-access.md)): only administrators and auditors reach it anyway.
- **Switched off**, it behaves like any module switched off:
  - its routes answer `404 MODULE_OFF`;
  - its job only cleans up: day close and retention keep running (see _Storage, jobs and data lifecycle_);
  - no event is recorded;
  - the web app leaves it out (`capabilities.modules`).
- **Switching** goes through `PUT /api/settings/modules/:id`: an administrator, a step-up (`changeModules`), control point `modules.switch`, audited as `module.enabled` / `module.disabled`. Auditors, and through them a works council, see who turned it on and when.
- **The switch dialog** shows the profile's row of the table below, so the administrator sees what is stored: for `product`, raw events with a day-salted visitor identifier for 30 days. It says that analytics of employees' use may need the works council's co-determination, and links the generated works-agreement annex.
- **Operator setting.** `SM_ANALYTICS` (`auto` | `off`, default `auto`) is defined in `server/src/config-schema.ts` with an enum parser in the "Logging, tracing and error reporting" group, next to the other off-by-default telemetry. `docs/CONFIGURATION.md` is regenerated with `npm run config:docs`. With `off`, the module is not offered at all.

### Zählwerk as an optional dependency

- **Package.** `zaehlwerk` is an `optionalDependencies` entry of `@sm/server`, next to Playwright.
- **Installation:**
  - `npm ci` installs it by default, in the Dockerfile and in CI;
  - `npm ci --omit=optional` leaves it out;
  - the desktop executable leaves it out: Zählwerk reads its profiles, migrations and dashboard from files next to its modules, which a single-file executable does not have (0.33.0);
  - it must have no install scripts (`scripts/install-scripts.mjs --check`).
- **Probe.** At start-up, the server probes for it with `await import('zaehlwerk')`. Dynamic imports do not count for `check:imports`. If it is missing, the module is not offered, and Settings → Modules says why.
- **Routes.** When the package is present and `SM_ANALYTICS` is not `off`, Steward registers its own routes under `/api/analytics/*` at boot.
  - Fastify cannot add routes after start-up, so the routes always exist. The module hook answers `404 MODULE_OFF` while the module is off.
  - Each route declares its access (see below) and forwards the request to Zählwerk's framework-independent handler (`zw.handler(Request)`).
  - The Fastify plugin `zaehlwerk/fastify` is not used, so every route stays under Steward's access rules and the route matrix.
- **Lifecycle.** The Zählwerk instance is created when the module is first switched on (which runs Zählwerk's own migrator), and at boot whenever a profile is stored. It stays open while the module is off, so stored data keeps being cleaned up; switching off only stops recording and answering. It is closed when the analytics data is deleted. No restart is needed.
- **Web app.** It has no dependency on Zählwerk.
- **Release.** Steward is public: its CI and users install from the npm registry. Zählwerk must therefore be public and released on npm before Steward depends on it. Steward's 14-day rule (AGENTS.md) applies to that release, and to every update through Dependabot's cooldown.

### The profile, chosen when the module is first switched on

- **Choice.** The administrator who first switches the module on chooses the profile:
  - `internal-betrvg`, the default and the one Steward recommends for employees in Germany;
  - or `product`. It keeps raw events and hourly figures, needs a documented purpose and legal basis, and Steward does not claim it suits employees in Germany.

  `public-site` is not offered, because Steward is not a public website.

- **How it is sent.** #338 extends the module switch `PUT /api/settings/modules/:id` with an optional body field `profile`.
  - It is accepted only for `analytics`, only when switching it on, and only while no profile is stored. In that case it is required unless the operator pins one.
  - The existing step-up (`changeModules`) covers it.
  - The choice is stored in the internal setting `analytics.settings` and audited as `analytics.profile_chosen`, with `entityType: 'module'` and `entityId: 'analytics'`.
- **Operator pin.** `SM_ANALYTICS_PROFILE` (`internal-betrvg` | `product`, default unset) fixes the profile, and the UI then offers no choice. An operator whose works agreement requires `internal-betrvg` sets it.
  - **Pin, nothing stored yet:** the first switch-on stores the pinned profile.
  - **Pin differs from the stored profile:** Steward does not start the module. It is not offered, Settings → Modules gives the reason, and nothing is recorded until an administrator deletes the analytics data. Clean-up of the data already stored continues under the stored profile.

    This also covers an operator pinning `internal-betrvg` after an administrator chose `product`. Collection never silently continues under a profile the operator has ruled out.

  - **Pin removed later:** the stored profile stays.

- **Changing it** is only possible through **Delete analytics data**, below. That empties Zählwerk's tables and clears the stored profile, so data collected under one profile is never read or kept under another. A later Zählwerk release that defines how a profile change treats stored data can lift this.
- **Settings.** Steward passes the profile and nothing that weakens it; Zählwerk refuses weakening configuration at start-up.

  | Profile           | k   | Raw events kept | Hourly rollups kept | Daily rollups kept |
  | ----------------- | --- | --------------- | ------------------- | ------------------ |
  | `internal-betrvg` | 5   | until day close | none                | 25 months          |
  | `product`         | 5   | 30 days         | 13 months           | 25 months          |

### What is recorded

Nothing team-scoped and nothing personal is recorded: no process, platform, team or user names, no ids.

- **Page views.** The web app sends the route template of each navigation to Zählwerk's collector (`views: 'none'`), only while the module is on.
  - `collector.routes` is built from the route table in `web/src/App.tsx`. No template segment may carry a team or user name.
  - A page the person may not open because of a module restriction ([ADR 0034](0034-module-access.md)) is not sent.
- **Run starts.** `process.run_started` is recorded from the `run.started` domain event, with the properties:
  - `trigger`, as the engine has it;
  - `via`: `ui`, `api` or `mcp`.

  Today the origin carries only the trigger, so `via` is a small additive change: an optional value passed to `engine.start` and into the `run.started` event. It is neither persisted nor hashed, so `engine-contract.test.ts` and the golden hashes stay unchanged; #339 verifies this. Runs started over MCP keep the trigger `manual`. Debug runs, test runs and dry runs are not recorded, nor are sub-processes: the run that started one is counted, and a sub-process carries that run's actor, so a scheduled run's children would otherwise count the schedule's owner as a person starting runs.

  A start by a schedule, a monitor or a webhook is `process.run_started_automatically` with `trigger` only (#341, Zählwerk 0.2.2); one a person sets off – _Run now_ on a schedule, a webhook's test call from the web app – carries `via` and stays `process.run_started`. No person is behind it, so Steward declares it as an event without a person (`eventsWithoutPerson`): Zählwerk records it without a visitor and counts it exactly, also below k. Before, it counted as zero people and stayed hidden under `internal-betrvg`. A webhook is called by another system, so who set it off there stays opaque to Steward, and Steward's own audit log already names who set up a webhook trigger. Every other start, the ones a person makes, keeps the minimum of k.

- **Set-up steps.** These are instance-wide facts, recorded where each action succeeds:
  - `setup.vault_unlocked`;
  - `setup.sso_configured`;
  - `setup.first_platform`;
  - `setup.first_process`.
- **Allow-list.** The property allow-list is `process.run_started: [trigger, via]` and `process.run_started_automatically: [trigger]`. Nothing else leaves an event.
- **Who counts as one person.** Steward passes Zählwerk the user id behind a page view (the signed-in user) and behind a run start (the run's actor) through `identify` (#341). Zählwerk uses it only for the visitor hash, salted per day; it stores neither the id nor the address or browser. Without it, colleagues behind one office address with the same browser would count as one visitor a day, and run starts, which carry no request, as nobody.

### Who sees it: Steward's permissions

- **Mapping.** Zählwerk's `authorize` hook calls Steward's checks on the instance roles (`u.roles`):
  - `view` and `admin` map to an administrator (`ACCESS.adminSession`);
  - `audit` maps to `auditor` or administrator (`hasRole(u, ['auditor', 'admin'])`).
- **Team roles get nothing,** including a team auditor. Admin is an instance role only, and team roles (`TEAM_ROLES`) are not consulted.
- **Team scope holds:** the answers reach only people who may see every team's items, and they contain no item of any team.
- **Route declarations.** Every `/api/analytics` route declares this access in `config.access`, so the route permission matrix covers it.
- **Audit.** Every analytics query is written to the audit chain with `audit({ action: 'analytics.query', … })` (`server/src/audit.ts`), inside the request context:
  - the details hold the metrics, dimensions, period and filter names;
  - they hold no filter values and no answer.
- **MCP.** Nothing is exposed over MCP; a read-only tool would be a new decision.
- **Page.** The page _System → Usage analytics_ (`/system/analytics`, administrators) embeds Zählwerk's dashboard web component.
  - The component is served as a static file from `/api/analytics/`, on a route with `config.access` like the others. The script request carries the session cookie, as every same-origin request does. The CSP's `script-src 'self'` and `style-src 'self' 'unsafe-inline'` allow it, and no inline script is added.
  - It is themed with Mantine's colours through `--zw-*`, in English and German.

### Storage, jobs and data lifecycle

- **Database.** Zählwerk uses Steward's database through its synchronous executor interface, wrapping `db()` (`run`, `all`, `get`, inside `db().tx`).
  - On SQLite that is direct.
  - On PostgreSQL it goes through the same worker-thread bridge, with Zählwerk's `dialect: 'postgres'`.
  - Its tables carry the prefix `zw_`.
- **Steward's migrations** are unaffected: Zählwerk's tables are not part of Steward's migration list, and Zählwerk migrates them itself.
- **Migration packages.** `server/src/migration/tables.ts` gets a prefix class (`zw_`, not moved: the aggregates belong to the instance), and `migration-tables.test.ts` is adapted. Migration packages therefore carry no analytics data. Backups and restores are database snapshots and include the tables like any others; a restore brings back the aggregates of that time.
- **Jobs.** Rollup, day close and retention run as one Steward job, `analytics` (`jobs: 'manual'` in Zählwerk, `runJobs()` called from the job's `run(signal)`). It appears in System status.
  - The feature manifest registers it at boot even when the package is missing; it then returns at once.
  - **Collection stops, clean-up does not.** The job runs whenever a profile is stored, whether the module is on or off, `SM_ANALYTICS` is `off`, or the operator pin differs. It always uses the stored profile, the one the data was collected under. So raw events and day salts are still deleted at day close, and aggregates still expire at the end of their retention.
  - **Package removed while data is stored:** nothing can run day close or retention. Settings → Modules and the start-up log say so and point to _Delete analytics data_, which needs no Zählwerk code.
  - [ADR 0002](0002-single-active-instance-with-lease-lock.md) keeps one active instance, so the job needs no lease of its own.
- **Delete analytics data.** `DELETE /api/settings/analytics/data`.
  - **Access:** `ACCESS.adminSession` with a step-up (action `deleteAnalyticsData`), under a new control point `analytics.delete` in `shared/src/assurance.ts` and its English and German texts. It is audited with `audit({ action: 'analytics.data_deleted', entityType: 'module', entityId: 'analytics' })`.
  - **Effect:** in one `db().tx`, it empties every `zw_` table, clears the stored profile and switches the module off (audited as `module.disabled` as well). The next switch-on therefore asks for a profile again, and a module that is on never lacks a stored profile.
  - **When it works:** it sits under settings, not under the module's prefix, so it also works while the module is off or not offered. It finds the tables by their `zw_` prefix in the database's own catalogue, so it also works without the package. Where no such table exists, it only clears the profile.
  - **Use:** it is the way to remove the data for good, and to change the profile.

## Consequences

**Easier:**

- Installations that want the four answers get them from their own database, without an external service.
- The privacy rules live in one place, Zählwerk's profile, and Zählwerk's conformance scenarios check them.

**Accepted:**

- **A second optional dependency** besides Playwright. CI gets one job that runs `npm ci --omit=optional` and the full test suite.
- **Only data recorded after switch-on,** and numbers below k stay hidden by design. Small teams see little.
- **No works-agreement check:** Steward cannot verify that an agreement exists. It says one may be needed, audits the switch, and lets the operator forbid the module (`SM_ANALYTICS=off`) or pin the profile (`SM_ANALYTICS_PROFILE`).
- **Changing the profile deletes the collected data.**
- **Clean-up depends on the package:** removing `zaehlwerk` while data is stored stops day close and retention until it is reinstalled or the data is deleted. Steward warns about it.

**Revisit when:**

- Steward needs analytics for people outside the organisation;
- Zählwerk defines profile changes on stored data;
- Zählwerk's `internal-betrvg` profile changes what it stores.

**Implementation:**

- [#338](https://github.com/vxrz/steward/issues/338): module, dependency, routes, profile and deletion. Also an [ARCHITECTURE.md](../ARCHITECTURE.md) link, the `PRIVACY.md` entry and `docs/MODULES.md`.
- [#339](https://github.com/vxrz/steward/issues/339): events.
- [#340](https://github.com/vxrz/steward/issues/340): page views and the page.
- [#341](https://github.com/vxrz/steward/issues/341): works-agreement annex.
