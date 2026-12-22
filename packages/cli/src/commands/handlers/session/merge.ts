import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/effect/service"
import { Effect } from "effect"
import { EOL } from "node:os"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServerConnection } from "../../../services/server-connection"
import { errorMessage } from "../../../util/error"

const handler = Effect.fn("cli.session.merge")(function* (
  input: Runtime.Input<typeof Commands.commands.session.commands.merge>,
) {
  const server = yield* ServerConnection.resolve()
  const client = OpenCode.make({ baseUrl: server.endpoint.url, headers: Service.headers(server.endpoint) })
  const result = yield* Effect.tryPromise({
    try: (signal) =>
      client.experimental.session.merge(
        {
          sessionID: input.sessionID,
          sessions: input.sources as [string, ...string[]],
          compact: input.compact,
        },
        { signal },
      ),
    catch: (cause) => cause,
  })
  process.stdout.write(
    `Merged ${input.sources.length} session(s) into ${result.id}${input.compact ? "; compaction queued" : ""}${EOL}`,
  )
})

export default Runtime.handler(Commands.commands.session.commands.merge, (input) =>
  handler(input).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)
