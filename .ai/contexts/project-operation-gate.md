---
covers:
  - "src/main/shared/project-operation-gate.js"
---

# Project operation gate (#474 A3)

`src/main/shared/project-operation-gate.js` exports the main-process singleton
`projectOperationGate`, a factory for isolated tests, and `PROJECT_OPERATION_ERROR`.
Project deletion (`src/main/projects/project-delete.js`, wired in `main.js`
through `createProjectDeleteMain` with `gate: projectOperationGate`) is the
holder; launch surfaces are the admitters. See [project-delete.md](project-delete.md).
A refused launch shows the constant's text: "A project operation is in progress.
Wait for it to finish before starting a session."

`tryAdmit(projectPath, alias = null)` synchronously checks and reserves admission.
It returns `null` when held, otherwise an idempotent `{ release() }` reservation.
`tryAdmitAll(projectPaths, alias = null)` reserves every normalized identity
synchronously or refuses the whole set when any key is held. Equivalent keys
are deduplicated and one idempotent release drains all admitted keys.
Admission ignores `null`, `undefined` and empty-string entries before deriving
keys. A list with no real project returns a no-op reservation. In particular,
a panel terminal with no `projectPath` reserves only its resolved cwd, without
inheriting the app's cwd or a remote `/` fallback. Real entries in a mixed list
still participate in atomic admission and hold draining.
Launchers keep that reservation across asynchronous preparation and spawn, and
release on success, refusal, rejection or throw. It is a spawn reservation, not
a lifetime lock for an already running session.

`hold(projectPath, alias = null)` synchronously refuses subsequent admissions for
that identity and returns `{ ready, release() }`. The operation caller
(`acquire` in `project-delete.js`) awaits `ready` before inspecting or stopping
the admitted work, holds through the whole operation, and releases only after
known non-submission or terminal / noLateCommit evidence. The IPC reply timeout
does not release the hold. A4c3 also reserves the separate archive workflow gate
and awaits both readiness promises before revalidation, stopping or fencing.
The hold is main-owned: navigation, renderer disposal and writer-worker
replacement do not release it while the outcome is unknown. `ready` drains every
previously admitted launch; holding does not cancel those launches. A second
simultaneous hold throws the shared operation error, as does a hold on a key
inside a held tree. Releasing a hold is idempotent and allows admission again.
Releasing and reacquiring while launches drain preserves both drain
notifications. Empty entries are removed; there are no timers.

`holdTree(projectPath, alias = null)` (#1105) holds a whole subtree: while it is
held, `tryAdmit`/`tryAdmitAll` refuse (`null`) any key equal to or under the
root on the same host, and `hold` throws for such a key. It throws the shared
operation error when the root overlaps another held tree (either direction) or
contains a key under an exact `hold`. Its `ready` waits for every admitted
launch at or under the root to drain. Release is idempotent. Deletion takes one
`holdTree` per selected linked worktree beside its exact `hold` on the project,
and awaits all readiness promises together with the archive reservation.

Local keys use the shared realpath normalizer, absolute paths and Windows case
folding. Remote keys use alias plus normalized POSIX path, preserve path case,
and never consult the local filesystem. For `tryAdmit*` and `hold`, keys are
exact identities, not directory prefixes; another host, child worktree or
another project is independent. Only `holdTree` matches by prefix. Launch
callers with both project membership and a distinct spawn cwd reserve both keys.
Remote symlink equivalence requires a canonical path from the caller.

Admissions:

- Scheduler tick and catch-up reserve before any catch-up baseline/minute claim
  or transcript creation, retaining admission until the launcher acknowledgement.
- Run now reserves the validated real project before transcript creation and
  awaits the shared launcher before releasing.
- Every non-attach `open-terminal` mode reserves both `projectPath` and the resolved
  spawn cwd before asynchronous continuation snapshots, MCP preparation or schedule
  registration, through PTY registration, and releases both in the same `finally`.
  This includes resume/fork into child worktrees and panel terminals whose cwd
  comes from `panelTarget.cwd`. Plain terminals follow the same rule.
  Existing live reattachment and remote tmux attachment return earlier. Local
  `type: 'attach'` skips admission entirely: attaching to an existing job starts
  no new work, consistently with `attachOnly` background restore.
- Background dispatch reserves its validated cwd through CLI completion and
  roster reconciliation.
- Background restore (`restoreBackgroundJob`) reserves the main-owned saved
  working-set `projectPath` after the conversation check and retire decision,
  through respawn and descriptor discovery; `attachOnly` is exempt. Restore uses
  no cwd from parsed job state: only the saved `projectPath` is the identity.
  Deletion's inventory unions saved working-set identities with active tabs
  instead (see project-delete.md).
- Agents-view `bg-agent-verb` respawn and explicit transcript `resume-background` reserve every known project identity of
  the job through the launch acknowledgement, durable resume-link write and reconciliation, and release in `finally`: the
  matching saved entry's `projectPath` (matched by `attachJobId`, or by restore's
  job lookup for legacy entries), the cwd from the job's state file
  (`bgAgents.jobCwd`) and from its roster entry, and the worktree-resolved root
  of each cwd (`resolveWorktreePath`), admitted atomically with `tryAdmitAll`.
  With no known project it refuses ("the project of this background session is
  unknown — not respawned") instead of respawning unreserved. A held project
  returns `{ ok: false, error: PROJECT_OPERATION_ERROR }`. Stop/delete verbs and
  check-only preview (`check-bg-agent-verb`) do not launch work and retain their
  existing behavior.
- Remote launch reserves alias plus validated launch cwd through SSH launch,
  attachment and the IPC's registration callback. The shared launch service
  awaits that callback before releasing, so an operation awaiting `ready` sees
  the registered attach PTY rather than an unobserved remote launch.

Versioned trigger open/new and closed-session resume (#1054) use the same
`open-terminal` admission for project membership and resolved spawn cwd. The
per-session `acquireOpen` lock precedes permit consumption and target validation.
The project reservation follows target resolution and is released by the inner
`finally` before the outer `finally` releases the open lock. A held project
returns `ok:false` with `PROJECT_OPERATION_ERROR` as both error and trigger
reason; the action publishes `outcome: 'refused'` with `created:false` /
`resumed:false`, saves no session or name, and refunds a new-session rate
reservation. The renderer removes failed placeholders without writing the
working set, replies with a null generation, and the broker retires the consumed
permit. A later renderer interruption still follows the broker's conservative
uncertainty rules. Existing-session trigger reattachment and legacy
command/chain/key delivery start no process and bypass admission; stop remains
unimplemented. The trigger token bucket is a separate rate limit.

Refusals preserve each launch surface's existing result shape. No process is
stopped here. This lock is in-process and ephemeral; external CLIs, other app
instances, remote filesystem aliases and filesystem changes remain outside it.

Tests load the real module, schedule/background/remote services, or the actual
`open-terminal` IPC slice with a filename and real module-relative require.
`test/project-operation-gate.test.js` covers hold/drain/release and identity,
`test/trigger-project-operation-gate.test.js` the trigger refusal path; the
other launch suites exercise their public refusal and asynchronous boundaries.
