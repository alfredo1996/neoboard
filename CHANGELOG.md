# Changelog

All notable changes to NeoBoard are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

NeoBoard versioning resets at **1.0.0**.

> **On versions and tags.** `v1.7.0-rc.1` is the first version tag and the first published `ghcr.io` container image.
> 1.0.0 to 1.6.0 were never tagged or published: each was a release branch consolidated into `dev`, and the date
> beside it, where there is one, is the date of that consolidation.

## [1.10.2] — 2026-12-24 — Interaction fixes

NeoBoard 1.10.2 fixes what an audit of clicks, filters, forms and charts in 1.10.1 turned up, plus some older issues: charts and maps keep your view across refreshes, dependent filters no longer hold old values, clicks on map markers and Sankey nodes work, and leaving with unsaved widget edits asks first. It has no new migrations.

### Added

- **`$param_<name>` works in markdown and embedded-page cards.** Text, links and addresses take the filter's value, dates and lists included. A value cannot add a link, an image or a heading of its own to the card. The widget editor's preview still shows the placeholder, and an embedded page's address cannot be only a parameter (#2723).
- **Links, bold, code and images render inside markdown table cells**, and `\|` prints a pipe instead of splitting the cell (#2796).

### Changed

- **A query that hits the timeout runs once and says so.** The card reads "The query timed out after N s." with a Retry button, instead of running the query again and then blaming the queue (#2781).
- **A form write is not sent twice after a dropped connection or a slow queue.** The API no longer answers 408, which browsers re-send on their own, and a Neo4j write runs in one transaction that the driver does not repeat. When a write may or may not have been saved, the form says so (#2803).
- **Tables with column resizing fit their columns to the content** until you drag an edge; from then on the edge follows the pointer. Double-click, Home or Escape on an edge resets every column (#2789).
- **A gauge takes its palette**, so a saved gauge with one changes colour. Long values and names on gauge, donut, radar and single value wrap, shrink or end in an ellipsis; a very small card can still cut them. The full single value is in its tooltip. A donut with Label Position "Center" no longer prints slice labels over its total (#2792).
- **Vertical Sankey labels stay apart and on the card**, the chart uses the card's full width, and nodes can no longer be dragged (#2786).
- **Zooming a chart moves only its category or time axis**, so points no longer disappear while you zoom (#2777).
- **A new map can be zoomed all the way out**: its Min Zoom is 0 instead of 2, which is also what the editor now shows for a map that never set it (#2782).
- **Edit on a connection is offered only to its owner**, the only one who can save it. Test, Duplicate and Delete are unchanged (#2791).
- **A newer version of an open dashboard is announced by a message that closes itself**, only while the page is open and not for saves made in the same tab. It replaces the banner (#2790).

### Fixed

**Charts and maps**

- **Charts keep their zoom, pan and legend choice across refreshes** and resizes, and an open tooltip stays when the data has not changed. A treemap you drilled into still returns to its overview (#2777).
- **A map keeps the pan and zoom you set across refreshes**, and redraws nothing when the data is the same (#2773). It also fits its card when you come back to its page, and draws no box around a clicked shape (#2782).
- **Threshold colours, axis titles, end labels and reference lines show where they should** on line and bar charts, and stacked values sit inside their own segment (#2778).
- **A line chart uses a time axis only for real dates.** Labels such as `Store 1` no longer give an empty chart, and month numbers no longer show as clock times (#2797).
- **A graph draws the nodes inside lists**, full screen opens the graph you were looking at, and expanding a node no longer recolours the labels (#2788).
- **True/false table columns sort**, and after a refresh a tick stays on its own record, or is cleared if that record changed or is gone (#2789).
- **A Single Value offers CSV export alone**, since PNG and SVG did nothing, and an SVG export has the theme's background, so a dark chart is readable on a white page (#2798).

**Click actions, filters and forms**

- **A click on a map marker or a Sankey node does what its rule says**, a clicked bar is highlighted, and a country with no data no longer sets the filter (#2783).
- **A dependent filter is cleared when its parent changes**, even if its page was never opened. A click action that sets both keeps both (#2780).
- **A form with a number range can be submitted again** without touching the range. After a submit, with Reset on Success on, fields go back to the dashboard's current values. A cascading form shows its success message, and a relative date also sends its start and end as `param_<name>_from` and `param_<name>_to` (#2779).
- **A waiting card names the filter to pick**, Refresh starts a Manual Run card, and Test query in the Widget Library says which values a query needs instead of reporting a failure (#2799).
- **The date range calendar stays on screen**, a hovered month stays readable, and a long chip fits its field (#2787).

**Editing**

- **Leaving with unsaved widget edits asks first**, on Back and reload too. Cmd/Ctrl+S no longer saves the dashboard without them while the widget editor is open. A refused new dashboard or Public access change says why (#2790).
- **Number fields in widget rules keep what you type**, the open settings section is marked, and a long query error stays inside its box (#2794).
- **A long dropdown list in the widget editor scrolls** with the wheel, the trackpad and touch (#2774).
- **The Build window keeps its layout when it shows the query**, shows table names without the schema they all share, so they can be told apart on the map, and no longer shows an old run time (#2784). Relationship names on its map can be clicked (#2788).
- **On the Model page, Enter saves a name and Escape cancels it**, a connection's Model link opens at its section, and going back from an import preview keeps the file you chose (#2793).
- **The connection dialog never shows an old test result or error** (#2791).

**NeoDash import**

- **An imported query that passes parameters to an APOC sub-query works**: the parameter map's key is renamed with the parameter (#2750).
- **An imported parameter saved as `{}` or as a date no longer shows `[object Object]`**, and its widgets load on first open. A saved date and time keeps only its date, and the import report says so (#2751).

**Administration, accessibility and docs**

- **An API key cannot be created already expired**, a user form you close forgets what was typed, and long names wrap in confirmations (#2795).
- **Every dropdown, and the search box inside it, has a name for screen readers** (#1676).
- **A relative time such as "5m ago" updates as soon as its date changes** (#1291).
- **The Quick start works on a fresh clone**, and the docs pages that described an older app match it again (#2785).

### Upgrading

- No new migrations: nothing to run. The Helm chart's `appVersion` is 1.10.2.
- **API clients:** no NeoBoard error answers 408 or `REQUEST_TIMEOUT` any more. A query that hits its timeout answers 504 `QUERY_TIMEOUT`, without `Retry-After`. What used to be a 408 for a queue timeout or a temporary connector failure is now a 503 `SERVICE_UNAVAILABLE`, with `details.reason` `queue_timeout` or `transient`. A model provider timeout answers 504 `PROVIDER_TIMEOUT`. Alerts on 5xx responses will now count these (#2781, #2803). A Neo4j statement the role may not run, and a PostgreSQL `RAISE EXCEPTION` without its own `ERRCODE`, answer 422 instead of 500 (#2803). `POST /api/keys` refuses an `expiresAt` that is not in the future with a 400 (#2795).
- A Neo4j form write that meets a deadlock or a cluster leader change now fails with a message instead of being tried again by the driver (#2803).
- A dashboard already imported from NeoDash keeps its old queries and defaults. Import it again to get the fixes (#2750, #2751).
- A markdown card or embedded-page address that already contains the text `$param_<name>` now takes the filter's value there. When a parameter is the start of a link or image address in a markdown card, whoever shares a link to the dashboard chooses that address. Write the site's own address in the card, ending in `/`, and put the parameter after it: `https://example.com/$param_page` (#2723).
- A click rule on a map that uses a column named `id` or `label` now gets that column's value, not the marker's index or text (#2783).
- A saved map keeps its stored Min Zoom. If it is 2, set it to 0 to zoom out further (#2782).

## [1.10.1] — 2026-12-22 — Chart polish and filter fixes

NeoBoard 1.10.1 is the polish release after 1.10: charts read the same way in light and dark, the filter bar shows the right label sooner, a PostgreSQL Model reaches every schema the role can read, and the one-line installer and CLI say what they need. It has no new migrations.

### Added

- **The date selectors speak Italian on an Italian dashboard.** Their empty text, the range picker's placeholders, the year row and the presets follow the dashboard's language, with Italian as the first besides English (#2668).
- **A migration leaves a trace.** A successful migration says how many it applied, in the log at boot (`migrations_applied`), from `npm run db:migrate` and from `neoboard db migrate`, instead of staying silent (#2565).

### Changed

- **A PostgreSQL Model lists every schema the role can read.** A table outside `public` reaches the Model, Build and Describe, named `schema.table`, and Build quotes the two parts separately. System schemas stay out, and so do tables an extension owns and inheritance children (for example Timescale chunks); the parent table stays. Column-level `SELECT` still lists only the granted columns (#2718).
- **Gauge decimals follow the value.** The gauge prints the value's own decimals, as Single Value does, so `95` is no longer `95.0`. A new Decimal Places option sets a fixed number of places when you want one (#2712).
- **Sankey nodes and flows take palette colours** instead of one grey, and the widget's palette setting now applies to them (#2700).
- **The sunburst's outer rings are quieter steps of their parent's hue.** On a dark card the children were brown; they are now pale steps of the parent's colour in both themes, at every depth (#2703).
- **Empty and error states look the same on every chart.** The render-error overlay, the map's No data and the empty state share one look (#2704).
- **Chart type and colour are consistent.** Axis titles are muted 12px regular like the tick labels (#2706). The gauge figure and the donut centre use the theme's font, ink and weight (#2707).
- **Choropleth colours read at both ends.** On the light map the no-data regions are a clearer grey (#2713); on the dark map the lowest values no longer sink into the dark card (#2710). In light a custom colour ramp stays exactly as set; in dark its lowest end is lifted until it clears the no-data grey by 2:1 (was 1.5:1).
- **Component defaults with no effect on a dashboard.** The line chart's area default (#2702) and Single Value's own error and loading card (#2704) change what Storybook shows; a dashboard line chart still fills only with Fill Area on.
- **A graph node with no label is drawn in the theme's neutral grey**, not the graph library's yellow (#2711).

### Fixed

- **A filter chip shows the option's label, not the raw value.** This holds even for a selector whose page is not open yet, and a table click shows the selector option's label, with the clicked text only as a fallback until the label query answers. After a click that navigates, the label is asked for first, ahead of cards still queued on the page you left; a card already running can still delay it (#2655, #2733).
- **The date range selector stays open until the second day is clicked**, so a range no longer takes two openings (#2652).
- **Test Seed Query runs while an optional parent filter is empty**, as the dashboard does (#2694).
- **A widget on another database is not offered the default database's names.** The query editor's autocomplete and concept suggestions keep only the language's keywords there, and the MCP `get_schema` answer carries `scope: "default database"` to say which database it describes (#2686).
- **A NeoDash "set page" action opens the imported page it names.** A page that matches nothing is dropped with a note in the import report, and an imported navigate action no longer points at a page that does not exist (#2637).
- **Date labels on a time axis no longer run into each other** (#2705).
- **Chart labels stay inside their slice and apart from each other** in pie, sunburst, Sankey and choropleth; a label that does not fit its arc is cut with an ellipsis instead of hidden (#2708).
- **A horizontal bar chart lists the rows top-down**, in the query's order (#2709).
- **A long email in the Sharing panel is clipped before the role select**, so it no longer runs under it (#1776).
- **The one-line installer stops before downloading when Docker Compose is older than 2.3**, with the same 2.3 requirement `neoboard doctor` checks, instead of failing later at setup (#2611).
- **`install.sh` leaves a clone clean**, so the next `git pull` or checkout of a newer release works (#2614).
- **`neoboard status` on a one-line install shows its version** and no false "no journal found" migrations line (#2617).
- **`neoboard demo seed`, `list` and `reset` on a one-line install say they need a checkout**, as the other checkout-only commands do, instead of a module error (#2762). The Tour page and the CLI reference say the same for `demo`, `dev`, `plugin` and `db seed` (#2619).

### Upgrading

- No new migrations: nothing to run. The Helm chart's `appVersion` is 1.10.1.
- A PostgreSQL Model now names a table outside `public` as `schema.table`, and a `public` table whose name contains `.` or `"` is written in quotes. A saved Build pick or Model description keyed on the old bare name stops matching for that table: pick or describe it once more. The Model also no longer lists tables an extension owns in `public` (for example PostGIS's `spatial_ref_sys`), inheritance children in `public`, and tables or columns the role can only `INSERT`, `UPDATE` or `REFERENCES`; a saved pick or description on one of those goes with it (#2718).
- The one-line installer needs Docker Compose 2.3 or later and stops before downloading when it is older; the CLI already asked for it in `neoboard doctor` (#2611).
- An `install.sh` run from a clone now uses `npm ci`, so it no longer rewrites `package-lock.json` (#2614). If an earlier run left that file modified, `git checkout package-lock.json` before the next `git pull`.
- On a one-line install, `neoboard demo`, `neoboard demo seed`, `list` and `reset`, `dev`, `plugin` and `db seed` need a checkout of the source (#2762, #2619).

## [1.10.0] — 2026-12-18 — Build, Describe and assistants

NeoBoard 1.10 writes a widget's query for you, from picks on a map of your data (Build) or from a sentence (Describe), and lets an assistant read your dashboards over a read-only MCP server. It also brings a pinned filter bar with clearer selectors, a more faithful NeoDash import, dashboard tags and live system settings.

### Added

- **A table cell holding a web, mail or phone address is a link.** A whole `http`, `https`, `mailto` or `tel` value opens in a new tab, with nothing to set up; a column with a click action keeps its action (#2630).
- **A workspace model provider.** An admin sets the model provider in Settings; the server can complete a prompt with it. Describe uses it (#2417, #2418).
- **Describe, in the widget editor.** Describe the chart you want and a query is written into the editor. Describe never runs it: you read it, then run it yourself (#2418).
- **A read-only MCP server at `/api/mcp`.** An assistant with an API key reads dashboards, connections and a connection's model, and runs read-only queries. Every tool is read-only (#1694). A tool manager can also publish a saved query as a tool the assistant can call (#2419).
- **The connection's model in the widget editor.** The model sits beside the query, and a click inserts a name at the cursor. A single server read returns the model ready for a prompt, without hidden or unverified terms (#1693, #2574).
- **A query-builder API.** `/api/query-builder` turns picks into query text on both connectors through one route (#1696).
- **A Build window in the widget editor.** Build opens the connection's Model as a graph: click an entity, then the relationships to follow (up to three), pick a measure, a group and filters, and the chart draws beside the picks. "Use this query" writes the text into the editor; it is never run by itself (#2664).
- **The demo seeds a Movies model and a Model Layer dashboard.** `neoboard demo` writes names, descriptions, hidden id columns and the Person and Movie concepts across both Movies connections, and a Model Layer dashboard that uses them; `neoboard demo reset` removes them (#2600).
- **Dashboard tags.** Dashboards carry tags and the list filters by one. Rename becomes Edit details (#1692).
- **Live system settings.** An admin sets query caps, sign-up and the log level in Settings → System; the environment variable stays the pinnable default (#2416).
- **Table click actions read another column.** A click action takes its value from another column of the row, and a table can hide saved columns. A click runs every rule on its column, and a NeoDash import keeps them all (#2624, #2649).
- **Filters.** The dashboard's page tabs and filter bar stay pinned, and the bar shows a chip for every selector. Clicking an active filter opens its selector in place (#2625, #2626). The date selectors have month and year menus and can stop at a month or a year, and their dates follow the dashboard's language (#2646, #2629). An empty selector can mean no filter, so its widgets run with null instead of waiting (#2628).

### Fixed

- **An imported NeoDash selector with an empty default means "all".** Its default is `""` or `[]`, so the selector is optional and, while empty, sends that value, the one its queries test for; its widgets run on first open instead of waiting. Selectors made in NeoBoard still send `null` (#2683).
- **An imported NeoDash text or iframe report shows its content** in the dashboard and in the widget editor, instead of a blank card (#2681).
- **An imported NeoDash selector lists its options and sets its parameter.** Its query becomes the seed query (`$input` is the typed text), a query reading one other parameter makes it a cascade, and a seed query is sent every `$param_` value it reads, a multi-select as a list. The generated Filters page no longer repeats a parameter a selector of the dashboard already sets (#2682).
- **Switching page starts the new page at the top** (#2623).
- **Running a newer release's one-line installer upgrades the install**: the binary and the recorded image move to that release, and an older script refuses to move a newer install back (#2676).
- **A selector's list says "Loading…" while its options query runs**, in the dropdown and in a filter's popover, instead of showing nothing or "No options found." (#2675).
- **A grouped table keeps its groups when its rows refresh** (#2634).
- **An imported NeoDash table action is clickable on its field column only** and sets the value column (#2631).
- **A widget on its own database is no longer offered the default database's Model**: the Model pane says whose it is, and Build and Describe stay visible, greyed, with the reason (#2665).
- **Selectors in a titled card draw no label line**, so a row of cards lines up (#2645).

### Upgrading

- Migrations 0011 (settings), 0012 (dashboard tags), 0013 (model provider) and 0014 (MCP tools) run on boot when `MIGRATE_ON_START` is `1` or `true`, which the image, the production compose files and the Helm chart set by default. Running from source does not set it: use `npm run db:migrate`.
- Settings → System lets an admin override an environment variable from the UI: a saved value wins over the environment, so `REGISTRATION_ENABLED=false` can now be switched back on there. To pin a value, list its variable in `SETTINGS_LOCKED`, comma-separated (`SETTINGS_LOCKED=REGISTRATION_ENABLED,LOG_LEVEL`); a locked key keeps the environment value (#2416).
- Every existing `nb_` API key now also reaches `/api/mcp`, with the role of the user who owns it. Per-key scopes come later (#909). Revoke a key you do not want an assistant to use.
- Describe sends the connection's model (its names, types, keys and descriptions, never rows) and your sentence to the model provider an admin sets in Settings. That is an outside service unless the provider is local. With no provider set, nothing is sent (#2418).
- Publishing a saved query as an MCP tool needs the new per-user **manage tools** permission (migration 0014). It is off for creators by default; admins always have it (#2419).

## [1.9.2] — 2026-12-04 — One-line install, undo and dashboard locale

A small release on 1.9.1: NeoBoard installs with one line and no clone, edit mode has undo and redo, and a dashboard sets how its numbers and dates read.

### Added

- **One-line install.** `curl -fsSL https://github.com/alfredo1996/neoboard/releases/latest/download/install.sh | sh` installs the `neoboard` command and starts NeoBoard at `http://localhost:3000`. It needs only Docker with Compose 2.3 or later, on x64 or arm64 Linux (glibc) or macOS (on Windows, inside WSL2): no clone and no Node.js. The script checks the downloaded binary against the release's `SHA256SUMS`, never uses sudo, and never rewrites the secrets in an existing `.env`. Set `NEOBOARD_VERSION` on the `sh` side of the pipe to pick a release, 1.9.2 or later (#1314).
- **Undo and redo in edit mode.** Every layout change can be stepped back and forward, with the toolbar's Undo and Redo buttons or `Cmd/Ctrl + Z` and `Cmd/Ctrl + Shift + Z`, up to 50 steps. Undo still works after Save (#2353).
- **A dashboard sets its own locale.** In edit mode, **Dashboard settings** has a **Numbers and dates** choice: English (US), English (UK), Italiano, Deutsch, Français or Español. Every reader sees numbers, percents, compact figures and the month names on time axes in that format, whatever their browser's language. A dashboard with no setting reads as English (US), as before (#2483).

### Changed

- **The CLI's full stack publishes PostgreSQL and Neo4j on `127.0.0.1` only.** `docker-compose.full.yml` no longer binds the two databases to every interface of the host (#1314).
- **`neoboard doctor` asks for Docker Compose 2.3 or later**, the first version that reads a compose file's project name (#2599).

### Removed

- **The single value's in-card Title option.** The widget header is its one title. A title saved in that option is no longer shown: put the text in the widget's title (#2287).

### Fixed

- **`neoboard demo`, `setup --full` and `stop` leave other Docker stacks alone.** The CLI's stack is now its own Compose project, `neoboard`. Before, it took its folder's name, `docker`, so it could recreate or remove the containers of any other stack kept in a folder of that name (#2599).
- **Migrations in Docker mode go to the stack the CLI started.** `neoboard demo`, `start`, `db migrate` and `db reset` use the configured PostgreSQL port, not the one `app/.env.local` recorded at setup (#2598).

### Upgrading

- The first `neoboard start`, `setup` or `demo` after upgrading removes the CLI's database containers from the old `docker` project and recreates them under `neoboard`; `neoboard stop` only removes them. A running `neoboard-app` is replaced by `start --full`, `setup --full` or `demo`, or removed by `stop`. After a plain `neoboard start` the app container from before the upgrade is connected to the new network, so it keeps reaching the databases; if that connection fails, `start` says so and names `start --full`. The data volumes keep their names, so the data is kept. Until that first run, `neoboard status` and `neoboard logs` do not show the old containers (#2599, #2613).
- `COMPOSE_PROJECT_NAME` or `-p` no longer gives a second copy its own data: the volumes are named `docker_neoboard_pgdata` and `docker_neoboard_neo4jdata` in every project. A copy started under another project name before the upgrade keeps its data in `<project>_neoboard_pgdata` and `<project>_neoboard_neo4jdata`; those volumes are left as they are and are no longer opened, because the same command now opens the shared ones (#2599).
- In Docker mode, a hand-edited `DATABASE_URL` in `app/.env.local` is no longer used for migrations. To point them elsewhere, `export DATABASE_URL` before the command (#2598).

## [1.9.1] — 2026-11-26 — API keys and chart pictures

A patch on 1.9.0: a new API key shows in the list as soon as it is created, and every chart page in the docs shows its chart.

### Added

- **Every chart page in the docs shows its chart**, captured from the real component, in the reader's light or dark theme (#1745).

### Fixed

- **A new API key** shows in the list as soon as the create dialog closes. If the list was still loading when the key was created, the key could stay missing until the list was fetched again, for example on a reload (#2569).
- **A selector's Seed Query and a form field's Options Query** are the query editor, highlighted in the connection's query language (#2513). This shipped in 1.9.0, but its notes left it out.

## [1.9.0] — 2026-11-24 — Ontology

Gives every connection's tables, labels and columns a name people can read, and lets one concept link an entity across connections, so a filter or click on one connection's widget can drive another's (#2415, #2484, #2485, #2510). It ships ahead of 1.8 (Security); the version gap is intended. It also carries 1.7.1.

### Added

- **A Model page.** Each connection's terms (tables, labels, columns, relationship types) get a display name, a description and a hidden flag. They are kept when a connection's schema is refreshed (#2415). The graph connector reports which labels each relationship joins, and the SQL connector reports primary and foreign keys (#2508).
- **Concepts.** A concept links an entity and its key across connections, and is shown and edited on the Model page (#2484). Click actions, parameter selectors and the query editor offer concepts, so one connection's widget drives another's (#2485).
- **Model import and export.** The model of every connection you can use exports as one file. A creator or admin can import it on another install, mapping its connections (#2510).
- **User docs** for the Model page, concepts, and model import and export (#2550).

### Changed

- **A connection's structure is read once.** One cached read serves the editor, the Model page and every save, so refreshing a large database's schema is fast (#2514). Reading a large database's structure is faster, and a graph too big to scan still loads (#2532).
- **The Model page opens fast on a large model.** Connections and entities start closed, a connection is read when opened, and search groups once (#2533).

### Fixed

- **Ontology safety.** The migration can run again without error, only one structure read per connection runs at a time, only managers can force one, and quick edits no longer revert. A concept is removed when its last side goes, including when the only connection it was on is deleted, and a concept save that deadlocks with a connection delete gets a 409 "try again" instead of a 500 (#2534).
- **Refresh** on the Model page shows only for roles that manage connections; readers saw a button the server ignored (#2551).
- **The widget editor** offers only the concept sides whose entity and key the connection still reports (#2552), and "New selector for a concept" offers only connections where a side still exists (#2556).
- **A creator** can change a concept's parameter only when every side is on a connection they can use, so a rename no longer breaks the filters of widgets they cannot open. An import skips such a concept (#2553).

### Upgrading

- Migrations 0008 and 0009 add the ontology tables; 0010 adds an index and a trigger that removes a concept whose last side goes. They run on boot when `MIGRATE_ON_START` is `1` or `true`, which the image, the production compose files and the Helm chart set by default. Running from source does not set it: use `npm run db:migrate`.

## [1.7.1] — 2026-11-23 — Graph click actions

A patch on 1.7.0: a click action on a graph node now sets its parameter, and a dependent filter lines up with the filters beside it.

### Fixed

- **Charts.** A click action on a graph node sets its parameter from the node's properties; it used to set nothing. On a graph widget, "Value from" lists the node properties a click can set (#2526).
- **Parameters.** A dependent selector's field lines up with the independent one beside it, and the note on what filters it sits below the field (#2523).

## [1.7.0] — 2026-11-22 — Redesign

Gives NeoBoard one calm look from the sign-in page to the last chart: IBM Plex type, a quieter palette, cards, 36px controls and the same page layout everywhere. The charts, the widget editor and every list page were redone on the same system (#2215, #2216, #2217, #2218, #2219, #2220, #2221, #2222, #2223, #2224, #2225, #2226, #2227, #2228, #2229, #2230, #2231, #2232). This release also lets a slow query be stopped, adds metrics, log shipping and a Helm chart for operators, and carries the fixes found while it was tested, and security fixes.

### Added

- **A new look for the components.** New fonts and colours (#2215). Buttons have no shadow and a danger style that is not a red slab (#2216). Every input is one field 36px high, with borders you can see and errors that say what to do (#2217), and a field reads as a place to type or choose, with a tinted fill (#2367). Checkbox, radio, switch, slider and the segmented control match (#2218). Status shows as a shape and a word and tags replace the pill badges (#2220). Tabs are underlined and scroll to the active one (#2221). Dialogs, menus, tooltips and toasts follow (#2223). Loading names what it loads, and empty states lose the big icon (#2224).
- **Tables** have 36px rows, aligned and formatted numbers, and filters in the header menu (#2222).
- **Widgets are cards**: a white card with an edge, a light shadow and a header rule (#2219, #2247). A card can have a description, and cards that are not charts can change their background (#2394).
- **Charts in the new theme**: a muted palette, a highlight rule and formatted numbers (#2226). Bar, line and donut (#2227), the table widget, single value and gauge (#2228), Sankey, sunburst and Gantt (#2231) are redrawn. Graph nodes are coloured and counted per label (#2229). Maps use greyscale tiles, clusters sized by count and a 24px hit area on markers, and the choropleth is back in the chart picker, on new Natural Earth shapes (#2230); it had left in 1.3.0. The parameter selector, form, text, JSON and embedded page widgets match (#2232).
- **A page kit** used by every page: the dashboard page has a header with breadcrumb and actions (#2225, #2252); the dashboards list shows stats, a filter line and rows (#2253); connections, users and the widget library list their items as rows (#2254); profile and API keys use settings sections (#2255); sign in, sign up, change password and the 404 page use the kit (#2256). Connection rows show each connection's address, without decrypting its config; connections saved before this release show the connector label until their next save (#2265).
- **Dashboard filters**: the Filters button is back in the header, with a capped list and one scrolling line of active filters (#2297). The bar can be hidden, and the menu lines values up and shows which rows are clickable (#2351). A filter shows which cards it drives, and a card that refetches keeps its result under a thin progress line (#2369). A filter widget can take its own field fill and border from preset colour pairs (#2368).
- **Edit mode** has a visible Cancel button to leave without saving (#2352).
- **The widget editor** has a fixed side nav with Data, Style and Behavior, one-line options and a single Run; Advanced is gone (#2388). A markdown widget has a Style section with text size and alignment (#2392). The preview footer shows how long the query took (#2435).
- **Stopping a slow query.** A card still loading after five seconds offers Stop, and shows that it was stopped (#2446). The editor preview has a Stop button too (#2445). A query the browser abandons, by Stop, by leaving the page or by a newer preview run, is cancelled on the server and on the database; writes are never cancelled (#2444).
- **Operations.** Prometheus metrics at `/api/metrics` when `METRICS_TOKEN` is set (#2440). The app's logs reach OpenSearch through Fluent Bit, in Docker and in Kubernetes (#2439). A Helm chart installs NeoBoard on Kubernetes, one replica by default (#2441). Every query log line carries its queue wait and total time, and a query refused by the scheduler writes its own line (#2438).
- **The graph inspector** docks inside the graph widget, on the side away from what you clicked, and never moves the view. It names a node by its caption with its labels, and a relationship by its type, its two ends as links and "1 of 2 between these nodes" when the same two nodes share more than one. Properties read flat and A–Z, with a copy on each row, and the element copies as JSON. A node lists its connections on the graph. Sections fold, with Connections closed at first, and an Esc inside the panel closes only the panel (#2515).
- **Connector authors:** the connector config can carry an optional abort `signal`; a connector that honours it cancels the running query on its database (#2444).

### Changed

- The widget editor's query pane follows the theme instead of staying dark, and no longer leaves an empty band under the code (#2329).
- A table pages by the height of its card again, and not by 10 for every table saved with the old default (#2356). A table widget's pager is no longer clipped at the bottom of its card (#2257).
- Pressing Enter in the custom auto-refresh field applies the typed interval (#2293).
- A number-range selector gets a three-row minimum height so it is not clipped (#2374), and a parameter selector's field no longer sits on the card's bottom edge (#2357).
- **Click actions.** A table's action cells read as links, a click action's rules are edited inline in Behavior, and a chart shows the pointer hand only when a click does something (#2406).
- The filter bar shows only the filters someone set, and Clear all and × go back to each filter's default (#1851).
- Under load, auto-refresh is shed first and what someone asks for runs first (#1795).
- At most three visited pages of a dashboard stay mounted, and a page with a form is never unloaded (#1475).
- `neoboard`'s local Neo4j port lives in `.neoboard.local` and no longer dirties the tracked config (#2413).
- A log line's `err` is always an object (#2468).

### Removed

- **The Transform step.** The widget editor's Transform step is gone; shape the data in the query instead, as the demo dashboards now do. A widget saved with transforms renders its rows as the query returns them (#2423).

### Fixed

- **Dashboards.** The unsaved-changes warning now appears when you leave through the sidebar or the user menu, and Back no longer loops on it (#2325). A user without write permission no longer sees Edit on their own dashboard (#2313). A dashboard can no longer be shared with the same user twice (#2259). The demo's Chart Gallery sunburst uses the new palette and the Playground's time series are filled (#2331). Leaving a dashboard whose cards are still loading is instant (#2443). The edit header keeps one row at 1024px with filters (#2366). A missing dashboard says so at once, filter chips show labels, content lines up and the share dialog's email fits (#2334). Expanding a widget opens at once, and a graph opens on its tile's layout (#1509). A stale form says it changed and offers Reload, or asks to save first when the dashboard has edits (#1838).
- **List pages.** Create, delete and duplicate are confirmed, row menus use the same icons as the widget menu, role and status are tags, and two connections with similar names no longer cut to the same text (#2337). A quick second delete or duplicate no longer drops the first one's outcome (#2476).
- **Parameters.** A parameter whose default is `0` or `false` now applies it on first load, so its widgets stop waiting for a value (#2380). A NeoDash import keeps its filters' names, defaults and ranges (#2377). A multi-select filter shows the value a click action set, `0` and `false` included (#2396).
- **Widget editor.** Choosing the chart type or connection already shown no longer clears it, and a widget with no chart type can no longer be saved (#2326). The query editor has an accessible name (#2345). The preview runs on the widget's own database, not the connection's default, and the widget library's editor hides the database selector (#1813).
- **Widgets.** A table's own empty message shows, the demo's Category filter is required, error states are centred alike and long markdown fades out (#2335). A long value stays inside its form field column (#2370). The reassign selects and the graph caption select get the field fill (#2383).
- **Connections.** The connection dialog shows its whole footer (#2434). The change-connection count matches what moves, and Advanced Settings starts collapsed in both dialogs (#2338). Neo4j byte arrays arrive as hex and vectors as lists, not as a map with one key per element (#2354).
- **Behind a proxy or a WAF.** Saved widgets load by reference, so a query over 8 KB loads behind a request-body cap (#2477); a long draft previews (#2481); a saved form submits a hash of its query, not its text (#2486). A proxy's own error page reads as an answer from the proxy, not as a parse error (#2480), on the API keys, password and profile pages too (#2487).
- **Deployment.** The app container turns healthy on an engine whose loopback has IPv6 on (#2432). The page preview image, logo and web manifest load for a signed-out visitor (#2401). `neoboard demo` prints only the logins it has confirmed, and names who owns the showcase dashboards (#1863).
- **Charts.** The choropleth's custom colours no longer turn grey in dark mode and its lowest region no longer turns black (#2315); region names no longer print over each other with labels on (#2330) and stay readable on the darkest and lightest regions (#2341). Graph nodes carry no enlarged title; names show on hover, click or zoom (#2296). The graph inspector shows lists as lists, no longer hides keys behind long values and no longer lets the graph show through (#2349). Expand is offered on a graph node exactly when the server would accept it (#1828). A graph keeps the view where you put it while you inspect: it fits when it first lays out, when its data or its layout changes, or when you press Fit, no longer after every drag (#2517). Clicking another relationship between the same two nodes shows that relationship in the inspector, not the first one (#2518). A choropleth whose values are all equal keeps regions without data grey (#2365). Radar spokes follow the theme's grid, and values near the centre no longer print over each other (#1406). Map controls, bold markdown and the single-value figure follow the design tokens (#2336). A year column named `released`, `born` or `decade`, or ending in `_year`, prints without a thousands separator (#2408).
- **Permissions.** A user without write permission can no longer share a dashboard they own (#2304). A creator can import a dashboard onto a connection shared with them; it used to fail with `Invalid connection mapping` (#2327). A reader is no longer offered New connection, which the server refuses (#2328).
- **Accessibility.** Settings tabs are links, so they open in a new tab with a middle-click or Cmd-click (#2268). The multi-select's remove buttons sit outside the trigger, so a screen reader can remove one value (#2275). The SSO provider dialog's two switches have names (#2276).

### Security

- A region name from a query result is HTML-escaped in the choropleth tooltip, so it can't run script for whoever hovers it (#2289).
- A password in a connection URI's query string is refused, instead of being stored and shown to everyone who can see the connection (#2322).
- `/api/health` no longer tells anonymous callers which secrets and settings are configured (#2332).
- `next` moves to 16.4.6 and `zod` to 4.6.7. In `next` that clears two critical remote code execution advisories and a high denial of service (#2398), and seven moderate advisories: response injection and disclosure, an HttpOnly cookie exposed on Edge routes, an SVG bypass in image optimisation, and four cache disclosures (#2511). `zod` also had a high memory-exhaustion advisory (#2398).
- The HTTPS redirect, documented as on by default, fires in the production image: it judges the host the client asked for, so a public host is redirected and localhost and private ranges stay on HTTP (#2400).
- The change-password page opens only when a password change is forced, and refuses the current password as the new one. A signed-in visitor skips sign in and sign up (#2339).
- The docs and development dependency trees have no critical advisory (#2402), and the docs site drops an unused `sharp` pin, clearing its one high advisory (#2463).

## [1.6.0] — Unreleased — Connector-agnostic core

Makes a connector the only place that knows what that connector is (#1893). A connector now declares itself as a **descriptor** — pure data: its identity, its query language, and every config field with its key, type, range and accepted URI protocols — and is built from **one config bag** instead of an auth object plus a bag of connector-prefixed options the app had to assemble. **For connector authors:** this breaks the `ConnectorPlugin` contract on purpose. `@neoboard/connector-sdk` is still `0.1.0`, unpublished and without external consumers, so the old contract is deleted rather than deprecated — see Changed and Removed if you are building against the in-repo package. For users, stored connection configs keep their keys (no migration) and the connection dialog renders exactly what it did; what does change is how two kinds of cell read — a duration or interval, and a PostgreSQL `timestamp` without time zone — both listed first under Changed.

1.6.0 also carries every fix found while the release was tested, listed under Fixed by area, and a set of security fixes listed under Security: an open redirect on sign-in, sessions that survived a sign-out or a password change, a value that could stall the server for every user, and a critical advisory in `next`.

### Added

- `ConnectorDescriptor` and `ConnectorField` in `@neoboard/connector-sdk`. A field has a `key` (the stored config key), a `label`, a `type` (`text`, `password`, `number`, `select`, `boolean` or `uri`), a `group` (`connection` or `advanced`) and optional `required`, `placeholder`, `description`, `options`, `min`, `max`, `unit` and — for `uri` — `protocols`. No layout, class names or components: the connector says what it needs, the app decides how it looks. The descriptor may also carry an `iconSvg` (#1897)
- `validateConfig(descriptor, config)`: pure validation of a config against a descriptor — required fields, integer ranges, select membership, boolean type, and for `uri` fields the protocol allowlist, a hostname, a port in 1–65535 and no password in the URI. Unknown keys are stripped rather than rejected, and errors come back per field, naming the rule and never the value. The connections API validates every create, update and inline test against it (#1897, #1901)
- `toDescriptor(plugin)`: the plain-data half of a plugin — declared keys only, no functions, JSON-serializable — which is what may be sent to a browser (#1897)
- Field builders in `@neoboard/connector-sdk` — `uriField`, `usernameField`, `passwordField`, `databaseField`, `timeoutField` and `poolSizeField` — optional one-line shorthands for the fields most connectors share. Each returns the plain field literal under NeoBoard's conventional key, so a descriptor reads as a short list of calls with its own protocols and placeholders, and can still write any field by hand (#1897)
- `validateUri(uri, protocols)` as a standalone export; `AuthenticationModule._validateUri` delegates to it, so there is one set of URI rules (#1897)
- `GET /api/connectors`: every installed connector as a descriptor — label, category, icon, query language and fields — for a signed-in user. It reads the in-process registry and no database, is the same for every tenant, and is in the OpenAPI spec. This is how the browser learns which connectors exist; the client hooks are `useConnectors()` and `useConnector(type)` (#1899)
- The built-in connectors carry their own `iconSvg`. The app renders a connector's icon only as an image (`<img src="data:image/svg+xml,…">`), never as markup, so an icon from a third-party connector cannot run script; a connector without one gets a generic glyph chosen by its `category` (#1899)
- A **row value contract** in `@neoboard/connector-sdk`: `RowValue` and `Row` say what a result row may hold — JSON primitives, a decimal string for a number a double cannot hold, ISO-8601 strings for every temporal, tagged graph values, arrays and plain objects — so that nothing downstream has to ask which connector produced a value. `GraphNode`, `GraphRelationship`, `GraphPath` and `GraphPathSegment` keep the key names results already had and add a `$type` discriminator (`"node"`, `"relationship"`, `"path"`); `isGraphNode`, `isGraphRelationship` and `isGraphPath` read that tag and nothing else. `toIsoDuration` is the one ISO-8601 duration form for every connector, and `integerToRowValue` the number-or-decimal-string rule for a 64-bit integer (#1904)
- `buildShapeConformanceCases(parse, fixtures, options)` in `@neoboard/connector-sdk`: a conformance harness for what rows hold, beside the query-safety one for how queries run. It needs **no database** — a connector hands it a function that converts one raw value, plus raw values it builds itself — and checks each for JSON safety at any depth, for the canonical form of its kind, and against its expected value. Graph cases are generated only when the connector declares `supportsGraphData`. Both built-in connectors run it, and it ships with its own negative controls: a parser leaking `{low, high}`, a `Date`, an untagged node or a `BigInt` each fails its case (#1904)
- `ConnectorPlugin.classifyError(err)`, an optional hook in which a connector says what one of its errors IS: `{ type, transient, constraint?, blockedWrite? }`. `ConnectorErrorType` gains `BAD_URI`, `NETWORK` and `CONSTRAINT`; `ConnectorError` carries the classification from the connector to the API route and serialises to it alone — never the driver's message or its original error. `createErrorClassifier(tables)` builds a hook from tables of driver codes and message phrases, with the socket, URI and runtime signals every Node driver shares exported once (`UNREACHABLE_HOST_SIGNALS`, `MALFORMED_URI_SIGNALS`, `PERMANENT_FAILURE_SIGNALS`, `TRANSIENT_FAILURE_SIGNALS`, `mergeSignals`). Without the hook `defaultClassifyError` applies: it reads only the platform's own signals — the ones Node words, not any driver — so an unreachable host is still `NETWORK` and a dropped socket still transient, and anything only a driver could explain stays `UNKNOWN` and is never retried. `toConnectorError(type, err)` in `@neoboard/connection` classifies an error through the connector that owns it (#1903)
- A connector can declare `graphExpansion: { query, nodeIdParam }` on its descriptor: the read query, in its own language, that **Expand** runs for a node on a graph widget. Expand is offered only on a connector that declares one; it used to send Neo4j 5 Cypher to every graph-capable connector (#2061)
- A connector package lists the packages the server must load from `node_modules`, such as its database driver, as `neoboard.serverExternalPackages` in its own `package.json`, and the build collects that list from every installed connector. An external connector's driver used to be bundled into the server, so a driver with native bindings or dynamic `require`s broke the build or failed at runtime (#2067)
- The **Users** page offers **Disable** and **Enable** on every user but yourself, and a disabled user shows a badge. Disabling was possible only through the API, and a disabled user looked enabled (#2049)

### Changed

- **A duration or interval cell now reads as an ISO-8601 duration** — `P1Y2M3DT4H5M6.5S` — from every connector. A Neo4j `Duration` used to arrive as a `{months, days, seconds, nanoseconds}` object and a PostgreSQL `interval` as PostgreSQL's own text (`1 mon 2 days`), so the same concept rendered two ways on one dashboard. Twelve months carry into a year and seconds into hours and minutes; days never become hours and months never become days. A negative duration signs every component (`P-1M-2D`), which is also how a mixed-sign one is written (`P1M-2DT3S`); zero is `PT0S` (#1904)
- **A PostgreSQL `timestamp` without time zone is shown as the wall clock that was stored**, as a zone-less ISO string (`2024-03-15T10:30:00.000`). It used to be serialised as an instant in the server process's time zone, so a stored 10:30 reached the browser as `08:30Z` on a UTC+2 server and as something else on every other host — the defect #1306 fixed for Neo4j's `LocalDateTime`. On a server running in UTC nothing moves. `timestamptz` is unchanged on the wire (`…Z`); the connector now emits that string itself instead of leaving a live `Date` for JSON serialisation to find. A `timetz` offset the server writes as `+02` becomes `+02:00` (#1904)
- The **Connections** page tests your connections once per tab when you arrive, three at a time through the query scheduler, and re-tests a result older than five minutes while the tab is visible; a refresh keeps the current badge until the new result arrives. **Test all**, new in this release, runs the same probe on demand. Every visit used to open a live connection to every database at once, outside the scheduler (#1426, #2168)
- The widget editor's preview runs the query exactly as typed and stops reading after 25 rows. It used to wrap the query in a `LIMIT 25`, which broke a query ending in `LIMIT $param_n` or a comment, PostgreSQL's `SHOW` and `EXPLAIN`, and any other connector. **API:** `POST /api/query` takes an optional `rowLimit`, which can lower the connection's row cap but never raise it (#1896)
- **A dashboard link now carries the type of a select's value**: `n:1999` for a number, `b:true` for a boolean, and text as before, escaped as `s:<text>` when it starts with one of those markers. A select's Default value saved after **Test Seed Query** keeps its option's type the same way. Both used to come back as text when the option was not loaded, so a widget filtering a numeric column showed no rows (#2124, #2158)
- The Form widget is offered only on a connection whose connector can write. An existing Form on a connection that cannot write, or a graph on one without graph data, shows an **Incompatible connection** state and runs nothing, for viewers as well as editors; `GET /api/dashboards/{id}` returns those capability flags per connection. The form used to show a submit button that failed on first use (#2068, #2137)
- Graph values carry a `$type` tag. Their keys are unchanged, so everything that read them keeps working. A relationship the database returns without its endpoints (`UnboundRelationship`) is now tagged as a relationship whose four endpoint keys are absent; it used to come out as an untyped object (#1904)
- A result row is a plain object. It was a `Proxy` with no `ownKeys` trap, so `Object.keys(row)` answered `["record"]`. A missing value is `null`, never `undefined`, and a `BigInt` follows the same number-or-decimal-string rule as any 64-bit integer, so JSON serialisation can no longer throw on one (#1904)
- A query's rows are converted in **one pass**. A Neo4j query used to walk every retained row — up to 100 000 — to build a schema, and both connectors parsed the first row a second time, for two callbacks whose only consumer was an empty stub. At 100 000 rows, conversion plus serialisation goes from 2041 ms to 1827 ms for graph rows and from 672 ms to 477 ms for tabular rows (#1904)
- **Breaking, connector authors:** `ConnectorPlugin` is now `ConnectorDescriptor & { createModule(config), createSchemaManager?() }`. `createModule` takes **one config bag** — the values of the descriptor's `fields`, keyed by `field.key` — where it took `(authConfig, advancedOptions)`. The connector builds its own driver auth, reads its own unprefixed option keys and applies `database` itself, so a URI, a username and a password stop being mandatory for every connector. `SchemaManager.fetchSchema(config)` takes the same bag, where it took `(authConfig, advancedOptions)` (#1897)
- **Breaking, connector authors:** `createConnectorRegistry().register()` **throws** where it used to log a warning: a field missing `key`, `label` or `type`, an unknown field `type` or `group`, a duplicate field key, a `select` without `options`, a `uri` field without `protocols`, an invalid `category`, or an `iconSvg` over 16 KB. `fields` is required; use `[]` for a connector with no config (#1897)
- The built-in connectors read `connectionTimeout`, `maxPoolSize`, `connectionAcquisitionTimeout`, `idleTimeout`, `statementTimeout` and `sslRejectUnauthorized` straight from the config bag — the keys a connection already stores — instead of `neo4jMaxPoolSize`, `pgMaxPoolSize` and the other prefixed copies the app built for them. Every default is unchanged. Their URI protocols are read from the descriptor instead of being repeated in each authentication module (#1897)
- The PostgreSQL connector applies the connection's `database` itself. The app used to rewrite the URI before the connector saw it; the precedence is the same — a database already on the URI path wins (#1897)
- The connection-module cache is keyed on a SHA-256 of the **whole** config instead of eight enumerated fields, so two connections that differ only in an option the app has never heard of no longer share a driver. The key holds a digest and nothing readable (#1897)
- `createConnectionModule(type, config)` in `@neoboard/connection` takes the one bag, where it took `(type, authConfig, advancedOptions)` (#1897)
- The "Add Connection" type picker, the connection cards' icons, the create dialog's title and credential fields, the edit dialog's URI placeholder, the widget library's connector filter and the language label on saved templates' query previews are all built from the descriptors the server hands over, so a built-in connector, or an external one listed in `neoboard-connectors.json`, shows up in each with no change to the app once `connection` is rebuilt, which every dev and build path does (#2062). The picker's heading is now "Choose Connection Type" and its sub-label is the connector's category (#1899)
- A connection whose connector is no longer installed — an external connector that was removed — says "connector not installed" on its card and can only be deleted; it is left out of "Test all". If the connector list cannot be loaded, the "Add Connection" dialog shows an error with a retry instead of guessing a type (#1899)
- Error classification moved out of the app and into the connectors. The app recognised database errors by matching driver strings and codes in five files — a SQLSTATE table, pg-pool and Neo4j channel phrases, two dialects of "you cannot write here" — so a third connector's errors would all have read as unknown. Each built-in now classifies its own errors next to its module (`connection/src/*/classify-error.ts`), and the app maps the connector-neutral category to a status code, a retry decision and the words the user reads. Every outcome for the two built-ins is unchanged, pinned by 94 driver errors recorded against the old classifiers (#1903)
- **Breaking, connector authors:** `wrapError(err, classify?)` takes the connector's classifier where it took a connector name, and returns an error that already is a `ConnectorError` untouched — an error typed where it is raised is never re-typed from its message. `validateUri` throws a `ConnectorError` typed `BAD_URI` (#1903)
- The connection dialog's hints for a failed Test no longer name a connector. Where an example helps — a URI, a typical username — it is the placeholder of the connector's own descriptor field, and the dialog's URI check takes its accepted schemes from the same field (#1903)
- An error that did not come from a connector is never answered 408 + `Retry-After` on the strength of its wording: only a connector's verdict makes an error retryable. Such an error — NeoBoard's own database, a bug — is a 500, as it is for every other status (#1903)
- **API:** a query the connector judges at fault — a syntax error, a missing column or table, a write that read-only execution stopped — answers **422 `QUERY_ERROR`** with the same sanitized driver message, where it answered 500 `INTERNAL_ERROR`, and is logged at warn instead of at error. A blocked write is a 422 on every connector, still with `details.blockedWrite`; `/api/query/write` still answers a read-only connection 403. The write route's 422 keeps its fallback message, and its `write_query_failed` record follows its response: a 4xx — a statement fault, a constraint violation — is a warn with the classification and no stack or message, a 5xx still an error with the stack. A connector says so with `statementFault: true` on its classification, which `createErrorClassifier` sets from a `types` rule marked `statementFault`, or with `blockedWrite: true`, so a blocked write needs no second flag; an error the connector does not recognise stays 500, and so does a connector's own statement at fault, such as its schema introspection (#2053)
- **Breaking, chart plugin and connector authors:** a chart declares the capabilities it needs (`requires: ["graphData"]`, which only the graph chart sets) in place of `compatibleWith`, a list of connector types, and the connector's descriptor answers. A connector the app has never heard of now gets every chart its capabilities allow, where it got none. A write to a connector that does not declare `supportsWrite` answers 400 before any credentials are decrypted (#1902)
- **Breaking, connector authors:** every connector receives the query as written and the named parameter map, and a connector that needs positional parameters converts them itself. `config.timeout` is set only for an explicit per-query override, and a connector resolves its own timeout field with `resolveQueryTimeout(override, configured)` (#1898)
- Product copy no longer names the built-in connectors: the tagline is "Make your systems talk, on one dashboard", and the places that showed a connection's raw type (`acme-sheets`) show its connector's label instead, among them the re-assign dialog, the NeoDash import mapping, the widget library, template badges and the connection pickers. `@neoboard/connection` no longer exports `Neo4jSchemaManager` or `PostgresSchemaManager`; use `getSchemaManager(type)` (#1905)

### Removed

- From `@neoboard/connector-sdk`: `allowedProtocols`, `uriPlaceholder`, `databasePlaceholder` and `formFields` on `ConnectorPlugin`, and the `ConnectorFormField` type — all four collapse into `fields`. `Neo4jAdvancedOptions`, `PostgresAdvancedOptions` and `AdvancedConnectionOptions`, which put two connectors' option names in the contract every connector builds on. The `ConnectionTypes` enum and `ConnectionConfig.connectionType`, which no connector read (#1897)
- From the app: `buildAdvancedOptions`, `ensureDatabaseInUri` and `toConnectionTypeEnum`, the three places it translated a stored config into something connector-specific (#1897)
- From `@neoboard/connection`: the `./form-fields` and `./query-languages` subpaths and their exports `CONNECTOR_FORM_FIELDS`, `neo4jFormFields`, `postgresFormFields`, `ConnectorFormField` and `CONNECTOR_QUERY_LANGUAGES` — static two-key maps the browser read because it had no other channel (#1899). `./connector-types` and its closed `ConnectorType` union followed when the union was opened (#1900)
- From the app: `db-logos.tsx` (the two brand marks moved into their connectors' descriptors) and `connectionFieldsFor` (#1899)
- From `@neoboard/connector-sdk`, the record layer nothing consumed: the `NeodashRecord` Proxy and its `getFields` / `toObject`; `QueryCallback.setFields` and `setSchema`; `ConnectionConfig.parseToNeodashRecord` and `useNodePropsAsFields`; and from the `NeodashRecordParser` base class the abstract `isPrimitive` / `parsePrimitive` / `isTemporal` / `parseTemporal` and the `isGraphObject` / `parseGraphObject` defaults — a parser implements `_parse` and nothing else. A connector that called `setFields` or `setSchema` deletes the call: nothing read what it passed (#1904)
- From `@neoboard/connector-sdk`: `detectNeo4jErrorType` and `detectPostgresErrorType`. The SDK exports no connector-named identifier any more (#1903)
- From the app: `transient-error-classifier.ts`, and every driver string, SQLSTATE and Neo4j error code in `db-error-message.ts`, `connection-error-classifier.ts`, `preview-error.ts` and `validate-connection-uri.ts` (#1903)
- **Breaking, chart plugin authors:** `queryHint` on `ChartPluginConfig` and `ChartPlugin`. Nothing ever displayed it, although the chart plugin guide said the query editor did, so a plugin that still sets it now fails the typecheck (#2088)

### Fixed

#### Dashboards and widgets

- An open dashboard recovers by itself when its database comes back. About 30 seconds after a connection last failed, it retries one waiting query there, and once that succeeds every widget and selector on the connection reloads. It used to stay on "Connector unavailable" until someone clicked Retry on each widget, reloaded, or ran **Test** on the Connections page, which a viewer cannot do (#2167)
- Deleting a connection, or changing its credentials, no longer stalls a query running on another connection with the same settings. The two share a driver, and the other widget used to sit on its loading skeleton until the 35-second connection timeout (#2171)
- **Edit Widget** always opens the editor. It could close again at once, with no error, as focus left the menu, reliably so on a dashboard whose layout was written through the API (#1952)
- Closing the widget editor with unsaved edits, by Escape, an outside click, the close button or Cancel, asks before discarding them; closing an untouched one, including from **Use in Dashboard**, does not. The edits used to be dropped without a word (#2054, #2085)
- **Remove widget** and **Delete page** ask for confirmation and name what goes, like every other delete in the app (#2055)
- **Run and save** (Cmd/Ctrl+Shift+Enter) sends the query's parameters, so a parameterized widget saves. It used to fail with "Expected parameter(s)" (#1912)
- **Test Seed Query** sends what the dashboard does, a cascading child's parent value and an empty `param_search` to a searchable selector, and previews the options the dashboard will list: columns named `value` and `label` win in either order, and a node seed gives one option per node. It used to fail with "Expected parameter(s)", swap named columns, and show a node seed as identical `[object Object]` options (#1951, #2043, #2104)
- A select whose value is not among its loaded options, set from a link, a default or a click action, shows that value instead of its placeholder. A multi-select shows a removable badge for it (#2159)
- With **Sync to URL** on, a reload or a shared link restores every parameter type: a date range, a number range, a multi-select, and a numeric select's value as a number, with the chip still crediting the URL. A date range used to be written as `[object Object]` and a multi-select as one `a,b` value (#2097, #2114)
- A form's date-range field follows every change to the dashboard date range it is seeded from, unless the user has edited it. It kept the first range, so a submit could send a stale one (#2103)
- **Edit Template** and **Use in Dashboard** keep everything a template saved: chart options, styling rules, click action, transforms and color scales. Edit Template used to reset the chart options and, on save, erase the rest (#2076)
- **Sync with template** works. It failed with "toISOString is not a function" before applying anything (#2084)
- A graph widget resets its exploration state (expanded nodes, positions) when its query changes only in letter case, or its database changes. It used to keep the old state (#1964)
- The graph widget keeps every relationship between two nodes after **Expand** or **Collapse**. Parallel relationships, such as a person who directed, produced and wrote the same film, used to collapse into one (#2094)
- The query editor gives a query language it has no content for no templates and a placeholder naming that language, and a chart hint's example is only ever in the widget's own language. Bar, line and pie validation messages describe the columns a chart needs in words. Both used to show SQL or Cypher examples on every connector (#2051, #2066)

#### Tables, transforms and charts

- A Data Table shows a graph node as `:Label {key: value, …}`, a relationship as `[:TYPE {…}]` and a path as its chain, instead of raw JSON with `$type` and `elementId` (#2050, #2070)
- A graph-node, relationship, path, map or list column can be filtered, sorted and grouped in **Transforms**, and matched by a table styling rule, by the text the table shows for it. Both used to read every such cell as `[object Object]` (#2102)
- The **Rename Columns** transform's field can be typed into. It wiped each keystroke, so a mapping could only be pasted. Its fields and the aggregation remove button now have accessible names (#2096)
- A calculated column with an operator missing its operand, like `price -5` or a trailing `price *` mid-typing, yields null. It used to drop every transform on the widget and make **Export → CSV** write nothing (#2095)
- A table color scale leaves null and blank cells unpainted. It painted them as the column's lowest value (#2105)
- A table data refresh, or a re-run preview in the editor, no longer closes an open column-header menu or drops focus from a header or a selection checkbox (#2106)
- A malformed color in a styling rule, or a long blank line in a markdown code block, no longer freezes the tab of everyone who opens the dashboard (#2101)
- Charts read numbers and graph values by their shape, whatever the connector: a column of numbers sent as decimal strings sorts and formats as numbers, ids past 2^53 order correctly, and a JSON column that merely looks like a node is no longer drawn as one. Gantt, choropleth and hierarchical charts find a qualified column such as `t.task`, where they fell back to column position (#1925)

#### Queries and connections

- A query that references a parameter it was not given, when that parameter's name contains `timeout` (`$param_timeout`), is reported as the bad query it is. It used to be typed a timeout — shown as "timed out" and retried three times — because the error's message was matched for the word (#1903)
- A PostgreSQL syntax error near a write keyword (`SELECT create FROM movies`) previews as "Query failed" with the syntax error, not "Writes not allowed" (#1932)
- An admin testing a connection they do not own sees its real status. The test always answered Error (#1923)
- Neo4j's Query Timeout and Acquisition Timeout placeholders state the defaults a blank field gets, 30000 ms and Connection Timeout + 5000 ms, where they said 2000 and 60000 (#1920)
- The schema panel and autocomplete describe the database the connection queries. NeoBoard in a container fetches the schema of a connection saved with a loopback URI, and the Neo4j schema reads the connection's own database (#1919)
- Connection error hints read as plain text, without the literal Markdown asterisks and backticks they used to show (#2052)
- Editing a connection updates its "updated" time (#1997)

#### Import, export and sharing

- A NeoDash file picked before the installed connectors have loaded is kept and imported once they arrive; if they cannot load, the dialog says so. A file with an empty title imports as "Imported Dashboard" (#2013, #2029)
- Importing a NeoBoard file checks its connection mapping against the file's own `connections`: an unlisted mapping key, a target of another connector type, or a widget pointing at an unlisted connection is refused with an error naming it. All three used to be accepted, and the widgets failed when they ran (#1999)
- Exporting a dashboard that uses a colleague's shared connection downloads the file. A non-admin got a server error (#2000)
- An editor re-sending a dashboard's current public setting no longer bumps its version, so other editors' saves are not refused as stale (#1998)
- An admin can no longer share a dashboard with its own owner, which created a redundant share (#2002)

#### Users, sign-in and accessibility

- The sign-in card no longer jumps twice on every visit to `/login`. The form is in the first paint, and on a deployment with registration closed the **Sign up** link no longer appears and then vanishes (#2169)
- Email addresses are case-insensitive for sign-in, sign-up, user creation and sharing. **Operators:** migration 0003 lowercases the stored addresses, and stops the upgrade without changing anything if two accounts differ only in case (#2001)
- Disabling and re-enabling a user are recorded in the audit log as `user.disable` and `user.enable`, and deleting one as `user.delete`, instead of a generic `user.update` (#2006)
- On the **Users** page, changing a role or toggling **Write** keeps keyboard focus on that control, an open actions menu stays open when a toast comes or goes, and focus stays with the same user when a refetch brings in a new one. Changing two users in quick succession shows a toast for each, including a failure (#2098, #2123)
- Closing a dialog by Cancel, Escape or its action returns keyboard focus to the control that opened it, or to the page heading when that control is gone. It used to drop to the page body after the delete, disable, revoke and re-assign confirmations, the create and edit dialogs, the unsaved-changes guards, the widget fullscreen view and **Sync with template?** (#2086, #2125, #2146, #2148)
- In edit mode the page tab list holds only the tabs, as assistive technology expects. Rename and Delete page sit in one **Page options** menu for the active page after the tabs, followed by **Add page** (#2107)
- Below 1024 px the sidebar starts as its icon rail, and the dashboard header wraps its actions onto a second row instead of clipping them. A truncated dashboard or widget title shows in full on hover, and collapsed navigation items have accessible names (#2056)
- The first-admin notice on `/signup` and the getting-started steps have their missing spaces back (#2108)

#### API

- Every error arrives in the `{data, error, meta}` envelope, including the 401 and 403 the proxy sends before any route runs and the `/api/users/me` profile and password routes, which are now also in the OpenAPI spec (#1982, #2011)
- The OpenAPI spec at `/api/openapi.json` describes what the server sends: every response inside the envelope, payloads that match each route, the query operations' 408, 413, 502 and 503 responses with their headers and request fields, and a row cap of 5,000 or the connection's `maxRows` rather than 10,000. A client generated from it used to be wrong on most calls (#1913, #1961, #1966, #1981)
- A request body that is not valid JSON answers 400 `VALIDATION_ERROR`, where it answered 500 (#1963)
- `PATCH /api/connections/{id}` with nothing to update answers 400, where it answered 500 "No values to set" (#1983)
- A query error whose message mentions "session", such as `SELECT * FROM session` on a missing table, is reported as the query error it is. It used to answer 401 and tell a signed-in user to log in again (#1962)
- In a production build, a full or timed-out query queue answers 503 or 408 with `Retry-After`, where it answered 500 (#2008)
- `POST /api/query/write` returns `meta.rowLimit` and `meta.truncated` as a read does, so a client can tell when the returned rows were cut at the connection's `maxRows` (#1965)
- Saving a widget template that was deleted in the meantime answers 404, where it answered 200 with no data (#2012)
- `POST /api/users/{id}/reset-password` refuses `newPassword` and `generatePassword` together with a 400. It used to set the typed password and return it labelled as generated (#2027)

#### CLI, deployment and connector packaging

- `neoboard start` and `neoboard demo` stop before Compose when another process holds a port the stack is about to bind, and say which `ports.*` key to change and to what: `Port 7687 (Neo4j Bolt) is in use. Run neoboard config set ports.neo4j_bolt 7688, or stop the other process.` They used to warn, carry on, and fail in Compose with a `port is already allocated` stack trace. The check also catches a port held on `0.0.0.0` or `::`, which is how Docker publishes by default and which macOS let a `127.0.0.1` probe miss. A port NeoBoard's own container holds is not a conflict, so `start` then `start --full` still works. The credential-decryption check runs after migrations instead of before the database exists, where it reported "could not read the database"; `demo` runs it after its seed, which re-encrypts the demo connections, so a re-run on old volumes still works. `demo` no longer tells you to create an admin account, or prints the bootstrap token, since it seeds its own users; `start` shows both only while the database still has no user (#2057)
- After a Docker or host restart, the full stack behind `neoboard setup`, `start --full` and `demo` brings its databases back with the app. Only the app came back, and it crash-looped without its database. A stack stopped with `neoboard stop` stays down (#2182)
- `neoboard start`, `setup`, `demo` and `doctor` accept Docker Compose v5. They stopped with "Docker Compose v2 not found" on any version whose output lacked `v2` (#2092)
- `neoboard config set ports.<key>` accepts only a whole number from 1 to 65535. It saved `7688x` as `7688` and `4000.9` as `4000`, and kept `0`, `-1` or `70000` until the next `start` failed on them (#2100)
- `neoboard status` reads "running (1 container)" when one container is up (#2099)
- `neoboard demo` shares its four connections with the workspace, so `creator@neoboard.local` can build a widget; re-seeding repairs an existing demo. They were private to the admin (#2048)
- `neoboard db migrate` and `npm run db:migrate` print the database's error when a migration fails, where they printed nothing, and `npm run db:migrate` reads `DATABASE_URL` from `app/.env.local`, so the documented local setup can migrate. Migrations no longer print PostgreSQL NOTICEs into the JSON log as multi-line objects (#2019, #2041, #2058)
- A logged error's `type` is its name in a production build, where it was a minified class name such as `s` (#1957)
- The server no longer loads the graph library, and no longer logs `[mobx] multiple instances` warnings. The library loads in the browser when a graph widget renders (#2059)
- A connector listed in `neoboard-connectors.json`, or a chart plugin in `neoboard-plugins.json`, whose package exports only an ESM entry counts as installed. The dev and build steps reported it missing and stopped (#2064, #2087)
- `neoboard plugin add` accepts a version, a `file:` path or a git spec, not only a bare package name. A failed add restores `package.json`, the lockfile and the plugin manifests as they were, and `neoboard plugin list` shows every built-in connector and each external plugin's type (#2065)
- The connector-author docs match 1.6. The separate MongoDB guide, which still described registering a connector inside NeoBoard's own source, is gone in favour of the main guide, and the docs say what a `SchemaManager` feeds and that `queryLanguage` is `cypher`, `sql` or plain text (#2069)

### Security

- Signing in goes only to a path on the same NeoBoard: a `callbackUrl` naming another site, a `//host` or any scheme sends the user to `/` instead. It used to follow any value, so a crafted link could sign someone in and then hand them to a look-alike page (open redirect) (#2170)
- Sign out revokes the session on the server, so a session request still in flight can no longer set the cookie again and leave the user signed in. The revoked sessions live in a new table, created by a migration on start (#2138)
- A password change, an admin's password reset or a role demotion ends every other session signed in more than 30 seconds before it, however recently that session was used. A session that read `/api/auth/session` in the 30 seconds before the change used to survive it for good (#2160)
- A sign-in whose revocation check fails on a database error is refused. It used to get a session the check would have refused (#2004)
- A disabled user's API keys no longer authenticate. Disabling an account used to block only its browser sessions (#2003)
- A reader can no longer delete or force-delete a connection, even one they own. Deleting a connection you cannot delete, or one that does not exist, answers 404 instead of a 409 that revealed how it is used (#1995, #1996)
- A PostgreSQL `numeric` value with a long run of zeros no longer blocks the server. One read-only query returning such values could hold the server for every user and tenant for about half an hour, past the query timeout (#2093)
- NeoBoard backstops a connector's row cap and timeout: a result longer than the cap is cut to it and marked truncated, and a query the connector never answers fails after its longest declared millisecond timeout (30 s by default) plus 10 s, freeing its scheduler slot. **Connector authors:** declare every timeout as a `number` field with `unit: "ms"`, or queries are cut at 40 s (#2060)
- A logged error carries only its type, message, stack and code, so a driver's diagnostic properties no longer reach the logs in cleartext. With `LOG_ANONYMIZE` on, values a driver quotes in an error message are scrubbed too (#1934, #1949)
- `next` is 16.3.8, which fixes the critical advisory [GHSA-vcvr-r3jv-pc5j](https://github.com/advisories/GHSA-vcvr-r3jv-pc5j) in `next/og`. NeoBoard never imports `next/og`, but the image shipped it. The other dependencies take their minor and patch updates (#2189)
- An `npm install` in a checkout no longer asks the npm registry for `@neoboard/enterprise`. The app listed that unclaimed name as an optional dependency, so whoever registered it first would have had their install scripts run on every install (dependency confusion) (#2188)
- The CLI README and the connector guide no longer tell people to install `@neoboard/*` packages from npm. None is published and the scope is unclaimed, so following them would have run whatever its first registrant published. The CLI installs from a clone with `bash install.sh`, and a connector builds against the SDK from a NeoBoard checkout (#2191)
- Single sign-on, dormant in this release, finds, links and creates users only in its own tenant, and refuses a disabled user before touching the account. It matched emails across tenants, created users in the default tenant, and overwrote a disabled user's role from the identity provider before refusing them (#2005, #2018)

## [1.5.0] — Charts

Chart authoring, editing, rule-based styling and click actions, then a correctness pass on what charts, tables and connectors display, security hardening, and a documentation site built for GitHub Pages. `@neoboard/cli` keeps its own version.

### Fixed

- A single-value widget whose metric is null shows a dash instead of `0` or the period label, and a query returning no rows shows one announced empty state on every chart and in the editor preview, instead of a `0` that was never in the data (#1671, #1584)
- A null cell no longer counts as zero: the demo's own `margin <= 0` styling rule painted every null red, and charts plotted nulls as zeros (#1655)
- Calculated columns round to the precision their inputs allow, so `0.1 + 0.2` is `0.3` (#1415)
- Tables sort a column by what the whole column holds rather than a sample of rows, offer a text filter that works whatever the first row contains, and a column-scoped styling rule paints only its own column (#1662, #1657, #1418)
- A PostgreSQL `DATE` and a date-only gantt value are calendar days and no longer land a day early west of UTC, and a zoned Neo4j datetime, including an offset with seconds, now parses (#1654, #1616, #1651, #1653)
- Gantt measures its task-name gutter instead of reserving 15%, themes its zoom slider and labels the handles with date and time, keeps bars that are partly outside the zoom window (clipped to the plot), and no longer marks today in red (#1289, #1273, #1686)
- Maps take coordinates from the columns you named rather than any column containing the word, re-measure instead of rendering blank after a page switch, and style the zoom control, attribution, popups and tooltips in dark mode (#1622, #1398, #1399)
- A sankey with a self-loop or cycle no longer crashes on click (the shipped demo's own sankey did), and duplicate node names are folded instead of throwing (#1656, #1667)
- Sunburst builds its hierarchy from the leaf-row query the docs publish, and a click fires the action for the segment you clicked rather than a neighbour (#1601, #1599)
- Line charts colour each point by its own value instead of the series' last value (#1417), horizontal bar charts keep category labels level and whole (#1420), and **Decimal Places** reaches tooltips and value labels on bar, line and pie while percent-stack labels stay at one decimal (#1582, #1588)
- Charts re-theme when the dark class is toggled directly, and text on coloured cells and slices picks a readable colour for `hsl()` palettes (#1585, #1295)
- Choropleth ranks regions correctly in dark mode and **Show Legend** hides only the legend; gantt and choropleth click actions receive every raw query column the editor offers (#1402, #1590)
- Four editor options that did nothing now reach the chart: line sampling threshold and method, map marker size and graph relationship labels (#1472)
- Comboboxes and parameter selectors filter on the label you see, not the underlying value (#1411)
- Typing in a searchable parameter select or multi-select no longer empties the box and brings back the full list about 300 ms later, closing the popover drops the typed term instead of letting it filter the list on reopen, and a seed query that filters on `$param_search` loads before anything is typed (#1742, #1743)
- Chart click actions on bar, line, pie and sankey resolve the raw query columns the Source Field picker offers instead of `undefined`, and a query column named `value` wins over the chart's own value, gantt included (#1597, #1598)
- A database constraint violation on a form write answers `400`, `409` or `403` instead of `500`, a NOT NULL violation shows its error under the field it names, and each form field has one label, attached to its control, with `aria-required` on required fields (#1409, #1410)
- A form's **After Submit → refresh widgets** refreshes the widgets it names, parameter selectors included, instead of invalidating a cache key no widget used, which had left them stale until a reload (#1799)
- **Export CSV** downloads the rows the card shows, and **Edit Widget** opens with that card's result instead of running the query again. Both had looked up a cache key that no widget used, so the export downloaded nothing (#1809)
- Viewers of a dashboard shared at view level, or of a public dashboard, can load the options of its parameter selectors and form fields on a connection they cannot query directly, instead of getting `403`. The share allowlist had read seed queries from a path the editor never saves to (#1814)
- Deleting a dashboard that was already deleted elsewhere removes its card with a "Dashboard already deleted" toast, instead of a failure toast over a card that stayed until a reload (#1750)
- The widget editor's auto-preview no longer re-runs a query that just ran, which sent it to the connector twice and briefly emptied the transform editor (#1762)
- Adding or previewing a graph widget no longer freezes the page for seconds on software WebGL (VMs, remote desktops, machines without a GPU): the default force layout now runs NVL's `d3Force` instead of `forceDirected`, whose blocking loop of GPU readbacks held the main thread. Saved widgets keep their `force` setting, so nothing migrates (#1777)
- PostgreSQL introspection, database listing and health checks run under a 30s bound with a client error guard, the Neo4j equivalents get a transaction timeout, a widget query always runs under `statement_timeout`, and a pool closing during a failover no longer crashes the process on an unhandled `57P01` (#1302, #1266)
- The markdown widget keeps `snake_case` words and code spans intact instead of italicising them (#1407)
- The iframe **Sandbox Policy** field warns when it discards a token instead of dropping it silently (#1413)
- The unset-`TENANT_ID` warning is logged once per process instead of on every login (#1338)
- A default Docker install no longer puts its users in an empty tenant. The prod compose files passed `TENANT_ID: ""` and every reader kept the `""`, while the startup warning claimed `default`. An unset, empty or whitespace-only `TENANT_ID` now means `default`, it is read in one place, and the compose files default it to `default` (#1728)

  **Upgrade note for pre-release installs** started from `docker-compose.prod.yml` or `docker-compose.prod-full.yml` without `TENANT_ID`: their rows hold tenant `''`, so after upgrading nobody can sign in until the rows move. Back up the metadata database, then run this once. It is a single statement because the composite foreign keys (#1646) reject the tables moved one at a time, and it changes nothing if it fails, for example when one email exists in both tenants. Existing sessions end, so everyone signs in again. For a demo or throwaway install, `neoboard stop --volumes` then re-running `neoboard demo` is the alternative.

  ```sql
  BEGIN;
  WITH
    u  AS (UPDATE "user"          SET tenant_id = 'default' WHERE tenant_id = ''),
    c  AS (UPDATE connection      SET tenant_id = 'default' WHERE tenant_id = ''),
    d  AS (UPDATE dashboard       SET tenant_id = 'default' WHERE tenant_id = ''),
    ds AS (UPDATE dashboard_share SET tenant_id = 'default' WHERE tenant_id = ''),
    wt AS (UPDATE widget_template SET tenant_id = 'default' WHERE tenant_id = ''),
    ak AS (UPDATE api_key         SET tenant_id = 'default' WHERE tenant_id = ''),
    sp AS (UPDATE sso_provider    SET tenant_id = 'default' WHERE tenant_id = '')
  UPDATE audit_log SET tenant_id = 'default' WHERE tenant_id = '';
  COMMIT;
  ```

- A connector consumer's `onSuccess` callback that throws is no longer reported as a database failure (#1642)
- A connection whose host is unreachable no longer storms retries or hangs dependent widgets on "Waiting for parameters…": the API answers `502 CONNECTOR_UNAVAILABLE` (no auto-retry) instead of `408`, every widget on that connection says "Connector unavailable" with the classifier's hint — including the ones gated on a parameter whose seed query is on a dead connection, their own or another — parameter widgets show the failure with a Retry instead of an empty list, refused PostgreSQL credentials answer `502` too (they were a bare `500`), scheduler backpressure (`408`/`503`) neither clears the flag nor auto-retries on a flagged connection, widget queries no longer re-fire on window focus, and the Neo4j driver's connection-acquisition timeout is bounded (#1678)
- A password embedded in a connection URI is now rejected when you save the connection, and a URI that fails to parse no longer quotes the URI back to you; a bare username stays accepted (#1303)
- Tables whose saved grouping arrived as an array — from a seeded layout, an imported dashboard or a NeoDash conversion — now group correctly instead of rendering flat with no group rows and no aggregates (#1395)
- Default values on parameter widgets are now applied when a dashboard loads, so dashboards relying on them no longer open empty; a URL value or restored session still wins (#1421, after #1234 and #1388; the general dead-export check is #1477)
- Dashboard pages you are not looking at no longer keep auto-refreshing — after touring six pages, roughly a fifth of the previous database traffic for the same visible view — while switching between pages stays instant (#1419)
- The single-value trend line and gauge threshold zones offered in the widget editor now reach the chart, and a single-value widget picks the first numeric column instead of rendering a date as the headline metric; the same gap in five other chart types is tracked in #1472 (#1397)
- Bar and line charts now reject a long-format result (`category, series, value`), naming the offending column and showing the pivot that fixes it, instead of drawing a plausible but wrong chart with no stacking (#1400)
- **Breaking:** `numberFormat: "percent"` now takes a ratio and scales it, so a KPI computing `401 / 2000` renders `20.05%` rather than `0.2%`; queries that pre-multiplied by 100 to work around the old behaviour need updating (#1396)
- A client-side `groupBy` now reports `count` as the number of non-null values, matching SQL's `COUNT(col)`, so `count`, `sum` and `avg` agree on columns containing nulls instead of contradicting each other (#1414)
- Dialogs, sheets, popovers, tooltips, toasts, selects and menus honour `prefers-reduced-motion`, and the E2E suite now runs as a reduced-motion user so the preference is exercised rather than merely declared (#1458)
- Success, warning, destructive and muted text colours now meet WCAG AA contrast in both themes; the data grid no longer emits empty header cells, its rows-per-page selector has an accessible name, the markdown widget's scroll region is keyboard-focusable, and every Storybook story is now gated on axe (#1505, #1677)
- The "Sync to URL" toggle on a parameter-select widget is honoured, and URL sync is now opt-in. **Breaking for shared links** — a URL carrying values for widgets that never opted in no longer reproduces them (#1388)
- Map widgets no longer throw a Leaflet error when torn down mid-zoom, so the visual-regression gate runs against the whole Storybook project instead of two files (#1384)
- Reassigning a dashboard's connection now bumps its version, so an editor left open in another tab can no longer silently revert the reassignment on its next save (#1376)
- An import's "N widgets imported without a connection" count no longer includes markdown and iframe widgets, which are exported with no connection by design (#1377)
- Saving a dashboard from a window narrower than about 1500px no longer permanently squashes its layout toward a single column; the grid scales instead of reflowing (#1375)
- Dialogs now zoom in from their final centred position instead of animating in from the bottom-right corner — the third report of this drift (#1373, after #1155)
- Graph widgets no longer re-run their force layout and reshuffle as you scroll; off-screen graphs are unmounted only once the live-graph budget is reached (#1367)
- ⌘E switches between viewing and editing without remounting the dashboard, so widgets keep their data and you keep your scroll position; both URLs still work (#1370)
- Leaving edit mode, or saving from a later page, keeps you on the page you were on instead of jumping back to the first one (#1371)
- `neoboard status` no longer reports a healthy app as `unhealthy (HTTP 307)`; it now probes `/api/health`, the same endpoint the container healthcheck uses (#1368)
- `neoboard status` reports the real number of containers and their details instead of always saying "1 containers" with empty fields (#1369)
- The production compose files forward `MIGRATE_ON_START`, so `MIGRATE_ON_START=0 docker compose … up` boots without migrating, as the deployment checklist's rollback step says; left unset it still migrates (#1796)
- Behind HTTPS, pages no longer bounce to `/login` and session API calls no longer answer `401`: the request proxy reads Auth.js's `__Secure-` session cookie, naming it the way Auth.js does, from the `AUTH_URL`/`NEXTAUTH_URL` scheme when set and the request protocol otherwise (#1792)
- The dashboards list shows every dashboard, most recently updated first, instead of one page of 100 that for admins held the least recently updated, so search and the duplicate-name warning see them all (#1789)
- `neoboard logs app` no longer prints nothing and exits 0 against a compose file with no app service; it lists the services it has and exits 1, and `neoboard start --full` points at `docker logs neoboard-app` instead (#1797)
- The release workflow signs and scans the lowercased image name it pushes, so a tag under an owner with an uppercase letter no longer fails at signing (#1780)
- A form field filled in within the 200 ms typing debounce no longer flashes "This field is required" when you leave it, swallows the click that moved focus away, or submits the previous value or trips "required" on Submit; blur, Enter and Submit all use what you typed (#1771)
- Graph node expansion, form submits, form field options and parameter selector options run on the database the widget saves instead of the connection's default (#1824)

### Changed

- A new single-series bar or line chart draws no legend; two or more series get the bottom legend, and existing widgets keep theirs (#1593)
- The public docs no longer claim behaviour the code does not have: SSO login buttons and Enforce SSO, the role a first SSO sign-in gets, what creators and readers can do with connections and queries, Form-only writes, envelope encryption, per-IP rate limiting, query priority tiers, CLI flags and output, chart options that do not exist, 18 chart types where the picker offers 16, and Number, Boolean and Slider parameter types where the editor offers seven others. They now name a known auth bug, SSO users landing in tenant `default` (#1791). A docs guard fails if the most load-bearing of these claims come back (#1790, #1782)
- The documentation is reorganised into seven ordered groups with duplicate tutorials merged, builds for GitHub Pages under a base path with its links and sitemap checked in CI, carries the Graphite & Citrine brand in light and dark, reaches the authentication pages, describes tenant isolation as it is actually enforced, and the README's install commands work as written (#1681, #1318, #1319, #1575, #1573, #1217)
- The documentation site is ready to publish on GitHub Pages, with a sitemap and an Enterprise page, and the in-app help and upgrade links point at it (#1835)
- Test and CI hygiene: CI runs for PRs confined to `connector-sdk/` or `docker/`; tests run shuffled; every package has a coverage floor; E2E collects the server-side coverage it declared; test files are linted; SonarCloud no longer excludes measurable code; ratchets, hooks and test collection that could pass silently now fail; route tests assert the tenant filter each handler passed; the connector-SDK row-limit conformance case has a lower bound; `connection/` actually typechecks; `component/` drops five unused runtime dependencies; admin routes drop a `canWrite` check that could never fail; build artefacts are untracked (#1627, #1630, #1610, #1612, #1611, #1613, #1632, #1633, #1634, #1607, #1631, #1628, #1595, #1297, #1578, #1689)
- Flaky tests fixed at their cause rather than retried: E2E tests give the dashboards they create unique names and delete them by id, wait for a save to land before leaving edit mode, and recover a dead-connector widget through its own Retry; the E2E server no longer idle-closes sockets Playwright's API context reuses; the plugin bootstrap tests load at collection and run against the real `registerExternalPlugins`; the combobox search test runs on the real clock and covers server-filtered seeds; the view-mode and layout-save E2E tests check what their names claim; and the docs link checks derive the repo owner and fail when a pattern matches nothing (#1748, #1749, #1784, #1760, #1767, #1768, #1759, #1765, #1744, #1787, #1781)
- `npm audit fix` applied, taking the dependency tree from 15 advisories to 9 and moving Next to 16.3.0 with no `package.json` change. The nine that remain come from `@neo4j-nvl/react` and `drizzle-kit`, and neither has a forward fix — npm's only suggestion for each is a downgrade to an older major (#1465)
- Docs site upgraded to astro 7.1.4 and starlight 0.41.5, replacing two Dependabot bumps that could never pass together, and CI now fails the docs build when it emits fewer than 10 pages so an empty site cannot ship green (#1461, ahead of deployment in #1318)
- `zod` upgraded to 4.4.3 and the duplicate v3/v4 pair in the tree collapsed to a single copy; chart options still preserve unknown keys (#1397), and invalid request bodies still return a helpful 400 (#1436)
- `AlertDialog` now uses the same exact-centre entrance animation as `Dialog`, so the two sibling modals no longer animate differently (#1373)
- `CLAUDE.md` moved to `.claude/CLAUDE.md`, alongside the hooks, skills and agents it belongs with and out of the repo root. Claude Code reads both paths, so nothing changed about how it loads
- `npm run review:local` targets the active release branch instead of the previous one
- The README leads with the claim nothing else makes — Neo4j and PostgreSQL on one dashboard, self-hosted, with no commercial database licence — instead of comparing NeoBoard to NeoDash. Neo4j now ships its own successor (Dashboards in the Aura console and in self-hosted Enterprise Studio), NeoDash's open-source build is unmaintained and its supported build is sold inside a Neo4j Enterprise agreement, so the migration path stays as a supporting line and is described as it actually is. A guard pins the hero and the first reason to the hybrid claim (#1856)
- The README is cut to the pitch, one light/dark hero image the showcase walkthrough rewrites, and links into the docs, and the Movie Highlights demo shows Neo4j and PostgreSQL widgets side by side, driven by one Actor filter (#1861)
- Vitest caps worker forks at 50% of available parallelism in `app` and `component`, so the suites stop running out of memory on many-core machines — the `app` suite went from 889s with 96 failures to 37s fully green (#1240)

### Added

- Bulk connector reassignment for a single dashboard, from the **Dashboard options** menu. Reassignment previously rewrote every dashboard you could edit and was reachable only from inside the delete-connection dialog (#1376)
- After an import that skipped a connection, the unassigned widgets can be fixed in one action instead of one widget editor at a time (#1377)
- A maximize toggle on the widget editor's query editor, doubling the editing width and giving 2.64× the height on open (#1374)
- Maps take any tile URL template and attribution, including a self-hosted tile server, plus a **none** basemap that makes no tile requests (#1685)
- A gantt **Enable Time Zoom** option, on by default, that removes the zoom slider and gives its height back to the plot (#1686)
- Documentation pages for an air-gapped install and for running from a build (node, systemd, Kubernetes), and a connector-author guide rewritten against the real SDK with type-checked examples (#1683, #1712, #1697)
- A **Tour NeoBoard with demo data** page in Start here, walking the seven demo showcases with screenshots the showcase walkthrough writes, so they cannot drift from the app (#1682)

### Removed

- **Breaking:** circle packing and treemap are no longer chart types in the app, and a NeoDash import skips those reports with a note (#1687)
- **Breaking:** the Carto Light and Carto Dark map presets are gone, since without an API key they served tiles watermarked "API KEY REQUIRED"; a map saved with one needs a new Tile Layer (#1685)
- **Breaking (component API):** the deprecated `DEEP_OCEAN_*` palette exports, the palette-id alias layer and the bar chart's boolean `stacked` prop (use `stackMode`). NeoDash bar reports now import stacked unless set to grouped, matching NeoDash's default (#1684)
- The legend-position option (legends always sit at the bottom) and six editor options that never had an effect: graph node size and physics, JSON font size, copy button and theme, and map popups (#1593, #1472)
- Radar tiles in the demo dashboards, since radar is not offered in the chart picker (#1722)
- The enterprise edition is not part of this release: the `NEOBOARD_EDITION` switch and the `OIDC_*` variables are gone from both example env files and both production compose files, the single sign-on setup page is gone from the documentation, and the feature list keeps only the one feature that has code behind it. The single sign-on code itself stays and is dormant — it runs only for an operator who sets the variable by hand. The enterprise edition resumes in 1.7 (#1845)

### Security

- Every tenant table has an index leading on `tenant_id`, and composite foreign keys make the database reject a connection, dashboard, share, template or API key that references a user or dashboard in another tenant. Ships as one migration (#1646)
- The unauthenticated `/api/docs` page loads its pinned Swagger UI assets with `integrity` and `crossorigin`, so an altered CDN response is blocked instead of running on the NeoBoard origin (#1721)
- Self-service password changes and profile updates are audited, with no password material recorded (#1276)
- Next.js 16.3.4 clears the high-severity `sharp` advisory (#1723)
- The build-time tenant-scope ratchet checks where a tenant value comes from rather than whether the word `tenantId` appears, judges raw SQL per table and sees namespace-imported tables. It is still a safety net, not runtime enforcement (#1626)
- Duplicating, saving or importing a dashboard, and reassigning a connection, now require access to every connection involved, so a viewer share stays bound to the dashboard's queries. Editors can still save on the connections already on the dashboard (#1816)
- A viewer share or public dashboard runs a query only on the connection and database a widget on that dashboard saves it with, so view-level users can no longer choose another database on the same connection. Connection owners, tenant-shared connections, admins and edit-level access still choose the database (#1822)
- View-level queries must match their saved text exactly (#1827)
- Form submits require access to the dashboard they name, and unknown or inaccessible dashboards and widgets get the same refusal (#1832)
- Everyone who can open a dashboard can submit its forms, which run only their saved query on their saved connection and database, and only people with access to a connection can add or change forms on it (#1831)
- Only a dashboard's owner or an admin can make it public or private

## [1.4.0] — 2026-07-29 — Audit, observability & correctness

An internal documentation audit cross-checked the repo's own claims against its code and found several that nobody had ever executed: features that were declared, exposed, and inert. This release makes them real, and fixes a set of correctness bugs that rendered cleanly and returned wrong answers. If you run NeoBoard, the items in **Added** and **Security** change what you can actually rely on.

### Added

- The audit trail now records. `auditLog()` previously had zero callers, so `GET /api/audit-logs` faithfully listed an empty table forever while the schema and the 25-action taxonomy made the feature look implemented. There are now 21 audit call sites covering connection create/update/delete/reassign, dashboard create/update/delete/share/share-revoke/import, user create/update/disable/password-reset/role change, API key create/revoke, encryption-key rotation, and SSO provider mutations. Rejected mutations write no entry, and secret-bearing routes record field names and a `secretRotated` flag rather than values (#1234, #1281)
- A test-time ratchet fails the build when a query against a tenant-scoped table omits its tenant filter (#1226). Read this precisely: it is a build-time safety net, **not** runtime enforcement. There is still no ORM-level or middleware-level tenant injection, and writing `eq(table.tenantId, session.tenantId)` per query in the route remains mandatory. The audit behind it walked 96 query sites across the 8 tenant-scoped tables and found no leak — 80 were explicitly scoped and all 16 unscoped sites were deliberately instance-wide (key rotation, first-admin gates)
- `neoboard db restore <file> [--clean] [--force]` — the half of backup the CLI never had. `db dump` existed with no counterpart, so the one procedure an admin runs while their instance is down was the least supported path in the product. Preconditions are runtime refusals rather than prose: an unreachable database refuses (the table listing doubles as the reachability probe, so "cannot read" can never be mistaken for "empty"), a non-empty target without `--clean` refuses and names the tables it found, and a running app refuses without `--force` (#1278)
- `neoboard doctor` now verifies that `ENCRYPTION_KEY` can actually decrypt what is stored, not just that it is 64 hex characters. A mismatched or regenerated key previously booted clean, passed `/api/health`, passed `doctor`, and then failed on every widget with Node's raw `Unsupported state or unable to authenticate data` — naming neither the key nor the fix (#1274)
- A drift guard test over the hand-maintained OpenAPI spec: every route file and exported HTTP method must appear in the spec, and every spec path must map to a real route. Opt-outs for internal routes are an explicit list, so they show up in the diff. Two missing GET operations were found and documented on the first run (#1236)
- `npm run verify`, `npm run sonar:local`, and `npm run review:local` — run the CI gate, a real SonarCloud branch scan, and the CodeRabbit review locally before pushing (#1253)
- A `design-reviewer` agent that captures Storybook in light and dark and judges appearance against the taste document, plus owners for two other previously unowned review checks (#1261)
- Released container images are now scanned for vulnerabilities, signed with cosign, shipped with an SBOM attestation, and built for `linux/arm64` as well as `linux/amd64` (#1224)
- `neoboard` installs generate and print an `ADMIN_BOOTSTRAP_TOKEN`. Without it a fresh `install.sh` produced a running instance nobody could ever log into — the first-admin signup form rejected every input (#1312)

### Changed

- **Breaking (component API):** the `cascading-select` parameter widget type is gone. Cascading selects were built on raw Radix `Select` and therefore had no type-to-search at all, which is the one thing a cascading select exists for. `CascadingSelector` is collapsed into `ParamSelector`, which gained optional `parentValue` / `parentParameterName`; cascading is now keyed on having a parent rather than on a widget type, and the Parent Parameter field moved into the Select editor. There is no back-compat shim (#1360)
- **Changed output:** PostgreSQL `int8` and `numeric` scalars now arrive as numbers and `interval` as text. Previously `SELECT count(*)` yielded the string `"42"` on PostgreSQL and the number `42` on Neo4j for the same logical query, and `numeric` scalars were strings while `numeric[]` elements were floats (#1307)
- **Changed output:** Neo4j integers outside ±2^53 are returned as strings rather than `bigint`, matching what the parser's own documentation already claimed (#1304)
- **Changed default:** chart percentages render to one decimal place, and pie labels, tooltips and donut centre values all route through the shared `formatNumber`. One dashboard previously showed `$45,231`, `2751` and `38.09%` side by side (#1248)
- Dark mode no longer composites low-alpha citrine over near-black, which read as brown or olive rather than amber. Selected sidebar rows and hover surfaces use a neutral dark selection surface, area fills use an in-hue gradient fade on both the styled and the default code paths, and the theme is now read reactively instead of being sampled once at chart mount (#1244, #1264, #1286)
- Widget cards reserve the subtitle line whether or not a subtitle is set, so charts in a row start their plot areas at the same height (#1246)
- All cartesian charts share one gridline treatment, and bar widgets keep their category labels in compact layouts instead of rendering unlabelled bars (#1247)
- In the graph widget, a plain click selects only that node instead of accumulating a selection — which had made the single-selection property inspector unreachable after the second click. Cmd/Ctrl+click toggles multi-selection (#1191)
- Graph widgets now mark APOC virtual nodes (negative element IDs) as explicitly unresolvable and decline to expand them, rather than offering an expansion that cannot succeed (#1361)
- Field-type and JSON-syntax colours moved off raw Tailwind palette classes onto tokens, an on-destructive foreground token was added for the toast close button, and a ratchet test guards against raw palette shades reappearing in token maps (#1249)

### Fixed

- Pie "Top N Slices" kept the first N rows in query order instead of the N largest. Unless you had also enabled the separate "Sort Slices by Value" toggle — which defaults to off — the chart silently collapsed the largest slice in your dataset into "Other" and rendered cleanly. This is a wrong answer a user would have believed (#1287)
- Neo4j integers above 2^53 failed `JSON.stringify` and returned an opaque `500 Query execution failed` for the _entire_ query. A single snowflake ID, epoch-nanosecond value, checksum or large `id()` lost the whole result set, with no indication which column caused it — and the same query worked in Neo4j Browser (#1304)
- Neo4j temporal values are now formatted with the driver's own lossless `toString()` instead of three hand-rolled branches. `LocalTime` rendered nanoseconds as if they were milliseconds — a 10^6 error affecting roughly one in ten times — `DateTime` dropped its timezone offset and all sub-second precision, and the unpadded `h:m:s` output broke lexicographic sort in table widgets. All three failed silently, showing a plausible wrong value (#1306)
- A single non-finite coordinate made Leaflet throw and replaced an entire map widget — 1,000 valid markers included — with "Chart failed to render". Non-finite markers are now dropped (#1288)
- The markdown widget's inline-emphasis passes ran over already-generated HTML and spliced `<em>` tags into `href`, `src` and `target` attributes; headings also carried no size class, so every heading rendered at 14px (#1290)
- Clearing a numeric parameter input wrote `0` instead of leaving the field blank, because `Number("")` is `0`, not `NaN`, so the `isNaN(Number(raw))` guard never fired for the one input that reaches it (#1292)
- Documentation accuracy pass. The docs site documented seven environment variables that exist nowhere in the code, invented CLI output, and made incorrect query-safety claims; `API_KEY_HMAC_SECRET` was missing from the Required Variables table, so an operator following the configuration page verbatim hit a boot failure (#1316). `CLAUDE.md` and `ARCHITECTURE.md` were corrected where they asserted behaviour the code does not have — a nonexistent `chart-registry` module, a nonexistent `--skip-migrations` flag, ORM-level tenant enforcement, and stale component counts (#1235, #1355)
- Operator runbooks corrected. The documented restore recipes failed against a non-empty database (no `--clean`, and an auto-migrating app that created the schema before `pg_restore` ran) and never warned that a backup taken before a key rotation becomes permanently undecryptable; the real migration escape hatch is `MIGRATE_ON_START=0` and appeared in no operator doc; and the key-rotation procedure told operators to send a session cookie as an `Authorization: Bearer` header, which returns 401 (#1219, #1222, #1277)
- `bash install.sh` — the README quick start — failed on every fresh clone, because `npm install --prefix` means the _global_ install location to npm and broke the postinstall `npm link` (#1309)
- The published `@neoboard/cli` could not run outside the monorepo: project-root detection threw, and the compose files were not packaged (#1315)
- `neoboard config set ports.app 4000` was honoured by doctor, the readiness probes, the generated `DATABASE_URL` and the banner URLs — but not by the actual port bindings, which stayed hardcoded (#1313)
- A missing `API_KEY_HMAC_SECRET` now fails fast with the generate command instead of crash-looping, and it is listed in the compose files, the Dockerfile, and both "Required env vars" headers (#1221)
- Connecting to a database on the host via `localhost` failed with the driver's `Could not perform discovery` error, which never mentions Docker. The error now explains that `localhost` is the container, and the loopback rewrite to `host.docker.internal` is skipped where that alias does not resolve, so Linux users keep the accurate `ECONNREFUSED` and the `--expose-host` hint (#1346, #1348)
- Test and CI hygiene: root-level `scripts/` and `eslint.config.js` changes no longer skip CI entirely, the E2E login helper no longer produces false timeout failures under load (21 in one local run, none of them a real defect), `auth.spec.ts` no longer fails deterministically when run alongside `auth-states.spec.ts`, the CLI integration workflow no longer hides a build failure behind `continue-on-error`, and Storybook no longer warns about a story glob matching nothing on every start (#1263, #1272, #1323, #1356, #1251)

### Security

- An explicit `?sslmode=require` in a PostgreSQL connection URI was parsed and discarded, so the connection was established **unencrypted** — with no error, no warning, and a green "Test Connection". `sslmode` is the only way to request TLS (the "Reject Unauthorized SSL" switch only affects certificate verification once TLS is already on), so there was no working way to demand encryption. `sslmode` is now honoured (#1299)
- The connection-module cache key omitted both the password and any tenant discriminator, so two connection rows in different tenants naming the same host, username and database collapsed onto one cached pool. A caller who knew the URI and username but not the password received a working, already-authenticated pool belonging to whoever cached it first. The key now includes the password and tenant (#1300)
- The login form's submit is gated on React hydration. Before hydration a click ran the browser's native form submit — a GET that put the email and plaintext password in the URL, and therefore in browser history and any access log (#1321)
- Any authenticated user could permanently wedge a connector's query scheduler by submitting a whitespace-only query: `runQuery` returned without invoking a terminal callback, so the slot never freed. After `maxConcurrent` such requests every subsequent query on that connection failed with 408/503 until the process restarted. The shared SDK helper now always settles the caller (#1301)
- Write queries buffered the entire result set into the Node heap before the row limit was applied, so `MAX_ROWS+1` bounded only what was _displayed_. One Form submit against a large table could exhaust the heap shared by every tenant on the process. Both connectors now drain writes through a cursor (#1298, #1326)
- Secrets are redacted at the pino logging boundary by default, at three install points covering the merged record, the message string and printf args, and the bare-Error path. Previously the always-on redaction covered five key names at one nesting level, and the URI-aware scrubber ran only under `LOG_ANONYMIZE=true`, which defaults to false. The audit found **no active credential leak** — all 33 `console.*` sites were reviewed and the connection package was already hardened — so this is defense in depth against a future call site, not a fix for a known exposure. Note that audit middleware still logs user-supplied query text verbatim; a secret embedded in a query literal reaches structured logs (#1227)
- `neoboard doctor`'s credential probe reported "no stored credentials yet" on every local-mode install because its SQL never survived the shell, silently disabling the check entirely. A check that reports "nothing to verify" when it is broken is worse than no check (#1352)

### Removed

- `app/tsconfig.tsbuildinfo` and `app/next-env.d.ts` are no longer tracked in git. Both are regenerated by every build, so `git add -A` swept them into unrelated PRs (#1241)
- The dead MDX story glob in the Storybook config (#1251)

## [1.3.0] — 2026-07-23 — Design system polish & hardening

Works through epics A–F of the v1.0 component-library audit, plus a round of ops/DX hardening and test-debt cleanup. The themes a user will notice: one consistent interactive colour, accessibility that holds up under keyboard navigation and dark mode, a tighter chart offering, and error messages that say what actually went wrong.

### Added

- Spinner, Progress, Toggle and ToggleGroup primitives, all honouring `prefers-reduced-motion`; existing loading buttons and overlays now share the one Spinner (#1129)
- `success` and `warning` variants on Button, and `secondary` / `tonal` / `success` / `warning` / `outline` on Alert, so Button, Badge and Alert share one variant vocabulary (#1126)
- A `size` scale (`sm` / `default` / `lg`) shared by Input, Textarea and Select triggers, plus a `FieldError` element for associating an error message with its control (#1127)
- Documented keyboard contracts for DataGrid, QueryEditor, Combobox and MultiSelect (#1128)
- Stories for six previously undocumented components, and "when to use / when not to" docs on every UI primitive; the README now states the `ui` vs `composed` tier rule (#1130)
- Visible keyboard-shortcut hints on the dashboard toolbar — ⌘E / ⌘S / ⌘⇧N on macOS, Ctrl equivalents elsewhere (#1156)
- Specific, sanitized failure messages for form writes: a missing required field now names the field instead of reporting "Write query execution failed" (#1162)
- Admin-only version, migration status and per-connection query-scheduler statistics in `GET /api/health`, so operators can confirm which build is live and whether migrations are current (#930)
- Column filters on the admin users table, so a specific user can be found without paging through the list (#1004)
- Reverse-proxy documentation with working nginx, Caddy, Traefik and cloud load-balancer configurations (#932)
- `neoboard demo` now seeds creator and reader accounts alongside admin and lists all three in the ready banner (#921)
- A Movie Highlights demo dashboard showing what a finished real-world Neo4j dashboard looks like — KPIs, live map, rule-based table styling and click-to-filter parameters (#1192)
- Multi-level sunburst examples in the demo showcases, replacing the single-level one (#1159)

### Changed

- Focus rings, links, tab indicators, selection highlights and tonal fills now render citrine amber in both themes, reversing the indigo accent introduced in 1.1.0. **Breaking for design-token consumers:** `--ring` and `--accent` change hue, and `--warning` shifts so it stays distinguishable from the interactive colour (#1125)
- Exactly one error red across the library. **Breaking:** dark-mode `destructive` buttons render as a light red surface with near-black text instead of dark red with white text, chosen for text legibility in both themes (#1126)
- **Breaking:** `size` on Input and Select triggers is now the shared design size scale; the native numeric `size` attribute is no longer accepted on Input (#1127)
- Circle packing, treemap, choropleth and radar no longer appear in the chart picker. Existing widgets using them keep rendering and keep showing their type when edited — only new selection is gated, so a fresh install offers 16 selectable chart types rather than 20 (#1158)
- The modal entrance animation changed from sliding up from the bottom to a scale-and-fade (#1155). This did not fully centre the entrance; see the note under Unreleased
- The Docker healthcheck start period is raised to 30s, and the Dockerfile's env documentation points at `.env.example` instead of duplicating it (#931)

### Fixed

- Graph widget nodes rendered invisible — node colours are now converted to hex for the NVL renderer (#1157)
- Dark-mode readability across charts and maps: bar and pie value labels, radar axis names, choropleth legend and region labels, graph relationship lines, and Leaflet attribution and disabled zoom controls (#1154)
- Number-range parameters render two knobs (min and max) instead of one (#1161)
- The chart-type list and other comboboxes scroll with the mouse wheel inside a dialog (#1160)
- Entering or leaving dashboard edit mode keeps the current scroll position instead of jumping to the top (#1163)
- Resizing the browser window in edit mode no longer marks the dashboard dirty or overwrites the saved layout with the narrow-column reflow; layout is persisted on drag and resize only (#1194)
- The widget editor's query placeholder follows the connection's language instead of keeping the Cypher example after a switch to SQL, and the preview Run button no longer shifts position when an error appears (#1193)
- Admin users list ordering is deterministic — without a sort tiebreaker, rows at a page boundary could appear on two pages or none (#1004)
- Tonal text contrast is locked to WCAG AA in both themes by a computed-contrast test, and 14 interactive elements that were missing a visible focus ring — widget drag handles, chart tiles, sidebar items, field-picker rows, graph toolbar controls and others — now have one (#1128)
- The signup page no longer flashes its form before registration status has loaded (#1168)
- The demo feedback form no longer fails on submit; the insert was omitting the NOT NULL `rating` column (#1164)
- `neoboard setup --mode local` no longer times out waiting for Postgres on hosts without the `pg_isready` client binary; readiness now uses a TCP probe (#1091)
- Seeded demo connections use the mode-correct database host, so data sources are reachable in Docker instead of being refused (#1152)
- Closed coverage gaps in the connection package — pool exhaustion, restart recovery, complex Neo4j schemas, concurrent writes and injection attempts — and split its test run into parallel and serial passes to remove container-contention flakes (#742)

### Security

- Form write failures return a message derived only from the error code and the offending column or constraint name; the raw driver message, SQL text and row data stay server-side, and query-structure errors deliberately stay generic (#1162)
- Deployment detail in `/api/health` — version, migration state, scheduler statistics — is gated behind an admin session and is never exposed on the unauthenticated probe surface (#930)

### Removed

- The `--danger` and `--danger-foreground` design tokens; `--destructive` is the single error red. **Breaking** for anything referencing them directly (#1126)

## [1.2.0] — 2026-07-01 — Connector SDK & plugin seam

Makes NeoBoard connectors buildable as external repositories. The stable connector contract is extracted into its own package, the four paths that were still hardcoded to the two built-in connectors now resolve through the plugin registry, and a reusable conformance harness lets a connector prove it honours NeoBoard's query-safety rules. **No new connectors ship in core** — MSSQL and MySQL are to ship as external repositories, outside this release. **For connector authors:** `@neoboard/connector-sdk` is versioned `0.1.0` and is **not published to npm**; it is an in-repo workspace package. Because nothing external consumes it yet, unused parts of its surface were deleted rather than deprecated — see Removed if you are already building against the in-repo package.

### Added

- `@neoboard/connector-sdk` (0.1.0), a new in-repo workspace package holding the stable connector contract: the `ConnectorPlugin` / `ConnectorRegistry` types, the `ConnectionModule` and `AuthenticationModule` base classes, `ConnectorError` plus its detection helpers, the shared config/result types, and the query-safety helpers. The built-in Neo4j and PostgreSQL connectors are refactored onto it, so the package is dogfooded rather than kept as a parallel copy of the types (#1117)
- Connection forms are generated from a connector's declared `formFields` — text, number, password, select and boolean fields, with required markers, descriptions and per-field errors — so a registry-supplied connector gets a working create-connection dialog with no core change. The edit dialog keeps its hand-written credential fields, which have bespoke "leave blank to keep existing" semantics (#1118)
- Connectors can supply their own schema introspection through an optional `createSchemaManager()` factory on the plugin, resolved by connector type through the registry. A connector that declares none resolves to nothing and simply has no schema panel (#1119)
- The query editor selects its language from the connector's declared `queryLanguage` rather than from its type (#1120)
- Registry-supplied connector types are accepted end to end through request validation and query execution, so adding a connector no longer requires a core code change per type (#1121)
- A framework-agnostic conformance harness, `buildConformanceCases()`, exported from the SDK. It returns cases any connector wires into its own test runner to prove that a write query is rejected under read-only access, that results are capped at the row limit and flagged as truncated, and that the configured timeout is honoured. Both built-in connectors run it against real databases (#1122)

### Changed

- `@neoboard/connection` now depends on the SDK and re-exports it, so its public API — including the `/connector-types` subpath — is unchanged for existing importers. Builds must run the SDK before `connection` and `app` (#1117)
- Built-in form-field definitions and query-language names are single-sourced in driver-free modules, exposed as `@neoboard/connection/form-fields` and `@neoboard/connection/query-languages` (#1118, #1120)
- The `connection.type` column changes from a PostgreSQL enum to `text` (migration `0011`) so a registry-supplied type can be stored. Existing values are preserved (#1121)
- `neoboard plugin list` still prints a fixed built-in connector list. This is deliberate: coupling the published CLI to the unpublished SDK would break global installs, and external connectors already list through `neoboard-connectors.json` (#1121)

### Fixed

- Neo4j graph property extraction no longer reads the driver's undocumented `record._fields` internal, which could break silently on a driver upgrade; it uses the public record API instead (#1116)
- An unrecognized connector type is no longer mislabeled as PostgreSQL during query execution — it resolves to an explicit unknown sentinel (#1121)
- The query editor and the widget-library and template-browser code previews no longer fall back to SQL or Cypher highlighting for a connector whose language they do not recognize; they render plain text. This also fixes a placeholder check that never matched, because it compared the connector type against a language name (#1120)

### Security

- Connector types are validated in the API layer now that `connection.type` is free-form text — the database column no longer constrains the accepted set (#1121)
- The read-only, row-limit and timeout invariants are now externally checkable, which is what stops a connector built outside core from quietly bypassing query safety. Cancellation is not covered: the `ConnectionModule` contract has no generic cancel API, so it cannot be verified generically (#1122)

### Removed

- The never-thrown `ConnectionError` / `QueryError` / `SchemaError` / `QueryTimeoutError` hierarchy and the empty `BaseAdvancedOptions` interface, both previously exported from `@neoboard/connection` (#1116)
- `ConnectorFormField.default`, which no renderer or validator read (#1118)
- The `CONNECTOR_LANGUAGES` display map, superseded by `CONNECTOR_QUERY_LANGUAGES` (#1120)
- The unused `registeredConnectorTypes()` helper; `isRegisteredConnectorType()` remains (#1121)
- The optional `assertNoLeak()` conformance hook, which no connector implemented (#1122)

## [1.1.0] — 2026-06-23 — Graphite & Citrine design system

NeoBoard's UI was, visually, thinly-reskinned shadcn defaults. This release replaces that with a deliberate design system — new colour palette, self-hosted typography, and real elevation, radius and motion scales — then dogfoods the whole app across seven review sessions (#895) and fixes everything those sessions turned up, from unreadable Postgres date columns to a single-line Markdown editor.

### Added

- Surface and elevation tokens — `--surface` / `--surface-2` for card and nested-panel backgrounds, `--border-strong` for input borders and dividers, `--accent-soft` for hover/active fills, and a warm-tinted `--shadow-sm/md/lg` scale (#820, #823)
- A radius scale — `--radius-sm` for controls, `--radius-md` for cards, `--radius-lg` for dialogs, `--radius-pill` for badges — instead of one 0.5rem corner everywhere (#831)
- Self-hosted Geist Sans (display) and Inter (body), exposed as `--font-display` / `--font-body`, with a heading scale (`text-display`, `text-h1`–`text-h3`) and tabular numerals on KPI values, chart axes and numeric table cells (#830)
- Motion vocabulary — easing and duration tokens, a subtle hover lift on interactive cards, and an animated skeleton shimmer that falls back to a static block under `prefers-reduced-motion` (#833)
- `tonal` button variant for warm secondary actions (#824)
- Card density options plus a `CardKpi` sub-component for compact, left-aligned KPI display (#825)
- Sidebar section labels, an accent-bordered active item, and a proper wordmark lockup in the sidebar header (#826, #834)
- Semantic `--success` / `--warning` / `--danger` tokens with matching badge variants, so status chips read as colour rather than a heavy graphite pill (#1094)
- Dashboards can now be renamed from the UI — the API supported it but nothing called it (#1045)
- Saving and deleting a dashboard now confirms with a toast instead of succeeding silently (#1046)
- Dashboard list search with an empty state, and a non-blocking warning when a new dashboard reuses an existing name (#1048)
- Branded not-found page for invalid or inaccessible dashboard URLs, replacing the stock Next.js 404 (#1047)
- Legend position control (top/bottom/left/right) for bar and line charts (#1053)
- Connections can be renamed from the edit dialog, the list shows per-connector-type icons, and the silent 25-row preview cap is now stated in the UI (#1043)
- API keys list shows a masked key prefix so a token seen in logs can be matched to a row (#1038)
- "API Docs" entry in settings — the Swagger UI at `/api/docs` existed but was undiscoverable (#1056)
- Dashboard shares can have their role changed inline, and an Editor share on a reader-role user is labelled as having no effect rather than silently doing nothing (#1056)
- Form widgets warn at configuration time when the selected connection is read-only, instead of failing when an end user submits (#1051)
- Accessible empty and error states — a screen-reader-readable "No data" element for bar charts (#1053), a polished data-grid empty state (#1105), an icon for the single-value error state (#1106), descriptive aria labels on every chart type (#1108), and a status role on the connection badge (#1059)

### Changed

- **BREAKING — the default colour palette is replaced.** Deep Ocean is gone; `--primary`, `--background`, `--accent` and the `--chart-1`–`--chart-10` data colours all carry new values (near-black graphite base, citrine amber data palette, colourblind-checked). The palette id `deep-ocean` and the `DEEP_OCEAN_LIGHT` / `DEEP_OCEAN_DARK` exports still resolve — they alias the new Citrine default — so existing dashboards keep rendering, but they do not look the same. Anything that hardcoded the old values, or assumed a single uniform `--radius`, needs revisiting (#820, #821, #831)
- **BREAKING — the interaction accent is indigo, not amber.** `--ring`, `--accent` and `--accent-soft` moved to indigo, because amber collided with the warning colour and could not hold a 3:1 focus-indicator contrast on white. Citrine moved to a new `--brand` token (the wordmark), amber is now warning-only, and the chart data palette stays citrine (#1104). Reversed in 1.3.0 (#1125)
- **BREAKING — typography no longer falls back to `system-ui`.** Headings render in Geist Sans and body text in Inter, both self-hosted (#830)
- **BREAKING — control heights changed from `h-9` to `h-10`** for buttons, inputs and selects, and the harsh blue focus ring is replaced by a softer two-pixel accent ring with an offset. Layouts that depended on the old heights will shift (#824, #827)
- **BREAKING — Tabs default to an underlined style.** Pass `variant="pill"` to keep the previous filled look (#829)
- Charts ship styled out of the box: compact axis numbers (`45.2K`, not `45,200`), soft gridlines, 1.5px lines with a fading gradient fill, rounded bar tops with values no longer floating above them, gapped pie slices, and tooltips that match the app's popover styling (#822)
- Cards use the medium shadow by default, and dropdowns, popovers and dialogs use the large one, so layers are visually distinct (#823)
- Dialogs fade and slide in over a blurred backdrop instead of scaling in over a solid black overlay (#828)
- Connection test failures are classified and actionable — "Connection check returned false" no longer stands in for wrong password, unknown host and closed port alike; a blocked write in the query preview says writes aren't allowed instead of surfacing a wrapper syntax error; the create form reports all missing fields at once; and a malformed URI is caught before it can be saved (#1043)
- Query read-only enforcement is now explicit: `accessMode` is passed from every call site to the connector rather than relying on a default being spread into config (#1044)
- A view-only sharee's write attempt returns 403 like any other read-only denial, instead of 404; non-sharees still get 404 so dashboard existence isn't leaked (#1056)
- Parameter names are normalised, so calling a parameter `param_status` yields `$param_status` rather than the doubled `$param_param_status`; and the widget-editor preview now shows "Waiting for parameters…" for unbound tokens instead of a raw Postgres syntax error (#1055)
- Data grid polish — the rows-per-page control shows the current page size, snake_case column names are humanised in the hide-columns panel, and rows have a hover highlight (#1055)
- Changing your own password now redirects to the login page instead of showing a raw "Unauthorized" (#1035)
- Failed dashboard imports name the offending field near the preview instead of a bare "Required" under the file picker (#1048)
- Widget Lab cards for content-only widgets (Markdown, iframe) show a neutral "Content widget" label instead of an inherited connector tag and "No query", and long template names get a tooltip (#1053)
- Password form and profile polish — inline styled validation replaces native browser tooltips, the duplicated success alert plus toast is now a single signal, the users table renders one consistent role control on every row, and password fields carry the right `autocomplete` attributes (#1038)
- Focus rings, motion and radii across the composed components were routed through tokens rather than one-off values (#832, #1096)

### Fixed

- PostgreSQL `DATE` and `TIMESTAMP` columns serialised to `{}`, making raw temporal columns unusable in tables and charts (#1054)
- Table styling rules targeting "color" silently applied no text colour (#1057)
- `neoboard demo seed`, `db seed` and `db reset` encrypted connector credentials with the wrong key in Docker mode, so every seeded widget failed to decrypt (#1039)
- The connection "Duplicate" action copied only the name, leaving URI, username and database blank (#1042)
- Connection dialog footer buttons scrolled out of view once Advanced Settings was expanded (#1041)
- A credential decrypt failure during a connection test surfaced as a raw 500 with a generic message instead of an actionable result (#1040)
- Logging out preserved `callbackUrl`, so the next user to log in landed on the previous user's page (#1037)
- The "Create User" button rendered for reader-role users on `/users` even though the action was denied (#1036)
- The Markdown widget's content field was a single-line input, making multi-line markdown impossible (#1049)
- Graph-dense dashboards exhausted the browser's WebGL context limit and left dead canvases; graph widgets are now mounted only when in the viewport (#1052)
- `PageHeader` used `text-2xl font-bold`, breaking the new type scale on every page (#1058)
- Chart legibility and brand consistency — labels on coloured fills in treemap, sunburst and circle packing (#1095), circle-packing parent labels hidden behind their children (#1101), off-brand hardcoded colours in gantt, pie and choropleth (#1107), geo colours and map markers (#1100), and the circle-packing, graph and gauge palettes (#1097, #1098)
- Maps lost their pan and zoom on every re-render, and graph node selection wasn't reflected back into the view (#1113)
- Treemap tile labels broke mid-word instead of ellipsising at the tile edge (#1053)

### Security

- Widget query failures no longer render the raw database driver exception to every role — readers see a clean message, and driver detail is withheld from non-owners, so dialect and schema fragments don't leak through a shared dashboard (#1050)
- Read-only enforcement no longer rests on an implicit config default that a refactor could silently drop; the access mode is passed explicitly and pinned by tests (#1044)
- iframe widget URLs are validated at configuration time — `javascript:` and `data:` schemes are rejected and plain `http` is flagged (#1053)

### Removed

- The app no longer pulls a second copy of Inter from Google Fonts; the self-hosted `--font-body` face is the single source (#1059)
- Dead `chartTypePreviewColors` map (#1102)

## [1.0.0] — 2026-05-17 — Pre-launch polish

The polish cycle ahead of v1.0 going public. Focuses on first-time-user experience: clearer errors, actionable hints, troubleshooting docs, and fail-fast configuration.

### Added

- `neoboard logs` and `neoboard plugin` unit test coverage (#793, #794)
- Actionable error classification for `neoboard db migrate` failures with connection/lock/schema/unknown buckets and per-bucket recovery hints (#795)
- Comprehensive setup troubleshooting guide covering npm install, Docker port conflicts, DB connection refusals, migration drift, ENCRYPTION_KEY mistakes — plus runbooks for Apple Silicon Docker issues, OAuth redirect mismatches behind a reverse proxy, and production ENCRYPTION_KEY loss recovery (#796)
- Documentation for ENCRYPTION_KEY rotation and credential-loss semantics (#797)
- Advanced `defineChartPlugin` API documentation (#798)
- Actionable hints for plugin validator failures pointing at the authoring docs (#799)
- Connection test error classification (`auth` / `network` / `bad_uri`) with hint surface in the UI (#800)
- HTTP `Retry-After` header for transient query failures so clients back off correctly (#802)
- Healthcheck for the `neoboard` service in the full-stack Docker compose (#803)
- "Administration" section in the docs sidebar — deployment checklist, monitoring, and backup-restore pages are now navigable
- Fail-fast environment validation at cold start — required vars (`ENCRYPTION_KEY`, `NEXTAUTH_SECRET`, `DATABASE_URL`) are checked in `register()` and surface a clear stderr listing instead of cryptic runtime errors. `SKIP_ENV_VALIDATION=1` is the build-script escape hatch.
- Reader-role empty-dashboard state CTA — first-time readers now see a "Read the docs" button instead of a dead-end message
- `@neoboard/cli` published to npm — `npx @neoboard/cli setup` is the recommended install path

### Changed

- Comprehensive annotations on `app/.env.example` covering every variable, required/optional status, generation commands, and rotation warnings (#801)
- `REGISTRATION_ENABLED` default flipped to `false` so production deployments don't accidentally ship an open `/signup` endpoint. Dev and demo flows enable it explicitly.
- README quick start leads with `npx @neoboard/cli setup`; the cloned-repo path remains for contributors
- Workspace versions reset to `1.0.0` to match the first-public-release branding

### Fixed

- E2E suite updated to assert the new `408 + Retry-After` behavior for transient query failures introduced by #802

### Security

- Cold-start env validation refuses to boot when required secrets are missing or malformed, preventing the app from running with weak defaults

[1.0.0]: https://github.com/alfredo1996/neoboard/releases/tag/v1.0.0
