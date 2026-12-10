---
covers:
  - "src/main/schedules/*.js"
  - "src/main/terminals/composer-state.js"
  - "src/main/triggers/*.js"
---

# Automation

Schedules run recurring headless Claude tasks, or, if you opt in,
[background sessions you can join](#join-a-scheduled-run). Triggers are JSON
requests for scripts and harnesses: they can request local session status, open a local
session, create a named Claude session with a prompt, stop an idle local
session, or type into an open terminal. Both require Switchboard to be running;
a schedule can ask to [catch up](#catching-up-a-missed-run) a missed run.

Opening uses **`action: "open"`**. The reserved **`type: "open-session"`**
request is refused as described below; these are different request formats.

Temporary project-lookup conflicts during startup are retried within the
trigger's timeout. A retry does not extend that timeout.

## Read-only session status

Write a JSON file atomically to the configured triggers directory. Its UUID
filename must match requestId, ignoring case. This request has exactly five fields:

```json
{"version":1,"type":"session-status","requestId":"10000000-0000-4000-8000-000000000003","from":"20000000-0000-4000-8000-000000000001","sessionId":"30000000-0000-4000-8000-000000000001"}
```

`from` must identify a current open local conversation owned by this Switchboard
instance. The target can be any known local conversation. Status neither starts
nor resumes a session and does not need the renderer. Evidence gathering has a
shared 2000 ms deadline; insufficient ownership proof gives unknown.

Read `processed/<exact-filename-stem>.result.json`. The result always contains
version, type, requestId, ok, error, reason, submitted (`no`), requestedSessionId,
sessionId, state, detail, liveness, headTurn, descriptorStatus, evidence,
observed_at, evidence_at, pid and jobId. Nullable fields are explicit null.
State is busy/waiting/idle/exited/unknown; liveness alive/dead/unknown; headTurn
open/closed/unknown. Evidence is owned-pty/descriptor/sandbox-mapped-descriptor/
background-job/confirmed-exit/none. descriptorStatus is busy/waiting/idle/shell
or null. observed_at dates the request; evidence_at dates the decisive original
observation. PIDs are historical information and grant no signaling authority.
Unknown targets succeed with sessionId=null, state=unknown, detail=not-found,
unknown head/liveness and null ownership fields. Waiting for ordinary prompt
input does not mean a blocking dialog.

Retries under the same requestId return the original committed bytes, even
after caller closure, target changes or processed-result deletion. Use a fresh
UUID to observe again. A different request under the same UUID produces an
immutable `.conflict-<rawSHA256>.result.json` and archives its input as the
adjacent `.request`; the original result survives. Failed publication retains
input for retry. Journal durability uses WAL/NORMAL and covers process crashes,
not power loss. Typed UTF-8, duplicate keys, unknown keys and mixed type/action
requests are refused. The input limit is 65536 bytes inclusive.

Typed open-session is currently journalled as `ok:false`, error=`invalid request`,
reason=`unsupported trigger type`, phase=`validation`, submitted=`no`, with null
session/process identities and text_written/enter_written=false. Its complete
open envelope also contains version/type/requestId/kind/from/spawnedBy/forkedFrom,
provisionalSessionId, created_at and completed_at. Retrying that UUID will keep
the same refusal when future builds add opening support.

Implementation paths: `src/main/schedules/` contains the scheduler and schedule
IPC modules; `src/main/triggers/` contains the trigger watcher and context
(ADR 0005, step 8). The schedule and trigger file directories described below
are unchanged.

## Schedules

A schedule is a file named `schedule-<something>.md` in a project's
`.claude/commands/` directory, with front matter:

```markdown
---
name: Morning audit
cron: 0 9 * * 1-5
enabled: true
slug: morning-audit
catch-up: true
cli:
  permission-mode: auto
  allowed-tools: Bash,Read,Glob,Grep
  model: sonnet
  max-budget-usd: 2
  append-system-prompt: Keep the report under 50 lines.
  add-dirs: /srv/data, /srv/logs
---

The full, self-contained prompt Claude runs each time.
```

| Field | Meaning | Default |
|---|---|---|
| `name` | Display name, in logs and in [ActivityWatch](activitywatch.md) | the file name |
| `cron` | When to run — see below | required |
| `enabled` | Exactly `false` disables the schedule; any other value, or none, leaves it on. [Archiving the folder](session-browser.md#archive-a-folder) can write `enabled: false` | on |
| `slug` | Groups the runs in the sidebar (they share this slug) | the file name without `schedule-` and `.md` |
| `catch-up` | `true` runs once, late, a run missed while Switchboard was closed or the machine asleep — see [Catching up a missed run](#catching-up-a-missed-run) | off |
| `run-as-background` | `true` runs the task as a background session you can join — see [Join a scheduled run](#join-a-scheduled-run) | off |
| `cli.permission-mode` | `--permission-mode` | `auto` |
| `cli.allowed-tools` | `--allowedTools`; adds grants, does not restrict tools or inherited grants | `Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch` |
| `cli.tools` | `--tools`; comma-separated available tool set | no flag; CLI default |
| `cli.disallowed-tools` | `--disallowedTools`; comma-separated deny rules | no flag |
| `cli.setting-sources` | `--setting-sources`; comma-separated settings layers (`user,project,local`) | no flag; CLI default |
| `cli.model` | `--model` | none |
| `cli.max-budget-usd` | `--max-budget-usd`; must be a number | none |
| `cli.append-system-prompt` | `--append-system-prompt` | none |
| `cli.add-dirs` | one `--add-dir` per comma-separated entry | none |

`allowed-tools` adds permission grants. It does not restrict the tool set or remove grants from loaded settings, including under
`permission-mode: dontAsk`. To narrow a run, select its tools with `tools`, add deny rules with `disallowed-tools`
(for example `Bash(gh pr merge:*)`), and choose settings layers with `setting-sources` (`project,local` excludes user settings).
The Schedules creation form offers these fields beside Allowed tools. Omitted or blank restriction fields add no flag.

The body after the front matter is the prompt; a file with an empty body or no
`cron` is skipped. The front matter is read as flat `key: value` lines with one
level of nesting under `cli:`, not as full YAML. The file must use LF line
endings: with CRLF the front matter is not recognised and the file is skipped.
A value containing a control character makes the run fail.

### Which files are scheduled

Every minute, on the minute, the scheduler rereads the `schedule-*.md` files
directly in `<project>/.claude/commands/` for every project Switchboard knows
from `~/.claude/projects/`. Edits apply within a minute, without a restart. A
`schedule-*.md` in the global `~/.claude/commands/` is not scheduled.

### Cron syntax

Five fields — minute, hour, day of month, month, day of week — in local time.
Each field accepts `*`, a number, a range `a-b`, a list `a,b,c` (of numbers or
ranges), or a step over the whole range `*/n`.

Not supported: a step on a range or a start (`0-30/5`, `5/15`), names (`MON`,
`JAN`), `7` for Sunday (Sunday is `0`), and aliases such as `@daily`. An
expression that does not parse never matches, and no error is reported. There
is no daylight-saving handling. A run missed while the app was closed or the
machine asleep is skipped, unless the schedule has `catch-up: true`.

### A run

When the expression matches, Switchboard:

1. writes a new transcript in the project's `~/.claude/projects/` folder whose
   first message is `Scheduled Task: <prompt>`, with the schedule's slug;
2. runs `claude --resume <that id> -p "Run the scheduled task" --permission-mode … --allowedTools …`
   and the other `cli.*` flags, through the **Shell Profile** shell, in the
   project directory, with `FORCE_COLOR=0`;
3. discards the output, and writes the exit code and any stderr to the main log
   (`[schedule]` lines). A run that fails (non-zero exit, a signal, a timeout,
   a failed start) shows an error notice naming the schedule, the result and a
   hint; repeated failures of the same schedule update one notice with their
   count (*failed N times, last: …*). A successful run shows no notice.

The run appears as a session in the project, grouped with the schedule's other
runs under its slug; open it to read the result.

- One run at a time per slug and project: a tick that matches while the previous
  run is still going is skipped (logged at info level).
- The [sandbox](sandbox.md) setting applies — global, then project. On a
  platform other than Linux a schedule with the sandbox on is skipped and an
  error logged. With the sandbox on, `add-dirs` entries are bound read-write,
  and a run whose `add-dirs` include a directory under your home that is not a
  project, or inside one, is skipped with an error in the main log — see
  [Sandbox](sandbox.md#schedules).
- A schedule runs only in a project Switchboard has launched a session in, or
  that you added with **Add project**. A project with schedules that it never
  opened runs none until you open a session in it once. Schedules you
  already have keep running if they are in a project that has settings of its
  own or in a git checkout (a directory with a `.git`): the list is seeded, on
  first use, with those projects. A project outside both is not in it. See [Sandbox](sandbox.md#schedules).
- The Pre-launch Command and IDE emulation do not apply to scheduled runs.
- A schedule in a project archived with **Archive Project** is suspended: the
  scheduler skips the project, and its files are not changed — see
  [Projects](session-browser.md#projects).

### Join a scheduled run

In **Schedules → Create**, enable **Run as a background session (can be joined
while it runs)**, or add `run-as-background: true` to an existing schedule's
front matter. This is off by default. Open the running conversation in Sessions
or Agents to attach to its background job. Its run history links to that same
conversation. The project must already be trusted by Claude Code; an untrusted
workspace reports a launch failure.

This option is local only; remote schedules ignore it. The create form disables
it for remote and sandboxed projects. A saved schedule using a sandbox, a
project pre-launch command, a WSL shell or a `max-budget-usd` cap runs headless
instead, with a visible reason and log entry. Ordinary headless schedules
retain their current command and lifecycle.

Background runs have a fixed one-hour limit. When the job reports completion or
reaches its limit, Switchboard stops it and removes the daemon job, keeping the
transcript. If somebody has joined, the job is left running and the history
records **left running, joined**. Stop and remove it in Agents when finished.
A job stopped or removed from Agents before it finished ends the run as
stopped or as a lost job. If Switchboard closes during a run, the next launch
resumes watching it, records its result and cleans it up; a run whose hour
passed meanwhile is recorded as timed out. Until Switchboard has read those
saved runs, no schedule starts on its own (Run now still works), so a schedule
never starts a second run beside one still in progress. If reading them is
slow or fails (for example a permission error on the data folder), every
automatic schedule stays paused and Switchboard says so in a notice, shown
even when the Schedules tab is off: **Automatic schedules are paused: the
background-run records at <path> could not be read (<code>)**. The Schedules
tab shows the same banner and marks each next run as paused. Fix the
permissions of that folder; Switchboard retries on its own, at most every five
minutes, and the notice clears once the records are read.

A run's result is written once and never replaced. If a result cannot be
recorded, the notice **… finished, but its result was not recorded** gives the
reason, and the run's history says **No result recorded**; a background run
keeps its saved state and Switchboard tries again at the next launch. A result
file that cannot be read is left as it is: the notice names it, so you can
remove or fix it. Results need a drive that supports hard links: on FAT,
exFAT or some network shares, no result is recorded and the notice says
**This drive does not support hard links**. Move the Switchboard data
directory to an NTFS or ext4 drive; background runs keep their result until
it can be written. If the notice says **Access was denied while recording the
result** instead, the drive is fine: check the permissions of the folder it
names, or whether another program (an antivirus or a sync client) holds it.
Switchboard tries again at the next launch.

Switchboard only stops or removes a job whose id the launcher printed. If the
launch prints no job id, the run is recorded as failed to start with
**unresolved launch**, and no job is stopped or removed: check Agents for a job
the launch may have left behind. If stopping or removing the job fails,
Switchboard tries again a few times, and again at the next launch; the run
appears in the history once cleanup is done, or with **cleanup abandoned** and
the last error after nine attempts. A job whose state names another
conversation is never stopped; the history records it as **unresolved**.

### Catching up a missed run

A minute that passes while Switchboard is closed, or while the machine is
suspended, is not seen by the scheduler, and a schedule due in that minute does
not run. With `catch-up: true`, Switchboard records when the schedule last ran,
and checks at startup, after the machine wakes up, and every minute: if the
cron expression matched at least one minute since that run, the task runs
**once**, however many runs were missed. Three missed days of a daily task give
one run.

- `true` may be written in any case and in quotes (`True`, `"true"`). Any
  other value, and any other spelling of the key (`catch_up`, `catchup`), is
  ignored without a warning, and the schedule does not catch up.
- A schedule seen for the first time does not catch up: its record starts at
  that moment. If that moment is a minute its cron matches, it runs on time.
- Only the last seven days are looked at. A run due longer ago is not caught up.
- A catch-up run is logged as `[schedule] Catching up: <name> (<cron>), due <time>`,
  and the first message of its session reads
  `Scheduled Task (catch-up: due <time>, started <time>): <prompt>`, both times
  in UTC (ISO 8601). A run in its own minute is logged as `Triggering:` as usual.
- While the previous run is still going, a catch-up is skipped like a tick, and
  that minute counts as handled: it does not run when the previous run ends.
- The record lives in `~/.switchboard/schedule-state/`, one small file per
  schedule, never in the schedule file, so a schedule kept under version control
  does not change when it runs.
- Catch-up is off in an instance started with `SWITCHBOARD_DATA_DIR` set,
  whatever its value: `task dev`, `task test-pr`, and any run from a checkout,
  which sets it to `~/.switchboard-dev`. Such an instance runs every schedule on
  its cron minute only, `catch-up: true` included, keeps no record, and logs
  `catch-up is off` once at startup. It never catches up a run the installed app
  has already made (see
  [Testing a PR](testing-a-pr.md#3-schedules--check-before-you-launch)).
- The minute is recorded when the run starts. A run whose `claude` fails to
  start, or that is cut short by Switchboard exiting, is not caught up again.
- If the recorded minute is ahead of the clock (the clock was set back, or was
  fast and then corrected), a warning is logged and the record starts again
  from the current minute, so the schedule runs at its next matching minute.
- A schedule is known by its file path. Renaming or moving the file makes it a
  new schedule, seen for the first time: it catches up only the runs missed
  after that.
- A schedule turned off with `enabled: false` is not looked at; turned back on,
  it catches up a run it missed in the meantime, within the seven days.
- Archiving a folder with **Disable the enabled schedules** ticked writes
  `enabled: false` into each of its schedule files, which live in the
  project's repository. A file reached through a symbolic link is not changed.
  When the folder shows again, a notice in its group offers to turn them back
  on — see [Archive a folder](session-browser.md#archive-a-folder).
- **Run now** does not count as a run for the record.
- If the record cannot be read or written, the schedule runs on its cron minute
  as if it had no `catch-up`, and a warning is logged.

### Creating a schedule

**Create scheduled task** (the clock) on a project header opens an interactive
Claude session primed to write a schedule file: describe the task and when it
should run, and it writes `.claude/commands/schedule-<slug>.md`. Its
instructions come from `~/.claude/commands/create-switchboard-schedule.md`,
which Switchboard writes at startup when the file is missing. It replaces the
file only when its exact bytes match an earlier shipped template; an edited
copy is kept. Edit it to change how schedules are created, delete it to get the
current template back.

Writing the file by hand works the same. Being in `.claude/commands/`, a
schedule is also a slash command: `/schedule-<name>` runs its prompt in any
session.

### Run now

Schedules are listed, run, turned on or off, created, edited and deleted in
the [Schedules tab](schedules.md), which is on by default. For this release it
can be turned off in Global Settings; schedule files and **Run now** then
appear in **Agent Files** instead — see
[Turning the tab off](schedules.md#turning-the-tab-off). Scheduled tasks and
their result records keep running with either setting.

**Run now** ignores `cron` and
`enabled`, and does not wait for a run of the same schedule that is still going.
The button shows a check mark (tooltip **Launched!**) only after the configured shell
process starts. This acknowledges the shell launch, not that Claude has started
or that the task has completed successfully. Any non-zero exit after that point,
even much later in the run, leaves a persistent error notice naming the schedule
and exit code. A missing `claude` command points to installation and PATH in the
configured shell profile; a sandbox failure points to Linux bubblewrap and the
sandbox settings; other failures point to the main log. The PATH hint relies on
exit 127, English command lookup diagnostics or PowerShell diagnostics. A localized
Windows cmd.exe message (for example, French "n'est pas reconnu") with exit 1
instead receives the log hint. Signal terminations name the signal. Cron-triggered
runs show notices when the app window exists, without a modal; repeated failures
replace the notice for that project and schedule, showing the failure count since
the window loaded and the latest exit or signal. Run now keeps a separate notice
per run, labelled as a manual run. Successful exits stay silent. The launch check
mark does not change when a later failure arrives; dismiss the notice after reviewing it.
A refused launch, an unavailable backend or a missing reply restores the Run
now button and leaves a notice until you dismiss it. The notice names the
schedule and reason, and asks you to check the schedule file and try Run now
again. Sandbox refusals say to use Linux with bubblewrap or disable Sandbox in
settings; refused `add-dirs` name the paths to remove or change in the schedule.
Shell spawn errors, including asynchronous errors before the shell starts,
return a failure with a reminder to check shell settings and the project folder.
A project archived before launch must be unarchived first. A successful retry
clears that schedule's launch error. Failures after launch belong to their own
run and remain until dismissed, including when a fast failure arrives before
the launch acknowledgement or another run is launched successfully.

## Triggers

A trigger's filename owns its result for the lifetime of the app's data
directory. Keep the same request and filename to retrieve its saved result;
use a new filename for a new request. Filename case aliases share ownership.
A different request reusing that name preserves the first result and receives
`processed/<stem>.conflict-<rawSHA256>.result.json`; its original bytes are
archived beside it as `<stem>.conflict-<rawSHA256>.request`.

If result publication fails, Switchboard keeps the input and retries the saved
result after 250 ms, 1 s, 5 s, then every 30 s, and after restart. It does not
repeat the session action or keyboard input. An interrupted request with no
saved result is refused or reconciled from its action marker. Unreadable input,
journal failures and uncertain pre-upgrade artifacts are retained without a
fallback result. Legacy result filenames preserve their spelling; versioned
action results keep lowercase UUID filenames. Removing a processed file does
not free its filename for a different request.

### Open or create a visible local session

Publish a UTF-8 JSON file named with a fresh lowercase UUID in the triggers
directory, preferably by renaming a completed temporary file in that directory.
Use a fresh UUID for every request; a reused UUID is handled as described
under Triggers above. A request that waited in the queue past the staleness
limit is refused with `not sent` before anything happens. The running app opens
an ordinary selectable terminal without changing your selection, view or
keyboard focus, including while the session is still starting.

Resume an exact local session ID, optionally delivering one prompt:

```json
{"version":1,"action":"open","sessionId":"01234567-89ab-cdef-0123-456789abcdef","prompt":"Continue the task","timeout_ms":300000}
```

Omit `prompt` to open alone. An already-open session is ensured open without
spawning another CLI. When opening a closed Claude session, Switchboard passes
its valid saved name to Claude Code as `--name`; sessions without one resume
without that argument. In a session the trigger has just started, the prompt is
typed only once Claude Code has finished starting and reads keystrokes (it
turns bracketed paste on then) and its descriptor has read `idle` for a
moment; keys typed earlier land in the composer without being submitted. If
that is not seen within 15 seconds (`SWITCHBOARD_STARTUP_INPUT_WAIT_MS`), the
descriptor alone decides. If `timeout_ms` runs out first, nothing is typed and
the result's `reason` is *the CLI had not finished starting (its input
was not attached yet) at the deadline; nothing was written*. When the transcript
shows something the CLI queued for itself (a task notification, a message from
another session) or a turn it started on its own, the prompt waits until that
turn ends, as any `wait: "idle"` trigger does; if the transcript has not been
written for 3 seconds (`SWITCHBOARD_TRANSCRIPT_QUIET_MS`), the descriptor alone
decides. Still held when `timeout_ms` runs out: nothing is typed and the
`reason` is *the transcript showed a queued item or a turn the CLI started on
its own still running at the deadline; nothing was written*. Closed sessions need a readable local transcript, verified
recorded cwd and a known project. Live external, background, scheduled, remote
and plain-terminal targets are refused. Unknown liveness is refused too.
On Windows, a descriptor whose native PID is dead on two reads is absent;
an anchor whose start identity mismatches on two probes is stale. Both require
an unchanged descriptor on recheck. Mixed or unavailable evidence still refuses
the resume. On Linux, an absent host PID or mismatched start stays unknown
because the descriptor may identify a process inside another PID namespace.
New-session triggers use the known project's saved path spelling and a freshly
reserved UUID; unrelated descriptor scan failures do not block creation.
A refused trigger leaves no restore notice or saved working-set entry, and a
failed or expired new open removes its placeholder from the sidebar.

Create a session in an existing known local project using its ordinary saved
defaults (replace the path with an absolute path native to your host):

```json
{"version":1,"action":"open","new":{"project":"C:\\work\\project","name":"Follow-up"},"prompt":"Investigate the failure"}
```

New requires a nonempty name (maximum 256 characters, measured before trimming)
and prompt. The trimmed name is passed to Claude Code as `--name` when the session
starts and is saved in Switchboard's index before the prompt is delivered. A name
containing an unpaired UTF-16 surrogate is refused before anything is launched
(`session name cannot be transported`). Prompt length
is at most 4096 JS characters and may not contain CR, LF, NUL or ESC. Launch
flags and `focus` are not accepted. Settings-hidden/removed projects are refused;
a visible archived group with its ordinary + action remains eligible. New has
a bucket of three launches, refilling one token every 20 seconds.

Read `processed/<request-uuid>.result.json`. v1 results carry `version`, `action`,
`ok`, `outcome`, `reason`, `sessionId`, `resumed` or `created` for opens, `submitted`,
`wrote` and `steps_total`, plus delivery evidence. A new open also carries
`requestedName` (the trimmed name) and `actualName`: the name in Claude Code's own
session descriptor, read once when the result is built, or `null` when that read
is unavailable (no live descriptor proven to belong to this launch, an unreadable
file, macOS, or the deadline already reached). The two can differ, for example
when Claude Code adds a suffix or shortens the name; a difference or a `null`
never refuses the open or holds back the prompt. They describe one moment: they
do not show that the name stays the same later, nor that other tools find the
session by it. A refused new open carries `requestedName`; its `actualName` is `null`
unless the launch had been accepted, in which case it is the name observed at
that moment (a failed name save, for example, still reports it). An
interrupted new open carries `requestedName` and `actualName:null`, or neither
when it was recorded before these fields existed. `opened` means the terminal
was acknowledged and any requested prompt finished submission verification;
it does not mean the answer is complete. `submitted:"assumed"` stays assumed.
The one deadline covers queueing, opening, startup and delivery (default 300000
ms, explicit 1–600000 ms). An optional `expectedCwd` for resume must match the
actual cwd, including a worktree.

If the project list changes during lookup, is still being reconciled, or reports
a transient error, the action retries after 250 ms, 500 ms, 1 s, then at most
every 2 s until the earlier of that `timeout_ms` deadline and the trigger max age.
It never uses an inconsistent project list.
If lookup remains unavailable until the deadline, the result is refused with
`project lookup unavailable`; `main.log` records one line with the number of
lookups and the last conflict reason. An unresponsive read still reports
`session action timed out`. A consistent list that does not contain the project
refuses immediately with `unknown project`; malformed snapshots and errors not
marked transient also refuse immediately. A waiting action holds one of the 8
in-flight slots, so enough waiting opens can queue other triggers. A waiting
resume also holds its session lock, so a stop for that session queues behind it.
During backoff, shutdown is checked at intervals of at most 50 ms; replacing or removing the
input stops retries with `trigger changed or was cancelled`. These input checks
apply only to the project-lookup wait. Final launch validation makes one lookup;
a transient conflict there immediately refuses with `project lookup unavailable`
and its diagnostic, before any spawn. Post-spawn joined-session verification
also makes a single lookup and immediately refuses a transient conflict as
`project lookup unavailable`. It does not receive the lookup-wait staleness or
input-identity checks.

If startup, saving the name or delivery fails after spawn, the session remains
open and the refusal retains its ID and true `created`/`resumed` evidence.
`uncertain:true` means an interrupted action may have taken effect: do not retry
automatically. A `Switchboard is closing.` or `session target changed` refusal can
also follow completed effects: read `created`, `resumed`, `stop_requested` and
`submitted` before retrying. A repeated UUID reuses its first terminal result; a persisted
action marker interrupted by restart is refused without replay.

Stop an already-open local session, optionally after one final note:

```json
{"version":1,"action":"stop","sessionId":"01234567-89ab-cdef-0123-456789abcdef","before":"Save a resume note and finish this turn","timeout_ms":300000}
```

Omit `before` for an immediate idle stop. Bare stop refuses busy, dialog,
shell, unknown state and pending/unobservable input. An empty composer still
needs the configured quiet interval; waiting for that silence shares the action
deadline. `before` waits for idle, submits the note once through normal prompt
delivery, and waits for its completed turn. Switchboard does not inspect note
content. Failure returns `note step not finished` with `delivery` diagnostics
and leaves the session running. A newly started turn after the note refuses
`session busy` instead of terminating it.

#### Stop final check

A stop request may include `"finalCheck":{"notePath":"/absolute/path/to/note.md"}`.
The field is valid only on stop and contains only `notePath`. The path must be
absolute, at most 4096 characters, and free of control characters. Switchboard
reads the persisted global `stopCheckCommand` setting for this request. Its
default is `null`; configure it as an argv array whose first element is an
absolute executable path, for example
`["/usr/bin/python3","-B","/absolute/path/to/lifecycle_stop.py"]`.
The array accepts at most 32 strings, 4096 characters per string and 8192
characters in total; control characters are refused.
The configured program must support `--sample-final` and `--check-final`.
Switchboard supplies the session ID, note path, and sampled evidence tokens as
separate arguments. Trigger files cannot supply command arguments.

```text
<stopCheckCommand argv> --sample-final --session-id <target id> --note <notePath>
<stopCheckCommand argv> --check-final --session-id <target id> --note <notePath> --expected-note-commit <hex40> --expected-transcript-turn <hex64>
```

After any `before` delivery and the final idle and composer check, Switchboard
samples note and transcript evidence once, verifies it once, then synchronously
rechecks the target, idle status, composer, and deadline before requesting one
stop. A validator refusal returns `stop check refused` with its first stdout
line in `detail`. A nonzero validator error or malformed sample returns
`stop check failed`; an expired deadline returns `stop check timed out`; an
unset or invalid command or a spawn failure returns `stop check unavailable`.
These results do not request a stop and retain any completed `before` delivery
evidence. The check observes the note and transcript before the stop request;
later writes to those files are outside that observation.
On POSIX, an expired or overproducing validator terminates its process group,
but only while the validator itself has not exited; if it exited and a
descendant that left the group keeps its output streams open, nothing is
signalled (the group id may have been reused) and that descendant can survive.
On Windows, termination kills the validator's process tree by PID
(`taskkill /T /F`) only while the validator itself is still running, falling
back to the direct child if that fails. If the validator already exited and a
descendant keeps its output streams open, nothing is killed by PID (the PID
may have been reused), so such a descendant can survive; its inherited output
streams cannot delay the stop result. The exit check runs right before the
kill but is not atomic with it. On both platforms the result is published when
the validator closes or at most 500 ms after the abort, without waiting for the
kill to complete or succeed (`taskkill` has its own 2 s limit and can fail).
The `<target id>` is the session's effective id (the continuation currently
owning the tab), not necessarily the id the trigger named. It is read before
the sample, before the verification and after the final recheck; if it changed
at any of these points the stop is refused with `session target changed`.

Stop never opens a closed session or stops siblings in a merged row. Remote,
scheduled, background/attach and plain-terminal targets remain unsupported.
`expectedCwd` is supported for stop and rechecked before termination. `closed`
means the pinned PTY exited; timeout after requesting termination returns
`session stop not confirmed`, `uncertain:true`. A recovered `stop-requested`
marker likewise reports uncertainty without issuing another stop. Do not retry
automatically. Closing Switchboard cancels pending work with
`Switchboard is closing.`. A cancelled action stays cancelled when the close is
abandoned, for example when an update is cancelled: the window keeps serving new
triggers, and the cancelled one is not replayed.

A file that parses to an object with a `version` or `action` property is a
versioned request; any other JSON, including `null`, arrays and scalars, is
handled as a legacy trigger whatever its filename.

### Send to an already-open session (legacy)

The trigger watcher lets a script type into an open session's terminal. Drop a
JSON file into `~/.switchboard/triggers/` (or `SWITCHBOARD_TRIGGERS_DIR`):

```json
{
  "sessionId": "abc-123-def",
  "command": "/compact",
  "wait": "idle",
  "timeout_ms": 120000
}
```

- `sessionId` — the target; it must be open in Switchboard, with a live process.
  Command triggers accept any open session, plain terminals included.
- `key` — `"escape"` sends one Escape to a waiting local CLI tab; see below.
  It cannot be combined with `command`, `chain` or `wait`.
- `command` — written to the terminal, followed by a separate Enter keypress. At
  most 4 KB, and no CR, LF, NUL or ESC. When Claude Code has bracketed paste
  on (it turns it on once it reads keystrokes), a command whose first non-blank
  character is not `/` is written as a bracketed paste, so a busy or slow CLI that reads
  the text and its Enter together still takes the Enter as a submit.
- `wait` — `"none"` (the default) writes now: it does not wait for the session
  to stop being busy, and a prompt written while the CLI is busy is queued by
  the CLI. It holds in two cases only, each up to `timeout_ms`: the prompt holds
  unsubmitted input — see
  [Politeness](#politeness-switchboard-never-types-over-you) — or the CLI shows
  a dialog (a permission prompt, a question), which would swallow the text. At
  the deadline it fails `not sent`. `"idle"` waits for the CLI to be at its
  prompt first, and is the value for anything that must not interrupt a
  response being written; a session held busy by background agents never gets
  there, so it fails `not sent` at the deadline.
- `timeout_ms` — optional bound on all the waiting: idle **and** politeness. A
  positive integer up to 600 000; default 300 000. On a `chain` it is the
  deadline for the **whole chain** — see below.
- `expectedCwd` — optional; see [Target guard](#target-guard).

### Dismiss a CLI dialog

To send one Escape to a local session waiting on a dialog: a question, a
permission prompt or another CLI dialog, write a trigger such as:

```json
{ "sessionId": "<session-id>", "key": "escape" }
```

The target must be a live local PTY tab. Its observed writer must belong to
the target session and its fresh descriptor must read `waiting` at sending
time. Otherwise nothing is written. Escape triggers are unavailable on macOS,
for plain terminals and for remote sessions, even when open in a tab.
Omit `command`, `chain` and `wait`: combining any of them
with `key` is refused. Only `"escape"` is accepted as a key value. Escape
inside a `command` string remains forbidden.

The usual `processed/<trigger-id>.result.json` reports
`{ "ok": true, "sessionId": "<session-id>", "key": "escape", "submitted": "no", "wrote": true, "steps_total": 0 }`
when exactly one Escape byte was written, without Enter. This does not confirm
that the CLI closed the dialog. `submitted: "no"` means no command was submitted.
A refusal has `ok: false` and a `reason`, including
`session not waiting on a dialog (status: <s>)`,
`session not found`, or `escape is not supported on remote sessions`.
Unsupported observation or a plain terminal returns
`escape needs a session whose state can be observed here (unsupported on this platform or tab)`.
A supported observation without a readable descriptor retains `status: unknown`.

The directory is created at startup. Only names ending in `.json` are read, and
a file is picked up when its name appears in the directory; rewriting an
existing file in place does not fire it again. Write the trigger under another
name (`abc.tmp`) and rename it to `abc.json`, so the watcher never reads a
half-written file. A trigger must be a regular file (not a symbolic link) of at
most 64 KB; one that fails to parse is retried once 50 ms later. Triggers
already in the directory when the app starts are processed at startup.

`wait` accepts `idle` and `none` and nothing else. A missing field means `none`;
any other value — an empty string, `null`, `"idel"` — is refused before anything
is written, with a `reason` naming the value received. Sending at once on a typo
would type into a session that asked to be waited for.

A trigger addresses its conversation. Conversation ids compare in lowercase,
without trimming, while results preserve the requested spelling. An old id
keeps reaching its tab only along proven `continued-in` links. After a user
`/clear`, `/new`, `/reset` or fork, a verified unrelated conversation in that tab
refuses the trigger with zero bytes, even before the sidebar re-keys it. When
ownership cannot be observed, a live direct key keeps the normal availability
fallback; an old historical alias must prove ownership before typing.
Beyond 512 MiB of transcripts in a continuation traversal, Switchboard cannot distinguish a cleared conversation from the live one and delivers to the tab when the requested id still directly names it.

Triggers reaching the same tab are serialized through the whole command or
chain, including verification and result production. The mandatory same-id
FIFO (also grouping historical aliases) waits outside `timeout_ms`. Descriptor
lookup, the subsequent tab lock and alias ownership waits count inside the
remaining budget. Distinct descriptor aliases can therefore expire waiting for
the tab, while another same-id trigger waits outside that budget. Ordinary
single-command verification retains its existing windows; chains and compacts
keep their existing step deadlines. Different tabs progress independently.

Delivery stays on the selected tab and PTY generation. It refuses a closed or
replaced target instead of migrating to a reopened tab. An unattached remote
snapshot retains precedence on a local miss. A local descriptor can reach an
unrekeyed Claude tab only through a unique closest interactive writer with
verified process identity; cwd, merged rows and nested headless/background CLIs
do not establish that route. Unsupported macOS/namespace identity, no viable
hint and proven external or ambiguous candidates fail lookup without an
ownership wait; plausible cold evidence gets at most one shared refresh.

Plain terminals and local/remote attach tabs retain their ordinary gates and
gain serialization and generation checks. Eligible local Claude tabs also
recheck conversation ownership at every text, Enter and recovery Enter. Direct
unknown does not wait for a process refresh. An alias may wait only before text;
unknown at either Enter stops synchronously without further bytes. These checks
observe the CLI best-effort; they do not atomically bind its consumption of bytes.

**A trigger file older than the staleness limit is refused unread.** Its age is
its `mtime` against the moment the watcher picks it up, including after waiting
in the watcher's queue: a `/compact` written six hours ago no longer targets the
same session state. The refusal is an ordinary result — `{"ok": false,
"submitted": "no", "error": "not sent"}`, with the age in `reason`. A trigger
written while Switchboard was closed runs at the next launch if it is still
inside the limit.

### Chains

Instead of `command`, a `chain` of up to 20 steps is typed one after the other,
each submitted and verified before the next:

```json
{
  "sessionId": "abc-123-def",
  "chain": [{ "command": "/compact" }, { "command": "Continue with the plan." }],
  "timeout_ms": 600000
}
```

`command` and `chain` are mutually exclusive, and an empty chain is refused.

Before each step, a chain also waits until Claude Code reads keystrokes again
(bracketed paste back on), for at most `SWITCHBOARD_STARTUP_INPUT_WAIT_MS`
(15 000 ms by default) and never past the step's deadline. Past that bound the
step is written anyway, with a warning in the log; at the deadline it is not
written and the `reason` says the CLI input was not attached.

A chain may follow its own `/clear`, `/new` or `/reset` after both text and Enter
were guarded and written on the same tab/PTY. This permission is local to that
chain, works without a UI re-key, and tolerates a lagging or unavailable successor
descriptor. The first verified different successor id binds the new conversation;
later unrelated changes refuse. A new writer process or PTY refuses too. Commands
are recognized by the exact case-sensitive first token after trimming, with
optional arguments. `/resume X`, uppercase variants and prose quoting `/clear`
grant no such permission: a chain stops before its next write if it observes an
unrelated resumed conversation. Other queued triggers receive no reset permission.

**A chain's deadline is one budget for every step.** `timeout_ms`, or its
300 000 ms default, is one deadline taken at the start and shared by the initial
idle wait, every step's politeness wait, every submit verification, and the wait
for the session to finish between steps. It is not restarted per step. A step
may narrow its share with its own `timeout_ms` but never extend it past the
chain's deadline; a per-step value above 600 000 is refused, taking the whole
trigger with it.

The 600 000 cap applies to the `timeout_ms` field only. Without the field, the
budget is `SWITCHBOARD_TRIGGER_IDLE_TIMEOUT_MS`, which is not capped.

Size the budget by what the steps do, not by how many there are. A chain that
compacts and then resumes spends most of it waiting for the session to go idle
after `/compact`: `{"chain": [{"command": "/compact"}, {"command": "…"}],
"timeout_ms": 600000}` is the shape that fits. A session busy for another reason
spends the same budget. Keep `timeout_ms` at 600 000 for a chain that starts
with `/compact` while background agents keep the CLI busy: the step is
confirmed only when compaction ends, and the 82 manual compactions measured
on one machine took from under a second to 332 s from the Enter, median
129 s.

### Environment overrides

| Variable | Meaning | Default |
|---|---|---|
| `SWITCHBOARD_TRIGGERS_DIR` | The watched directory | `~/.switchboard/triggers` |
| `SWITCHBOARD_TRIGGER_IDLE_TIMEOUT_MS` | Budget when a trigger has no `timeout_ms` | 300 000 |
| `SWITCHBOARD_TRIGGER_QUIET_MS` | The politeness quiet window | 3 000 |
| `SWITCHBOARD_TRIGGER_MAX_AGE_MS` | The staleness limit | 300 000 |
| `SWITCHBOARD_SUBMIT_ENTER_DELAY_MS` | Delay between the text and its Enter | 50 |
| `SWITCHBOARD_PENDING_OWN_ENTRY_MS` | How long a chain step written while the CLI reads `busy` may take to show in the transcript (not `/compact`) | 30 000 |
| `SWITCHBOARD_SUBMIT_VERIFY_MS` | How long a submission is watched for a turn | 2 000 |
| `SWITCHBOARD_BUSY_FALL_SETTLE_MS` | How long "not busy" must hold between chain steps | 300 |
| `SWITCHBOARD_BUSY_RISE_WAIT_MS` | How long the wait for a step's turn to end first waits for it to start | `SWITCHBOARD_SUBMIT_VERIFY_MS` |
| `SWITCHBOARD_TRANSCRIPT_QUIET_MS` | How long the transcript must stay unchanged before it can show a turn over while the CLI still reads `busy` | 3 000 |

The triggers directory does not move with `SWITCHBOARD_DATA_DIR`: an instance
run from source watches the same directory as an installed one unless
`SWITCHBOARD_TRIGGERS_DIR` is set — see [Testing a PR live](testing-a-pr.md).

`fs.watch` on a directory whose path contains a Windows 8.3 short name
(`JEAN-B~1`) makes the process abort; use the long path.

### Politeness: Switchboard never types over you

**Nothing is written into a session whose prompt holds input typed and not
submitted.** A trigger arriving while you are mid-sentence waits; if the prompt
is never free before its deadline, it gives up rather than splice its text into
yours.

This is also what makes slash commands work: Claude Code submits `/compact`
through its completion menu, which opens only when the `/` is the first
character of an empty prompt. Typed into a non-empty prompt, a slash command
stays there, unsubmitted.

**How Switchboard knows.** Every keystroke the renderer sends to a terminal goes
through one IPC channel, and `src/main/terminals/composer-state.js` keeps a copy of the text it
believes is in the prompt, with a cursor. `pending` is that text's length in
code points.

| Input | Effect on the model |
|---|---|
| printable bytes, pasted bytes, `ESC [ 200 ~` … `ESC [ 201 ~` content | inserted at the cursor — a paste's carriage returns are text, and do **not** clear the prompt |
| Enter, newline, Ctrl+U, Ctrl+C | clears |
| Backspace / DEL, `ESC [ 3 ~` (Delete) | removes one code point behind / ahead of the cursor |
| Ctrl+W, Alt+Backspace | removes the word before the cursor |
| Ctrl+K | removes from the cursor to the end |
| Left / Right (`ESC [ C`, `ESC O C`, …), Ctrl+A, Ctrl+E, Home, End | move the cursor; a modified Left/Right moves by a word |
| bare Up (`ESC [ A`, `ESC O A`), Ctrl+V, an unparseable escape | insert one opaque placeholder — the content is unknown, so it counts as one |
| kitty Enter **with** a modifier (`ESC [ 13;2 u`, `ESC [ 13;5 u`) | inserts a line break |
| kitty Enter **without** one (`ESC [ 13 u`), modified Up, OSC, other escapes | nothing |
| SGR mouse reports (`ESC [ < b ; x ; y M`/`m`), focus reports (`ESC [ I`, `ESC [ O`), cursor-position reports with the `?` (`ESC [ ? row ; col R`) | nothing, **and the quiet clock does not move**: these are the terminal talking, not the user |

An escape sequence split across two IPC chunks is joined before it is read, so
half a sequence never counts as text. A sequence that cannot be parsed counts
as input: **doubt resolves to busy**.

The prompt is free only when `pending` is zero **and** nothing has arrived on
that channel for `SWITCHBOARD_TRIGGER_QUIET_MS` (3 000 ms). The quiet window
covers the case the model cannot: an Enter that validates a completion empties
the model while the CLI refills the prompt.

**Where the model is blind:**

- It sees only bytes coming from the renderer. Input reaching the PTY another
  way is invisible to it.
- It is a line editor's model, not the CLI's: it knows nothing of wrapping,
  multi-line navigation, or bindings beyond the table. An unmodelled editing
  key leaves `pending` too high — the safe direction, the trigger gives up — and
  it stays so until the next Enter, Ctrl+U or Ctrl+C.
- Ctrl+U is taken to clear the whole prompt, which holds with the cursor at the
  end. Used mid-line, where the CLI may clear only up to the cursor, it would
  under-count.
- Only SGR mouse reports, parameterless focus reports and `?`-prefixed
  cursor-position reports are exempt from the quiet clock. A near-miss — a
  parameter too many or too few, another final byte, a cursor-position report
  without the `?`, a report cut by a chunk boundary — counts as input. xterm.js's
  other replies (OSC colour replies, XTWINOPS size replies, DA1, DCS replies)
  count as input too, and each can cost a trigger up to one quiet window.
- In the alternate screen with mouse tracking off, xterm.js turns the wheel into
  arrow keys: each notch up is a bare Up, one placeholder. Three notches put
  `pending` at 3, and every trigger for that session gives up until the next
  Enter, Ctrl+U or Ctrl+C.
- On Claude Code 2.1.258, Escape does not clear the prompt, and Shift+Up,
  Alt+Up and Ctrl+Up leave it unchanged, so the model treats them as neutral. A
  CLI release that gave them a meaning would make the model under-count, which
  reads a full prompt as free.
- A prompt filled by the CLI itself — a queued message, a restored draft — was
  never typed and is not counted.

The guard applies to every write, including the bare recovery Enter the watcher
sends when no turn started — on a half-typed sentence, that Enter would submit
it. When politeness never allows a write, the result is `{ "ok": false,
"submitted": "no", "error": "not sent", "reason": "…" }`.

**What this costs `wait: "none"`.** It writes now unless the prompt is
non-empty or the CLI shows a dialog; in those cases it waits, bounded only by
`timeout_ms`. All that time the
trigger holds one of the watcher's 8 concurrent slots (`MAX_INFLIGHT`), so a few
triggers aimed at sessions whose user walked away mid-sentence can stall the
queue for everyone. Give triggers that would rather give up a short
`timeout_ms`.

**Two triggers naming the same session never run at once.** The second waits
until the first's result is written before it looks at the session — while
still holding one of the 8 slots. Triggers aimed at different sessions run in
parallel.

### Target guard

A valid `sessionId` naming an open session looks the same whether the writer
chose it correctly or picked up the wrong one — two sessions writing their
transcripts at the same instant, for instance. The optional `expectedCwd`
states the working directory the writer believes the target has, and is checked
before anything is written:

```json
{ "sessionId": "abc-123-def", "command": "/compact", "expectedCwd": "C:\\Projects\\my-worktree" }
```

- **Absent** — nothing is checked.
- **Matches** the session's working directory — the trigger proceeds.
- **Differs** — refused before any write:
  `{ "ok": false, "submitted": "no", "error": "not sent", "targetMismatch": true, "expectedCwd": "...", "observedCwd": "..." }`.
- **The session's directory is unknown** — refused the same way, with
  `targetCwdUnknown: true` instead of `targetMismatch`. A check that let the
  trigger through when it cannot verify would defeat itself.
- **Not a non-empty string** — refused with `not sent`.

Both sides are compared after `path.normalize` and the removal of one trailing
separator. On Windows, case is also folded and the `\\?\` prefix removed; on
macOS and Linux the comparison is case-sensitive and `\` is not a separator.

The comparison is by directory: two sessions in the same directory are not told
apart. 8.3 short names, `subst` drives, junctions and symbolic links are not
resolved; two spellings of one directory count as a mismatch.

### Remote trigger targets

Set the global `remoteTriggers` setting to `true` to allow a single trigger to
send a prompt to an unattached remote session. It defaults to `false` and has
no UI yet; enabling it is maintainer-only for now. The value is the JSON
property `"remoteTriggers": true` in the SQLite `settings` table's row whose
`key` is `global`; the row's `value` holds the global settings object
(`db.js`, `getSetting`/`setSetting`). Preserve its other properties when
changing it. The setting is read at trigger time, but a running instance reads
its own cached copy of the settings rows (`db.js`), which an edit made outside
the app does not update: edit the row while Switchboard is closed. With it off, an unattached
remote id gives `session not found`.

Use the same `sessionId`, `command`, `wait` (`none` or `idle`), `timeout_ms`
and optional `expectedCwd` fields. A live local or tmux-attached terminal takes
precedence and follows the existing terminal path. An exited pane can fall
through to the socket. Enabled hosts are checked at trigger time and on every
poll; an id listed by more than one enabled host is refused with both aliases
in the reason. Trigger fields such as `host` cannot choose a host. An id
started since the last pull is not found until the next pull. A remote chain
is refused, with `steps_total` set to its length. `expectedCwd` compares the
descriptor's cwd using POSIX normalization, including on Windows: case matters,
a trailing slash does not, and a missing cwd refuses the write.

`wait: none` needs a completed pull no older than twice the host's refresh
interval; a missing or older pull refuses the write and the reason includes
the last refresh error. It does not require a readable status.

`wait: idle` polls the descriptors from the normal refresh cycle; it never
forces a refresh. Only the second distinct completed pull after the wait began
can establish readiness: the first may have fetched its descriptors before the
wait began. `idle` permits the send, `busy`, `waiting` and `shell` keep waiting,
and an absent or unknown fresh status refuses the send. At the deadline the
reason distinguishes busy, a dialog, a shell command and fewer than two fresh
pulls. Losing the descriptor or disabling the host during the wait gives
`session exited during wait`. Attaching a terminal during the wait aborts it.

This may need about two refresh cycles: about two minutes at the 60-second
floor or ten minutes at the default 300 seconds, plus pull latency. At the
default interval, use `timeout_ms: 600000` (the cap); it can still expire before
two pulls finish. The idle read is at most one cycle plus pull latency and one
poll old, and does not prove the session is idle at the moment of sending.
Host status timestamps are never compared with the local clock. A target
also cannot move to another host during the wait; that change refuses
the send rather than combining pulls from different hosts. The per-session
lock remains held throughout the idle wait and the bounded 15-second send;
another trigger for that id queues behind it.

The socket queues text without typing into the composer, so no composer check,
dialog hold, Enter retry or transcript confirmation runs on this path. Windows
hosts are refused with the key-file reason. Before prefix handling or waiting,
the whole command is refused if it contains a Unicode format character
(`\p{Cf}`), a default-ignorable code point (`\p{Default_Ignorable_Code_Point}`),
U+2800 (braille blank), U+034F (combining grapheme joiner), a variation selector
(U+FE00–U+FE0F or U+E0100–U+E01EF), or a tag-block character (U+E0000–U+E007F),
anywhere in the text. These characters are refused rather than stripped. This
includes Hangul fillers, joined emoji, emoji with variation selectors such as
hearts, soft hyphens and right-to-left marks.

For remaining commands, only leading and trailing whitespace is trimmed for
the prefix check. Only exact `/compact` and `/clear` are allowed slash commands;
their constant text is sent. Other leading-slash commands, arguments and case
variants are refused. A first non-whitespace `!` (bash mode) or `#` (memory) is
also refused. Fullwidth `／` (U+FF0F), `！` (U+FF01) and `＃` (U+FF03) prefixes
receive the corresponding ASCII refusal; `／compact` and `／clear` are refused
too. Plain prompts retain their original text, including ASCII and fullwidth
punctuation in the middle. Plain emoji without refused characters still pass.
An ordinary combining mark before `/`, U+2215 (division slash) and U+FF0E
(fullwidth full stop) still go out as plain text. The CLI's parsing of these
forms is unmeasured.
Local PTY and live tmux-attached delivery keep their existing behavior. Each
refusal returns `error: "not sent"`, `submitted: "no"` and its own reason:

| Command content or prefix | `reason` |
|---|---|
| Refused invisible character or blank anywhere | `the command contains an invisible format character or blank that cannot be sent to a remote session; nothing was written` |
| Unsupported `/` or any `／` | `a slash command other than /compact and /clear cannot be sent to a remote session; nothing was written` |
| `!` or `！` | `a bash-mode command cannot be sent to a remote session; nothing was written` |
| `#` or `＃` | `a memory command cannot be sent to a remote session; nothing was written` |

**The effect of `/compact` and `/clear` over the socket is UNVERIFIED**;
they may execute as commands or arrive as plain text. Whether a prompt during
a permission dialog is queued or lost is also unverified.

Successful socket results add `channel: "socket"`, `host` and
`descriptor: { status, status_updated_at, pulled_at }`, captured before the
write; absent status fields are `null`. `pulled_at` is local epoch milliseconds,
while `status_updated_at` is the host's timestamp. Success is always
`submitted: "assumed"`, `submit_retries: 0`. Ordinary commands omit
`submit_confirmed`; `/compact` reports `submit_confirmed: false` under the
[compact evidence contract](#compact-evidence-contract). The channel has no
reply and can silently drop a prompt. Compare a later status
timestamp from the same host to confirm the effect yourself.

The Send dialog and triggers share the adapter's 30-second dedupe and a bucket
of 30 prompts per host and session, refilling one token every two seconds.
Identical text repeated within 30 seconds is refused before any send; a timeout
also holds that dedupe reservation. A definite failure refunds its bucket token;
an uncertain write keeps it. Other non-zero exits retain the existing dedupe
release behavior. The server can still silently drop a prompt.

### Reading a result

Every outcome — success, refusal, timeout, missing session — writes
`<triggers dir>/processed/<trigger name without .json>.result.json` (through a
temporary file and a rename) and then deletes the trigger file. A chain writes
its result once, when it ends. A trigger file still in the directory without a
result is therefore normally **in flight**. Not always: if the watcher failed to
start, or could not read a name, both logged, no result ever comes. A caller
that polls for a result needs a bound of its own.

```json
{ "ok": true,  "wrote": true, "submitted": "activity", "sessionId": "...", "command": "...", "sent_at": "...", "waited_ms": 320, "submit_retries": 0, "steps_total": 1 }
{ "ok": false, "wrote": false, "submitted": "no", "error": "not sent", "reason": "4 byte(s) of input are sitting unsubmitted in the composer" }
```

**Every result carries `wrote`.** `wrote: false` proves that no byte reached
the session, so resending is safe. `wrote: true` means something may have
reached it; check the session before retrying. `submitted: "no"` alone is
not that proof: an Escape byte, `send unconfirmed`, `pty write failed`, or a
partial chain can all carry it after a possible write.

**`submitted` is the field to read, not `ok`.** Text written into a prompt is
not a message received. Four values, compared by strict equality, ordered
`no` < `assumed` < `activity` < `confirmed`:

| Value | Meaning |
|---|---|
| `confirmed` | for `/compact`, a new manual compaction boundary was observed after its Enter; for other commands, transport verification observed a turn after a clean write (or a CLI descriptor reaction: `busy`, `waiting` or `idle` after the Enter, together with the command's own entry in the session transcript after it, a user entry or a queued entry carrying the same text; a status alone is not a reaction, since the CLI also starts turns of its own, for a task notification or a message from another session; without a readable transcript, `busy` or `waiting` still count alone) |
| `activity` | the session was seen busy after the write, but either the prompt read-back could not rule out interference, or the session was already busy when the text was written |
| `assumed` | written, no failure seen, nothing observed afterwards |
| `no` | nothing was written, or it was written and not submitted |

A chain's top-level `submitted` is the **weakest** value any step reached; each
entry of `steps[]` carries its own `submitted` on the same scale. Read the last
entry to know whether the final step — a resume prompt after `/compact`, say —
was itself confirmed.

If ownership or the pinned generation changes after text but before Enter, that
text may remain in the new conversation's input box. The result reports
`error: "step not confirmed"`, a partial-write reason, `text_written: true`,
`enter_written: false` and `written: false`. No cleanup, text replay or unguarded
recovery Enter follows. `submitted: "no"` on such a partial step does not mean
that resending is safe; inspect the residue first. `written: true` continues to
mean the complete text-plus-Enter pair, including on an interrupted later retry.

**What `confirmed` proves, and what it does not.** It means the three checked
facts for ordinary commands, nothing more, and how tightly the turn check is
tied to this write depends on what Switchboard can read. With a CLI descriptor
and a readable session transcript, the descriptor's reaction after the Enter
counts only together with the command's own entry in the transcript after it
(see the table above): unrelated activity, such as a turn the CLI starts for a
task notification, does not satisfy it. With a descriptor but no readable
transcript, `busy` or `waiting` after the Enter counts alone. Without a
descriptor, the check is a level probe over the verification window, not an
edge tied to this write: any busy transition in the window satisfies it — a
human typing, another process. Triggers aimed at the same session are
serialized, so a second trigger cannot cause it, but an actor outside the
watcher can, and in the two weaker cases its activity is indistinguishable
from this write's. A caller that must not act twice on one intent still
checks the effect itself — a smaller context, a new transcript, a file on disk.
Take `confirmed` as "the hand-off went through cleanly", `activity` as
"something happened, unattributed". A slash command that misses the completion
menu is sent as an ordinary message starting with `/`, and produces a turn too.

#### Compact evidence contract

**`/compact` waits for its effect.** A generic turn or descriptor update is
insufficient. The session transcript must contain a new main-thread manual
`compact_boundary` stamped at or after the command's Enter. A pre-write cursor
reads appended records in bounded chunks, so retained records after the boundary
cannot hide it outside the normal transcript tail. Compaction keeps
the existing step deadline (and the chain's global cap); it returns as soon as
the evidence is observed, then retains the existing readiness checks for the
next step, carrying the observed turn into the idle settle gate without waiting
for another busy rise. No recovery Enter is sent while awaiting compaction. Without
evidence by the deadline, `ok: false`, `error: "step not confirmed"`,
`submit_confirmed: false`, `compaction_observed: false` and an explanatory
`reason` are returned. `submitted` is `activity` or `assumed`, because bytes
were written; it is never `confirmed`. The chain stops and does not send the
resume step. This also applies to a compact as the final or only step.

A successful compact carries `compaction_observed: true`,
`submit_confirmed: true` and `confirm_source: "compact_boundary"`. For a chain,
top-level `compaction_observed` is true only when **all requested compacts**
were observed, including any unsent tail. PTY command/step fields `written`
and `turn_observed` distinguish fully written text/Enter from an observed turn;
an observed compaction also sets `turn_observed: true`.
Activity does not establish causality. Chain results add `steps_written` and
`steps_with_turn_observed`, while `steps_completed` excludes an unconfirmed
compact. Other commands keep their existing contract and omit
`compaction_observed`. Absent observation fields do not mean success.

An inaccessible transcript (including a tmux-attached remote session) cannot
confirm compaction. Socket sends retain assumed delivery and report
`compaction_observed: false`; socket chains remain unsupported. Missing
evidence does not prove that retrying is safe. The boundary proves that manual
compaction occurred after the write; it cannot identify who requested it if a
human also requested compaction at the same time.

**`error` is compared by strict equality**, so explanations are in `reason`,
never in `error`: `not sent: input pending` is not `not sent`.

| `error` | What it promises | What to do |
|---|---|---|
| `not sent` | **not one byte reached the session**: no idle came, politeness never allowed a write, or the trigger was refused before any write (stale, bad `wait`, bad `expectedCwd`, target guard) | nothing happened; it is safe to send again |
| `send unconfirmed` | a socket write timed out or returned an unclassified non-zero exit; the line may have reached the session; `written` is `unknown` and `submitted` is `no` | check the session before retrying; a timeout reserves identical text for 30 seconds |
| `background session, not attached here` | a live local CLI descriptor identifies a background session, but this instance has no attach tab for it; nothing was written, `submitted` is `no`, and `jobId` and `sessionId` identify the target | attach the job in the Agents view before retrying |
| `chain timeout` | at least one step **was written**, and the expected effect was not observed before the deadline | assume the written steps landed |
| `step not confirmed` | text **was written** and nothing more was typed. For a single or chained `/compact`, its boundary evidence was not observed before the deadline; see the [compact evidence contract](#compact-evidence-contract). For an ordinary chain step, submission was not confirmed and recovery Enter was withheld by a busy/waiting descriptor or pending input. A readable local transcript under `busy` allows up to 30 s for the step's own entry, then up to the step deadline for its turn to finish; `reason` identifies the failed wait | inspect the session before retrying: the step may be unsubmitted, queued, running, or completed without readable evidence |
| anything else | free text: `session not found`, `target process not running`, `missing required field`, `invalid timeout_ms`, `command and chain are mutually exclusive`, `trigger too large (max 64 KB)`, `command too long (max 4 KB)`, `trigger must be a regular file`, `pty write failed: …` | read `wrote` to know whether anything may have reached the session; `submitted` for whether it was submitted |

A trigger to a live local background session without an attach tab returns
`{ ok: false, submitted: "no", error: "background session, not attached here", jobId, sessionId }`
(`jobId` is `null` when the descriptor carries none).
The error string is a contract compared by strict equality. No headless attach
is started. Once its attach tab is open, the trigger uses that tab's PTY and
the background session's descriptor for readiness; `/compact` also needs
evidence from the background session's transcript. Unknown ids and unresolved
remote targets still return `session not found`; resolved remote socket targets
keep their existing delivery path.

The two reserved values mean opposite things:

- A chain whose first step landed and whose second was held back by politeness
  reports `chain timeout`, never `not sent`.
- A `wait: "idle"` that expires before the session goes idle reports `not sent`,
  with `reason` *timeout waiting for idle; nothing was written* for a `command`,
  and *timed out waiting for the session to go idle; nothing was written* plus
  `partial: false` for a `chain`. A session reports itself busy for as long as
  any subagent runs, so `idle` is often unreachable; `not sent` there tells the
  caller the payload never left.
- A single `command` with `wait: "idle"` is held like a chain step: after the idle
  wait and the politeness wait, it is not written until the CLI's descriptor
  reads `idle`, up to `timeout_ms`. An `idle` stamped before the settle window
  is ready at once; a more recent one settles for at most the time left. If it
  still reads `waiting` then, the result is `not sent` with `reason` *the CLI
  reports a dialog open (waiting); nothing was written into it*; `busy` gives
  *the CLI still reported a turn running (busy) at the deadline; nothing was
  written*, and a session whose background agents keep the parent descriptor
  `busy` (#360) always ends so: use `wait: "none"` for it. An `idle` that
  never held long enough to settle gives *the CLI was idle only briefly before
  the deadline; it never held long enough to settle; nothing was written*. Without a readable
  descriptor at the first read nothing is waited for.
- A single `command` with `wait: "none"` keeps its write-now meaning: `busy`,
  `idle` or an unreadable descriptor write at once, with no settle. The only
  hold is a dialog: while the descriptor reads `waiting`, nothing is written,
  and at `timeout_ms` the result is `not sent` with the dialog reason above. A
  descriptor lost after it read `waiting` keeps the hold.
- Every single `command` is also never written once its `timeout_ms` has passed
  (`not sent`, *the step deadline passed before it could be written; nothing
  was written*). Keystrokes typed in the terminal are never held back: they are
  how a dialog is answered.
- A chain step is held until the CLI's descriptor reads `idle`, up to the step's deadline, with one exception: while the descriptor reads `busy` or `shell`, the step is also written when the session transcript shows the turn over — its last main-thread entry closes a turn that ended after the previous step's Enter (any closed turn, for the first step), the transcript has not changed for `SWITCHBOARD_TRANSCRIPT_QUIET_MS` (3 s), and no dialog (`waiting`) was seen in the settle window. The step's `ready_source` then says `transcript`. This is the case of a session whose background agents or background shell jobs keep the parent descriptor `busy` or `shell` after its turn ended. Otherwise, if the descriptor still reads `busy` or `waiting` (or any status other than `idle`) at the deadline, the step is not written: `not sent` for the first step, `chain timeout` for a later one, with the cause in `reason`; a session with delegated agents still mid-turn fails cleanly instead of typing into a busy composer. Without a readable descriptor at the first read nothing is waited for, but a step is never written once its own deadline has passed (it then fails `not sent` or `chain timeout`).
- When the wait ends because the session never got there and the CLI's
  descriptor read `waiting` (a dialog is open: a permission prompt or a
  question) at any sample in the last few hundred milliseconds of it, `reason`
  says so: *the CLI reports a dialog open (waiting); nothing was written into
  it* for a `command` or a chain's initial wait, in place of the plain timeout
  reason. A chain whose turn was still awaited after a step was written ends
  `chain timeout` with `reason` *the CLI reports a dialog open (waiting) while
  the turn was awaited; the step had been written*; without a dialog, that
  result carries no `reason`. Without a readable descriptor, results are as
  before. The result file is the only place this is reported: answer the dialog
  in the session.
- A session that exits during that initial wait reports `submitted: "no"` and a
  `reason` saying nothing was written (`partial: false` on a chain).

### `waited_ms` / `total_waited_ms`

Both count every wait the trigger spent, at different scopes:

- A `command` result carries `waited_ms`: the `wait: "idle"` wait (0 with
  `wait: "none"` or an idle session), plus the politeness wait, plus the
  readiness wait (for `wait: "idle"`, the time spent until the descriptor read
  idle; for `wait: "none"`, the time a dialog held it, else 0), plus the
  submission verification and its retry, if any.
- A `chain` result carries `total_waited_ms` for the whole chain, and a
  `waited_ms` in each `steps[]` entry: that step's politeness wait, its
  verification, and — for every step but the last — the wait for the session to
  finish before the next step. `total_waited_ms` is the initial idle wait plus
  the sum of the entries, **except** when the chain stops before a step starts
  because the session exited or the deadline passed: that last partial wait
  counts in `total_waited_ms` but belongs to no entry.

### A truncated chain

A partial chain always reports `wrote: true`, even when its final step was not submitted.

`steps_completed` counts steps whose wait **completed**. A step that was written
and then timed out waiting has an entry in `steps[]` but is not counted: a chain
that sent `/compact` and timed out waiting for the session reports
`steps_completed: 0` with one entry. Read as "nothing went out", that would send
`/compact` twice.

Read `steps[]`, not the count. It holds the steps the chain **reached**. A step
held before its write — its politeness wait never found a free prompt, the CLI
never got ready, or its deadline passed first — has an entry too, with
`submitted: "no"` and a `text_written` field that is absent or `false`; a
step whose delivery deadline passed at the guarded write is in this case. A step cut off during its own
write, when ownership or the pinned generation changed between the text and
the Enter, also ends with `submitted: "no"`, but its entry carries
`text_written: true` and `enter_written: false`: its text may still sit in the
session's input box (see above). `submitted: "no"` on an entry is therefore not
proof that the step was never written. With `steps_total` (on every result):

- when the last entry's `submitted` is `"no"` and it has no
  `text_written: true`, that step was **not** sent, and the unsent tail starts
  at its `idx`;
- when the last entry's `submitted` is `"no"` with `text_written: true`, part of
  that step reached the session: inspect the input box and clear or submit what
  is there before resending anything, or the resent text is appended to it;
- otherwise the last entry was sent, and the tail starts at `max(steps[].idx) + 1`;
- the tail runs to `steps_total - 1`;
- with no entry at all, the whole chain is the tail.

Taking `max(steps[].idx) + 1` in every case loses a resume prompt that
politeness held back; taking `idx` for every `"no"` entry can type a step twice
into the same input box. An empty `steps: []` and a missing `steps` both mean
nothing went out; read them as `(result.steps || []).length === 0`.

### Failures in the watcher itself

**An exception while deciding a trigger's fate** — a body that is valid JSON but
not a usable shape, such as `null` or a non-object chain step — still ends in a
journalled result and, after successful publication, deletion: `{ "ok": false, "error": "internal error: <message>",
"internal": true }`. Only this path sets `internal: true`, so "the watcher
broke" can be told from "the trigger was refused" without parsing `error`.

**When publication or cleanup fails**, the input is retained where possible,
the error is logged, and retry uses the saved outcome. An unreadable or
non-regular input is retained without a result. A pending claim is reconciled
or refused after interruption; it never authorizes automatic effect replay.

**`processed/` is never pruned.** Callers that write many triggers clean it
themselves.

The main use is context-management harnesses: a hook that sees a full context
window and injects `/compact`, then a resume prompt, into its own session.
