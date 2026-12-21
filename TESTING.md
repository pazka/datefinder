# Testing datefinder

Three layers, all run in CI on every PR (`.github/workflows/ci.yml`). A red layer blocks the image.

| Layer | Command | Proves |
|---|---|---|
| Unit | `node --test "test/*.test.js"` | ranking and dates (`web/js/model.js`), the API, limits, cleanup, live updates, logs |
| Container | CI job `image` | Trivy gate, patched Node, hardened container on a volume, `server/smoke.js` capability checks, restart keeps the data |
| Visual | `bash visual/run.sh <image>` | every use case below in a real Chrome, at 3 widths, against baselines |

There is no third-party dependency, so there is nothing to install: `node` 26 is enough (`node:sqlite`
is built in). On the owner's laptop, run the tests inside the pinned Node image
(`docker run --rm -v "$PWD:/src" -w /src node:26.15.1-trixie-slim node --test "test/*.test.js"`).
The Dockerfile also runs them in its build stage.

## Unit tests (`test/`)
- `model.test.js`: the pure module shared by the page and the server.
  - Dates are plain calendar dates. The settings check covers every field (kind, length, precision, parts, range, weekdays, travel), and text is cleaned of control and bidi characters. "Long weekends too" is kept on a weekend poll (3 days) and dropped on every other kind.
  - Slots only fall on the allowed weekdays. Answers round-trip through their compact string, and quick fills and strokes only reach the poll's own slots.
  - Blank = impossible (owner, 2026-12-21): once a person has filled anything, a slot they left blank (or saved as "No" before that day) is impossible; a person who filled nothing has not answered and is left out of the ranking and the heat (`waiting`, `counts[0]`).
  - Ranking puts the fewest impossible first, then score, then the earliest date. A window counts as each person's worst day or part (wherever the worst part is in the day). Only several-day polls get a stretch, up to 3 days on each side.
  - Travel: an answer on a day or part the range no longer covers (hidden by an edit) never counts, for a whole travel day or half a day with parts. With a whole day, impossible (blank or an old No) on the day before or after makes the person impossible, and each window names the people its travel day makes impossible; a travel day outside the poll's days is not asked and costs nothing. With half a day, the last or first part counts, or else the neighbour day at half weight.
  - With several days, it shows how far the best window stretches and who drops out. The windows in the recap never overlap, and moments rank single parts of a day.
  - Heat gives counts and a score per slot.
  - Suggested dates (D26): around a date ± the flexibility, stretched by the event's length, never before today, at least length + 1 week, always a valid range.
- `server.test.js`: the API through a real HTTP server.
  - Creation: the guide's settings are accepted, and anything else gets 400 with the field named. Each field's own check is tried with a bad value, on creation and on edit (never a 500, nothing stored or recorded).
  - Quota and address: 5 polls per address over a rolling 2 months, counted at creation (deleting does not give one back). IPv6 counts per /64, and `X-Forwarded-For` is trusted only from the proxies.
  - Bodies are JSON only, at most 16 KB, and bad JSON is refused. The 16 KB also stops a streamed body sent without a length: nothing past it is read or stored.
  - People: a name is unique whatever its case, so picking it again means "this is me". There are at most 60 people, rename and remove work, and removing someone keeps their whole line in the change record. A name and a travel time are checked on add and on edit; a rename sends the name alone and keeps the travel time; an edit that changes nothing moves no version and tells no page.
  - A read or write on a poll that does not exist gets 404 `poll_not_found`.
  - Painting: strokes, the period fill, "only blank days", and slots outside the poll are refused. A quick fill with a bad date or weekday mask paints nothing.
  - Settings: anyone can edit them. Days leaving the range are hidden, not deleted. Parts to whole day keeps the worst part, and whole day to parts copies the day; back and forth, answers painted since always win over those kept from an earlier conversion. Every answer a conversion overwrites or removes is kept in the settings change (`replaced`, Q39); changing which parts a parts poll has converts nothing, and a part unticked in Edit poll (its answers hidden) does not count when going to whole days.
  - Every saved change moves the version and the expiry date. A poll without a change for 60 days is deleted with everything in it.
  - Global caps: past the live-poll cap or the database size, creation gets 503.
  - Rate limits per address and per minute (reads and writes): exactly the limit is allowed, then one more per 60/limit seconds.
  - Limits (D10c) at their exact value are accepted: 2 and 21 days, a 100-character title, 2000-character description, 40-character name, 366 days, a stroke of 600 slots.
  - Past the database size, nobody new can be added to a poll (an existing name still answers).
  - Live updates (Server-Sent Events): a page hears every change of its poll and only of its poll. The limits per address, per poll and in total are each enforced (429, logged), and closing a channel frees exactly one place for its address.
  - Pages: the CSP has no inline code, the robots header is noindex, unknown files get 404, unknown methods get 405 (an API route asked with another method too, and `/healthz`).
  - Every answer (pages, API, refusals, static files, `/healthz`) carries each security header by its literal value, and the CSP is exactly the server's, without `unsafe-inline` or `unsafe-eval`. `robots.txt` is `text/plain`, the icon `image/svg+xml` with `nosniff`. `GET //` answers 400 `bad_url`.
  - The request id (AGENTS.md §11): a valid `X-Request-Id` of the caller (1 to 128 safe characters, the first of several) is kept, returned and logged; anything else is replaced by a UUID.
  - An unexpected error answers 500 `internal` and writes one `error` line with the route and the error, with the URL and the poll id hidden.
