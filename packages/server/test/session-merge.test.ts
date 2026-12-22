import { expect } from "bun:test"
import { Session } from "@opencode/schema/session"
import { Effect, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { ServerFetch } from "../src/fetch"
import { SessionExecution } from "@opencode/core/session/execution"
import type { LayerNode } from "@opencode/util/effect/layer-node"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const SessionsResponse = Schema.Struct({ data: Schema.Array(Schema.toEncoded(Session.Info)) })

const makeSetup = (overrides: LayerNode.Replacements = []) =>
  Effect.gen(function* () {
    const { handler } = yield* ServerFetch.makeWithContext(
      {
        app: { version: "test" },
        database: { path: ":memory:" },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      { overrides },
    )
    return (method: string, path: string, body?: unknown, status = 200) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(`http://opencode.local${path}`, {
            method,
            headers: body === undefined ? undefined : { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        )
        const text = await response.text()
        const json: unknown = text ? JSON.parse(text) : undefined
        expect({ status: response.status, body: json }).toMatchObject({ status })
        return json
      })
  })

const setup = makeSetup()

const tokens = (input: number, output: number, reasoning = 0, read = 0, write = 0) => ({
  input,
  output,
  reasoning,
  cache: { read, write },
})

it.live("appends source history to the target, absorbs usage, and consumes the source", () =>
  Effect.gen(function* () {
    const request = yield* setup
    const template = Schema.decodeUnknownSync(SessionResponse)(
      yield* request("POST", "/api/session", {}),
    )
    const targetID = Session.ID.create()
    const sourceID = Session.ID.create()
    yield* request("POST", "/api/experimental/session/import", {
      info: {
        ...template.data,
        id: targetID,
        title: "Target",
        cost: 1.5,
        tokens: tokens(2, 1, 0, 1, 0),
      },
      messages: [{ id: "msg_target_user", type: "user", text: "Target question", time: { created: 10 } }],
    })
    yield* request("POST", "/api/experimental/session/import", {
      info: {
        ...template.data,
        id: sourceID,
        title: "Source",
        cost: 2.25,
        tokens: tokens(10, 5, 1, 2, 3),
      },
      messages: [
        { id: "msg_source_user", type: "user", text: "Source question", time: { created: 20 } },
        {
          id: "msg_source_assistant",
          type: "assistant",
          agent: "build",
          model: { providerID: "test", id: "model" },
          content: [{ type: "text", text: "Source answer" }],
          time: { created: 21, completed: 22 },
        },
        {
          id: "msg_source_compaction",
          type: "compaction",
          status: "completed",
          reason: "manual",
          summary: "Old source summary",
          time: { created: 18 },
        },
        { id: "msg_source_system", type: "system", text: "Instructions updated", time: { created: 19 } },
        { id: "msg_source_idle", type: "idle", outcome: "succeeded", time: { created: 22 } },
      ],
    })

    const merged = Schema.decodeUnknownSync(SessionResponse)(
      yield* request("POST", `/api/experimental/session/${targetID}/merge`, {
        sessions: [sourceID],
      }),
    )
    expect(merged.data).toMatchObject({
      id: targetID,
      title: "Target + Source",
      cost: 3.75,
      tokens: tokens(12, 6, 1, 3, 3),
    })

    const messages = (yield* request("GET", `/api/session/${targetID}/message?order=asc`)) as {
      data: Array<{ id: string; type: string; text?: string; content?: Array<{ text?: string }> }>
    }
    expect(
      messages.data.map((message) => ({
        type: message.type,
        text: message.text ?? message.content?.map((part) => part.text).join(""),
      })),
    ).toEqual([
      { type: "user", text: "Target question" },
      { type: "user", text: "Source question" },
      { type: "assistant", text: "Source answer" },
      { type: "idle", text: undefined },
    ])
    const copied = messages.data.slice(1)
    expect(copied.map((message) => message.id)).not.toContain("msg_source_user")
    expect(copied.map((message) => message.id)).not.toContain("msg_source_assistant")
    expect(new Set(messages.data.map((message) => message.id)).size).toBe(messages.data.length)

    expect(yield* request("GET", `/api/session/${sourceID}`, undefined, 404)).toMatchObject({
      _tag: "SessionNotFoundError",
      sessionID: sourceID,
    })
    const listed = Schema.decodeUnknownSync(SessionsResponse)(
      yield* request("GET", "/api/session?parentID=null"),
    )
    expect(listed.data.map((session) => session.id)).toContain(targetID)
    expect(listed.data.map((session) => session.id)).not.toContain(sourceID)
  }).pipe(Effect.scoped),
)

it.live("merges several sources in order", () =>
  Effect.gen(function* () {
    const request = yield* setup
    const template = Schema.decodeUnknownSync(SessionResponse)(yield* request("POST", "/api/session", {}))
    const targetID = Session.ID.create()
    const firstID = Session.ID.create()
    const secondID = Session.ID.create()
    for (const [id, text] of [
      [targetID, "Target"],
      [firstID, "First"],
      [secondID, "Second"],
    ] as const) {
      yield* request("POST", "/api/experimental/session/import", {
        info: { ...template.data, id, title: text },
        messages: [{ id: `msg_${text}_user`, type: "user", text, time: { created: 1 } }],
      })
    }
    yield* request("POST", `/api/experimental/session/${targetID}/merge`, { sessions: [secondID, firstID] })
    const messages = (yield* request("GET", `/api/session/${targetID}/message?order=asc`)) as {
      data: Array<{ text?: string }>
    }
    expect(messages.data.map((message) => message.text)).toEqual(["Target", "Second", "First"])
    expect(yield* request("GET", `/api/session/${targetID}`)).toMatchObject({
      data: { title: "Target + Second + First" },
    })
    expect(yield* request("GET", `/api/session/${firstID}`, undefined, 404)).toMatchObject({
      _tag: "SessionNotFoundError",
    })
    expect(yield* request("GET", `/api/session/${secondID}`, undefined, 404)).toMatchObject({
      _tag: "SessionNotFoundError",
    })
  }).pipe(Effect.scoped),
)

it.live("rejects invalid merges without consuming sessions", () =>
  Effect.gen(function* () {
    const request = yield* setup
    const template = Schema.decodeUnknownSync(SessionResponse)(yield* request("POST", "/api/session", {}))
    const targetID = Session.ID.create()
    const sourceID = Session.ID.create()
    const otherSourceID = Session.ID.create()
    const otherDirectory = yield* tmpdirScoped()
    yield* request("POST", "/api/experimental/session/import", {
      info: { ...template.data, id: targetID, title: "Target" },
      messages: [],
    })
    yield* request("POST", "/api/experimental/session/import", {
      info: { ...template.data, id: sourceID, title: "Source" },
      messages: [],
    })
    yield* request("POST", "/api/experimental/session/import", {
      info: { ...template.data, id: otherSourceID, title: "Elsewhere" },
      messages: [],
      location: { directory: otherDirectory.path },
    })
    expect(
      yield* request("POST", `/api/experimental/session/${targetID}/merge`, { sessions: [targetID] }, 400),
    ).toMatchObject({ _tag: "InvalidRequestError", kind: "merge", message: expect.stringContaining("itself") })
    expect(
      yield* request("POST", `/api/experimental/session/${targetID}/merge`, { sessions: [sourceID, sourceID] }, 400),
    ).toMatchObject({ _tag: "InvalidRequestError", kind: "merge", message: expect.stringContaining("unique") })
    expect(
      yield* request(
        "POST",
        `/api/experimental/session/${targetID}/merge`,
        {
          sessions: [Session.ID.create()],
        },
        404,
      ),
    ).toMatchObject({ _tag: "SessionNotFoundError" })
    expect(
      yield* request(
        "POST",
        `/api/experimental/session/${targetID}/merge`,
        {
          sessions: [otherSourceID],
        },
        400,
      ),
    ).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "merge",
      message: expect.stringContaining("different directory"),
    })

    yield* request("POST", `/api/session/${sourceID}/synthetic`, { text: "pending", resume: false })
    expect(
      yield* request("POST", `/api/experimental/session/${targetID}/merge`, { sessions: [sourceID] }, 400),
    ).toMatchObject({ _tag: "InvalidRequestError", kind: "merge", message: expect.stringContaining("pending input") })

    expect(yield* request("GET", `/api/session/${sourceID}`)).toMatchObject({ data: { id: sourceID } })
  }).pipe(Effect.scoped),
)

