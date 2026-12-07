# Usage analytics: a walkthrough in demo mode

This walkthrough answers the four questions of [ADR 0043](adr/0043-optional-usage-analytics.md) on the dashboard of [usage analytics](MODULES.md#usage-analytics), with invented data. It also says where the privacy rules of the profile `internal-betrvg` limit an answer. Nothing here is real use: every name, address and figure comes from the demo.

It is a separate page so that [MODULES.md](MODULES.md) stays a reference. The screenshots are regenerated with `npm run build` and `npm run docs:analytics-screenshots` (`e2e/walkthrough/analytics.walkthrough.ts`; set `SM_CHROMIUM` to use an installed Chromium).

## Set-up

1. Start the demo with `npm run dev:demo` and sign in as `admin`. The optional package `zaehlwerk` must be installed (the default of `npm install`).
2. _Settings → Modules_: switch **Usage analytics** on and keep the profile `internal-betrvg`, the one recommended for employees in Germany. It shows daily figures for closed days only and leaves out every row below k = 5 distinct people on a day.
3. Load the demo data (the Home page's **Load demo**, or `POST /api/demo/setup`). Because the module is on, this also records 28 days of invented use up to yesterday and closes each day. Do this _after_ step 2: with the module off, nothing is recorded.
4. Open _Admin → Usage analytics_ (`/system/analytics`).

**How the history is made.** The loader (`server/src/analytics/demo.ts`) opens a temporary Zählwerk instance on the same database with the live options and a clock of its own, records the days one after another and closes each one, like the job `analytics` does at midnight. The live instance and its clock are not touched. Visitors are ten invented ones, told apart by documentation addresses (RFC 5737) and invented user agents, as Zählwerk does it with no `identify`. The history is the same on every load. Loading again does nothing: a closed day gets no salt and takes no event. A day the live job closed before the demo was loaded cannot be filled in either; delete the analytics data (_Settings → Modules_) and start again.

## 1. Which areas are used?

![The Pages tab: routes sorted by views, with visitor-days](images/analytics/which-areas.png)

_Pages_ lists the route templates with views and visitor-days (the sum over the days of the people who opened the page that day). In the demo, the run, process, monitor and platform pages lead; the audit log and the catalogue come well behind. _Group by Module_ adds the views up per module.

Limits:

- Only days with at least five people count. A page opened by four people on a day contributes nothing for that day, so a small team's figures are low, and a weekend (the demo has three to four people then) is empty.
- A day is shown only once it has closed, so today is never in it.
- Only the route template is known (`/runs/:id`), never which run.

## 2. How do runs start?

![The event process.run_started by trigger and by way](images/analytics/how-runs-start.png)

_Events → process.run_started_ breaks the starts down **by trigger** (`manual`, and `schedule`, `webhook` or `monitor` where they show) and **by via** (`ui`, `api`, `mcp`). In the demo: `manual` – 655 starts, 444 over the web app and 100 with an API token.

Limits:

- **Starts without a person stay hidden.** A schedule, a webhook or a monitor starts a run with no request behind it, so the event has no visitor, and a row with no visitors is below k. The row's total (875 in the demo) is greater than the rows shown (655): the difference is the hidden starts. The demo records them like Steward does, so they are not shown either.
- **Small ways stay hidden too.** Few people start a run over MCP on a day (the demo: under five), so `mcp` has no row.
- The figures count starts, not outcomes. Debug, test and dry runs are not recorded.

## 3. How far does set-up get?

![Unused, Events: the four set-up steps, listed as events with no row](images/analytics/set-up-steps.png)

The steps `setup.vault_unlocked`, `setup.sso_configured`, `setup.first_platform` and `setup.first_process` are recorded once per installation. _Unused → Events_ lists the known events with no row: here, all four.

Limits:

- **This question cannot be answered from one installation.** A step happens once, without a visitor, so it can never reach five people on a day. "No row" says only that the step either did not happen or stayed below k, which is the same picture. The administrator who set the installation up knows better than the dashboard.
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