- `log.test.js`: the JSON log lines (startup with exactly the config names that are set, never a value; the caller's request id on its request line; shutdown, errors, purge at start and again on its timer). No poll id, name, address or query string ever reaches a log. A data directory that cannot be written gives one error line and exit 1.
- `smoke.test.js`: the post-deploy smoke passes its health and page checks on the real server. Against fake servers that each break one rule, the check of that rule fails and the other passes: `/healthz` answering 503 with an ok body, or saying `status` error, `db` unreachable or `index` false; a CSP with `unsafe-inline` or no CSP at all; a title other than `datefinder`; an `X-Robots-Tag` weaker than `noindex, nofollow` (DEPLOY.md §3a); the page answering 500, not served as HTML, or not loading the app's script or style.

## Container smoke (`server/smoke.js`)
`hosh-deploy` runs this argv after every deploy (`POST_DEPLOY`), and CI runs it in the hardened container:
- health with the database answering;
- the page: its title `datefinder`, a CSP without `unsafe-inline`, `X-Robots-Tag: noindex, nofollow` exactly (DEPLOY.md §3a), and the scripts and style it loads;
- a creation refused for a missing title (so the API and its checks run, without using the quota);
- 404 for an unknown poll and its events, no dotfile, 405 for a write on a page;
- a database write that is rolled back.

CI also creates a poll, a person and an answer, restarts the container on the same volume and fails unless all three are still there.

## Visual use cases
Harness: `visual/`.
- `run.sh` starts the image hardened, with a fresh volume. It raises the address quota and the rate limits for the harness only, because every case comes from the same address.
- `shoot.mjs` drives the runner's Chrome over the DevTools protocol, with Node built-ins only. `cdp.mjs` answers the page's `prompt`/`confirm` dialogs, grants the clipboard permission and can hold or refuse requests (`Fetch`).
- `cases.mjs` holds the cases. Each one seeds its own poll through the API with fixed 2027 dates and pins "today" on the page (`localStorage df.today = 2027-01-04`).

Every case runs in a fresh browser profile at **1400, 1024 and 390 px**. Desktops use the mouse; the 390 px phone uses **real touch events**. Each case checks what it did, read back from the server, before the shot is taken. The expiry line and the quota line are masked because they depend on the real date.

Baselines are in `visual/baseline/`, and `chrome.txt` names the Chrome that made them. Locally, `VISUAL_ONLY=P4,G7` runs only some cases. A wanted visual change is announced in the PR, which updates the baselines (`bash visual/run.sh <image> --update`, or from the CI log with `node visual/from-log.mjs`).

| Id | Use case | How it is reached | Also checked |
|---|---|---|---|
| H1-home | home page (light and dark) | open `/` | |
| H2-home-french | the app in French | the language button | page in French, choice remembered |
| H3-my-polls | my polls on this device | open two polls, then `/`; open one from the list; × on the other | both listed, last seen first; the link opens the poll; × forgets it on this device only (the poll stays on the server) |
| N1-guide-kind | creator guide, first step: what kind of event | "Create a poll" | |
| N2-guide-when | dates and length for "several days" | pick Several days, + | 3 days by default, + adds one |
| N3-guide-travel | travel question for a weekend | pick Weekend, Next, Back, Next, Whole day | Back returns to the dates and Next comes back; starts on half a day, the choice changes |
| N4-guide-title-missing | creating without a title | pick A moment, Next, Create | a moment offers 4 parts and skips travel; error shown, nothing created |
| N5-guide-created | a poll created by the guide | A day, Change dates, dates, title, description, Create | "any time soon" suggests today → +3 months with the dates folded; the poll page opens with the deletion warning; settings stored as chosen |
| N6-guide-around | suggested dates around a date (D26) | Several days, + +, Around a date 15 Jul 2027, give or take 2 weeks, −, Change dates, a hand-set end, +, −, 2 months, Create | the suggestion follows the date, the flexibility and the length; a hand-set date is kept until another choice, also through a length change; the stored range is the suggestion |
| N7-guide-options | the guide's and Edit poll's settings | Weekend, Long weekends too, Change dates, 6 months, 12 months, Next month, Create; Several days, Day and evening, untick Evening, untick Sat and Sun, Create; Edit, 3 months, untick Wed, Whole days, Save | each quick range sets the guide's date fields (+182, +363, +30 days); each poll read back from the server: `longWeekend: true` and the one-month range; `precision: half`, `parts: d`, `weekdays: 1111100`; after the edit a 3-month range from today, `weekdays: 1101100`, whole days |
| P1-picker | "who are you" on a poll (light and dark) | open a poll with 6 people as Ana, then "change" next to my name | back to the 6 names; the page forgets who I was |
| P2-new-person | a new person | type a name, add | fills at once; same name in another case = same person |
| P3-me | my own calendar (light and dark) | open a poll, pick Ana in "Who are you?" | Ana's 84 days, brush on Available; the page remembers Ana; no new person is created; the brushes are Available, Maybe, If needed, Eraser (no "No"), and a line says a blank counts as "can't"; a whole-day poll has no moment button, band legend or "voting for" line; the bar ends with Cancel and Send, both off (no quick fill, no undo); Ana has answered, so no line above the bar and no dot on the tab |
| P4-paint | filling by hand | (Farid filled nothing) tap with Maybe, then Send; horizontal drag with Available (its save's answer held 300 ms, then 1 s for a tap while Zed is added through the API; then a brush held down while Yann is added, so the live update of our own save comes first, as on a slow phone); tap a start + long-press an end with If needed, Send; tap with the eraser, Send; the announcement of our own save replayed AFTER its answer, then a newer one | the first-visit line "Tap the dates you can make." with the long-press tip; a tap shows at once but is not sent: "1 date not sent yet", "Send (1)", Cancel on, a dot on the Fill tab; after Send the server has it and the line says "Your answers are sent."; each change read back from the server; a drag puts 4 dates in the draft, the period 10; a late announcement of our own save rebuilds nothing, a newer version is loaded; the page renders only twice for its own Send (sending, sent), never again (a tap right after would lose its button), but a person added by someone else during the save shows up once it is answered; a person added while a finger holds a brush shows only after release, and the held tap still picks the brush; the period is drawn |
| P5-draft | the draft (owner, 2026-12-21) | Farid taps 9 and 11 Jan; Zed is added through the API; leave the page and come back; Cancel; tap 9 Jan, change to Ana, back to Farid; Send; then a 3-day draft for the shot | "2 dates not sent yet" with its help line; the recap and Everyone do not count the draft; Zed shows at once and the draft stays; the draft is still there after leaving the page and nothing was sent; Cancel drops it (days blank, both buttons off, nothing left in the browser, the first-visit line back); Ana does not see Farid's draft, Farid gets it back; after Send the server has 9 Jan only and Everyone counts it; the shot reads "3 dates not sent yet" and "Send (3)" |
| P6-old-no-draft | an old No and the draft, in French | an old "No" on 12 Jan through the API (Farid has a travel choice: long in French); erase 12 Jan; Maybe on 12 and 13 Jan; erase 13 Jan; Valider | the old No is drawn blank and Farid gets no first-visit line; the page fits the screen (the French travel choice made it scroll sideways at 390 px); erasing it is no change (Valider stays off); "2 dates pas encore envoyées", "Valider (2)", "Annuler"; a day painted back as sent leaves the draft ("1 date pas encore envoyée"); the server has 12 Jan Maybe; "Vos dispos sont envoyées." with its help line |
| P9-draft-edges | the draft when things go wrong | (Ana's 20, 22, 23, 24, 26, 27 and 28 Jan and 25 Mar blanked first) Farid taps 13 and 14 Jan, Send answered 503, then Send; Maybe on 20 Jan, Send with its answer held 5 s, during it If needed on 20 and 21 Jan; Send again, during it change to Ana and paint 20 Jan; the same day sent for Ana through the API; Ana taps 27 Jan and 25 Mar, the poll's end moves to 28 Feb; Ana sends, then Maybe on 22 Jan, Send held 3 s, during it the eraser on 22 Jan; Maybe on 23 and 24 Jan, Send answered 503 after 3 s, during it Maybe on 23 Jan again and If needed on 24 Jan; Maybe on 26 Jan, Send answered 503 after 3 s, during it Maybe on 26 Jan again and Farid picked, then Ana again; Maybe on 28 Jan, Send held 2.5 s, during it the logo, then back to the poll | a failed send says "Could not save", keeps the draft (line, Send on, kept in the browser), and Send again sends it; during a send the bar is aria-busy with both buttons off; a day painted again during a send stays in the draft (20 Jan shows If needed, the browser keeps 20 and 21) while the server has the Maybe; Ana's paint lands while Farid's send is on its way and Farid's send does not touch her draft; a draft day the server already holds leaves the draft (and the browser); a day that leaves the poll leaves the draft (and the browser); a paint during a send is compared with what is on its way: erasing the Maybe being sent is a change (the draft keeps 22 Jan blank, Send then blanks it on the server), and when that send fails the day painted again with the same Maybe comes back into the draft (and the browser) while the day painted If needed keeps If needed; a failed send puts its day back into the sender's stored draft even when another person is picked meanwhile; a send answered after the page was left draws nothing over the home page, and back on the poll the day shows as sent |
| P7-rename-remove | rename myself, remove someone | Rename then Cancel; Rename in my bar (prompt); Table, Emma, Remove this person (confirm) | Cancel sends nothing and shows no error; the prompt offers my name; the new name is saved alone (my travel time stays); the removal is confirmed first, naming Emma, and she is gone on the server and on the page |
| P8-no-live | the live channel refused (D23) | `/events` answered 429; someone adds a person; I tap a day and Send; someone adds another | nothing heard at first; our save's answer shows the poll moved on, so the page loads it at once; the next change shows within 35 s by the 30 s polling alone |
| G1-everyone | the group's calendar (light and dark) | Everyone tab | best windows marked, 5 in the recap; "Not answered yet: Farid" under it; the legend reads Available, Maybe, If needed, "Blank = can't make it" |
| G2-day-detail | who is free on a day | tap a day that has both people free and people who can't, close; tap Sat 9 Jan | names under each status; someone who answered and left the day blank is under "Can't"; Farid (filled nothing) is alone in "Not answered yet", never in "Can't" |
| G3-window-detail | a window of the recap | tap a chip that shows "Can't: n", close; tap the first chip | the first sheet lists the n who can't under "Can't"; the second names the same window as its chip |
| G4-table | the table (light and dark) | Table tab | 6 rows x 84 days; only Farid's row (filled nothing) is marked not answered, his name titled "Not answered yet" |
| G5-fill-as-other | acting for someone else | a name in the table, Fill as Chloé, tap a day, Send | the sheet opens; this device fills as Chloé; the tap lands on Chloé's answers on the server |
| G6-empty-poll | a poll nobody answered | Ana and Bo joined but filled nothing; open it, Everyone, back to Fill | "No answers yet"; on Everyone all 84 days are hatched (no colour, no red dot: nothing is impossible before someone answers); the picker offers the 2 names |
| G7-live | live update | another device saves a fill | the page updates without a reload |
| G8-travel-no | a travel day that makes someone impossible (D13) | tap the first window of a poll with a whole travel day; Ana filled only 3–4 March, the rest blank | the detail says "Travel day impossible for Ana" |
| G9-window-stretch | a best window that can last longer (D13) | 2 days wanted, both free 12–15 Jan (Bo's 16th saved as an old "No", his 11th blank); tap the first window | "Can stretch to 4 days for all 2 (Tue 12 Jan → Fri 15 Jan)", and who drops out on each side |
| D1-parts | moments of the day (light and dark) | a moment poll (afternoon, evening, night), each paint followed by Send: tap a day; Moment button → Night, open it again and pick Night; tap the TOP of a day with If needed; tap a start and long-press an end; Moment → Whole day, tap a day; Moment → Night for the shot | Bo filled nothing: "Pick a moment, then tap the dates you can make."; the header says "We're voting for: the afternoon, the evening and the night" and the legend names the bands top to bottom; a tap paints every moment; the sheet offers Whole day + only the poll's 3 moments; the button and legend then say Night (bottom band), the legend's small disc lights only the night, and the other bands are dimmed; opened again, only Night is aria-pressed; the tap and the period paint only the nights; back on Whole day a tap paints every moment |
| D2-parts-everyone | best moment with parts | Everyone tab | the best moment is an evening |
| D3-moment-sheet | choosing the moment to fill, in French | an afternoon + evening poll with a description, open in French, tap Moment | "On vote pour : l'après-midi et la soirée" under the title and BEFORE the description; the band legend; the sheet "Quel moment remplir ?" offers Toute la journée / Après-midi / Soirée with where each band is |
| D4-moments-edited | the poll's moments change while one is picked; one moment only; an old No on a moment | Bo has 20 Jan afternoon Available and night saved as an old No; Fill, Table, Fill; pick Evening, open Everyone, back to Fill; Bo saves 5 Jan from another device; the poll drops the night then gets it back; tap 14 Jan; pick Night, the poll loses the night (another device); tap a day; pick Evening, the poll keeps only the evening; tap a day; the poll gets the afternoon back | the old No is drawn blank in Fill (bands s1, s0, s0) and in the Table (no red cell); Everyone's legend still names every band, Fill's says "Evening (band 2)"; the live update and the edit that keeps the evening leave Evening picked, and the tap paints only 14 Jan's evening; after the edit that removes the night the button is back on Whole day, nothing is dimmed, a tap paints afternoon and evening; a 1-moment poll has no Moment button and no band legend, says "We're voting for: the evening", and a tap paints the evening; back to 2 moments, the button reads Whole day and nothing is dimmed |
| E1-edit | editing the poll | Edit, a title, Cancel; Edit, new title, Save | Cancel saves nothing and the form forgets the typed title; the new title is shown and saved; the form shows the poll |
| E2-my-travel | my own travel time | the travel select in my bar | saved for that person |
| E3-not-found | a poll that does not exist (expired or wrong link) | open a made-up id | the message |
| E4-expiry-share | the 14-day warning, Copy the link | a poll far in the future, "today" pinned 50 days after its last change; Copy the link | the warning shows (the line itself stays masked: it holds the real date); the poll's address is in the clipboard, "Link copied" |

These cases are also the tests of the page itself (`web/js/app.js` has no other test): each one
fails on a wrong state before any picture is compared.

Not covered yet:
- the long press on a real phone (the touch events are emulated);
- the share sheet of a phone (`navigator.clipboard` is used; when it fails, a prompt with the link is the fallback, not tested).
- in the full-page shots of the Fill tab, at every width (1400, 1024 and 390 px), the brush bar (fixed at the bottom of the window) is drawn over part of the calendar (the last week of each month on wide screens, a week of the grid on a phone), so those days are never compared pixel by pixel. The page itself leaves 110 px under the bar, so a visitor scrolls past it. The functional checks still read those days back from the server.
- a 500 after the answer's headers were already sent (the connection is then cut): no route can fail that late in a test.

## Logs
JSON lines on stdout (hosh-management AGENTS.md section 11): `ts`, `level`, `service` ("datefinder"),
`version`, `event`, `msg`.
- Lifecycle: one `startup` line (port, config names, counts) and one `shutdown` line. Each cleanup writes `purge_start` and `purge_done` (duration and how many polls were deleted).
- At info: `poll_created` (kind only), `quota_reached`, `capacity_reached`, `rate_limited`, `sse_refused`; any 5xx at error.
- Never logged: a poll id, a name, an address or a query string. Requests are not logged at info (2xx and 4xx at debug, a request over 1 s at warn), and `/healthz` and the event streams only at debug unless they fail (a 503 from `/healthz` is an error). Tested in `server.test.js`.
- Level: `APP_LOG_LEVEL`, default `info`.