it.live("rejects merging an ancestor source into its descendant", () =>
  Effect.gen(function* () {
    const request = yield* setup
    const parent = Schema.decodeUnknownSync(SessionResponse)(
      yield* request("POST", "/api/session", { title: "Parent" }),
    )
    const child = Schema.decodeUnknownSync(SessionResponse)(
      yield* request("POST", "/api/session", { title: "Child", parentID: parent.data.id }),
    )
    expect(
      yield* request("POST", `/api/experimental/session/${child.data.id}/merge`, {
        sessions: [parent.data.id],
      }, 400),
    ).toMatchObject({ _tag: "InvalidRequestError", kind: "merge", message: expect.stringContaining("ancestor") })

    yield* request("POST", `/api/experimental/session/${parent.data.id}/merge`, { sessions: [child.data.id] })
    expect(yield* request("GET", `/api/session/${child.data.id}`, undefined, 404)).toMatchObject({
      _tag: "SessionNotFoundError",
    })
  }).pipe(Effect.scoped),
)

it.live("queues a compaction after merging only when requested", () =>
  Effect.gen(function* () {
    const request = yield* makeSetup([SessionExecution.node.replace(SessionExecution.noopLayer)])
    const template = Schema.decodeUnknownSync(SessionResponse)(yield* request("POST", "/api/session", {}))
    const targetID = Session.ID.create()
    const defaultSourceID = Session.ID.create()
    const compactedSourceID = Session.ID.create()
    for (const id of [targetID, defaultSourceID, compactedSourceID]) {
      yield* request("POST", "/api/experimental/session/import", {
        info: { ...template.data, id, title: id },
        messages: [],
      })
    }

    yield* request("POST", `/api/experimental/session/${targetID}/merge`, {
      sessions: [defaultSourceID],
    })
    expect(yield* request("GET", `/api/session/${targetID}/inbox`)).toEqual({ data: [] })

    yield* request("POST", `/api/experimental/session/${targetID}/merge`, {
      sessions: [compactedSourceID],
      compact: true,
    })
    expect(yield* request("GET", `/api/session/${targetID}/inbox`)).toMatchObject({
      data: [{ type: "compaction", delivery: "steer" }],
    })
  }).pipe(Effect.scoped),
)
