# findadate: brief (DRAFT, being decided with the owner)

Site: **https://findadate.hosh.it**. Repo: `pazka/findadate` (public, from `pazka/hosh-app-template`).
Owner: Alexandre (pazka). Status: design interview in progress (started 2026-12-08). Nothing is built yet.

## Purpose
A group finds when to meet. A creator opens a poll with a title and a description, shares the link,
and everyone marks their availability on a calendar. The site shows who is there and which dates
are most likely to work. Filling the calendar must be fast on a phone.

## Decided (owner, 2026-12-08)
| # | Topic | Decision |
|---|---|---|
| D1 | Repo | `pazka/findadate` → `findadate.hosh.it`, standard box app (one container, SQLite in `/data`, `hosh-deploy`). |
| D2 | Stack | Node 26 with built-in `node:sqlite`; plain HTML/CSS/JS in the browser; **no third-party dependency**. |
| D3 | Statuses | 🟢 Available · 🟡 Maybe · 🟠 If needed (not ideal, but I can make the effort if it is the only date) · 🔴 No. A day nobody touched is **not filled in** (grey hatching), never "No". |
| D4 | Range | Creator picks a start and end date (default next 3 months, max 12) and can limit to some weekdays. The months scroll like the reference leave-request calendar. |
| D5 | Precision | Set by the creator per poll: whole day, or parts of the day (morning, afternoon, evening, night). Details: open question. |
| D6 | Event kinds | The creator meets people for a moment, a day, a weekend or a multi-day event; the length matters for the recap. A **creator guide** helps set up the poll from the kind of event. Travel time per person must be part of the planning (open question). |
| D7 | Identity | No accounts, no tokens for participants. A participant picks or types their own name. **Anyone can overwrite anyone's answers.** Call to action: "Fill availabilities". |
| D8 | Visibility | Poll reachable only by its unguessable link; `noindex`; no directory. Data stored on the server. |
| D9 | Abuse | At most **5 polls created per IP over a rolling 2 months** (one constant, used everywhere). Strong limits against spam and overload (body size, caps, rate limits): details open. |
| D10 | Cleanup | A poll is deleted after **60 days without a saved change** (answer or edit). A warning shows on the poll **14 days before** deletion. **Any user can export** the poll's data to Excel. |
| D11 | Filling | **Brush** model: thumb bar with 4 statuses + eraser; tap or drag to paint; tap start + long-press end paints a period; quick fills (all weekends, all weekdays, all remaining blanks); each stroke saves; undo one stroke. |
| D12 | Seeing | Two modes on one calendar: **Me** and **Everyone** (per-day status shares, best windows highlighted, tap a day for names per status). A recap strip lists the top 3-5 windows; tapping one jumps to it. |
| D13 | Ranking | Per window: fewest **No**, then score Available 1 / Maybe 0.6 / If needed 0.3, then fewest blanks. A window counts as its worst day per person. A "No" pushes a window down but never hides it; the No count shows in red. |
| D14 | Guide me | Built as an **experimental** mode: no-go days first, then weekends, then weekdays, then the days already best for the group. |
| D15 | Look | Colourful but efficient: flat saturated colour, no outlined rounded cards, no shadows, filled circles for days, hatching for blanks, large touch targets. **Dark mode follows the system setting.** |
| D16 | Language | English and French, switchable in the app, translations in the app. |
| D17 | Holidays | Not shown. |

## Open questions
See the interview log in the session; answers are copied here as they come.

## Facts found
- `pazka/hosh-app-template` is still empty (its content waits for QA of `pazka/hosh-migration#7`): the box files
  will come from `pazka/hosh-migration` `templates/new-project/` (`scripts/new-project.sh`), as for earlier apps.
- The automatic new-project flow (hub AGENTS.md §12, #43) is decided but not enabled: the first install
  is the manual path (box session + owner sudo window).
