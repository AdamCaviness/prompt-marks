// The transcript can scroll further back than session.messages. Claude pages in
// those rows when a scroll reaches the loaded edge. Keep the ids of replies and
// tool calls in each turn so a jump can load its prompt. Discard the bodies.
export type History = Map<string, string[]>
const CHUNK = 1024 * 1024
const MAX_BYTES = 64 * CHUNK
const MAX_LINE = 2 * CHUNK

type Row = {
  type: string
  uuid: string
  isSidechain?: boolean
  isMeta?: boolean
  isCompactSummary?: boolean
  origin?: { kind?: string }
  promptSource?: string
  rowSource?: string
  attachment?: {
    type?: string
    commandMode?: string
    origin?: { kind?: string }
    isMeta?: boolean
  }
  message?: { content?: string | { type: string; id?: string }[] }
}

const PEOPLE = new Set(['human', 'composer', 'bridge'])

function record(history: History, turn: string[] | undefined, line: string, commands: ReadonlySet<string>) {
  if (!line || line.length > MAX_LINE) return turn
  let row: Row
  try {
    row = JSON.parse(line)
  } catch {
    return turn
  }
  if (!row || typeof row.uuid !== 'string' || row.isSidechain || row.isMeta || row.isCompactSummary) return turn
  const content = row.message?.content
  if (row.type === 'assistant' && turn && Array.isArray(content)) {
    for (const block of content) {
      if (block?.type === 'text') turn.push(row.uuid)
      if (block?.type === 'tool_use' && typeof block.id === 'string') turn.push(block.id)
    }
  }
  // A mid-turn input is stored as an attachment. Its own UUID is the scroll
  // target, even for images and consecutive deliveries with identical text.
  if (row.type === 'attachment') {
    const a = row.attachment
    if (a?.type !== 'queued_command' || a.commandMode !== 'prompt' || a.isMeta || !PEOPLE.has(a.origin?.kind ?? '')) return turn
    const anchors: string[] = []
    history.set(row.uuid, anchors)
    return anchors
  }
  if (row.type !== 'user') return turn
  // Keep commands the session returned in their position among the deliveries.
  if (commands.has(row.uuid)) history.set(row.uuid, [])
  if (row.rowSource === 'local' || row.rowSource === 'harness') return turn
  if (row.origin && !PEOPLE.has(row.origin.kind ?? '')) return turn
  if (row.promptSource === 'system') return turn
  if (typeof content === 'string') {
    if (!content.trim() || /^\s*<(?:command-|local-command-|task-notification|teammate-message|system-reminder)/.test(content)) return turn
  } else {
    if (!Array.isArray(content) || !content.some(block => block?.type === 'text')) return turn
    if (content.some(block => block?.type === 'tool_result')) return turn
  }
  const anchors: string[] = []
  history.set(row.uuid, anchors)
  return anchors
}

export async function readTranscript(
  size: number,
  read: (offset: number, length: number) => Promise<string>,
  { chunk = CHUNK, commands = new Set() }: { chunk?: number; commands?: ReadonlySet<string> } = {},
): Promise<History> {
  const history: History = new Map()
  let turn: string[] | undefined
  let partial = ''
  const start = Math.max(0, size - MAX_BYTES)
  let skip = start > 0
  for (let offset = start; offset < size; offset += chunk) {
    const data = await read(offset, Math.min(chunk, size - offset))
    const lines = (partial + data).split('\n')
    partial = lines.pop()!
    for (const line of lines) {
      if (!skip) turn = record(history, turn, line, commands)
      skip = false
    }
    if (partial.length > MAX_LINE) {
      partial = ''
      skip = true
    }
  }
  if (!skip) record(history, turn, partial, commands)
  return history
}
