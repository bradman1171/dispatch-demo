# Dispatch

**A service desk dashboard and technician workspace for ConnectWise PSA.**

**[Try the live demo](https://mango-sea-075052e10.4.azurestaticapps.net)**: no sign-in needed, everything runs on made-up sample data.

Dispatch started as a replacement for BrightGauge wall dashboards at a managed IT services company and grew into
the place technicians actually work their day: pick up the next ticket, log time, schedule onsite visits,
escalate, and see how the team is doing, on desktop or phone.

> **This is a public demo.** Every company, person, address, phone number and ticket in this repository is made
> up. The app runs entirely on built-in sample data, with no sign-in and no connection to any real system.

![Helpdesk board](docs/screenshots/helpdesk.png)

## Try it

Requires Node.js 20 or later.

```bash
npm run setup   # installs the API's dependencies
npm run demo    # http://localhost:8099
```

Everything works against sample data, including adding notes, logging time, changing status and scheduling.
Changes are kept in memory and reset when the server restarts.

## Highlights

- **Open Next.** Each queue shows the single ticket to work next, ranked by time left on its SLA
  (Respond → Plan → Resolve, calculated the way ConnectWise does), with one click to start it.
  One active ticket per technician, so the team always knows who is on what.
- **Live boards** for Helpdesk, Senior Help Desk, Client Engineers, Onsite and My Tickets. Counts, aging,
  workload and pod (team) filters, all clickable to filter the list. Refreshes on its own; a TV mode for the wall.
- **Service Board gauges** rebuilt from BrightGauge: SLA risk, past due, untouched 7+ days, opened vs. closed,
  kill rate, resolved by tech, open ticket age and more.
- **Ticket workspace** modeled on ConnectWise's time entry: notes to Discussion / Internal / Resolution,
  time with start/end and quick durations, status changes, resources and scheduling, note templates,
  dictation (speech to text), photos, client history and duplicate warnings.
- **Onsite routine visits.** Two-week route rotations by state, monthly floaters, "find company" to see
  when a client is next visited, add a ticket to the next visit, and directions.
- **Escalation** to the client's primary/secondary escalation techs with the work so far attached.
- **My Time and scorecards.** A calendar of logged time with untracked gaps you can drag across to fill,
  billable %, late entries, and an admin view of the whole team against goal.
- **Incident Response** tab that pulls open alerts from security vendors (Blackpoint, Barracuda) and turns
  them into tickets.
- **Offline-tolerant on phones.** Notes, time entries and photos queue on the device and send once when the
  connection returns. Installable as a PWA, with a one-handed layout option.
- **Six themes** with light and dark versions, row density, keyboard shortcuts (`?`), and a What's New feed.

| | |
|---|---|
| ![Ticket](docs/screenshots/ticket.png) | ![Service Board](docs/screenshots/service-board.png) |
| ![Onsite visits](docs/screenshots/onsite.png) | ![Phone](docs/screenshots/mobile.png) |

## How it's built

- **Front end:** plain HTML, CSS and JavaScript, no framework and no build step (`src/`).
  A service worker caches only the app's own files, never API data.
- **API:** Azure Functions on Node 20 (`api/`), hosted with Azure Static Web Apps.
  Talks to the ConnectWise Manage REST API, with retries, rate-limit handling, per-ticket cache invalidation,
  idempotency keys on writes, and verification that each write actually landed.
- **Storage:** Azure Table Storage / Cosmos DB for Table for users, preferences, templates and audit lines
  (in memory when no database is configured).
- **Integrations (optional):** ConnectWise PSA, SmileBack, Blackpoint CompassOne, Barracuda Email Protection,
  Hudu, Microsoft Teams presence, and Claude for ticket summaries and tidying dictated notes.
- **Security in the real deployment:** Microsoft Entra sign-in, invite-only users with Technician/Admin roles,
  every change tied to an active ConnectWise member, CSRF protection, strict Content-Security-Policy,
  and per-workflow write switches so production writes can be turned on one at a time.

```
src/                      the website (index.html, app.js, styles.css, sw.js)
api/src/functions/        HTTP endpoints (tickets, servicedesk, visits, escalation, mytime, admin…)
api/src/lib/              ConnectWise client, SLA math, scheduling, caching, auth, sample data
api/src/config/           queues, gauges, pods, routine visits, holidays (all sample values)
api/test/                 API tests (node --test, ConnectWise faked with scripted responses)
tests/                    local server, page checks and browser UI scripts
```

## Tests

```bash
npm test
```

Runs the API test suite (`node --test`) and the static page checks. Browser UI scripts in `tests/ui/*.py`
(Playwright) run against `node tests/server.js`.

## Demo mode vs. a real deployment

Demo mode is on by default (`DEMO_MODE` unset or `true`, see `api/src/lib/demo.js`): there is no sign-in, every
visitor is the sample technician, and all integration keys are ignored so a demo can never reach a real system.

To run it for real, set `DEMO_MODE=false`, put Microsoft sign-in back in `src/staticwebapp.config.json`
(routes allowed to `authenticated` only, and a 401 redirect to `/.auth/login/aad`), and add the settings below as
application settings.

| Setting | Purpose |
|---|---|
| `CW_SITE`, `CW_COMPANY_ID`, `CW_PUBLIC_KEY`, `CW_PRIVATE_KEY`, `CW_CLIENT_ID` | ConnectWise API member |
| `ALLOW_TICKET_UPDATES`, `WRITE_FEATURES` | turn ConnectWise writes on, per workflow |
| `ALLOWED_DOMAINS`, `ENTRA_TENANT_ID`, `ADMIN_EMAILS` | who may sign in, and the first admins |
| `DISPATCH_DB` | storage connection for users, preferences and templates |
| `SMILEBACK_*`, `BLACKPOINT_API_TOKEN`, `BARRACUDA_*`, `HUDU_URL`, `HUDU_API_KEY`, `TEAMS_*` | optional integrations |
| `ANTHROPIC_API_KEY` | optional: Claude ticket summaries and dictation cleanup |
| `DASHBOARD_TZ` | time zone for "today" and the work week |
