# session/merge

## POST /api/experimental/session/{sessionID}/merge (experimental)

Append the settled conversational histories of one or more source sessions to this session in order, combine their titles with the target title, absorb their usage, delete the source sessions and queue a compaction of the merged session. All sessions must be idle, in the same directory and without staged reverts; ancestor sources, related sources and sources with pending input are rejected.

Body:
- `sessions: string[]` Source session IDs whose settled histories are appended to this session in order. Each source is consumed (deleted) by the merge and the merged session is queued for compaction.

Returns: `{ data: Session.Info }`

## Types

- `Session.Info`: `{ id, parentID, fork, projectID, agent, model, cost, tokens, outcome, time, title, subpath, metadata, permissions, revert, location }`
