# Data map

For contributors and anyone checking what the board reads: every board element, and the Orca tables and columns it
comes from. All of it is read-only SQL in `orca_board/sql/`, run by `board_sql.py`.

| Board element | Source |
|---|---|
| Run (objective, coordinator) | `runs` (id, objective, coordinator_handle, created_at, updated_at), `run_coordinator_handles` (terminal_handle) |
| Task tree (lineage) | `tasks.parent_id`; status pending / ready / dispatched / completed / failed / blocked; `task_title` (API `title`), `display_name`, `spec`, `result`, `created_at`, `completed_at` |
| Dependency edges | `tasks.deps` (a JSON array of task ids) |
| Worker on a task | `dispatch_contexts` (task_id, run_id, status, assignee_handle, creator_dispatch_id, retry_of_dispatch_id, depth) joined with `worker_dispatches` (state, stage, worktree_id, agent_terminal_handle, last_error, updated_at) |
| Retries (`×N`) | `dispatch_contexts.retry_of_dispatch_id` |
| Worker-spawned workers | `dispatch_contexts.creator_dispatch_id`: the dispatch that started this one |
| Agent and model | `worker_dispatches.start_options` → `$.launch.effective.agent` and `.model`, model falling back to `worker_dock_facts.model` |
| Worker presence (pulse) | `worker_presence.presence` (working / resting / prompt / gone) |
| Messages and particles | `messages` (from_handle → to_handle, type, priority, thread_id, subject, body, created_at; `sequence` is the change cursor), `message_dispatch_provenance` (dispatch_id, task_id) |
| Decision-gate diamonds | `decision_gates` (task_id, question, options, status, resolution, created_at, resolved_at) |
| Stats strip | Aggregate SELECTs over the same tables for the focused run |

## Handles

Messages address their ends by handle. The server resolves them as follows (details in the [API reference](api.md)):

- `run:<run_id>` is that run's coordinator.
- `dispatch:<dispatch_id>` is one worker.
- `term_<uuid>` is a terminal, matched to a worker through `worker_dispatches.agent_terminal_handle` or
  `dispatch_contexts.assignee_handle`, or to the coordinator through `run_coordinator_handles` or `runs`.

## Timestamps

Orca stores two formats, both UTC: `YYYY-MM-DD HH:MM:SS` for most columns, and `YYYY-MM-DDTHH:MM:SS.sssZ` for
`worker_dispatches.updated_at`, `tasks.completed_at` and `dispatch_contexts.completed_at`. The API passes them through
as stored. Cursors, `last_activity`, history `t` and all ordering use the normalised `YYYY-MM-DD HH:MM:SS` form.

## Schema drift

`REQUIRED_COLUMNS` in `board_sql.py` lists every column above. The server checks it against the live schema at startup
and in `/api/health`. When Orca changes its schema, that one file is the place to fix.
