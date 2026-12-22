# datefinder: brief (DRAFT, being decided with the owner)

Site: **https://datefinder.hosh.it**. Repo: `pazka/datefinder` (renamed from `pazka/findadate`) (public, from `pazka/hosh-app-template`).
Owner: Alexandre (pazka). Status: design interview in progress (started 2026-12-08). Nothing is built yet.

## Purpose
A group finds when to meet. A creator opens a poll with a title and a description, shares the link,
and everyone marks their availability on a calendar. The site shows who is there and which dates
are most likely to work. Filling the calendar must be fast on a phone.

## Decided (owner, 2026-12-08)
| # | Topic | Decision |
|---|---|---|
| D1 | Repo | `pazka/datefinder` → `datefinder.hosh.it` (owner, round 3), standard box app (one container, SQLite in `/data`, `hosh-deploy`). |
| D2 | Stack | Node 26 with built-in `node:sqlite`; plain HTML/CSS/JS in the browser; **no third-party dependency**. |
| D3 | Statuses | 🟢 Available · 🟡 Maybe · 🟠 If needed (not ideal, but I can make the effort if it is the only date). **Changed by the owner on 2026-12-21: a date left blank is impossible**, so there is no "No" any more. Once a person has filled anything, every slot they left blank (grey hatching) counts as impossible; a person who has filled nothing yet has **not answered** and is left out of the recap. Answers saved as "No" before that day count as impossible. |
| D4 | Range | Creator picks a start and end date (default next 3 months, max 12) and can limit to some weekdays. The months scroll like the reference leave-request calendar. |
| D5 | Precision | Set by the creator per poll: whole day, day / evening, or morning / afternoon / evening / night; parts that do not matter can be unticked. **Every view must stay readable with up to 50 people** (owner, round 2). |
| D6 | Event kinds | Creator guide "What are you organizing?": **a moment**, **a day**, **a weekend**, **several days** (N is a minimum: the event can last longer if people are free longer). Sets the defaults, all editable. |
| D6b | Travel | Creator question "Should we plan for travel time?": yes, half a day / yes, the whole day / no, too short to count. That default applies to everybody; each person can change their own. |
| D7 | Identity | No accounts, no tokens, no admin link. **The poll URL is the only gate**: anyone with it can fill or overwrite anyone's answers and edit the poll's title, description and settings. A participant picks or types their own name. Call to action: "Fill availabilities". |
| D7b | History | Last changes per poll with "restore", in a **dedicated view**, kept out of the main screens. |
| D7c | Live | Updates are pushed by the server (**Server-Sent Events, no WebSocket**). |
| D8 | Visibility | Poll reachable only by its unguessable link; `noindex`; no directory. Data stored on the server. |
| D9 | Abuse | At most **5 polls created per IP over a rolling 2 months** (one constant, used everywhere). Strong limits against spam and overload (body size, caps, rate limits): details open. |
| D10 | Cleanup | A poll is deleted after **60 days without a saved change** (answer or edit). A warning shows on the poll **14 days before** deletion. |
| D10b | Export | Real `.xlsx` (people x days, coloured cells, second sheet with ranked windows) built in the browser with our own code, plus "copy as text" of the top dates. Any user. |
| D10c | Limits | Body <= 16 KB; title <= 100, description <= 2000, name <= 40 characters; <= 60 people per poll; plain text only, links not clickable (copy button); <= 60 saves/min per IP; global caps 5000 live polls and 200 MB database (creation stops, `/healthz` flag); daily purge; logs hold a salted IP hash only. |
| D10d | Closing | The poll can pin the chosen date and be locked; both undoable; pinning counts as activity. |
| D11 | Filling | **Brush** model: thumb bar with 3 statuses + eraser (no "No" since 2026-12-21, D3); on a poll with 2 moments or more, a **Moment** button opens a choice of "Whole day" or one of the poll's moments, and every tap, drag and period then paints only that moment; the poll header says which moments are asked ("We're voting for: the afternoon and the evening", above the description) and a legend names the bands of a day (owner, 2026-12-21); tap or drag to paint; tap start + long-press end paints a period. **Draft, then Validate** (owner, 2026-12-21): painting only changes my draft, kept in this browser per poll and person (leaving the page keeps it); **Validate (n)** sends it (n = days changed), **Cancel** drops it, both off while nothing changed; until then the others, the recap, Everyone and the Table show what was sent, and their changes keep arriving live. A day stays in the draft, and in the browser, until the server has taken it: a send that fails, never answers (writes give up after 20 s) or whose tab closes loses nothing, and whatever is painted on a day while it is on its way is kept as it is (erasing the Maybe being sent is a change); a delivered day leaves the draft only if the draft still holds that status, also when the page was left or another person picked meanwhile, and the page open on that draft shows it at once. One send at a time per poll and person in a tab (Send and Cancel stay off on its pages until it is answered); a draft day the server already holds, or that leaves the poll, leaves the draft. A line above the bar says what to do on a first visit ("Pick a moment, then tap the dates you can make.", plus the long-press tip), how many dates are not sent yet, then that the answers are sent. The quick fills (all weekends, weekdays, blanks) and the step undo are gone; the API still takes a `fill`. |
| D12 | Seeing | **Me** (tab "Me" / "Moi", was "Fill" / "Remplir" until 2026-12-22, owner): my calendar, one filled circle per day (slices for day parts). **Everyone**, readable at 50 people: (1) calendar heat, each day/part coloured by score, small available count, red dot when someone who answered cannot (blank), tap for names per status; on a poll with 2 moments or more, a tap anywhere on a day shows the whole day: a column per moment (heat bar, how many are free), a row per person with their status in each moment, who has not answered across the row (owner, 2026-12-22: no more aiming at the top or the bottom of the circle); (2) table, people x days, sticky names, scrolls both ways. A recap strip on top of both lists the top 3-5 windows; tapping one jumps to it. |
| D13 | Ranking | Per window, over the people who answered: fewest **impossible** (blank, D3), then score Available 1 / Maybe 0.6 / If needed 0.3 (was "fewest No, then score, then fewest blanks" until 2026-12-21). A window counts as its worst day per person. Impossible pushes a window down but never hides it; the count shows in red ("Can't: 2"); who has not answered is named under the recap. "Several days": ranked on the N-day core, each window shows how far it stretches ("can extend to 5 days for 7 of 9 people"), tap for who drops out. Travel: whole day = the day before and after must not be impossible (blank) for that person (Maybe / If needed lower the score); half a day = the evening before and morning after when the poll has parts, else the neighbour days at half weight (impossible there only lowers the score); a travel day outside the poll's days is not asked and costs nothing. Travel days show as a stripe in the table. |
| D14 | Guide me | Built as an **experimental** mode: no-go days first, then weekends, then weekdays, then the days already best for the group. |
| D15 | Look | Colourful but efficient: flat saturated colour, no outlined rounded cards, no shadows, filled circles for days, hatching for blanks, large touch targets. **Dark mode follows the system setting.** |
| D16 | Language | English and French, switchable in the app, translations in the app. |
| D17 | Holidays | Not shown. |
| D18 | Name | Shown name: **datefinder**. |
| D19 | Dates | Plain calendar dates (`2027-03-12`), parts of the day are labels. A **time zone mode** for groups across time zones is a later feature. |
| D20 | Process | No prototype: real build, then iterate with the owner. Owner fast lane (hub AGENTS.md §2b): branch `agent/feat-v1-20261208`, independent QA subagent, merge, release; the first box install needs an owner box session + sudo window. |
| D21 | Edits with answers | Parts → whole day keeps the worst part; whole day → parts copies the status into each part; days leaving the range are hidden, not deleted; every settings change is in the history and can be restored. |
| D22 | Delete a poll | Anyone, with a double confirmation (type the poll's name). Kept 7 days in a trash, restorable by anyone with the link, then gone. |
| D23 | Live limits | SSE: <= 4 connections per IP, 100 per poll, 500 in total; each closes after 10 min and the browser reconnects; past a limit the page polls every 30 s; the server only says "poll X changed". |
| D24 | Look | Direction **colour block**: each zone (header, recap, brush bar) a full-width band of its own strong colour; the calendar on a neutral background so the statuses read. |
| D25 | Scope | **v0.1**: creator guide, brush filling, Me / Everyone (heat + table), recap with extension and travel, live updates, limits, cleanup, EN/FR, dark mode. **v0.2**: Guide me (experimental), history with restore, xlsx export + copy as text, pin / lock, poll trash. Later: time zone mode. |
| D26 | Date bounds (owner, 2026-12-08, in v0.1) | Optional and simpler for simple events: the guide asks the event's length, then **roughly when**: "Any time soon" (today → +3 months) or "Around a date, give or take 1 week / 2 weeks / 1 month / 2 months" (default 2 weeks for a moment or a day, 1 month for a weekend or a trip, 2 months for a trip of 7 days or more). The FROM / TO bounds are **suggested**: around ± flex, the end stretched by the length so a trip starting on the last day still fits, never before today, at least length + 1 week. They stay folded under "Change dates"; dates set by hand win until "Use the suggestion" or another choice. Only FROM / TO are stored. |

## Open questions
See the interview log in the session; answers are copied here as they come.

## Facts found
- `pazka/hosh-app-template` is still empty (its content waits for QA of `pazka/hosh-migration#7`): the box files
  will come from `pazka/hosh-migration` `templates/new-project/` (`scripts/new-project.sh`), as for earlier apps.
- The automatic new-project flow (hub AGENTS.md §12, #43) is decided but not enabled: the first install
  is the manual path (box session + owner sudo window).
