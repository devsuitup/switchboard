---
verified: ece9003a 2026-11-29
covers:
  - "public/choice-dialog.js"
  - "public/resume-guard.js"
  - "public/app-dialogs.js"
  - "public/app-notices.js"
  - "public/dialogs.js"
  - "public/modal-stack.js"
  - "src/main/app/ui-notice-log.js"
---

# Renderer modal stack and questions

## Runtime launch form (#1201)

`showNewSessionDialog` and `showResumeSessionDialog` delegate to
`showSessionLaunchDialog` in `public/dialogs.js`. The runtime is the session's
(legacy rows: Claude), or the project argument's for creation. Claude shows
permission, browser and Linux-only Sandbox fields; Codex shows sandbox,
approval, model and effort selects. `CODEX_CHOICES` (`public/setting-defaults.js`,
shared with `public/settings-panel.js`) supplies only the sandbox, approval and
effort choices; models come from the optional catalog
(`window.api.getHarnessModels`), and a failed read leaves Default and any
configured model. The New session picker launches Codex directly with effective
settings and has no Codex Configure entry.

The form shows the project's effective settings for that runtime, legacy
`chrome` normalized first; session rows carry no launch options and transcripts
are not scanned for them. Resume hides Worktree, shows
`session.cwd || session.projectPath` read-only and keeps the grouped project
identity when calling `openSession`; main resolves the actual cwd from the
transcript/cache before spawning.

Submission sends the visible runtime controls plus the two shared text fields,
and the runtime's effective custom arguments from Settings (`customArgs` for
Claude, `codexCustomArgs` for Codex): verbatim, an explicit empty override
included, never the other runtime's. They stay Settings fields, not launch
controls. Resume adds its runtime and goes through `openSession` to
`open-terminal`, where the harness builds the resume argv. Codex never inherits
Claude's Dangerous Skip, browser or bubblewrap settings.

