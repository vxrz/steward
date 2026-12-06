# 0043. Optional usage analytics with Zählwerk: a module, off by default

- **Status:** Proposed
- **Date:** 2026-12-06
- **Since:** –

## Context

Administrators ask four questions Steward cannot answer today:

- which areas (modules) are used;
- how runs start (by hand, on a schedule, by webhook, by a monitor, over MCP);
- how far set-up gets (vault unlocked, single sign-on, first platform, first process);
- what is never used.

Steward has no usage analytics. [ARCHITECTURE.md](../ARCHITECTURE.md) says nothing in it calls home, and error reports and traces are off by default ([PRIVACY.md](../PRIVACY.md)).

[Zählwerk](https://github.com/vxrz/zaehlwerk) is an embedded analytics library that stores events in the host's own database. Its `internal-betrvg` profile is made for tools used by employees in Germany:

- no IP addresses, user agents, raw URLs or user ids are stored;
- visitor hashes are salted per day and the salt is deleted at day close;
- raw events last only until day close, and only daily rollups are kept;
- numbers below a threshold k are hidden, and rows below k are left out;
- every query can be logged.

Steward is the first application Zählwerk is accepted against.

In Germany, a tool that can monitor employees' behaviour needs the works council's co-determination (§ 87 (1) no. 6 BetrVG), even when it only produces aggregates. Turning analytics on is therefore an organisational decision that needs a works agreement; it must never be on by default.

Steward must keep working, building and passing its tests without Zählwerk.

## Decision

**A module, off by default, offered only when Zählwerk is installed.**

- Usage analytics is a module in the registry ([ADR 0016](0016-module-registry.md)): `analytics` in `shared/src/modules.ts`, `defaultOn: false` like the data products ([ADR 0036](0036-data-products-module.md)), with its routes (`/analytics`), page and jobs declared there.
- Switched off, it behaves like any module switched off:
  - its routes answer `404 MODULE_OFF`;
  - its jobs do not run and no event is recorded;
  - the web app leaves it out.
  - Zählwerk's tables are created only the first time the module is switched on; switching off keeps the stored aggregates until their retention ends.
- **Switching it on is an administrator's decision with a step-up,** audited as `module.enabled` / `module.disabled`, like every module (control point `modules.switch`). Auditors, and through them the works council, see when it was turned on and by whom.
  - The switch's dialog says that analytics of employees' use needs the works council's co-determination (§ 87 (1) no. 6 BetrVG), and links the generated works-agreement annex.
- **The operator can forbid it:** `SM_ANALYTICS` (`auto` | `off`, default `auto`) in `server/src/config-schema.ts`. With `off`, the module is not offered at all.

**An optional dependency, loaded only when the module is on.**

- `zaehlwerk` is an `optionalDependencies` entry of `@sm/server`. npm installs it by default, and `npm install --omit=optional` leaves it out.
- The server probes for it at start-up with `await import()`. If it is missing, the module is not offered and Settings → Modules explains why. Dynamic imports do not count for `check:imports`.
- `zaehlwerk/fastify` is loaded and mounted only while the module is on. Switching the module on or off takes effect without a restart:
  - the routes stay registered behind the module hook;
  - the adapter is created on the first switch-on;
  - it is closed on switch-off.
- The web app has no dependency on Zählwerk.
- **Releases:** Zählwerk must be public and published on npm before Steward depends on it, because Steward is public and its CI and users install from the registry. Steward's 14-day release-age rule applies to that release.

**Profile `internal-betrvg`, fixed.**

- Steward passes the profile and nothing that weakens it; Zählwerk refuses weakening configuration at start-up.
- Steward uses Zählwerk's defaults for k (5) and day-cell retention.
- What is stored is listed in [PRIVACY.md](../PRIVACY.md):
  - route templates, never paths with ids;
  - event names and allow-listed properties;
  - daily counts and visitor-days.

**What is recorded.**

- **Page views:** the SPA sends the route template of each navigation to Zählwerk's collector (`views: 'none'`, `collector.routes` from the route table in `web/src/App.tsx`), only while the module is on (`capabilities.modules`).
- **`process.run_started`,** from the `run.started` domain event, with the properties `trigger` (as the engine has it) and `via` (`ui`, `api` or `mcp`).
  - Runs started over MCP keep the trigger `manual`, so the engine, its contract tests and the golden hashes stay as they are.
  - Debug and test runs are not recorded.
- **Set-up steps:** `setup.vault_unlocked`, `setup.sso_configured`, `setup.first_platform` and `setup.first_process`, recorded where each action succeeds.
- **Properties:** the allow-list is `process.run_started: [trigger, via]`. Nothing else leaves the event.

**Storage and jobs.**

- Zählwerk uses Steward's database through its executor interface:
  - SQLite synchronously;
  - PostgreSQL synchronously through the existing bridge, with Zählwerk's `dialect: 'postgres'` option.
- Its tables carry the prefix `zw_`. Zählwerk's own migrator creates them only when analytics is on.
- They are classified in `server/src/migration/tables.ts` as owned by Zählwerk, so backups include them and upgrade fixtures without analytics stay unchanged.
- Rollup, day close and retention run as Steward jobs (`jobs: 'manual'` in Zählwerk, called from the job registry), so they appear in System status.

**Who sees it, and the audit: Steward's permissions, not Zählwerk's own.**

- The analytics dashboard and API are mounted at `/analytics`. Every route declares its access on the route, as every Steward route does.
- Zählwerk's rights map to Steward roles through its `authorize` hook, which calls Steward's own checks:
  - `view` and `admin` map to `admin` at instance level (`isAdmin`);
  - `audit` maps to `auditor` at instance level.
- **Instance level only.** Team admins and team auditors get nothing, because the numbers span every team. Team scope requires that a reader never sees or counts items they may not see.
- **Nothing team-scoped is recorded.** No process ids or names, no platform names, only route templates, event names, `trigger` and `via`. The answers therefore never reveal a team's items.
- **Audit:** every analytics query is written to Steward's audit chain (`analytics.query`) through Zählwerk's access hook, with the question but no answer. Switching the module on or off is audited as above.
- **MCP:** nothing is exposed over MCP. A later read-only tool would be a new decision.
- **Page:** the admin-only page _System → Usage analytics_ embeds Zählwerk's dashboard web component, themed with Mantine's colours, in English and German.

## Consequences

**Easier:**

- Installations that want the four answers get them from their own database, with no external service.
- The privacy rules live in one place (Zählwerk's profile) and are checked by its conformance scenarios.

**Accepted:**

- **Dependency hygiene:** a second optional dependency besides Playwright. CI runs one job without it installed.
- **Gaps in the data:** analytics answers only what was recorded after it was turned on, and numbers below k stay hidden by design. Small teams see little.
- **The agreement is outside Steward:** an administrator can switch the module on without a works agreement. Steward cannot check one; it says that one is needed, audits the switch, and lets the operator forbid the module (`SM_ANALYTICS=off`).

**Revisit when:**

- Steward needs analytics for non-employee users (another profile);
- Zählwerk's spec changes what `internal-betrvg` stores;
- the works agreement template in Zählwerk's compliance export changes.

Implemented in [#338](https://github.com/vxrz/steward/issues/338) (module and dependency), [#339](https://github.com/vxrz/steward/issues/339) (events), [#340](https://github.com/vxrz/steward/issues/340) (page views and page) and [#341](https://github.com/vxrz/steward/issues/341) (works-agreement annex).
