# session/merge

## POST /api/experimental/session/{sessionID}/merge (experimental)

Append the settled conversational histories of one or more source sessions to this session in order, combine their titles with the target title, absorb their usage and delete the source sessions. By default the combined history is kept intact unless the merged context reaches the automatic compaction threshold; set compact to true to force a compaction after merging. All sessions must be idle, in the same directory and without staged reverts; ancestor sources, related sources and sources with pending input are rejected.

Body:
- `sessions: string[]` Source session IDs whose settled histories are appended to this session in order. Each source is consumed (deleted) by the merge.
- `compact?: boolean` Compact the merged session after merging even if it is below the automatic compaction threshold. Defaults to false. When automatic compaction is enabled, the merged session is still compacted automatically if its context reaches the threshold.

Returns: `{ data: Session.Info }`

## Types

- `Session.Info`: `{ id, parentID, fork, projectID, agent, model, cost, tokens, outcome, time, title, subpath, metadata, permissions, revert, location }`
