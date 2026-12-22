# RouteOptima — Sales Rep Route Optimization

Upload an outlet list, set how your reps work, and get balanced, geographically
tight day-routes for every rep — with schedule management, reassignment, and
data-quality review built in.

## Quick start

```bash
npm install
cp .env.example .env   # fill in admin credentials + Mapbox token
npm run dev            # serves app + API on http://localhost:5000
```

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | production | Postgres connection for all app state (outlets, plans, accounts, sessions). Without it the state lives in `data/` on disk, which an Autoscale deployment wipes on restart. |
| `SUPERUSER_EMAIL` / `SUPERUSER_PASSWORD` | optional | Seeds the first admin account on a fresh install - see [Accounts](#accounts). |
| `VITE_MAPBOX_TOKEN` | for map pages | Territory Map / Rep Map rendering ([free token](https://account.mapbox.com/access-tokens/)). |
| `OSRM_URL` | for road distances | An OSRM routing server, e.g. `https://router.project-osrm.org` (public demo: fine for trials, not for production) or a self-hosted one with the country's map extract. With it, the "Road distances" mode prices every pair of a rep's outlets by road: day cuts, hop limit, stop order, kilometres, and the playback follows real streets. |
| `OSRM_MAX_TABLE` | optional | Coordinates per table request (default 100, the demo server's cap). Raise it on a self-hosted server started with `--max-table-size` to fetch a rep's matrix in one request. |

The maps are Mapbox GL. Arabic place names need Mapbox's right-to-left text
plugin, or they are drawn as separate letters in reverse order; both maps set
it (`client/src/lib/mapbox-rtl.ts`), and it is fetched from Mapbox only when a
label needs it.

## RTM Studio: the plan in two clicks

The dashboard opens on **RTM Studio**.

1. **Drop the outlet list.** The upload runs at once and the *blueprint*
   appears: where the market is and how dense, the channels it holds and
   their call times, the data checks to fix first (wrong-country GPS points,
   missing frequencies, duplicates), and the recommended setup - working
   week (from the country), visits a day (from a workload model: call time
   plus travel time against an 8-hour shift), how days are balanced (by
   visit count, or by working time when calls differ), and team-size options
   with the visits and hours each gives. Anything can be changed; the team
   options recompute as you type.
   **Duplicates first.** If the file holds outlets twice, the blueprint opens
   with them: how many sit on the same location under the same name (or one
   name in Arabic and one in English), and how many share a location under
   different names, which may be one shop entered twice or two shops in one
   building. *Remove N duplicates* takes the likely ones out before anything
   is planned; *Review* lists every group to tick by hand. What is removed is
   held out of the plan, not deleted, and *Restore them* puts it back. The
   market, the team size and the visits band are worked out again on what is
   left.

   **Then where the day starts and ends.** *Where does the day start and
   end?* has three answers. *Not fixed*: a day starts at its first call and
   ends at its last, with 40 minutes allowed for getting there and home.
   *One place for the team*: every rep leaves from the same depot or office.
   *Different by rep*: a line per rep or per depot, with how many reps start
   there; a list can be pasted straight from Excel. Each line says where the
   day ends - back at the start point, at the last call, or at another place.
   A point is typed as coordinates (`33.8938, 35.5018`, in most of the ways
   people write them) or pasted as a map link that carries them. The answer
   is saved as it is given. It does not change the plan itself - the same
   team, the same territories, the same outlets on the same days as with
   nothing fixed - only where each day's route starts and ends, and the
   drive that is counted for it (see *Start and end points* below). A point
   hundreds of kilometres from every outlet is refused; one typed
   longitude-first is turned round and said so.

   **Then the team and the budget.** The blueprint states what full coverage
   takes - *Covering all 3,252 outlets takes 15 reps* - and asks *How many
   reps are budgeted?* Leave it empty to plan with the recommended team. A
   number that still covers everything just sets the team size. A number
   that does not opens the **coverage plan**: the towns and areas those reps
   should work, ranked by what a rep-day there returns, with the ones the
   budget covers ticked (see *Coverage on a budget* below). Tick and untick
   towns or areas to change it; the bar shows how much of the team the
   ticked areas use.
2. **Build my RTM.** The whole engine runs as one background job and returns
   a graded plan (A-D) with its KPIs - coverage, visits and km a day, workday
   hours against the shift, route and territory overlap, rep balance, long
   drives - plain-language checks, a per-rep table, and the **journey plan**
   workbook (summary, every stop with date and map link, a sheet per rep, each
   rep-day's load, the outlet master).

Build again - another team size, another band - and the result opens with
*Against the plan before*: score, reps, km a day, days over the shift, the
longest day, overlap and avoidable long drives, each with what it was and
what it is now. Only plans of the same outlet file are compared.

The detailed, step-by-step controls are still on the dashboard under
*Detailed planning controls*: plan settings on the file already loaded (no
second upload), duplicate and outlier exclusions, the role hierarchy, and
the results tabs.

**Edits keep the plan.** Deleting outlets with the lasso, or moving them to
another rep, no longer re-cuts the months of the reps involved. Every outlet
that can stay on the days it had stays there: outlets that left are taken
off their routes, outlets that arrived join the route that already passes
them, and only the days the edit left short, over the visits band or over
the shift are repaired, by handing outlets across the border with the day
next to them. The Territory Map reports how many outlets kept their days and
how many changed. If the repair cannot put right what the edit broke, that
rep's month is cut again from scratch, and is used only if its days sit
nearer the band and the shift (a rep handed more than its days can hold is
better re-cut evenly than left with four overfull days). A day left short because no
neighbouring day could hand an outlet over without a long drive (a village
that was most of a day, deleted) is reported, with a button to re-cut that
rep's days; *Optimize from scratch* is still there for a full re-plan.

**Undo.** The last ten edits made on the Territory Map can be taken back,
newest first: outlets deleted with the lasso, outlets moved to another rep,
a rep's days cut again. *Undo* sits beside *Lasso select* with the number of
edits it can still take back (its tooltip lists them), and Ctrl+Z does the
same. An undo puts back exactly what was there: the deleted outlets, each
outlet's rep and zone, and the touched reps' routes day by day in their
driving order - nothing is re-planned. The steps are kept with the plan, so
they survive a restart, and they belong to the plan they were made on: once
the plan is rebuilt, a new file is uploaded, or the same reps are changed
another way (a duplicate held out, say), the steps are dropped instead of
being restored over something they no longer fit.

**Start and end points.** Where the plan fixes them, a day is a route
*between* them (`server/route-ends.ts`, `server/route-order.ts`). They are
applied last, to a plan that is already made:

- *The plan does not change.* The team size, the visits band, how days are
  balanced, the territories, which outlet is visited on which day, and the
  areas a short budget picks are all worked out exactly as with nothing
  fixed. A plan built with a depot and one built without it have the same
  reps, the same territories and the same days; the tests hold them to that.
- *Stop order.* Once a day's outlets are settled, they are put in order with
  the drive from the start point to the first stop and from the last stop to
  the end point counted in, so a day begins on the side of its area the rep
  arrives from and finishes on the side they leave by; a round trip from a
  depot becomes a loop. Those two legs are the way to work, not hops between
  calls, so the hop limit does not apply to them.
- *Day length, as reported.* The flat 40-minute allowance is replaced, side
  by side, by the real drive: town speed for the first five kilometres, open
  road beyond, or the road server's own time when one is in use. A day with
  only its start fixed keeps half the allowance for the way home.
- *Who gets which territory.* With a list, each listed rep is seated at the
  territory that keeps the whole team's daily drive shortest. A team larger
  than the list leaves the other reps unfixed; a list longer than the team
  leaves its worst-placed seats empty.
- *Where it shows.* The blueprint says what the drive comes to on an average
  day and, when that is well over the allowance, how much longer days will
  run and what team would absorb it - as advice; the recommendation stays.
  The scorecard counts the legs in kilometres and hours, says how much of an
  average day they are, and warns when that is a fifth of the shift or more.
  The month calendar, the route sheets (a *Start* row before the first stop
  and an *End* row after the last), the journey-plan workbook and the Rep
  Map show them, and every later rebuild - a lasso edit, a move,
  *Reoptimize* - keeps routing between the same points.

**Coverage on a budget.** When the budget holds fewer reps than the market
needs, stretching them over everything gives days nobody can work. The app
instead works out where they earn the most (`server/coverage.ts`):

- *Areas.* Outlets within a kilometre of each other are one built-up area: a
  town. Large towns are cut into districts of about a quarter of a rep's
  work, small places within a short drive of each other are grouped, and all
  of them are named after the places on the ground (GeoNames).
- *Cost.* The rep-days a cycle of an area's visits takes: minutes in the
  outlets, driving between them, and, for a place away from the town it is
  worked from, the drive out and back on each day worked there.
- *Return.* The people the area's outlets serve. People are counted where
  they live, on a 1 km population grid (WorldPop 2020), and shared among the
  outlets within 6 km by a retail gravity model (Huff): more to the larger
  outlets, less the further away they are. Returns diminish - an outlet
  serving four times the people counts double - and no outlet is counted
  for more than four times the usual, because the file is not every shop in
  the market. If most of the file carries sales values, those are the return
  instead; where there is no grid, town populations are used; where there is
  neither, selling time alone.
- *The budget.* Reps are whole people, each based in a town. They are placed
  one at a time: for every town, the best compact block of neighbouring areas
  one more rep there could work is weighed, and the rep goes where that
  returns the most. A town therefore ends with a whole number of reps and
  about that much work, its covered part is one piece growing outward from
  its best district, and a place where a rep would spend less than half the
  usual share of the day selling (a shop or two a long drive out) is left
  for a bigger budget. Whole reps on compact ground is what lets the route
  engine cut territories that do not cross: on a 3,250-outlet test market
  needing 15 reps, plans for 1 to 8 reps grade A.

The panel shows where the reps are based (*5 in Beirut, 1 in Sidon...*), the
outlets and people covered against the whole universe, a map, and every town
and area with its outlets, reps, selling share, people and score (100 = the
universe's average return per rep-day). *Build for N reps* holds the outlets
outside the chosen areas out of the plan - marked *Outside the budget* in the
exports, never deleted - and plans the rest for exactly N reps. The result
says what the budget left out, *Change the budget* reopens the question on
the whole universe, and *Bring them back* undoes it.

The population and place data are in `server/geodata/` (2.5 MB), built by
`scripts/build-population.py` (WorldPop, population counts 2020, 1 km,
UN-adjusted) and `scripts/build-places.py` (GeoNames), both CC BY 4.0. The
grid covers Lebanon, Syria, Iraq, Jordan, Saudi Arabia, the UAE, Kuwait,
Qatar, Bahrain, Oman, Egypt, Palestine and Libya; add a country code to the
scripts and run them to extend it. The figures are modelled estimates: good
for comparing towns and districts, not single streets. Credit: WorldPop
(www.worldpop.org, University of Southampton) and GeoNames (www.geonames.org).

**Edited universe.** After deleting or moving outlets with the lasso on the
Territory Map, *Save edited universe* downloads the list as it stands now as
`<file> Universe Edited v.N.xlsx`, with each outlet's rep and status. The
button counts the edits not yet saved; the version goes up with each save,
and uploading an edited file carries on from its version.

| Endpoint | Purpose |
|---|---|
| `GET /api/rtm/blueprint` | The blueprint for the outlets loaded; `?days=6,7,1&min=25&max=30&balanceBy=time&hop=4` recomputes it with the planner's edits |
| `POST /api/rtm/autopilot` | Plan with the blueprint's setup (background job); `{ overrides: {...} }` replaces any field, `reps` fixes the team size. `{ coverage: { reps, key, areaIds } }` first applies a coverage plan: outlets outside the chosen areas are held out for the budget |
| `GET /api/rtm/coverage` | What full coverage takes (`universe.recommendedReps`). With `?reps=N`, the coverage plan for a budget of N reps: `mode` (`all` or `prioritise`), where the reps are based (`team`), and every area with its town, outlets, reps, selling share, people, score and whether the budget covers it |
| `GET /api/plan/scorecard` | Grade, KPIs, checks and per-rep figures of the plan loaded |
| `GET /api/export/pjp` | The journey-plan workbook |
| `GET /api/plan/previous` | The plan built before the current one on the same outlet file, as it scored then (`null` if there is none) |
| `GET /api/plan/calendar` | Every rep's routes by week and weekday: date, calls, km, minutes in outlets and driving, and the day's length |
| `GET /api/plan/route-sheet?repId=` | One rep's routes stop by stop, for the printed route sheets |
| `GET /api/universe` | The working file, edits since the last save, and the next "Universe Edited" file name |
| `POST /api/universe/save` | Save the edited universe as `<file> Universe Edited v.N.xlsx` (planners and admins) |
| `GET /api/outlets/duplicates` | Outlets within 10 m of each other, grouped and rated likely / possible / same location, with which one to keep |
| `POST /api/outlets/hold-out` | `{ outletIds }`: hold outlets out of the plan without deleting them (duplicates, before the first build); `POST /api/outlets/restore` puts them back, and with `{ scope: "budget" }` brings back the outlets a budget left out |
| `POST /api/reps/recut-days` | `{ repIds }`: cut these reps' days again from scratch on the plan's settings |
| `GET /api/edits/undo`, `POST /api/edits/undo` | The edits on the Territory Map that can still be undone (up to ten, newest first), and undo the newest: `409` if the plan has changed since, `404` if there is nothing to undo |
| `POST /api/outlets/delete-many`, `POST /api/reps/reassign-outlets` | The lasso's delete and move. Each re-plans the reps it touches keeping their days and returns, per rep, `plan` (`kept` or `recut`), `keptOnDay`, `changedDay` and `placed`; `plan: "recut"` in the body cuts their months from scratch instead |

## How the engine plans

Each stage keeps the best of several methods, judged by driving distance
inside the visits band; nothing is kept that breaks the band to save a
kilometre.

- **Data.** Geographic outliers by the real gap between outlets, with towns
  allowed to connect to the market through each other. Channels recognised
  in English and Arabic; call time from the file, else by channel.
- **Team size.** Workload model against the shift: calls x call time, plus
  the drive each visit costs. That drive is estimated before any route
  exists from the outlets themselves - the distance to an outlet's second
  nearest neighbour among those seen on the same run (a weekly outlet's
  fourth visit of the month is measured among weekly outlets only, because
  only they are on that route), timed like a real leg. On fifteen real
  outlet lists the forecast day lands within 0.1 hour of the day the plan
  then builds; the previous estimate (nearest neighbours, capped at 6 km)
  ran 40 to 65 percent short on travel, and the team it sized worked days
  over the shift. The team is the fewest reps whose average day fills no
  more than 96 percent of the shift, which leaves room for the longer days
  of the month; the most visits a day is what fits a shift plus fifteen
  minutes. When no whole number of reps fits the band, the nearest one,
  with an overload weighed more than a light day.
- **Balancing.** By visit count, or by working time: each outlet weighs its
  call minutes plus the driving to reach it (the same per-visit estimate
  the team is sized on), scaled so the average outlet is one visit.
- **Territories.** Capacitated assignment solved exactly as a min-cost flow
  (OR-Tools) inside Lloyd iterations with restarts, then compactness swaps,
  cohesion and tour-length polishing and load repair; against it, a
  recursive straight-line partition (36 directions a level, ranked by a
  Beardwood-Halton-Hammersley tour estimate) whose territories cannot
  overlap. Then pocket exchange between reps and a feedback pass from the
  day cuts: reps whose days came out short or over exchange outlets across
  a border they share and have their days cut again. An exchange is kept
  only if it leaves those reps with fewer days over the shift, or with as
  many, no more outlets inside another rep's area and less outside the
  band; otherwise they get their territories and days back.
- **Days.** Pieces reachable within the hop limit get their fair share of
  days; each piece is cut by the flow solver (Hilbert curve as fallback),
  village-aware where villages dominate, improved by swaps, recuts and a
  periodic-VRP local search (segment relocation and CROSS exchange priced by
  re-toured days), and compared with a straight-line cut. Days are then
  sequenced so consecutive working days are neighbours (exact up to eight
  days, nearest neighbour plus 2-opt beyond). Two pieces more than 45
  minutes' drive apart are not joined to bring their days into the visits
  band: that put ferry crossings and 80 km inter-city drives inside a day.
- **Weeks.** A day's outlets are shared between alternating weeks by a
  straight cut wherever that keeps both weeks in band and drives no more
  than 4% further, so the two routes never cross. Frequencies whose weeks
  nest are cut together: the weekday's ground is halved for weeks 1 and 3
  against weeks 2 and 4, fortnightly and monthly outlets alike (a monthly
  outlet counted by the half visit it puts on each), and each half's
  monthly outlets are then shared between its two weeks. Week 1 is then one
  corner of the weekday's ground instead of all of it. Cut separately, the
  fortnightly halves and the monthly quarters followed different lines and
  the four routes of a weekday lay on top of each other: a third of all
  stops sat inside another route of the same rep. The joint cut is kept
  where it drives no more than 2% further and leaves the weeks as even.
- **Days over the shift.** Once the routes exist the real day is known:
  call minutes, the driving of the stop order, commute and break. While a
  day runs over the shift, an outlet on its border moves to a neighbouring
  day of the same rep that has room (another weekday, or the other week of
  the same weekday), keeping its frequency. A move is kept only if it
  lowers the overtime, leaves every day inside the visits band, adds no leg
  over the hop limit and puts no more stops inside another route's area; a
  rep whose days already fit is not touched.
- **After an edit.** A rep's month is read back from its stored routes
  (`server/keep-days.ts`), edited, and repaired by the same pass, which then
  measures each day against what it was before the edit: a day the plan
  already had outside the band is left as it was, so only what the edit
  broke is mended.
- **Route order.** Nearest neighbour, 2-opt, Or-opt and 3-opt, then a pass
  that treats the route as the open path it is: either end may move, and a
  leg over the hop limit costs half as much again, so the order drives a
  little further to avoid a long jump but never weaves between two villages
  to hide one. On real road distances from OSRM when `OSRM_URL` is set.
- **Driving time.** Leg by leg. Straight-line plans take each leg's road
  distance as 1.3 times the straight line, the first five kilometres at
  town speed and the rest at open-road speed (`legMinutes` in
  `server/rtm.ts`), so a day of villages 20 km apart is not timed as if it
  crawled between them. With road distances the road server's own travel
  times are used, multiplied by 1.6 for traffic, parking and the walk to
  the door (`roadTimeFactor`); the scorecard says which basis a plan was
  timed on.
- **On a road server.** A pair of outlets is the average of its two driving
  directions (the shorter of the two, kept before, counted every one-way
  street the easy way round: finished routes driven stop by stop on the
  road network came to 14 to 28% more kilometres than the plan said). The
  estimate of driving between calls - what the team is sized on and the
  days are balanced by - is measured against the server on a sample of the
  market's own outlets and their neighbours, by length of drive
  (`roadTravelFactors` in `server/routes.ts`): a 300 m hop round a one-way
  block costs three to four times the straight-line guess, a 20 km run
  about what it says. Before that the forecast day was 0.2 to 0.5 hours
  shorter than the day built on roads, and 10 to 58% of days ran over the
  shift when driven; now forecast and built day agree within 0.1 hour and
  0 to 2% run over (the Canary Islands 9%). A request the server drops is
  asked again: a stale connection used to cost a rep its whole road matrix,
  silently.
- **Without one, driving is under-counted.** On six real markets the
  straight-line estimate came to about half of the road server's driving
  time. A straight-line plan's days are about half an hour longer on the
  road than it says; set `OSRM_URL`.
- **Same file, same plan.** The route-cost search used to stop after four
  seconds a rep, so a slower machine could return a different plan; it is
  now capped by counted work instead. A slower machine takes longer and
  returns the identical plan.

## Workflow

1. **Upload** a CSV/XLSX with `Outlet Name, Latitude, Longitude` (optional:
   `vf` 1/2/4 visit frequency, `vc`/`value` commercial weight, address,
   district). In a workbook, the first sheet with coordinate columns is read
   and the others are named in the upload report; a file without a `vf`
   column is reported as assumed biweekly. Outlets separated from every other
   outlet by more than 30 km (a "Tripoli" geocoded to Libya, a warehouse in
   another city) are flagged for review — never silently used or removed.
   Distant towns that connect to the market through other towns are kept.
2. **Set parameters**: working days/week, min/max **actual visits per day**
   (visit-frequency aware: with biweekly outlets, zones are sized so the due
   share each week hits your target), coverage weighting, and the distance
   model (straight-line, or road-aware with barrier penalties, e.g. the
   Tigris in Baghdad).
3. **Run optimization**: geographic zones → balanced rep territories → per-rep
   day routes. A territory pocket that sits inside a neighbour's area is handed
   to that neighbour, paid for with adjoining outlets, so no rep drives through
   another rep's streets. Each rep's territory is then cut into day-groups and
   improved as a periodic vehicle-routing problem: outlets and runs of outlets
   are relocated and exchanged between days by what the day tours cost to
   drive (road distances when `OSRM_URL` is set), within the visits-per-day
   band and the hop limit, then each day is ordered as a tour. Days, and
   the alternating weeks within a day, are cut by straight lines wherever
   that drives no more than four percent further, so routes do not overlap.
   Visit frequencies rotate across the cycle's repeats. When the visits band
   cannot be met with a whole number of reps, days are held within ten
   percent of the achievable average and the plan says so.
4. **Review**: territory balance report, suggested low-worth pockets for
   indirect coverage, and flagged geographic outliers — tick what to exclude
   and re-run; nothing is removed without your choice.
5. **Manage**: move outlets between reps (`POST /api/reps/reassign-outlets`
   or the map UI) — the affected reps are re-planned keeping their days
   wherever they can be, with over-capacity warnings and suggested cascade
   moves.
6. **Read and hand out**: the Territory Map shades each rep's ground and
   names it (the *Areas* button), following where the outlets are, so a
   pocket across the valley shows as its own patch. *Schedules* opens on
   the rep's month as a calendar: one cell per route with its calls, its
   length against the shift and its kilometres; days over the shift are
   red. *Route sheets* prints a rep's routes one to a page, every stop in
   driving order with a box to tick and room for a note.

## Key API endpoints

| Endpoint | Purpose |
|---|---|
| `POST /api/upload` | Import outlets (multipart `file`) |
| `POST /api/optimize` | Full optimization, run as a background job: answers `202 {jobId}`; poll `GET /api/jobs/:id`. Body: `workingDays`, `minVisitsPerDay`, `maxVisitsPerDay`, `cycleMode`, `planMonth`, `monthEdges`, `maxHopKm`, `weightMode`, `distanceMode`, `excludedOutletIds`, `maxZoneRadiusKm` |
| `POST /api/reoptimize` | Rebuild every rep's routes with the saved settings (background job) |
| `GET /api/jobs/active` | The running job, if any; `GET /api/jobs/:id` for one job |
| `POST /api/reps/reassign-outlets` | Move outlets to another rep + auto-rework affected schedules |
| `POST /api/outlets/:id/move-to-route` | Put one outlet on a chosen day route and pin it there |
| `GET /api/schedules`, `/api/reps`, `/api/outlets`, `/api/plan-settings` | Current plan data |
| `GET /api/rtm/route-ends`, `PUT /api/rtm/route-ends` | Where the days start and end, for the next build. Body: `{setting: {mode: "none" \| "shared" \| "perRep", shared: {start, end, label}, bases: [{label, start, end, reps}]}}` with points as `{lat, lng}`; `422` when a point cannot be right for the outlets loaded |
| `GET /api/export/territories`, `/api/export/schedules` | Excel exports |
| `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id` | Accounts (admin only) |

Every `/api` route needs a signed-in user except sign-in, `/api/health` and the
map token. Planners and admins may change data; viewers may only read.

## Accounts

Three roles: **admin** (everything, including accounts), **planner** (upload,
optimize, edit plans, export) and **viewer** (read-only). Accounts and sessions
live in the app's state store, so they survive restarts and work on every
instance once `DATABASE_URL` is set.

On a fresh install the first visitor is asked to create the admin account in
the app. If `SUPERUSER_EMAIL` / `SUPERUSER_PASSWORD` are set (Replit Secrets or
`.env`), or `data/admin.json` exists from `npm run set-admin`, that admin is
imported as the first account instead; afterwards those values are not
consulted. Admins add further accounts on the Accounts page with a temporary
password the person must replace at first sign-in. No credential is ever
stored in this repository.

## When the host says no

The published site sits behind the hosting provider's front end. If that
refuses a request before it reaches the app (a `403 Forbidden` page from
Google's front end: a redeploy still switching over, a VPN or a network
filter in between), the app never saw it. The client says so in words
instead of showing the page, sends the start of an optimization again by
itself (twice at most, and follows the job if the first try did get
through), and a failed progress poll no longer ends a build that is still
running on the server.

## Development

```bash
npm run check   # typecheck (client, server, shared, tests)
npm test        # vitest: unit tests plus an end-to-end API test on a temp data dir
npm run build   # client bundle + server bundle into dist/
```

**Dependencies.** `npm audit` is clean, and it has to stay that way to
deploy: Replit refuses to install a package version with a critical
advisory, and the publish then fails before the build. Two things are not
what `npm install <name>` would give:

- `xlsx` is SheetJS 0.20.3 from `vendor/xlsx-0.20.3.tgz`. SheetJS stopped
  publishing to npm at 0.18.5, which has known vulnerabilities; fixed
  releases come from cdn.sheetjs.com. To update, download the new tarball
  into `vendor/` and point `package.json` at it.
- `overrides` in `package.json` makes `drizzle-kit`'s bundled loader use the
  project's `esbuild` instead of the old one it pins.

The client is split by screen: signing in loads about 160 kB (gzipped) of
script, and the map library (the larger part of the app) only when a map
is opened.

The tests cover the cycle math (`server/cycle.ts`), the day balancer, the
coverage planner, the edit history, the accounts store, background jobs,
the blob store, and the app end to end: first-run setup, roles, upload, a
background optimization, a plan on a budget, lasso edits and their undo,
exports, and a pinned route move. GitHub Actions runs typecheck, tests and build on every
push to `main` and every pull request (`.github/workflows/ci.yml`).

**Moving one outlet by hand** moves all of its visits: a weekly outlet goes
to the same weekday in every week, a fortnightly one to the target week and
the week two on (the repeats of a day are read off the cycle, not guessed
from which outlets two routes share). **Applying a saved scenario** leaves
out any outlet deleted since it was captured, and says how many.

**Benchmark.** The tests say the engine does what it was written to do;
`bench/` asks whether that is any good. It plans fifteen real markets
(open Overture Maps places: Cairo, Istanbul, Ho Chi Minh City, the whole
of Portugal, the Canary Islands, rural Iowa and nine more, 43,811 outlets)
through the app's own API and measures each plan against a
travelling-salesman local search, a vehicle-routing solver and a
compactness-first clustering. `bench/run.sh <tag>` runs it for the code as
it stands; `bench/README.md` has what it found, what was changed for it,
and what is still weak. Run it before and after any change to the planner.
`bench/scenarios/` holds the all-round checks: the same markets on a real
road server, every setting a planner can change, edits and their undo, row
order, and the screens in a browser.