Both forms share one registration and its cancel/focus behaviour. The selected
permission mode has initial focus (the first select for Codex). Enter in a
select or text input does not submit; Enter on a mode, a checkbox (Linux:
Resume Claude's Sandbox too) or the body starts or resumes; Enter on Cancel
cancels. Submitting Resume restores focus to the opener before `openSession`;
New Session does not restore focus. The title's session marker does not make
the form a logged question.

Tests: `test/dom-resume-runtime.test.js` drives the shipped dialogs and the real
`openSession` (`loadAppFunctions`) down to the launch IPC and the production
harness argv builders: both forms, runtime, effective settings, cwd, platform
sandboxing, Enter on selects, Resume focus, and the Codex Resume path
(`--model`, `--sandbox`, `--ask-for-approval`, effort, `--add-dir`).

## UI notice history (#1196)

`preload.logUiNotice` sends `ui-notice-log` without waiting for a reply.
`src/main/app/ui-notice-log.js` owns the listener; `main.js` only composes it
with electron-log and the current window and disposes it on quit. Only that
window's main frame is accepted. A missing, throwing or rejecting API never
prevents showing, answering or dismissing UI.

**Events.** `app-notices.js` reports `show`, `dismiss`, `replace` and `merge`,
one event per replacement or merge (no extra `show`). `show` records the
rendered message, notice ID, info/warning/error severity (undo is info) and an
explicit source or the ID prefix; the main-process error group's merge logs IDs
and counts only. Legacy restore toasts and updater notices/status use the same
channel. Dismissals carry `user`, `expired`, `cleared` or `action:<label>`.
Restore and Restart in transient toasts report a separate `action` in the
capture handler, before their action runs; the notice stays tracked until
hidden or removed, when `dismiss` records its reason. So a Restart that returns
without installing, then Dismiss or Later, still reports `user`; Restart does
not otherwise remove its toast before installation. Updater percentages stay
visible but are not logged; start, completion and failures are, with the
caller's severity. `[restore-bg]` is a separate console diagnostic.

`observeModalQuestion` (`modal-stack.js`) records title, displayed text and
offered labels at mount, then the answer or `cancel`. It serves the choice
dialog (`appConfirm`, `appChoose`, `appAlert`, direct `showChoiceDialog`),
session/worktree deletion and the unsaved Save/Discard/Cancel question; queued
questions log only when mounted. Checkbox labels and states go with a
non-cancel answer. The preview plan object and its token are not serialized;
rendered plan details are dialog text, so they are.
Configuration forms and informational modals are not observed.

**Session labels are marked, never searched for**: no text search or substring
replacement. Callers pass `sessions` and
`messageParts` (paragraphs of literal strings and `{ session, label }`
segments) or `titleParts`; radio options carry `session`; dynamic checkbox
labels use `labelParts(checked)`. `renderSessionText(element, parts)` renders a
label as literal text in `span[data-log-session="<8-hex id>"]` (`00000000` for a
missing or invalid ID), the displayed label unchanged (commands, URLs,
multiline prompts, paths). Direct dialogs use it too. `observeModalQuestion`
reads title, ID, text, choices and the selected controls from a detached clone
whose marked labels are replaced by their IDs, keeping block separators so
paragraphs never run together; text outside markers is untouched.

String notices supply `logText` built with session IDs, and `logId` when their
visible ID contains a label. `showAppNotice` takes `logText(members)` for merged
groups, recomputed on every event. `showRestoreNotice(id, text, session,
{ logText, logId })` forwards both to the transient observer, dismissal
included. `sessionActionDescription(…, { log: true })` is the safe form.

`sessions` lists only labels actually rendered, not every row involved.
Session-exit derives it from its
marked row parts (panel owners marked; plain terminals and untitled
conversations not). Multi-part stop plans name parts by ID, so `sessions` is
empty. Archive confirmations derive text and identities from `messageParts`;
Archive-folder keeps its identity array in step with its checkbox label (first
five displayed running rows when checked, none unchecked). Archived-manager
failures mark each label; single-session restore notices log the short ID for
show and dismissal. Project descriptions without a session ID keep their
wording.

**Fail closed.** Every displayed session must be in `sessions` (or on notice
members). Without a string `logText`, one unmarked supplied session makes
`sessionNoticeLog` emit only event metadata, `id` = source + IDs,
`sessions: [<8-hex ids>]` and `unmarked: true`: no text, title, choices or
answer, and main keeps them out. Questions count the markers in their clone;
notices collect none, so a notice with sessions and no string `logText` is
always unmarked. The caller's ID is dropped too, because it may contain the
label. A missed migration shows up instead of being guessed at.

**Main's line.** Single-line JSON prefixed `[ui-notice]`, info level,
independent of Debug Mode. Each field is cut to its cap plus 128 characters,
redacted by `src/main/shared/redact-log-text.js`, then capped: ID 160, source
80, text 4096, title 256, answer 1024, at most 20 choices of 256, action reasons
256. `ui-notice-log.js` is the redactor's only caller; other main.log writers
are not sanitized.

Redaction keeps paths, but masking wins over a path. It masks bearer tokens,
credential variable names, authorization and cookie values, JWTs, provider
token prefixes, URL passwords and credential query parameters:

- Authorization (`:` or `=`) keeps a Basic/Bearer/Token scheme and masks the
  value after it; any other scheme (Digest, AWS4…) masks the whole line value
  or quoted value.
- Cookie/Set-Cookie masks each `;`-separated assignment, keeping trailing prose
  and bare attributes; with no assignment the field value is masked.
- Credential suffixes include lowercase compounds (`clientsecret`, `apitoken`)
  and camel boundaries (`accessToken`, `clientSecret`); only `pass` needs a
  whole key or `_`/`-` delimiter. `secretKey` and `passwordHash` are masked;
  `bypass` and `compass` are not.
- `X-Amz-Signature`/`X-Amz-Credential`; `--token`, `--api-key`, `--password`,
  `--auth-token` with `=` or a space; the password of any
  `scheme://user:password@host` (user and host kept).
- `sk-` tokens match whole, base64url `-`/`_` included. Prefixes proj, ant,
  svcacct, admin, None and or are masked; other `sk-` tokens need a digit and a
  hyphen-separated segment of 20+ characters, so `sk-learn-experiments-2024`
  stays.
- Slashes and backslashes count as a left boundary for key and CLI scans:
  credential-like POSIX and Windows path segments are masked.
- Quoted values, even unterminated, are masked as values; later lines stay.
- Key and URL scans guard their left boundary so long suffixes are not
  rescanned; cookie/value scans are sticky and monotonic.
  `test/redact-log-text.test.js` runs 100 KiB adversarial lines (long
  identifiers, scheme-like strings, quotes, header-like prose).

**Rate limits** (named constants in `ui-notice-log.js`):

- Identical consecutive events are counted (`repeated N×`), written when the run
  changes or at the minute flush, without repeating the original text. The
  identity survives a minute rollover and resets after 60 s without an event. A
  rate-limited event clears it, so its copies count as suppressed rather than
  as repeats of another line.
- Event and repeat writes: 20 per second, 60 per minute, 64 KiB per minute,
  plus one suppression summary per minute. Repeats count as their occurrences.
- 256 KiB per hour covers every `[ui-notice]` line, summaries included (UTF-8
  prefix, payload, newline; electron-log's own formatting is extra). The hour
  starts at installation and resets when a write next sees it elapsed. A
  256-byte reserve keeps room for one `hourly byte limit reached` line and the
  disposal summary; until rollover every notice drops and minute flushes stay
  silent. The next write then logs `resumed after hourly byte limit; dropped N
  notices`, charged to the new hour. Per-minute drops already summarized are not
  recounted. Disposal flushes pending counts and, if still limited, writes
  `disposed after hourly byte limit; dropped N notices` once from the reserve.
- Bounds hold for alternating IDs and large payloads. The minute deadline is
  fixed, not extended by events; its timer is unreferenced and cleared on
  disposal. Counts flush on graceful quit; abrupt termination can lose the last
  partial window.

Tests: `test/ui-notice-log.test.js`, `test/dom-ui-notice-log.test.js`.

## Notices with multiple actions (#1023 item 5)

`showAppNotice({ actions: [{ label, onAction }, ...] })` renders one button per
action; otherwise `actionLabel`/`onAction` renders one. Dismissal, action
logging and `dismissOnAction` apply to each. The Agents ended-job notice uses it
for Respawn and Open transcript: it needs no radio selection or confirmation,
so not `appChoose`.

## Notice layout and severity (#1023 item 2)

`data-kind` is the `kind` (`info` default, `error`, `undo`, `warning`, `ok`): a
3px left bar and icon in `--info`, `--danger`, `--warning`, `--ok`, a neutral
`--control-border` and the per-theme `--notice-shadow`. Role `alert` for errors,
`status` otherwise (`group`, `aria-live="off"`, for the main-process error
group). Errors and `persistent` notices never expire; undo expires after 10 s,
others after 15 s.

The message splits at its first newline into `.app-notice-title` (the outcome,
one short sentence) and `.app-notice-body`, both in `.app-notice-message` with
the newline between them, so its `textContent` is the caller's message and is
what `reportAppNotice` logs. `details` (a string, or a function of `members`
recomputed on each rebuild) renders a collapsed
`<details class="app-notice-details">`: IDs, paths and raw reasons go there,
never in the title. It is outside `.app-notice-message` and therefore not
logged; put what the log needs in `logText`. A rebuild keeps an opened Details
open. The main-process error group re-renders with `renderAppNoticeMessage` on
merge.

The head row holds icon, message and Dismiss (an × with
`aria-label="Dismiss"`, no text); actions sit below in `.app-notice-actions`,
the first with `app-notice-primary`. After a rebuild, focus goes to the control
of the same class (ignoring `app-notice-primary`, so a promoted secondary action
keeps focus, Details toggle included), then same `aria-label` or text, else the
first of that class. The main-process error announcement goes before the first
button, in that button's parent. An expiring notice has `.app-notice-expiry`, a
2px line animated over `--notice-expiry` (the timeout in ms); hover or focus
sets `data-paused`, pausing timer and line. Errors and persistent notices have
no line.

At most three notices are visible (`APP_NOTICE_STACK_LIMIT`).
`layoutAppNotices` runs after every show, replacement and removal: older
notices get `hidden` and a `.app-notice-more` pill ("+N more") at the top of the
stack expands them all. The stack stays expanded until it holds three or fewer,
then folds again. Folded notices keep their timers.

`Restore:background` holds refusals and attach failures. A member is `info`
when its refusal says the worker is gone (`workerGone` from
`restore-background-job`) and no respawn happened in this preparation or the
Respawn that started it (`afterRespawn`); otherwise `error`. The group is an
error, and persistent, only while it holds one. It shows an action only for
exactly one error member that has one, or, with no error, exactly one member
with an action. `Restore:ended` is one info line for ended jobs dropped from the
working set: a `retire` answer with a reason, a refusal marked `ended` on a
plain automatic restore, or a refusal marked `missing` (the job no longer
exists) on any restore that reaches it (the exact guards are in
`prepareBackgroundRestore`).
It reads "N ended background jobs were removed from your open sessions."
(singular for one), each job under Details.

Exit progress starts "Moving sessions to the background.", then what
Switchboard is preparing to do and the confirmed count. Exit recovery starts
"Switchboard stayed open.", then the next step and counts; session names stay
visible, raw errors and per-session reasons go under Details, and `logText`
uses short IDs even when a save error replaces those details.

Tests: `test/dom-app-notices.test.js`, `test/restore-live-elsewhere.test.js`,
`test/bg-agents-ipc.test.js` (the `1023 …` cases).

## Attach and resume wording (#1023, part 1)

Attach failures (`attachBackgroundContinuation`, both completion paths of
`sendSessionToBackground`, interactive `openSessionNow`) pass `message`/
`details` to `showSessionActionFailure`: "Could not attach to the background
session.", the next step on line 2, then the session by `sessionActionLabel`
(name or 8-character id), also when a handoff completion replaces the
continuation notice. Description, path and backend reason go in Details; the
diagnostic arguments still build `logText`. Respawn failures start "Respawn
failed." or "The respawned job did not appear.", then "Check the job in the
Agents view." and the label. Automatic restore uses the default wording.

Detach Undo puts what happened alone on line 1. "Detached from the session."
continues with where it keeps running, then the description; reattach progress
and success put the description on line 2; failures put the next step (or why
there is none) on line 2, then the description or remote host. The remote
reattach refusal passes its text as `logText`.

The live-elsewhere question: title "Session running elsewhere", a body saying
where the conversation runs (another process, or a scheduled run named when
known) and that both copies would write to its transcript, session markers,
Resume anyway, Cancel focused, danger; `liveElsewhereQuestion` builds it for
scheduled runs too. Automatic opens never ask: the guard skips a session live
elsewhere (#337), unless allowed to attach to its background job.
A background refusal without a job id: "Cannot attach to this session." / "Find
it in the Agents view.", then a body naming the conversation and saying
Switchboard cannot identify its job, without repeating the advice; it has its
own `logText`.

Tests: `test/attach-resume-wording.test.js`, `test/detach-undo.test.js`,
`test/resume-guard-live.test.js`, `test/send-to-background-renderer.test.js`,
`test/schedule-live-resume.test.js`.

## Failures say what to do (#709)

A failure says what failed, then what to do, in one short sentence. The first
line carries no UUID and no long path; the backend's reason goes elsewhere.
Do not report a failure with `appAlert`: it blocks the window and gives no next
step. (`public/archived-manager.js`, `public/settings-panel.js` and
`public/viewer-toolbar.js` still report some failures with it.)

- **A panel with the failed control shows it inline**, next to that control,
  with `role="alert"`, the reason in its `title`; it clears on the next success.
  - Diff Save (`public/file-panel.js`): `.diff-save-failure` under the diff
    toolbar. It belongs to its tab (`tab.saveFailure`), so a later diff does not
    inherit it, and an answered diff hides it. The buffer is never touched: a
    retry writes the same edits.
  - Diagnostics trace rows (`public/activity-trace-panel.js`): Open and Delete
    write `.activity-trace-file-error` in the file's row (`data-file-path`). A
    successful Open clears it; a successful Delete redraws the list.
  - `ViewerPanel` Delete (`public/viewer-panel.js`, Memory and trace viewers):
    the `delete-failed` state of `.viewer-panel-notice` under the toolbar. An
    `onDelete` refusal may carry its own `message`. The viewer stays open; a
    successful Delete clears it before `onClose`.
- **No panel: an app notice** (`showAppNotice`). Sidebar **Change path** uses
  `sessionActionNoticeId('Change path', project)`, shared with its pre-check
  failure: the sentence on line 1, the reason on line 2. A successful remap
  clears it with `clearAppNotice`.

**The "what to do" must be true for the refusal.** A retry that cannot succeed
is not an instruction, so main tags each refusal with a `code` and the renderer
picks the sentence from it:

| Refusal (main.js) | `code` | What the user is told |
|---|---|---|
| `deleteActivityTraceFile`: the file debug mode is writing | `recording` | turn debug mode off, then Delete again |
| `deleteActivityTraceFile`: outside the trace folder, or already gone | `not-trace`, `ENOENT` | reopen Diagnostics to refresh the list |
| `deleteActivityTraceFile`: any other unlink error | the fs `code` | try Delete again, or close the program holding it |
| `remapMissingProject`: the original folder is back | `path-back` | nothing to change; **Refresh** the project list (info notice with a Refresh action) |
| `remapMissingProject`: no session folder for the project | `no-session-data` | **Refresh** the project list |
| `remapMissingProject`: a session of the project still runs | `active-sessions` | stop those sessions, then Change path again |
| `remapMissingProject`: target missing or not a folder | `target-missing`, `target-not-directory` | choose an existing folder, then Change path again |
| `remapMissingProject`: bad arguments or a failed rewrite | `invalid-arguments`, `failed` | fix the cause shown below, then Change path again |

The recording trace keeps its Delete button: neither the list's `current` flag
nor the viewer can tell for sure which file main is writing at the click, so
main's refusal is the authority and the message follows it.

Tests: `test/failure-refusal-codes.test.js` (both main functions via
`loadAppFunctions`, every code); `test/dom-failure-recovery.test.js` (one case
per site: no `appAlert`, the sentence, the reason, the clearing).

## Modal stack and keyboard router

`public/modal-stack.js` loads before every renderer consumer, so its `keydown`
listener on `document` (capture phase) is registered before any consumer's; it
is the only modal `keydown` listener. Each modal calls
`registerModal({ overlay, cancel, enter, bodyEnter, restoreFocus })` after
mounting and the returned unregister on every close path. The last registration
owns the keys, whatever the DOM class order or event target. Registration
raises the overlay's z-index above the previous top's (restored on unregister),
so the key owner is also drawn on top.

Registered: the choice dialog (`appConfirm`, `appAlert`, `appChoose`), New
Session, Resume, remote launch (a remote project's row or Settings → Remote
hosts), Send a prompt, Add Project, dispatch-agent, schedule creation, the
unsaved-edits guard, session/worktree deletion, Touched info, What's new and
fullscreen transcript images. The New session popover is a menu with its own
arrow keys.

**Keys.**

- Escape cancels only the top modal, from anywhere (body, a terminal below).
- Tab/Shift+Tab cycle the top modal's enabled, visible controls, excluding
  descendants of hidden or inert containers; with no control the overlay gets
  focus. A named radio group (in one form) is one stop: its checked enabled
  visible radio, else its first (last with Shift+Tab). A focused radio left out
  of the stops exits from its group's position. Unnamed radios are separate
  stops. Arrow keys keep Chromium's native radio navigation; jsdom tests only
  check the router leaves it available.
- Enter, Escape and Tab are stopped with `stopImmediatePropagation` at document
  capture: handlers inside the modal and document-bubble handlers do not receive
  them; only window-capture listeners see them before the router. A focused
  button activates once, default activation prevented. A modal may supply its
  own Enter action. A default-prevented Enter stays consumed, without an action.
- Outside the top modal, propagation is blocked for every key, but only Enter,
  Escape, Tab and matching configurable or fixed app shortcuts have their
  default prevented: Electron menu accelerators (DevTools, Undo, Select All)
  still work. Inside it, text-field keys behave normally.

Enter per dialog: in a choice question, Enter on a checkbox does nothing and
Enter on the container accepts an ordinary question; a dangerous question needs
a focused button (container, body or outside Enter cannot accept it). New
Session and Resume: see the launch form above (#586). Add Project and dispatch
also act on body Enter (`bodyEnter`). Enter in Add Project's path submits;
remote launch focuses its path, where Enter validates and starts; Send a prompt
uses Ctrl/Cmd+Enter.

**Under a modal.** `hasOpenModal()` makes `handleGlobalShortcut` (`app.js`) and
the xterm custom key handler return before tool, session-navigation, search,
fullscreen and newline shortcuts, even when called directly while focus drifts
below. Fullscreen transitions and single-view `showSession` skip terminal focus.
Document-capture listeners cancel terminal-textarea `paste`, `beforeinput` and
`input` (propagation stopped even when not cancelable); modal fields stay
editable. The xterm `onData` route stays open: protocol replies (DA,
cursor-position reports, DECRQM, OSC colour) must reach the PTY, for background
terminals and panel shells too.

**Focus.** Registration records the opener and, when focus is outside the
overlay, moves it to the dialog (`tabIndex=-1`); dialogs register before
focusing their initial control. A document-capture `focusin` listener sends
outside focus back to the top modal's last focused connected control, or its
dialog. Unregister focuses the remaining top modal, or the last modal's
connected opener; a missing, body or disabled opener falls back to the active
session's terminal. Unregister is idempotent, so this happens once. Dialogs that
restore focus themselves register with `restoreFocus: false`, so the stack does
not restore a second time: choice questions, the unsaved guard, New Session and
Resume, Touched info and fullscreen screenshots. Closing the last modal enables
keyboard paths again.

**Radio choices.** `appChoose({ title, message, options, selectedId,
confirmLabel })` (`public/app-dialogs.js`) shares the question queue, focuses
its confirm button, and returns `{ choice: id }` or `null` on cancellation; it
defaults the title to Choose and the action to Open and splits string messages
into lines. Its callers: the manual continuation part chooser,
`chooseRefusedBackground` for a user open of a row with a refused background
part (see bg-agents.md, #1276), and the background continuation question below.
The part choice is remembered per row as a `continuationChoice:<rowKey>`
setting; the row menu's **Choose part to open…** asks again (see
[cli-session-state](cli-session-state.md)).

`openChoiceDialog` takes `options` beside checkbox `choices`:
`{ id, label, detail?, disabled?, disabledReason? }`, all literal text, rendered
as same-name native radios in a labelled radiogroup. A radio's label is its
accessible name; a non-empty detail and disabled reason form a description
linked by `aria-describedby` to a unique id. `selectedId` preselects an enabled
option, else the first enabled one. Disabled options show their reason and
cannot be accepted; with none enabled, confirm is disabled and container Enter
does nothing. Acceptance reads the checked enabled radio, independently of
checkbox answers. From the checked radio, Tab reaches Cancel and Shift+Tab
returns.

**Dynamic checkboxes.** A choice may supply `label(checked)` or
`labelParts(checked)`, and `danger` may be a function of the checkbox answers;
both are evaluated after remembered values are restored and on each change, and
the resolved danger also governs container Enter. Folder Archive uses them to
name stopped sessions and require a focused button when checked sessions
include live targets.

**Preview plans.** `showChoiceDialog` takes an optional `onChange(answers)`, a
read-only async plan hook. It runs when the dialog actually opens (after
remembered values and the initial radio are restored) and on each
checkbox/radio change, with a frozen snapshot of checkbox booleans plus
`choice` when an enabled radio is selected. It must only compute a preview.
Its resolved value is an opaque plan (e.g. `{ token, details }`); acceptance
returns `{ ...answers, plan }`. Ids `plan` and `choice` are reserved: with the
hook, a reserved checkbox id rejects the opening promise before anything mounts
or registers. Labels and danger are evaluated before mounting too, so an
initialization failure leaves no visible or registered modal; only the first
plan refresh waits for registration.

- Each request discards the previous plan and disables Confirm, for synthetic
  clicks and container Enter too. Only the newest request whose snapshot still
  matches the live answers installs its plan; going back to earlier answers
  needs a new response. Acceptance rechecks the snapshot, so a control changed
  without its `change` event cannot accept a mismatched plan (dispatch `change`).
  Any close makes late responses inert. Requests are ignored, not aborted: the
  hook owns external cleanup.
- Each wait is bounded to 15 s unless `planWaitManaged: true` hands the deadline
  to the hook; project deletion sets it because its hook already has a 21 s
  watchdog (`PROJECT_DELETE_DIALOG_TIMEOUT_MS`) around the 20 s main request
  (`PROJECT_DELETE_PREVIEW_TIMEOUT_MS`). A timeout leaves Confirm disabled with
  an inline recovery message, and that request's late response cannot install.
  A changed answer starts a new deadline. The timer is cleared on settlement,
  choice change and every close; it bounds the dialog's wait, not the work.
- While the current request is outstanding, a literal `role=status` says
  "Preparing preview…" and the dialog has `aria-busy=true`; settlement clears
  both, and obsolete responses cannot clear a newer wait.
- A throw or rejection shows its message as literal inline `role=alert` text;
  Confirm stays disabled, Cancel available. A changed answer clears it and
  retries. Retry preview asks again for the current answers without closing or
  persisting; it is hidden while pending and after success, Enter activates it,
  and it reuses `new-session-cancel-btn` to look like the other secondary
  buttons.
- During initial planning, focus goes to visible Cancel instead of Confirm.
  All-disabled radios stay unconfirmable after a plan resolves. Secondary
  actions and `closeWith` keep their own results; the hook gates primary
  acceptance only, and without it none of this applies.

Project deletion passes `onChange`, `planDetails` and `planUnavailable`. Details
are literal text, applied only after the sequence and answer checks; a
`planUnavailable` reason keeps Confirm disabled with the details still
inspectable. A checkbox's `disabled`/`disabledReason` forces a remembered true
to unchecked without writing storage; acceptance remembers only enabled
choices, and Cancel, close and timeout never persist. `fallbackFocus: () =>
element` opts into focus recovery when `returnFocus` is gone; project deletion
passes the sidebar container, so a disconnected opener returns focus to the
surviving sidebar.

Tests: `test/dom-modal-routing.test.js`, `test/modal-stack-order.test.js`,
`test/dom-choice-dialog.test.js`, `test/keyboard-focus.test.js`,
`test/resume-guard-chooser.test.js`.

## Question queue and the unsaved guard

Use async `appConfirm({ title, message, confirmLabel, danger })` and
`appAlert({ title, message })` from `public/app-dialogs.js`. They adapt
`showChoiceDialog`, which shares `enqueueModalQuestion` with session/worktree
deletion and the Save/Discard/Cancel guard. A question asked while another is
open waits rather than resolving as Cancel; regular questions run FIFO, one
mounted at a time, possibly on top of a configuration modal.

`showChoiceDialog({ replace: true })` is the one way to jump the queue: it
cancels an open choice dialog (as Cancel) and enqueues its question at the front
(`enqueueModalQuestion(open, { front: true })`); when no choice dialog is open
but another queued question is active (the unsaved guard, a deletion dialog),
it opens at once on top of it. `closeWith`, a promise, closes the dialog with
its value; both close through the function that unregisters from the stack. The
window-close question (#478, [window-frame](window-frame.md), "Closing the
window") uses both.

**Exit question.** For Quit/Exit and window close, `confirmSessionExit` skips the
question and returns `stop` when the snapshot is known, every row is a ready
Claude session that would move to the background with no refusal reason, no
background task and no running subagent, and the startup restore setting, read
then, is not Don't restore; saving and restore then run as usual, and the skip
is logged through `logUiNotice` (`action`, source `session-exit`). With local
work and no skip, or a throwing check, the question opens with Cancel focused;
an external exit, no snapshot or an empty known one asks nothing. Restart to
update is never skipped this way and keeps Move to background and update. This
comes after the Save/Discard/Cancel question and never bypasses unsaved edits.

**Unsaved guard.** The quit/close/reload guard ACKs at once, then enqueues an
idle question instead of waiting on an idle snapshot and opening separately.
Idle questions yield to regular ones and wait only for the question queue:
configuration and informational modals do not delay the guard, which registers
last, on top of them. A zero-delay task checks idleness after the current
promise reactions, so a regular question asked meanwhile enters first. The
continuation chooser is one regular question; the guard waits for it. Buffers
are recollected when the guard opens. The guard holds the queue while saving
(an alert asked meanwhile opens after it). Save failures stay inline. Save has
initial focus, Enter on it saves, Escape cancels, Tab is the router's; controls
are disabled during a save. The beforeunload veto remains.

Every decision caller awaits its answer before acting. Changes and Touched
discard paths stay async. `returnToPanelList()` returns a boolean for an
immediate transition or a promise while a discard decision is pending; the
diff's Escape listener consumes only a return that already succeeded.

Destructive confirmations and the live-elsewhere warning (through `appConfirm`)
focus Cancel; the continuation chooser focuses Open; lookup-failure and
unknown-target questions focus Open as it was. An automatic open the guard
blocks gets no notice from `guardResume`: it reports the part through
`onBlocked` and returns `false`. It blocks a session live elsewhere unless the
caller passed `allowBgAttach` and the session is a background one; a background
session with a job id then attaches (`{attach, cwd}`), one without a job id is
still blocked. For a merged session (`headSessionId`, `mergedMemberIds`) only
the requested part may attach; any other live part blocks the whole open and is
the part reported through `onBlocked`. The caller owns what follows: working-set restore and reload
recovery collect those parts and show them in the `Restore:batch` error notice
(`showLiveElsewhereNotice`); a trigger-file open fails its trigger with
`session live elsewhere`; a caller without `onBlocked` gets only `false` for a blocked open. An interactive open of a background session without
a job id gets the guard's own error notice. `guardResume` defaults `notify` to `showAppNotice` in the renderer and requires
an injected adapter elsewhere.

ESLint forbids native `confirm`, `alert` and `prompt` (bare or on `window`,
`globalThis`, `self`) throughout `public/**`. The property rule matches named
objects only, so nested `document.defaultView` is not covered. Main-process
Electron dialogs are outside this rule.

Tests: `test/dom-app-dialogs.test.js`, `test/dom-file-panel-unsaved-guard.test.js`
(`#1023 …` for the exit-question skip).

## Background continuation question lifecycle (#1295)

Send to background (#1023 item 4) gives `showSessionActionFailure` a `message`
(short title, then the refusal reason after a newline) and `details` (session
identity and path); other callers keep the default wording. The log keeps the
reason, identity and recovery text. The busy confirmation puts the interruption
in its title, the background continuation and Cancel advice in its body.

`appChoose` forwards `closeWith` and `onShown`. `onShown` fires after mounting,
so a question settled while queued never acknowledges display. `closeWith`
settles it through `enqueueModalQuestion`'s `settleWith` before mounting and
closes the dialog after. On main's cancellation the renderer deletes the token
before resolving `closeWith` and answers only while the token exists, so a
cancelled question cannot send a late answer. Tests:
`test/send-to-background-renderer.test.js`.
