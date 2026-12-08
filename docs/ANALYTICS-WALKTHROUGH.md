# Usage analytics: a walkthrough in demo mode

This walkthrough answers the four questions of [ADR 0043](adr/0043-optional-usage-analytics.md) on the dashboard of [usage analytics](MODULES.md#usage-analytics), with invented data. It also says where the privacy rules of the profile `internal-betrvg` limit an answer. Nothing here is real use: every name, address and figure comes from the demo.

It is a separate page so that [MODULES.md](MODULES.md) stays a reference. The screenshots are regenerated with `npm run build` and `npm run docs:analytics-screenshots` (`e2e/walkthrough/analytics.walkthrough.ts`; set `SM_CHROMIUM` to use an installed Chromium).

## Set-up

1. Start the demo with `npm run dev:demo` and sign in as `admin`. The optional package `zaehlwerk` must be installed (the default of `npm install`).
2. _Settings → Modules_: switch **Usage analytics** on and keep the profile `internal-betrvg`, the one recommended for employees in Germany. It shows daily figures for closed days only and leaves out every row below k = 5 distinct people on a day.
3. Load the demo data (the Home page's **Load demo**, or `POST /api/demo/setup`). Because the module is on, this also records 28 days of invented use up to yesterday and closes each day. Do this _after_ step 2: with the module off, nothing is recorded. With the module on, the load records some 2,500 page views and 1,000 events as well, which takes about a second on SQLite.
4. Open _Admin → Usage analytics_ (`/system/analytics`).

**How the history is made.** The loader (`server/src/analytics/demo.ts`) opens a temporary Zählwerk instance on the same database with the live options and a clock of its own, records the days one after another and closes each one, like the job `analytics` does at midnight. The live instance and its clock are not touched; switching the module, deleting the data and the job wait until the load is done. Live, Zählwerk counts a person by the user id; the demo's people are ten invented ones (`demo-person-01` …), so no user of the installation is counted. Runs that start on their own are recorded without a person, as live. Loaded on the same day, the history is the same every time; on another day the 28 days move on, and so does the pattern of weekends. Loading again on the same day does nothing: a closed day takes no event. A day the live job closed before the demo was loaded cannot be filled in. After a load that failed part-way, the day it was recording stays open with part of its events, and loading again would add to it: delete the analytics data (_Settings → Modules_), which empties the open day too, and start again.

## 1. Which areas are used?

![The Pages tab: routes sorted by views, with visitor-days](images/analytics/which-areas.png)

_Pages_ lists the route templates with views and visitor-days (the sum over the days of the people who opened the page that day). In the demo, a run's page (`/runs/:id`), the home page, the run list and the process list lead, followed by monitors, platforms, dashboards and schedules; the audit log, the services and the costs come well behind. _Group by Module_ adds the views up per module.

Limits:

- Only days with at least five people count. A page opened by four people on a day contributes nothing for that day, so a small team's figures are low, and a weekend (the demo has two to five people then, who open few pages) is empty.
- A day is shown only once it has closed, so today is never in it.
- Only the route template is known (`/runs/:id`), never which run.

## 2. How do runs start?

![The event process.run_started by trigger and by way](images/analytics/how-runs-start.png)

Steward records two events. `process.run_started` is a run a person started: _Events → process.run_started_ breaks it down **by trigger** (`manual`, or `schedule` and `webhook` for _Run now_ and a webhook's test call) and **by via** (`ui`, `api`, `mcp`). `process.run_started_automatically` is a run that started on its own, by a schedule, a webhook or a monitor, broken down by trigger.

![The event process.run_started_automatically by trigger](images/analytics/runs-starting-on-their-own.png)

In the demo, people start runs over the web app and with API tokens; schedules start 6 runs a day, webhooks 3 and monitors 2, on every day of the 28 (168, 84 and 56).

Limits:

- **A start by a person counts only on days with five people.** A row of `process.run_started` follows the rule of question 1, so a way few people use on a day stays hidden: few people start a run over MCP (the demo: up to four a day), so `mcp` has no row.
- **A second row hides the first.** When only one row of a day is below k, Zählwerk also hides the next smallest, so that the hidden one cannot be worked out from the total (complementary suppression). In the demo that is `api` on most working days, although five or more people use it then: `api` shows only on a day without MCP starts. That is why the rows of _by via_ add up to less than the total: the total is the `manual` starts, the rows only those on days they could be shown.
- **A start without a person is counted exactly**, on every day, also on a weekend: no person is behind it, so k does not apply ([ADR 0043](adr/0043-optional-usage-analytics.md)). In exchange it says nothing about who works with Steward.
- The figures count starts, not outcomes. Debug, test and dry runs, resumed runs and sub-processes are not recorded.

## 3. How far does set-up get?

![Unused, Events: the four set-up steps, listed as events with no row](images/analytics/set-up-steps.png)

The steps `setup.vault_unlocked`, `setup.sso_configured`, `setup.first_platform` and `setup.first_process` are recorded once per installation. _Unused → Events_ lists the known events with no row: here, all four.

Limits:

- **This question cannot be answered from one installation.** A step happens once, by one person, so it can never reach five people on a day. "No row" says only that the step either did not happen or stayed below k, which is the same picture. The administrator who set the installation up knows better than the dashboard.
- A step taken before the module was switched on is not caught up.

## 4. What is never used?

![The Unused tab: known pages with no row](images/analytics/never-used.png)

_Unused → Pages_ lists every known page (`PAGE_ROUTES`) that has no row in the last 90 days. In the demo, the data products, the plant registry and the compliance pages are there; the demo does open three of them now and then, on few days and by few people.

Limits:

- **"Never used" and "used by fewer than five people on each day" look the same.** The dashboard says so: "unused, or used by fewer than 5 people on each day". A page that one team uses every day is listed as unused. Read the list as "not used widely".
- The list holds pages the web app knows; a page of a module that is off is in it as well.
- It looks back over 90 days at most, and only over the days since the module was switched on.

## What the demo does not show

- Devices, and the access log (_Access log_ lists who asked what; it is for auditors and administrators).
- Anything on the `product` profile, which keeps hourly figures and raw events for 30 days.
