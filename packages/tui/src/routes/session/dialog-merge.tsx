import { createMemo, createResource, createSignal, Show } from "solid-js"
import { withTimestampedFallback } from "@opencode/util/session-title-fallback"
import { Spinner } from "../../component/spinner"
import { useClient } from "../../context/client"
import { useData } from "../../context/data"
import { errorMessage } from "../../util/error"
import { Locale } from "../../util/locale"
import { DialogConfirm } from "../../ui/dialog-confirm"
import { DIALOG_LIST_INSET, DialogHeader, DialogLayout, useDialog } from "../../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../../ui/dialog-select"
import { useToast } from "../../ui/toast"

export function DialogMerge(props: { sessionID: string }) {
  const dialog = useDialog()
  const client = useClient()
  const data = useData()
  const toast = useToast()
  const [compact, setCompact] = createSignal(false)

  const [sessions] = createResource(async () => {
    const target =
      data.session.get(props.sessionID) ??
      (await client.api.session.get({ sessionID: props.sessionID }).catch(() => undefined))
    if (!target) return []
    const page = await client.api.session
      .list({
        directory: target.location.directory,
        parentID: null,
        archived: false,
        order: "desc",
        limit: 50,
      })
      .catch((error) => {
        toast.show({ message: errorMessage(error), variant: "error", duration: 5000 })
        return { data: [] }
      })
    return page.data.filter(
      (session) => session.id !== target.id && session.location.directory === target.location.directory,
    )
  })

  const merge = async (sourceID: string, compact: boolean) => {
    const result = await client.api.experimental.session
      .merge({
        sessionID: props.sessionID,
        sessions: [sourceID],
        compact,
      })
      .catch((error) => {
        toast.show({ message: errorMessage(error), variant: "error", duration: 5000 })
        return undefined
      })
    if (!result) return
    toast.show({
      message: compact ? "Merged session — compaction queued" : "Merged session",
      variant: "success",
      duration: 4000,
    })
  }

  const options = createMemo((): DialogSelectOption<string>[] =>
    (sessions() ?? []).map((session) => ({
      title: withTimestampedFallback(session),
      value: session.id,
      footer: Locale.time(session.time.updated),
      onSelect: () => {
        setCompact(false)
        dialog.replace(() => (
          <DialogConfirm
            title="Merge session"
            message={`Append "${withTimestampedFallback(session)}" to this session and delete the source session?`}
            label={{ confirm: "Merge" }}
            checkbox={{
              label: "Compact merged session (summarize older history)",
              onChange: setCompact,
            }}
            onConfirm={() => void merge(session.id, compact())}
          />
        ))
      },
    })),
  )

  return (
    <Show
      when={!sessions.loading}
      fallback={
        <DialogLayout inset={DIALOG_LIST_INSET} header={<DialogHeader title="Merge session" />}>
          <Spinner>Loading sessions…</Spinner>
        </DialogLayout>
      }
    >
      <DialogSelect title="Merge session into this one" placeholder="Search sessions" options={options()} />
    </Show>
  )
}
