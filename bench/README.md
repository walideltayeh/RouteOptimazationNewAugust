# Benchmark: the planner on real outlet geography

The unit tests say the planner does what it was written to do. This folder
asks the other question: is what it was written to do any good? It plans
fifteen real markets end to end, through the app's own API as a planner
would (upload the list, hold out the sure duplicates, accept the blueprint,
build), and measures each plan against yardsticks the app had no part in.

## The data

Real places - shops, pharmacies, petrol stations, bakeries and cafes, with
their names and coordinates - from the open
[Overture Maps](https://overturemaps.org) places theme (release
`2026-12-16.0`, licensed CDLA-Permissive-2.0; (c) Overture Maps Foundation
and its contributing sources). `fetch_overture.py` reads only the parts of
the release that cover each market's box, by HTTP range requests.

None of it is in the repository: `bench/raw`, `bench/data` and `bench/run`
are ignored. No customer list was used, and nothing was scraped from a map
service.

What is real is the geography: where outlets are, how they cluster, what
lies between them. What is assumed is the commercial side - the visit
frequency comes from the kind of place (a supermarket weekly; a grocery,
minimarket, pharmacy or petrol station fortnightly; a kiosk, bakery or cafe
monthly), the way a field team's rule of thumb would set it.

| Market | Outlets | What it is there to test |
|---|---:|---|
| lebanon | 2,619 | a whole small country: coast strip, mountains, one dominant city |
| cairo | 5,738 | megacity, very dense, a river through the middle |
| riyadh | 3,000 | sprawling grid city, long distances inside town |
| jordan | 3,500 | a whole country: the capital in the north, a city 300 km south, desert between |
| kenya | 2,215 | a capital plus towns up to 150 km away |
| lagos | 908 | a city split by a lagoon |
| istanbul | 5,000 | a city on two sides of a strait |
| kurdistan | 1,122 | three cities 150 km apart with little between |
| canarias | 2,500 | seven islands: no driving between them |
| hochiminh | 4,000 | ultra-dense Asian city |
| iowa | 2,000 | rural: one city and many small towns on a grid |
| chile | 3,500 | two cities 100 km apart with a mountain range between |
| oman | 1,095 | a thin coastal strip 250 km long |
| pune | 3,000 | dense Indian city |
| portugal | 4,000 | a whole country 560 km long with two big cities |

Six more lists stress the app rather than the geography
(`make_stress.py`): 15,000 outlets in one city, 60 outlets, every outlet
weekly, every outlet monthly, no frequency or channel column at all, and
1,500 outlets of which forty have coordinates that cannot be right
(swapped, 0/0, out at sea, another country).

## Running it

```bash
python3 -m venv bench/venv && bench/venv/bin/pip install -r bench/requirements.txt
PY=bench/venv/bin/python
$PY bench/fetch_overture.py index                       # which parts of the release cover what (once)
while read name box; do $PY bench/fetch_overture.py get $name $box; done < bench/markets.txt
$PY bench/make_universes.py && $PY bench/make_stress.py # the outlet lists, as CSVs the app can read
PYTHON=$PY bench/run.sh after                           # bundle the code as it stands, plan, measure
$PY bench/table.py before after                         # two runs side by side
```

`run.sh <tag>` bundles the server into `dist/bench/<tag>`, so a run is a
snapshot: change the code, run again under another tag, and `table.py`
puts the two side by side. Each market is planned by its own server
process on its own data folder, three at a time; the fifteen take about
seven minutes to plan and five to measure on four cores.

The benchmark runs without a road server, so distances are straight lines
and the plans are timed the way the app times a straight-line plan.

## What is measured

From the app's own scorecard and calendar: the grade, the team, kilometres
a day, the average and the longest day, the share of days that run more
than fifteen minutes over the shift, the share of stops lying inside
another route of the same rep, and how evenly the work is shared.

From outside the app (`metrics.py`):

- **Stop order** against a travelling-salesman local search (2-opt and
  or-opt from the app's order and from four nearest-neighbour starts) on
  120 routes a market.
- **A rep's week** against a vehicle-routing solver (OR-Tools, guided local
  search) given the same stops, the same number of days and the same day
  sizes, started both from the app's days and from scratch.
- **Territories** against a balanced k-means built for compactness alone.
- **Water**: day routes with stops on two islands, or on both sides of the
  Bosphorus.
- **Frequency**: every outlet gets exactly its visits, on one weekday.

## What it found

Three things held up from the first run, and still do. Every outlet gets
exactly its visits on a single weekday: 0 wrong out of 43,811. The stop
order is within 0.8% of what the local search finds. And a rep's week is
within 6% of the routing solver's best, although the solver is free of
everything else the app has to respect (the same weekday every week, the
visits band, the hop limit).

Four things did not, and were fixed:

