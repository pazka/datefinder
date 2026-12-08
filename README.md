# datefinder

Find the date that works for a group: everyone marks the days they are **Available**, **Maybe**,
**If needed** or **No** on a calendar, and the page ranks the best dates. Made for phones first.
Live at **https://datefinder.hosh.it** (once v0.1.0 is installed on the hosh.it box).

- **No account.** Whoever has the poll link can answer, add people and edit the poll.
- **Creator guide**: a moment (parts of a day), one day, a weekend or several days. Travel time can be planned for everyone, and each person can change their own.
- **Fill fast**: brush a status, tap or drag across days, long-press to fill a whole period. Quick fills cover all weekends or every blank day, and there is undo.
- **See the group**: a heat calendar, a table of people × days, and the best dates (with how far a trip can stretch).
- **Live**: open pages update by themselves (Server-Sent Events).
- **Limits**: 5 polls per address over 2 months. A poll is deleted after 60 days without a change, with a warning 14 days before.
- English / French, dark mode following the system.

Spec and decisions: `BRIEF.md`. Tests and use cases: `TESTING.md`. Box install and checks: `DEPLOY.md`.

## Run it
Node 26, no dependency to install (`node:sqlite` is built in):

```sh
APP_DATA_DIR=./data APP_PORT=8000 node server/main.js   # http://localhost:8000
node --test "test/*.test.js"
```

Layout: `web/` is the page (no bundler; `js/model.js` holds the dates and ranking, shared with the server).
`server/` holds the API, SQLite store, limits, live updates and logs, and `test/` the unit tests.
`visual/` is the visual regression harness.
