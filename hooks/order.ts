// The saved transcript and the session supply the order on resume. New inputs arrive through session.append.
// Render batches fill in older prompts beyond the session read and support engines without message ids.
//
// A prompt typed while the engine works is drawn as a preview row, under an id that changes whenever the queue
// does, until it is stored. `session.append` announces the queued text just after the first preview is drawn, so a
// row with that text, drawn then or shortly before, is no prompt.

// The engine draws a row under `placeholder`, or `placeholder-1` and so on for prompts queued while it works,
// while a sent prompt is still being stored; the real row follows under its own id.
// A preview row can be drawn this long before its queued text is announced.
export const PREVIEW_LOOKBACK_MS = 2000
// Texts of prompts waiting behind a turn that are never stored as a prompt (a notification's) would stay forever.
const MAX_QUEUED = 20
const PLACEHOLDER_PREFIX = 'placeholder'
export const isPlaceholder = (id: string): boolean => id.startsWith(PLACEHOLDER_PREFIX)
// Rows first drawn within this many milliseconds of the previous one belong to the same chunk.
export const CHUNK_MS = 50

// Older engines return the text and role without a uuid.
type HistoryRow = { role: string; text: string; uuid?: string; toolResults?: readonly unknown[] }

// History has no origin field. Ignore non-prompt user messages, including the output of a command.
const GENERATED = /^\s*<(?:local-command-(?:stdout|stderr|caveat)|task-notification|teammate-message|system-reminder)(?:\s|>)/
const isSummary = (text: string) =>
  text.startsWith('This session is being continued from a previous conversation that ran out of context.')

export type PromptOrder = {
  /** Prompt message ids, oldest first. */
  readonly ids: readonly string[]
  /**
   * Notes a prompt with `text` waiting behind the running turn: rows showing it are previews, not prompts.
   * Returns the ids it takes back out of the order, for rows drawn just before the note.
   */
  queue(text: string, now: number): string[]
  /** Fills in undrawn prompts in the order the session stored them. */
  index(rows: readonly HistoryRow[], transcript?: Iterable<string>): void
  /** Appends a stored prompt or slash command even if its row is outside the render window. */
  announce(id: string, text?: string, command?: boolean): void
  /** Starting point for Up at the bottom, before any trailing local commands. */
  newestPrompt(): number
  /** Records a drawn row; a known, placeholder, preview or removed id changes nothing. */
  add(id: string, text: string, now: number): void
  /** Whether `id` is a prompt in the order. */
  has(id: string): boolean
  /** Takes the order saved before a reload; prompts drawn since go after it. */
  restore(saved: readonly string[]): void
  /** Excludes a non-prompt or missing row and reports whether the order changed. */
  remove(id: string): boolean
  reset(): void
}

const normalize = (text: string): string => text.trim().replace(/\s+/g, ' ')

// A stored slash command's text names it in tags, as `<command-name>/doctor</command-name>` and `<command-args>`.
const COMMAND_NAME = /<command-name>([^<]*)<\/command-name>/
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/

/** The command line a stored slash command ran, as typed; `undefined` for a row that runs none, such as its output. */
export const commandLine = (text: string): string | undefined => {
  const name = COMMAND_NAME.exec(text)?.[1]
  if (name === undefined) return undefined
  const args = COMMAND_ARGS.exec(text)?.[1]?.trim()
  return args ? `${name} ${args}` : name
}

export function createOrder(): PromptOrder {
  let ids: string[] = []
  const queued: string[] = []
  let recent: { id: string; text: string; at: number }[] = []
  const removed = new Set<string>()
  const commands = new Set<string>()
  let chunkAt = 0
  let lastAt = Number.NEGATIVE_INFINITY

  return {
    get ids() {
      return ids
    },
    queue(text, now) {
      const shown = normalize(text)
      queued.push(shown)
      if (queued.length > MAX_QUEUED) queued.shift()
      const previews = recent.filter(row => row.text === shown && now - row.at <= PREVIEW_LOOKBACK_MS).map(row => row.id)
      previews.forEach(id => removed.add(id))
      ids = ids.filter(id => !previews.includes(id))
      recent = recent.filter(row => !previews.includes(row.id))
      return previews
    },
    index(rows, transcript) {
      const known = new Set(ids)
      const current = new Map<string, number>()
      for (const { role, uuid, text, toolResults } of rows) {
        if (role !== 'user' || !uuid || isPlaceholder(uuid) || removed.has(uuid)) continue
        if (!known.has(uuid) && (toolResults?.length || !text.trim() || GENERATED.test(text) || isSummary(text))) continue
        if (text.trimStart().startsWith('<command-name>')) commands.add(uuid)
        if (!current.has(uuid)) current.set(uuid, current.size)
      }
      // Deliveries can occur anywhere in the transcript, including between
      // two entries in the session API. Join the sequences at their shared IDs.
      const history = new Set<string>()
      const slice = [...current.keys()]
      let next = 0
      for (const id of transcript ?? []) {
        if (!id || isPlaceholder(id) || removed.has(id)) continue
        const index = current.get(id)
        if (index !== undefined) {
          while (next < index) history.add(slice[next++]!)
          next = index + 1
        }
        history.add(id)
      }
      for (; next < slice.length; next++) history.add(slice[next]!)
      if (!history.size) return

      // Preserve older rows outside the read and any messages appended while it was in flight.
      const first = Math.max(0, ids.findIndex(id => history.has(id)))
      ids = [...ids.slice(0, first), ...history, ...ids.slice(first).filter(id => !history.has(id))]
      recent = recent.filter(row => !history.has(row.id))
    },
    newestPrompt() {
      const last = ids.findLastIndex(id => !commands.has(id))
      return last === -1 ? ids.length - 1 : last
    },
    announce(id, text, command = false) {
      if (command) commands.add(id)
      const waiting = text === undefined ? -1 : queued.indexOf(normalize(text))
      if (waiting !== -1) queued.splice(waiting, 1)
      if (!isPlaceholder(id) && !removed.has(id) && !ids.includes(id)) ids.push(id)
    },
    has(id) {
      return ids.includes(id)
    },
    add(id, text, now) {
      if (isPlaceholder(id) || removed.has(id) || ids.includes(id)) return
      if (queued.includes(normalize(text))) {
        removed.add(id)
        return
      }
      if (now - lastAt > CHUNK_MS) chunkAt = 0
      lastAt = now
      ids.splice(chunkAt++, 0, id)
      recent = [...recent.filter(row => now - row.at <= PREVIEW_LOOKBACK_MS), { id, text: normalize(text), at: now }]
    },
    restore(saved) {
      const known = new Set(saved.filter(id => !removed.has(id)))
      ids = [...known, ...ids.filter(id => !known.has(id))]
    },
    remove(id) {
      removed.add(id)
      const index = ids.indexOf(id)
      if (index === -1) return false
      ids.splice(index, 1)
      return true
    },
    reset() {
      ids = []
      removed.clear()
      commands.clear()
      queued.length = 0
      recent = []
      chunkAt = 0
      lastAt = Number.NEGATIVE_INFINITY
    },
  }
}