1. **The team was sized on a travel estimate that ran 40 to 65% short.**
   The blueprint took the drive between calls from the nearest neighbours,
   capped at 6 km. The forecast day came out 0.1 to 1.3 hours shorter than
   the day the plan then built, and in the spread-out markets the team was
   a rep short: half of Iowa's days and 45% of Portugal's ran over the
   shift, the longest to 12.8 hours. The estimate is now the distance to
   the second nearest outlet among those seen on the same run, timed like
   a real leg (`travelPerVisit` in `server/rtm.ts`); forecast and built day
   agree within 0.1 hour in all fifteen markets.
2. **Driving was timed at town speed everywhere.** A 20 km leg between two
   villages took 62 minutes on paper. Legs are now timed one by one: town
   speed for the first five road kilometres, open road beyond
   (`legMinutes`).
3. **The four weeks of a weekday lay on top of each other.** Fortnightly
   and monthly outlets were each shared between the weeks on their own, so
   week 1 was half the fortnightly outlets plus an unrelated quarter of the
   monthly ones, spread over the whole day's ground. A third of all stops
   sat inside another route of the same rep. They are now cut together,
   week 1 being one corner of the ground.
4. **The pass that lets the day cuts correct the territories never checked
   its own result.** It moved outlets between reps and cut their days
   again, and kept whatever came out: in four markets that left days over
   the shift that had not been there (Jordan 0 to 4), and in dense cities
   it handed a rep an outlet three territories away, whose area then lay
   over everything between (Portugal: 197 of one rep's 320 outlets inside
   another rep's area). Exchanges now happen only across a shared border
   and are kept only if they leave the reps better off.

Before and after, all fifteen markets:

| | Before | After |
|---|---:|---:|
| Grades | 0 A, 4 B, 5 C, 6 D | 5 A, 5 B, 4 C, 1 D |
| Mean score | 67.9 | 81.7 |
| Days more than 15 minutes over the shift | 15.5% | 0.8% |
| Days more than an hour over | 4.4% | 0.1% |
| Stops inside another route of the same rep | 33.1% | 7.9% |
| Outlets inside another rep's territory | 3.4% | 1.3% |
| Spread of work between reps | 11.1% | 5.5% |
| Kilometres a rep drives a day | 19.9 | 17.1 |
| Forecast day against built day, worst market | 1.3 h short | 0.1 h |
| Stop order against the local search | +0.85% | +0.82% |
| A rep's week against the routing solver | +5% | +5% |
| Reps, all markets together | 134 | 139 |
| Planning time, the fifteen added up | 21 min | 17 min |

| Market | Grade | Reps | Days over the shift | Longest day | Stops inside another route | Km a day |
|---|---|---|---|---|---|---|
| lebanon | D 64 → A 90 | 7 → 7 | 7.1% → 0.0% | 8.7 h → 8.1 h | 34.3% → 3.6% | 19.8 → 17.9 |
| cairo | B 80 → B 85 | 13 → 13 | 0.3% → 0.3% | 8.3 h → 8.3 h | 34.6% → 8.0% | 7.1 → 6.4 |
| riyadh | B 85 → A 90 | 9 → 9 | 0.0% → 0.0% | 8.0 h → 8.1 h | 34.9% → 5.9% | 12.3 → 11.2 |
| jordan | D 59 → A 90 | 10 → 11 | 6.2% → 0.0% | 12.8 h → 8.0 h | 34.5% → 7.0% | 18.6 → 14.7 |
| kenya | D 61 → B 84 | 8 → 8 | 5.2% → 1.0% | 9.1 h → 8.4 h | 32.2% → 5.8% | 18.6 → 17.5 |
| lagos | C 67 → B 81 | 3 → 4 | 38.9% → 0.0% | 8.4 h → 7.3 h | 44.0% → 15.4% | 18.3 → 11.9 |
| istanbul | B 85 → A 90 | 16 → 16 | 0.0% → 0.0% | 8.1 h → 8.0 h | 30.3% → 4.1% | 8.7 → 8.2 |
| kurdistan | D 40 → C 67 | 3 → 3 | 47.2% → 4.2% | 11.3 h → 8.6 h | 43.2% → 10.5% | 38.8 → 30.1 |
| canarias | C 69 → D 63 | 7 → 8 | 11.3% → 2.6% | 12.8 h → 9.2 h | 36.3% → 8.2% | 20.7 → 15.6 |
| hochiminh | C 78 → A 90 | 14 → 14 | 0.0% → 0.0% | 8.0 h → 8.1 h | 26.6% → 4.1% | 6.7 → 6.3 |
| iowa | D 57 → C 68 | 8 → 9 | 51.6% → 1.9% | 12.0 h → 8.4 h | 25.4% → 9.4% | 34.5 → 31.0 |
| chile | C 74 → B 85 | 11 → 11 | 3.0% → 0.0% | 9.8 h → 8.0 h | 31.5% → 5.9% | 13.1 → 12.2 |
| oman | C 69 → C 79 | 3 → 3 | 16.7% → 0.0% | 9.0 h → 8.2 h | 27.7% → 14.4% | 27.1 → 25.7 |
| pune | B 85 → B 85 | 8 → 8 | 0.0% → 0.0% | 8.0 h → 8.1 h | 32.8% → 8.6% | 7.7 → 7.1 |
| portugal | D 45 → C 79 | 14 → 15 | 44.6% → 2.2% | 12.8 h → 8.6 h | 28.7% → 8.0% | 46.4 → 41.1 |

Five markets gained a rep. In each the smaller team had been working days
well over the shift; the plan now says so before it is built.

The stress lists, on the code as it stands:

| List | Result |
|---|---|
| 15,000 outlets, one city | B 87 in 12 minutes: 37 reps, no day over the shift in 888, 7.0% of stops inside another route (C 78 and 35.7% before, in 11 minutes) |
| 60 outlets | A 98 in a second: one rep, three visits a day - not a full-time job, and the blueprint says so |
| every outlet weekly | A 95, 11 reps |
| every outlet monthly | B 82, 5 reps |
| no frequency or channel column | A 90, 9 reps, on the app's own assumptions |
| forty impossible coordinates | all forty held for review, none planned; the other 1,442 planned at B 80 |

## What is still weak, and what this cannot see

- **Route overlap still fails the scorecard's own bar (3%) in every one
  of the fifteen.** It is 4 to 9% in ten of them and 8 to 15% in Iowa, the
  Canaries, Oman, Lagos and Kurdistan, where a rep's outlets are few and
  scattered. Lists with a single frequency come out at 0.2 to 2.2%, so
  what is left is the border between the weeks of a weekday.
- **Islands and straits.** Without a road server the app measures straight
  lines, and a straight line crosses water. On the Canary Islands eight
  day routes hold stops on two islands, and the grade is the one that fell:
  eight reps over seven islands means some territories span two. In
  Istanbul 14 of 384 day routes cross the Bosphorus. On a road server (see
  below) the crossing costs what it costs and four island-hopping days are
  left, each a ferry of under 45 minutes.
- **Scattered rural markets** (Iowa, Portugal, Kurdistan) stay at C: the
  work between reps is 7 to 12% apart, because a territory of villages
  cannot be evened out an outlet at a time.
- **Time to plan, and the server while it plans.** One to three minutes
  for 2,000 to 6,000 outlets and twelve to fourteen for 15,000 (354 MB at
  the peak). The planner works in the server's own process: a request sent
  during a 5,700-outlet build waited up to 27 seconds for its answer, and
  during the 15,000-outlet build up to four and a half minutes, while the
  territories were being cut. The server now takes a breath between reps,
  but one rep's month and the territory cut are still each a single
  stretch. A host that restarts a server that does not answer its health
  check for a minute would kill a very large build; the planner belongs in
  a worker thread.
- The frequencies are assumed and nobody's real call times are in here. A
  score on this benchmark is a score on geography.

## The all-round tests

`bench/scenarios/` takes the same real markets through everything else a
planner does. Each script starts its own server on its own data folder
(`lib.py`), and after every step checks what any plan must satisfy: every
outlet gets its visits, on one weekday, on days of the rep who owns it, no
day holds an outlet that is held out or gone.

**On a real road server** (`scen_road.py`). OSRM over OpenStreetMap extracts
for six of the markets - Lebanon, the Canary Islands, Ho Chi Minh City,
Oman, Istanbul, Cairo - as production runs. Each market is planned on
roads, and the finished plan is then driven stop by stop on the road
network, in the planned order. Four things came out of it:

1. **A dropped request cost a rep its road matrix.** The first request of a
   rep, sent down a kept-alive connection the server had closed while the
   planner was busy, failed with "fetch failed"; the rep was then planned
   on straight-line estimates and the plan still called itself a road
   plan. Three reps of seven in Lebanon. Requests are now asked again.
2. **The shorter of the two directions.** The app kept, for each pair of
   outlets, the shorter of the two driving directions. Driven, its routes
   came to 14 to 28% more kilometres than it reported, whichever way round
   they were driven (58% more in Cairo, where part of that is the road
   extract not reaching a tenth of the stops). It now keeps the average,
   and reports within 2% of the road.
3. **The team was sized on a straight-line guess even on roads.** The
   forecast day was 0.2 to 0.5 hours shorter than the day then built on
   roads. The guess is now measured against the road server on a sample of
   the market's own outlets, by length of drive.
4. **Days were joined across ferries.** To keep six days a month inside the
   visits band, pieces 107 road-km apart were joined: days of 11 to 13
   hours. Pieces more than 45 minutes apart are no longer joined for that.

| Road market | Reps | Forecast day / built day | Days over the shift, driven | Km reported / km driven | Longest day, driven |
|---|---|---|---|---|---|
| lebanon | 7 → 8 | 7.4 / 7.6 h → 7.0 / 7.0 h | 10.1% → 2.1% | 0.88 → 1.00 | 8.7 h → 9.7 h |
| canarias | 8 → 8 | 6.9 / 7.4 h → 7.6 / 7.6 h | 17.7% → 9.4% | 0.83 → 1.00 | 11.0 h → 11.1 h |
| hochiminh | 14 → 15 | 7.6 / 7.9 h → 7.6 / 7.5 h | 15.3% → 0.0% | 0.78 → 0.99 | 8.6 h → 8.2 h |
| oman | 3 → 4 | 7.6 / 7.9 h → 6.5 / 6.4 h | 58.3% → 0.0% | 0.84 → 0.98 | 10.1 h → 7.9 h |
| istanbul | 16 → 17 | 7.4 / 7.6 h → 7.5 / 7.4 h | 11.7% → 1.0% | 0.78 → 1.00 | 8.8 h → 9.1 h |
| cairo | 13 → 15 | 7.7 / 7.9 h → 7.3 / 7.2 h | 40.4% → 0.6% | 0.63 → 1.01 | 9.4 h → 8.4 h |

"Driven" is the app's own clock applied to the road server's times for the
route as planned: calls, driving times 1.6, commute and break. The teams
are one or two reps larger because driving had been under-counted; whether
1.6 is the right allowance for traffic and parking in a given city is a
question for someone who has ridden along, not for this benchmark.

What it also shows: **a plan made on straight lines is optimistic.** The
same six markets planned without a road server and then driven on roads ran
25 to 59% of their days over the shift: the straight-line estimate comes to
about half of the road server's driving time (33 to 61%). And **road plans grade
lower** (B 85 to D 58 here) on overlap and balance: routes that follow
valleys and one-way systems overlap when drawn as straight-line shapes.

**Every setting** (`scen_settings.py`: Lebanon, Ho Chi Minh City, Iowa).
Thirteen plans a market: built twice over, with and without a depot,
balanced by visits, a wider band, a five-day week, a rep more, two fewer, a
budget of two fewer, back to the full team. Every plan sound. The same file
gave the same plan when built again; a depot left every day's outlets
exactly as they were, and taking it away gave the first plan back.
Balancing by visits leaves 11 to 18% of days over the shift where balancing
by time leaves 0 to 2%: the scorecard says so.

**Edits and undo** (`scen_edits.py`, `scen_reopt.py`). Twenty outlets handed
to another rep, both re-cut, both steps undone: the first plan back,
exactly. Fifty deleted and restored by undo: the same. Two faults:

- A weekly outlet moved to another day by hand moved two of its four
  visits and kept the other two on its old weekday, while the message said
  it had moved. Fixed: all its visits move.
- A saved scenario applied after outlets had been deleted left their ids on
  its days: 15 visits to outlets that no longer existed. Fixed: they are
  left out, and the reply says how many.

Re-optimising an unchanged plan in place gives a plan as good, and the same
one each time. Outlets held out and then restored are not back on a day
until the plan is built again; the app says so when it restores them.

**Stability** (`scen_stability.py`, `scen_big.py`, `scen_osrm_down.py`). A
second build asked for while one is running is refused with a message. The
same list with its rows shuffled or reversed gives the same KPIs and 70 of
72 identical day routes. With a road server configured but not answering,
the blueprint still comes at once and the plan is built on estimates.

**In a browser** (`scen_ui.py`, `ui.cjs`). Chromium, a real market: sign in,
upload, blueprint (2 seconds), build, grade, journey-plan download, then
every screen at desktop width and on a phone. No script errors, no failed
requests, no page wider than its screen. Map tiles need a Mapbox token and
were not tested.

To run them:

```bash
PY=bench/venv/bin/python; B=dist/bench/after           # a build made by bench/run.sh after
$PY bench/scenarios/scen_settings.py $B lebanon 5401
$PY bench/scenarios/scen_edits.py $B kurdistan 5601
$PY bench/scenarios/scen_stability.py $B oman 5801
$PY bench/scenarios/scen_ui.py $B kurdistan 5701       # needs Playwright
# Road mode needs OSRM: npm i @project-osrm/osrm in bench/osrm, an OpenStreetMap extract per market
# (download.openstreetmap.fr, download.bbbike.org), then osrm-extract -p profiles/car.lua and
# osrm-contract into bench/osrm/graph/<market>/<market>.osrm
$PY bench/scenarios/scen_road.py $B lebanon 5421 5521
```
