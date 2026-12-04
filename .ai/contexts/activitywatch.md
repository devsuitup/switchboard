---
verified: f9e691b7 2026-11-29
covers:
  - "public/activity-reporting-panel.js"
  - "src/main/integrations/activitywatch/activitywatch-client.js"
  - "src/main/integrations/activitywatch/activitywatch-reporter.js"
---

# Context: activitywatch

Switchboard reports session activity to a local [ActivityWatch](https://activitywatch.net)
server when turned on in Settings → Integrations → Activity Reporting. Off by
default; off, nothing is sent and no connection is attempted.

## Key files

| File | Role |
|---|---|
| `src/main/integrations/activitywatch/activitywatch-client.js` | HTTP: bucket creation, heartbeats, span upserts, a probe. Assumes the server is absent. |
| `src/main/integrations/activitywatch/activitywatch-reporter.js` | Focus and session lifecycle → two buckets. Pure; timers, clock and idle time injected. |
| `main.js` | Builds both; feeds the reporter from `open-terminal`, `runScheduleCommand`, the PTY exit handler and shutdown; the IPCs; injects `rekeyActivity` into `session-transitions.js`, whose `rekeySession` calls it beside `rekeyMcpServer` (a Codex tab's launch detection re-keys there too). |
| `public/app.js` | `reportActivityFocus()`, `reportActivityTitles()` — the renderer owns which session is shown and whether the window has focus. |
| `public/activity-reporting-panel.js` | The Settings toggle and status line. |

## Two buckets, two mechanisms

Attention and work that ran are different quantities; a sum answers neither.
They differ by bucket **and** by type:

| | Attention | Running |
|---|---|---|
| id | `aw-watcher-switchboard_<hostname>` | `aw-watcher-switchboard-running_<hostname>` |
| type | `app.editor.activity` | `app.session.running` |
| holds | the one session on screen while the window has focus | every CLI session (Claude or Codex) while it runs — boundaries under [Running](#running) |
| data | `{project, path, session, title?, file}` — `file` is the title, else the id | `{project, path, session, title?}` |
| written by | heartbeat | one upserted event per session — see [Checkpoints](#checkpoints) |

**The types differ on purpose.** ActivityWatch's web UI picks editor buckets by
type (`bucketsByType(…, "app.editor.activity", true)`), not id: a running bucket
of that type would be summed with attention in the Editor view, which shows
attention grouped by `project` and by `file`.

**The mechanisms differ because heartbeats cannot express concurrency.** The
server merges a heartbeat only into the bucket's latest event, and only when
`data` is identical. One focused session merges; concurrent sessions interleave
their `data`, so every beat becomes its own zero-duration event. Each running
session is therefore its own event, sent by `POST /events` with the span the
main process measured — see [Checkpoints](#checkpoints). Overlap is what
queries expect: `merge_events_by_keys` gives per-session totals, `period_union`
wall-clock time.

Busy/idle is in neither bucket: it flips several times per turn and, merging
being keyed on the whole `data`, would fragment every event.

### Attention

- A beat on every focus change, and a keepalive every 30 s. `pulsetime` is 60 s,
  above the keepalive; below it, every event would fragment.
- On a switch the **outgoing** session is beaten once more first: a heartbeat
  ends its event at its own timestamp, so the outgoing span would otherwise end
  at its last keepalive, up to 30 s early.
- Attention is a **terminal** on screen, in a focused window, with someone at
  the keyboard; the event ends when any of these stops:
  - Window blur is a focus change to nothing.
  - Settings, Agent Files (the `memory` tab), Stats, the Agents view, the
    transcript and trace viewers hide `#terminal-area`. The renderer observes
    that element's `style`, so any such viewer — including one added later —
    reports no focus while shown, with no call at each opener.
  - The keepalive is skipped after 180 s without system input
    (`powerMonitor.getSystemIdleTime`), ActivityWatch's AFK threshold: the event
    ends at the last beat, and the next input's beat starts a new one. The
    Editor view does not subtract AFK time, so beating regardless would credit
    the whole absence.
- The renderer re-reports focus each time a project reload is applied, so a late
  AI title reaches the bucket. A report identical to the current focus (id,
  name, project) is dropped, so this costs nothing when nothing changed.

### Running

- Counted: local spawns that are neither plain terminals nor panel shells,
  whatever their CLI, and scheduled runs (`runScheduleCommand`), headless or
  background. A shell sitting open is not work running. Remote sessions are not
  counted: their lifecycle belongs to another host.
- A scheduled run has no transcript id at start: it is reported as
  `schedule:<name>:<spawn time>`, named `Scheduled: <name>` — the schedule's
  name, never its prompt. Run now's name is `Manual run <name>`, giving
  `Scheduled: Manual run <name>` and `schedule:Manual run <name>:<spawn time>`.
- A span is timed even while reporting is off; turning it on writes every
  running session at once, not at the next checkpoint. Its boundaries depend on
  how the session runs:
  - A PTY session: from its spawn to its PTY exit.
  - A headless scheduled run: from its spawn to its exit, or to a spawn error.
  - A background scheduled run: the span opens before
    `launchBackgroundSchedule()` reads the seed and runs `claude --bg`, so a
    failed seed read reports a span with no process. A failed launch (no job
    id captured, or a failure after one) may already have created a job; its
    span ends once `launchBackgroundSchedule()` returns, after the cleanup
    attempts, which can skip a joined or changed job, fail, or be left pending
    (`cleanupPending`). A successful launch ends its span when `completion`
    settles, after the job's watch and the cleanup routine, which retries with
    30 s waits and does not guarantee the cleanup succeeded; the span can
    outlast the job.
  - While reporting is on, the quit flush writes and ends every span still
    open (see [Quitting](#quitting)).
- A PTY exit ends the span under both its real and original id (each unless
  another session now holds it), since a re-key may not have run yet.
- `title` is the last name set: the one given at start (a scheduled run's), or
  one the renderer reported by focus or by `activity-titles` — sent for each open
  session each time a project reload is applied, so a session running unseen is
  titled too. An `activity-titles` entry with an empty name clears it: no
  sidebar title means none sent, never a guess. Entries for sessions not
  running are ignored. At each checkpoint, names of sessions neither running nor
  on screen are dropped.
- A re-key moves the span, its name and its pending writes to the new id, each
  only if the new id has none. The server's event still carries the old id, so
  a span records the id it was last written under (`writtenAs`), and a write
  after a re-key looks the event up under **both** ids and rewrites it. Both,
  because either may be stored: `writtenAs` advances only on a write that
  reported success, and a write can be stored yet report failure (answer lost
  to the 2 s timeout). The ids are read when the write runs, not when queued, so
  a write queued behind the renaming one sees the rename.

## Checkpoints

A running session is written at start, every 60 s, and at end — always as the
**same** event, whose duration grows. A crash loses at most the time since the
last checkpoint.

Each write is an upsert: look the event up by start time and session id, then
`POST` it with that event's `id` if found (the server replaces it), without one
if not.

**No id is ever cached.** aw-server answers `200` to an update of an unknown id
and stores nothing, so a cached id would turn a server restarted on a fresh
database, or a bucket deleted in its UI, into writes that report success and
vanish. A `GET` beside each `POST`, in a 2 ms window, heals both on the next
write: the event is re-inserted, the bucket (`404` on lookup) re-created.

The window opens 1 ms **before** the start: the range query does not return a
zero-duration event whose timestamp equals `start`, and the write at a session's
start is exactly such an event. A window opening at the start finds nothing, so
every checkpoint would insert a duplicate.

**One session's writes never overlap.** Two overlapping upserts (the write at
start, a checkpoint issued before it returns) would both find nothing and both
insert. Each session's writes are chained, each starting once the previous one
settles; a re-key moves the chain with the span.

Only a lookup answering `200` can say the event is absent. Any other status
writes nothing — "not found" would insert a second event — and the next
checkpoint retries. Same-millisecond sessions share a lookup window and are told
apart by `session`.

## Failure

Every client call resolves to a boolean and never rejects.

- A refused connection starts a cooldown — 5 s, doubling to a 60 s cap — during
  which heartbeats and span writes return `false` without network. The probe
  ignores it. A success resets it. The transitions (unreachable, reachable
  again) are logged once each, never per call.
- A 5xx on bucket create or probe is an absent server: whatever answers cannot
  take writes. A 5xx on a beat or span write is not: it concerns that bucket's
  event (aw-server sends one while its cached last event is out of step with a
  re-created bucket), and the client-wide cooldown would stop the other bucket.
- A 4xx starts **no** cooldown: the server answered, and calling a malformed
  payload an absent server would hide the bug behind retries.
- Reporting off makes the client inactive: a write past its lookup or bucket
  create sends nothing more. Only the probe still reaches the server.
- Losing the server forgets which buckets exist (it may return as a fresh
  database), so each is asserted again. A `404` on a heartbeat or span lookup
  (bucket deleted in the UI) forgets that bucket, and the next write re-creates
  it.
- **Nothing is queued.** Writes while the server is down are dropped: attention
  loses that time; running does not, since every checkpoint writes the whole
  span, and a session ending meanwhile keeps its last successful checkpoint.
- Requests time out after 2 s.

### Creating a bucket is idempotent

`POST /api/0/buckets/<id>` answers `304` when the bucket exists; `fetch` calls
only 2xx `ok`, so reading `ok` alone would re-create it before every beat. The
client treats 304 as success.

In sequence only: concurrent creates can get `200` and `500`, which one fails
depending on timing, and two sessions starting at once, or a beat and a span
write, send them together. One create per bucket is in flight, and every caller
awaits it.

**A re-created bucket remembers its predecessor.** aw-server keeps, per bucket
id, the last event a heartbeat may merge into, even after deletion. A same-data
heartbeat within `pulsetime` merges into that ghost and gets `500` —
indefinitely, since the keepalive beats an unchanged focus every 30 s, until the
focus changes. `POST /events` does not clear it: the next heartbeat merges
anyway, rewriting the inserted event with the ghost's start, so a deleted span
returns and the gap counts as focus. A `pulsetime=0` heartbeat cannot merge into
a ghost that ended in the past; it is inserted and replaces it. So the first
beat to a bucket this client created (a `200`, not a `304`) uses `pulsetime=0`,
later ones 60 s. The bucket stays marked until that beat succeeds, so a failed
one is retried the same way.

## Quitting

Until shutdown completes, a `before-quit` that the unsaved-changes guard lets
through is held for the bounded drain (`shutdownForExit` in `main.js`, 1.5 s for
all steps). The reporter's flush runs after the PTYs are killed, their exits
drained and their live sessions released. It awaits the running-event writes
still in flight (the `inflight` set) and, while reporting is on, the two kinds
of write it sends itself: a closing heartbeat for the session on screen and the
final write of every open span. Off, it sends nothing new and `hasPendingWork`
is false. No other heartbeat is tracked: the outgoing beat of an earlier
`focus(null)` (a blur, which main does not await) or a keepalive tick can still
be pending when the flush settles. A killed app writes nothing after its last
checkpoint.

The closing heartbeat and the span writes start together, so a slow heartbeat
cannot use up the shared 1.5 s deadline before the spans start.

An update install runs the same flush in `drainForUpdate`, under the same bound,
before invoking the installer — so before any new process exists — proceeding on
rejection or timeout. The install flag, the quit after it and the Linux relaunch
are in [session-index-writer.md](session-index-writer.md) and
[updater-relaunch.md](updater-relaunch.md). A thrown install error or the
updater's `error` event runs `resetUpdateAttempt`, clearing
`activityFlushedForQuit` so a later ordinary quit flushes again.

Closing the window kills the PTYs (`mainWindow.on('closed')`) before
`before-quit`, and each exit reaches the reporter asynchronously:

- **An exit lands first.** Its final write is in flight when the flush runs,
  with the session already out of the live set; `hasPendingWork` counts
  in-flight running-event writes, not only live spans, so the quit waits for it.
- **An exit lands during the flush.** `flush` removes each span from the live
  set as it writes it, so the late `sessionEnded` writes nothing more.

## The IPC surface

| Channel | Direction | Carries |
|---|---|---|
| `get-activity-reporting-state` | invoke | `{enabled, destination, url, reachable, buckets}`. `reachable` is probed at the call while on, `null` while off — nothing is contacted, so there is no answer. |
| `set-activity-reporting-enabled` | invoke | a boolean; persists `global.activityReporting`, then applies it, and returns the state. The reporter switches only after the save resolved (`setReportingEnabled`): a failed save rejects the call with the reporter unchanged, so the panel's reverted checkbox matches what main reports and what the next launch reads. |
| `activity-focus` | send | `{sessionId, name, project}` or `null`. Main takes a missing, empty, non-string or over-200-character id as no focus, and bounds `name` to 200 and `project` to 1024 characters. |
| `activity-titles` | send | `[{sessionId, name}]` — each open session's title, `''` for none. Main ignores a non-array, keeps at most 500 entries, drops those whose id is missing, non-string or over 200 characters or whose name is not a string, and bounds `name` to 200. |

The status line reads only `reachable === true` as connected; `null` while on
reads as checking.

## What reaches the server

Both buckets carry the same identity keys, which consumers read by name:

| key | value |
|---|---|
| `project` | the project directory's name (`switchboard`), split on `/` and `\` alike |
| `path` | the project's absolute path |
| `session` | the CLI's session id (Claude's UUID, or Codex's once detected and re-keyed), Switchboard's session key |
| `title` | the sidebar's name, on one line (whitespace runs, newlines included, become one space); absent when none |

A title can change mid-session (rename, late title); the next write carries it,
so consumers group by `session` and keep the latest `title`.

Of the session itself, only its id, project path and name are sent. Beyond
that, requests carry event timing and lookup parameters (timestamp, duration, a
stored event's `id`, `pulsetime`, the lookup window) and, when a bucket is
created, its client name, type and hostname. A name is the user's (`name`) or
the generated title (`aiTitle`) — never `summary`, the first prompt's first 120
characters, which the sidebar shows for a session with neither; that session is
sent under its id. The generated title derives from the conversation but is one
the sidebar already displays, not a prompt. No prompt, command or transcript
content is sent.

## Tests

`test/activitywatch-client.test.js` (HTTP, cooldown, upsert, ghost),
`test/activitywatch-reporter.test.js` (focus, spans, re-key, flush; fake timers
and clock), `test/activitywatch-wiring.test.js` (source-text assertions on
`main.js` and `session-transitions.js`: a hook is written, not that it runs),
`test/activity-reporting-panel.test.js` (status text, toggle).
