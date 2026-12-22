import type { FileSystem } from "@opencode/core/filesystem"
import { describe, expect } from "bun:test"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Bus } from "@opencode/core/bus"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { makeLocationServiceMap } from "./fixture/location-service-map"
import type { LocationServices } from "@opencode/core/location-services"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionCompaction } from "@opencode/core/session/compaction"
import { SessionContext } from "@opencode/core/session/context"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionStore } from "@opencode/core/session/store"
import { Effect, Layer } from "effect"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"

const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })
let compactionDue = false
let requests: unknown[] = []
const contextRequest = {} as SessionContext.Interface["request"]
const locationServices = Layer.merge(
  Layer.mock(SessionCompaction.Service, {
    shouldCompact: () => Effect.sync(() => compactionDue),
  }),
  Layer.mock(SessionContext.Service, {
    select: () => Effect.die("unused"),
    load: () => Effect.die("unused"),
    request: contextRequest,
  }),
)
const locations = Layer.effect(
  LocationServiceMap.Service,
  makeLocationServiceMap(
    () =>
      // The test only needs the two location services used by Session.merge's compaction check.
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
      locationServices as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
  ),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [
      LocationServiceMap.node.replace(locations),
      Project.node.replace(globalProjectNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
    ],
  ),
)

describe("Session.compact", () => {
  it.effect("durably coalesces manual compaction", () =>
    Effect.gen(function* () {
      requests = []
      const session = yield* Session.Service
      const bus = yield* Bus.Service
      const created = yield* session.create({ location })

      const messageID = SessionMessage.ID.create()
      yield* bus.publish(SessionEvent.InboxEnqueued, {
        sessionID: created.id,
        inboxID: messageID,
        item: {
          type: "user",
          payload: { text: "Please compact this session history." },
          delivery: "steer",
        },
      })
      yield* bus.publish(SessionEvent.InboxDelivered, {
        sessionID: created.id,
        inboxID: messageID,
      })

      expect(yield* session.compact({ id: messageID, sessionID: created.id }).pipe(Effect.flip)).toMatchObject({
        _tag: "Session.CompactionConflictError",
        inputID: messageID,
      })
      const first = yield* session.compact({ sessionID: created.id })
      const second = yield* session.compact({ sessionID: created.id })

      expect(second.id).toBe(first.id)
      expect(requests).toHaveLength(0)
      expect(yield* session.inbox(created.id)).toEqual([
        expect.objectContaining({ id: first.id, type: "compaction", delivery: "steer" }),
      ])
      expect((yield* session.context(created.id)).find((message) => message.id === first.id)).toBeUndefined()

      const queued = yield* session.create({ location })
      const queue = yield* session.compact({ sessionID: queued.id, delivery: "queue" })
      expect(queue).toMatchObject({ type: "compaction", delivery: "queue" })
    }),
  )

  it.effect("coalesces concurrent manual compaction", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const created = yield* session.create({ location })
      const admitted = yield* Effect.all(
        [SessionMessage.ID.create(), SessionMessage.ID.create()].map((id) =>
          session.compact({ id, sessionID: created.id }),
        ),
        { concurrency: "unbounded" },
      )

      expect(admitted[1]?.id).toBe(admitted[0]?.id)
      expect(yield* session.inbox(created.id)).toHaveLength(1)
    }),
  )

  it.effect("keeps merged history intact when compaction is not requested or due", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const target = yield* session.create({ location, title: "Target" })
      const source = yield* session.create({ location, title: "Source" })
      compactionDue = false

      yield* session.merge({ sessionID: target.id, sessions: [source.id] })

      expect(yield* session.inbox(target.id)).toEqual([])
      expect(yield* session.get(source.id).pipe(Effect.flip)).toMatchObject({
        _tag: "Session.NotFoundError",
        sessionID: source.id,
      })
    }),
  )

  it.effect("queues a compaction for the merged session when requested", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const target = yield* session.create({ location, title: "Target" })
      const source = yield* session.create({ location, title: "Source" })
      compactionDue = false

      yield* session.merge({ sessionID: target.id, sessions: [source.id], compact: true })

      expect(yield* session.inbox(target.id)).toEqual([
        expect.objectContaining({ type: "compaction", delivery: "steer" }),
      ])
      expect(yield* session.get(source.id).pipe(Effect.flip)).toMatchObject({
        _tag: "Session.NotFoundError",
        sessionID: source.id,
      })
    }),
  )

  it.effect("queues a compaction for the merged session when the threshold is due", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const target = yield* session.create({ location, title: "Target" })
      const source = yield* session.create({ location, title: "Source" })
      compactionDue = true

      yield* session.merge({ sessionID: target.id, sessions: [source.id] })

      expect(yield* session.inbox(target.id)).toEqual([
        expect.objectContaining({ type: "compaction", delivery: "steer" }),
      ])
    }),
  )

  it.effect("commits a staged revert before admitting manual compaction", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const bus = yield* Bus.Service
      const created = yield* session.create({ location })
      const messageID = SessionMessage.ID.create()

      yield* bus.publish(SessionEvent.InboxEnqueued, {
        sessionID: created.id,
        inboxID: messageID,
        item: {
          type: "user",
          payload: { text: "Undo this prompt before compacting." },
          delivery: "steer",
        },
      })
      yield* bus.publish(SessionEvent.InboxDelivered, {
        sessionID: created.id,
        inboxID: messageID,
      })
      yield* bus.publish(SessionEvent.RevertEvent.Staged, {
        sessionID: created.id,
        revert: { messageID, files: [] },
      })

      expect((yield* session.get(created.id)).revert?.messageID).toBe(messageID)

      const compacted = yield* session.compact({ sessionID: created.id })

      expect((yield* session.get(created.id)).revert).toBeUndefined()
      expect(yield* session.context(created.id)).toEqual([])
      expect(yield* session.inbox(created.id)).toEqual([
        expect.objectContaining({ id: compacted.id, type: "compaction" }),
      ])
    }),
  )
})
