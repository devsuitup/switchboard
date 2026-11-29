---
covers:
  - "public/activity-reporting-panel.js"
  - "src/main/integrations/activitywatch/*.js"
---

# ActivityWatch

Switchboard can report the time spent on Claude or Codex sessions to
[ActivityWatch](https://activitywatch.net), the local time tracker, at
`http://localhost:5600`.

It is **off by default**; off, nothing is sent and no connection is attempted.
Turn it on in **Global Settings → Integrations → Activity Reporting → Send session activity to
ActivityWatch**. The switch applies at once, without **Save Settings**, and is
remembered across launches (`activityReporting`). If the choice cannot be
saved, the switch goes back and reporting stays as it was. Nothing leaves the machine.

Below the switch, a status line says whether the server answers. While it does
not, nothing is queued: Switchboard retries on its own, backing off to once a
minute, and writes again once the server is back.

## Two buckets

The time you spent on a session and the time it ran are different quantities,
so they go to separate buckets:

| | Your attention | What ran |
|---|---|---|
| Bucket | `aw-watcher-switchboard_<hostname>` | `aw-watcher-switchboard-running_<hostname>` |
| Type | `app.editor.activity` | `app.session.running` |
| Holds | the session whose terminal is on screen | every Claude or Codex session open in a Switchboard terminal, and every scheduled run |
| Shown in | ActivityWatch's **Editor** view, by project and by session | queries and custom views; sessions overlap there, as they did |

**Attention** counts a session while its terminal is on screen, the window has
focus, and there has been input in the last 3 minutes. It stops while Settings,
Agent Files, Stats, the Agents view or a transcript viewer replaces the terminals.

**What ran** counts every Claude or Codex session Switchboard opens in a
terminal on this machine, while that terminal runs, and every scheduled run
(named `Scheduled: <schedule name>`), whether or not you looked at it.
A background scheduled run is counted from its launch until Switchboard has
finished following and cleaning up its job, so it can last longer than the job.
Other background jobs are counted only while open in a terminal.
Each running session is written when it starts, every minute, and when it ends,
so a crash loses at most its last minute. Plain terminals and panel shells are
not counted, nor are sessions on remote hosts.

## What is sent

Each event carries the session's id, its project (name and path) and its name —
the one you gave it, or its indexed title; a session with neither is
sent under its id. No prompt, command or transcript content is sent — not even
the first prompt the sidebar shows for an untitled session.
