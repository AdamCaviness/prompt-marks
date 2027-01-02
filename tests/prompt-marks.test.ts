import { describe, expect, mock, test } from 'claude-code/testing'

import { blend, resolveAccent } from '../hooks/color'
import { readTranscript } from '../hooks/history'
import { createViewport, DOUBLE_PRESS_MS, KEY_REPEAT_MS, pickTarget, pressAtEnd, type Visible } from '../hooks/navigation'
import { CHUNK_MS, commandLine, createOrder, PREVIEW_LOOKBACK_MS } from '../hooks/order'

const SURFACES = ['terminal', 'desktop'] as const
const BAND = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 10,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 10 },
  view: {},
} as const
const prompt = (text: string, kind: 'composer' | 'task-notification' = 'composer') =>
  ({ text, origin: { kind }, isExpanded: true }) as const

describe('blend', () => {
  test('mixes the accent over the background by amount', () => {
    expect(blend('#ffffff', '#000000', 0.5)).toBe('#808080')
    expect(blend('#5b2a86', '#1e1e1e', 0)).toBe('#1e1e1e')
    expect(blend('#5b2a86', '#1e1e1e', 1)).toBe('#5b2a86')
  })
})

describe('resolveAccent', () => {
  test('maps a named accent, honors Custom, and falls back to Purple', () => {
    expect(resolveAccent('Teal', undefined)).toBe('#127a7a')
    expect(resolveAccent('Custom', 'ff0000')).toBe('#ff0000')
    expect(resolveAccent('Custom', 'not a color')).toBe('#5b2a86')
    expect(resolveAccent('Mauve', undefined)).toBe('#5b2a86')
  })

  test('ignores case and surrounding spaces in a typed name', () => {
    expect(resolveAccent(' teal ', undefined)).toBe('#127a7a')
    expect(resolveAccent('custom', '#00ff00')).toBe('#00ff00')
  })
})

describe('theme changes', () => {
  test('a theme change passes through unchanged and retints prompts', async ($, on) => {
    let received: unknown
    on('config.set', ($, e) => {
      received = e.value
      return { value: e.value }
    })
    const change = { key: 'theme', value: 'light', previous: 'dark', origin: { kind: 'composer' }, provider: { plugin: 'engine' } }
    await $.config.set(change as Parameters<typeof $.config.set>[0])
    expect(received).toBe('light')
    const ui = await $.ui.mount({ plugin: 'prompt-marks', surface: 'terminal', component: 'UserMessage', props: prompt('hi') })
    expect(JSON.stringify(await ui.drawn())).toContain(blend('#5b2a86', '#ffffff', 0.22))
  })
})

describe('pickTarget', () => {
  const ids = ['a', 'b', 'c']
  const shown = (entries: [string, Visible][]) => new Map(entries)

  test('Up reveals the prompt above the topmost one on screen', () => {
    expect(pickTarget(ids, shown([['b', { first: 0, last: 2, of: 3 }]]), -1, -1)).toBe(0)
  })

  test('Up reveals the topmost prompt itself when its top is scrolled away', () => {
    expect(pickTarget(ids, shown([['b', { first: 4, last: 9, of: 10 }]]), -1, -1)).toBe(1)
  })

  test('Down reveals the prompt after the topmost one on screen', () => {
    expect(pickTarget(ids, shown([['a', { first: 0, last: 2, of: 3 }]]), -1, 1)).toBe(1)
  })

  test('with no prompt on screen it steps from the last jump, or starts at the newest', () => {
    expect(pickTarget(ids, shown([]), 1, -1)).toBe(0)
    expect(pickTarget(ids, shown([]), -1, -1)).toBe(2)
  })

  test('Down steps past the last jump when the viewport cannot scroll it to the top', () => {
    const shown = new Map<string, Visible>([['b', { first: 0, last: 2, of: 3 }], ['c', { first: 0, last: 2, of: 3 }]])
    expect(pickTarget(ids, shown, 1, 1)).toBe(2)
    expect(pickTarget(ids, shown, 2, 1)).toBe(-1)
  })

  test('returns -1 past either end', () => {
    expect(pickTarget(ids, shown([['a', { first: 0, last: 2, of: 3 }]]), -1, -1)).toBe(-1)
    expect(pickTarget(ids, shown([['c', { first: 0, last: 2, of: 3 }]]), -1, 1)).toBe(-1)
  })
})

describe('pressAtEnd', () => {
  const up = { direction: -1, at: 1000 } as const

  test('a press at an end after a pause arms the wrap, and a second soon after wraps', () => {
    expect(pressAtEnd(null, -1, 1000, DOUBLE_PRESS_MS + 1)).toEqual({ wrap: false, last: up })
    expect(pressAtEnd(up, -1, 1250, 250)).toEqual({ wrap: true, last: null })
    expect(pressAtEnd(up, -1, 1000 + DOUBLE_PRESS_MS, DOUBLE_PRESS_MS).wrap).toBe(true)
  })

  test('steady presses that walk to an end stop there', () => {
    expect(pressAtEnd(null, -1, 1000, 400)).toEqual({ wrap: false, last: null })
    expect(pressAtEnd(null, -1, 1400, 400)).toEqual({ wrap: false, last: null })
  })

  test('a slow second press, or one toward the other end, does not wrap', () => {
    expect(pressAtEnd(up, -1, 1000 + DOUBLE_PRESS_MS + 1, DOUBLE_PRESS_MS + 1).wrap).toBe(false)
    expect(pressAtEnd(up, 1, 1250, 250).wrap).toBe(false)
  })

  test('a held key repeating stops at the end', () => {
    expect(pressAtEnd(up, -1, 1000 + KEY_REPEAT_MS - 1, KEY_REPEAT_MS - 1)).toEqual({ wrap: false, last: null })
  })
})

describe('commandLine', () => {
  test('reads the command line a stored slash command ran', () => {
    const doctor = '<command-message>doctor</command-message>\n<command-name>/doctor</command-name>\n<command-args>with some words</command-args>'
    expect(commandLine(doctor)).toBe('/doctor with some words')
    expect(commandLine('<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>')).toBe('/context')
  })

  test('a command output row or a plain prompt runs no command', () => {
    expect(commandLine('<local-command-stdout>Context Usage</local-command-stdout>')).toBeUndefined()
    expect(commandLine('fix the bug')).toBeUndefined()
  })
})

describe('createViewport', () => {
  test('at the bottom of a short chat, Up steps through prompts that all fit on screen', () => {
    const viewport = createViewport(() => ['first', 'second', 'third'], () => 2)
    for (const id of ['first', 'second', 'third']) viewport.report(id, { first: 0, last: 1, of: 2 })
    expect(viewport.pick(-1, false, true)).toBe(2)
    viewport.landed('third', viewport.mark())
    expect(viewport.pick(-1, false, true)).toBe(1)
    viewport.landed('second', viewport.mark())
    expect(viewport.pick(-1, false, true)).toBe(0)
  })

  test('from the foot of a long conversation, Up still reaches the previous offscreen prompt', () => {
    const viewport = createViewport(() => ['first', 'second', 'third'], () => 2)
    viewport.report('third', { first: 0, last: 1, of: 2 })
    expect(viewport.pick(-1, false, true)).toBe(1)
  })

  const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
  const whole: Visible = { first: 0, last: 1, of: 2 }
  // A jump as the engine answers it: the scroll resolves, then the revealed prompt is reported on screen.
  const jump = (viewport: ReturnType<typeof createViewport>, direction: -1 | 1) => {
    const target = viewport.pick(direction)
    if (target === -1) return undefined
    viewport.landed(ids[target]!, viewport.mark())
    viewport.report(ids[target]!, whole)
    return ids[target]
  }

  test('Down steps one prompt per press after Up jumped past a prompt the engine never reported gone', () => {
    const viewport = createViewport(() => ids)
    viewport.report('p3', whole)
    viewport.report('p2', whole)
    viewport.landed('p2', 0)
    expect(jump(viewport, -1)).toBe('p1')
    expect([1, 2, 3, 4, 5].map(() => jump(viewport, 1))).toEqual(['p2', 'p3', 'p4', 'p5', 'p6'])
    expect(jump(viewport, 1)).toBeUndefined()
  })

  test('Down reveals the next prompt when the prompts below the last jump stay on screen unreported', () => {
    const viewport = createViewport(() => ids)
    viewport.landed('p2', viewport.mark())
    ;['p2', 'p3', 'p4', 'p5'].forEach(id => viewport.report(id, whole))
    viewport.landed('p3', viewport.mark())
    viewport.report('p2', null)
    viewport.report('p6', whole)
    expect(viewport.pick(1)).toBe(3)
  })

  test('a jump that cannot bring its prompt to the top keeps the reports made while it scrolled', () => {
    const viewport = createViewport(() => ids)
    viewport.report('p5', whole)
    const since = viewport.mark()
    viewport.report('p4', whole)
    viewport.landed('p6', since)
    expect(viewport.pick(-1)).toBe(2)
  })

  test('a render batch can briefly show an older prompt while the jump target is being measured', () => {
    const viewport = createViewport(() => ids)
    viewport.landed('p6', viewport.mark())
    viewport.report('p2', whole)
    for (const id of ['p3', 'p4', 'p5', 'p6']) viewport.report(id, null)
    viewport.report('p6', whole)
    expect(viewport.pick(-1)).toBe(4)
    expect(viewport.pick(1)).toBe(-1)
  })

  test('a confirmed jump displaces older measurements even without an off-screen report for its target', () => {
    const viewport = createViewport(() => ids)
    viewport.landed('p6', viewport.mark())
    viewport.report('p2', whole)
    viewport.report('p3', null)
    viewport.report('p6', whole)
    expect(viewport.pick(-1)).toBe(4)
  })

  test('repeated presses step from the last jump while the engine is still measuring the row', () => {
    const viewport = createViewport(() => ids)
    viewport.landed('p2', viewport.mark())
    viewport.report('p2', { first: 1, last: 1, of: 2 })
    expect(viewport.pick(-1, true)).toBe(0)
    expect(viewport.pick(-1)).toBe(1)
  })

  test('after Enter in the prompt box, Up starts from the newest prompt', () => {
    const viewport = createViewport(() => ids)
    viewport.report('p2', whole)
    viewport.landed('p2', viewport.mark())
    viewport.toEnd()
    expect(viewport.pick(-1)).toBe(5)
  })

  test('a prompt cut off at the top leaves no older prompt on screen, and one cut off at the bottom no newer', () => {
    const viewport = createViewport(() => ids)
    viewport.report('p1', whole)
    viewport.report('p6', whole)
    viewport.report('p3', { first: 1, last: 1, of: 2 })
    expect(viewport.pick(-1)).toBe(2)
    viewport.report('p4', { first: 0, last: 0, of: 2 })
    expect(viewport.pick(1)).toBe(3)
    viewport.report('p3', null)
    expect(viewport.pick(1)).toBe(4)
  })

  test('a forgotten prompt is no longer on screen', () => {
    const viewport = createViewport(() => ids)
    viewport.report('p2', whole)
    viewport.report('p3', whole)
    viewport.forget('p2')
    expect(viewport.pick(-1)).toBe(1)
  })
})

// Only newer test runtimes implement session.append beneath the plugin.
if ('session' in mock) test('live deliveries record the human prompt IDs before the next render', async ($, on) => {
  const clock = mock.clock(on)
  let saved: unknown
  on('state.set', { plugin: 'prompt-marks', key: 'order' }, ($, e, next) => {
    saved = e.value
    return next(e)
  })
  for (const kind of ['composer', 'engine', 'bridge'] as const) {
    await $.session.append({
      door: 'delivery', origin: { kind }, uuid: kind,
      message: { type: 'attachment', name: 'queued_command', content: [{ type: 'text', text: '<system-reminder>queued</system-reminder>' }] },
    })
  }
  await clock.advance(150)
  expect(saved).toEqual(['composer', 'bridge'])
})

describe('saved history', () => {
  test('uses the row ID of delivered human inputs, including adjacent and image prompts', async () => {
    const delivered = (uuid: string, kind: string, fields = {}) => ({
      type: 'attachment', uuid, attachment: {
        type: 'queued_command', origin: { kind }, commandMode: 'prompt', source_uuid: 'preview-' + uuid,
        delivery_id: 'delivery-' + uuid, prompt: 'same input', ...fields,
      },
    })
    const text = [
      { type: 'user', uuid: 'first', message: { content: 'start' } },
      { type: 'queue-operation', uuid: 'preview', operation: 'enqueue', content: 'same input' },
      delivered('task', 'task-notification'),
      delivered('machine', 'peer', { isMeta: true }),
      delivered('meta', 'human', { isMeta: true }),
      delivered('command', 'human', { commandMode: 'task-notification' }),
      delivered('queued', 'human'),
      delivered('again', 'human'),
      delivered('image', 'human', { prompt: [{ type: 'image' }, { type: 'text', text: 'look' }] }),
      { type: 'assistant', uuid: 'reply', message: { content: [{ type: 'text', text: 'OK' }] } },
      delivered('remote', 'bridge'),
      { ...delivered('agent', 'human'), isSidechain: true },
    ].map(row => JSON.stringify(row)).join('\n')
    const history = await readTranscript(text.length, async (start, size) => text.slice(start, start + size), { chunk: 49 })
    expect([...history.keys()]).toEqual(['first', 'queued', 'again', 'image', 'remote'])
    expect(history.get('image')).toEqual(['reply'])
  })

  test('retains only prompt IDs and scroll targets across split and partial records', async () => {
    const user = (uuid: string) => ({ type: 'user', uuid, message: { content: 'hi' } })
    const text = [
      user('old'),
      { ...user('meta'), isMeta: true },
      { ...user('summary'), isCompactSummary: true },
      { ...user('task'), origin: { kind: 'task-notification' } },
      { ...user('agent'), isSidechain: true },
      { type: 'user', uuid: 'result', message: { content: [{ type: 'tool_result' }] } },
      { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 'read' }] } },
      { type: 'assistant', uuid: 'a2', message: { content: [{ type: 'text', text: 'answer' }] } },
      { ...user('new'), promptSource: 'typed', origin: { kind: 'human' } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n{"type":'
    const history = await readTranscript(text.length, async (start, size) => text.slice(start, start + size), { chunk: 37 })
    expect([...history.keys()]).toEqual(['old', 'new'])
    expect(history.get('old')).toEqual(['read', 'a2'])
  })
})

describe('createOrder', () => {
  const drawn = (order: ReturnType<typeof createOrder>, at: number, ...ids: string[]) => ids.forEach(id => order.add(id, `text of ${id}`, at))

  test('Up from the bottom skips trailing commands and never targets the compaction summary', () => {
    const order = createOrder()
    order.index([
      { role: 'user', uuid: 'summary', text: 'This session is being continued from a previous conversation that ran out of context. Summary' },
      { role: 'user', uuid: 'question', text: 'Is it working?' },
      { role: 'user', uuid: 'command', text: '<command-name>/reload-plugins</command-name>' },
    ])
    expect(order.ids).toEqual(['question', 'command'])
    expect(order.newestPrompt()).toBe(0)
    order.announce('live', 'my latest question')
    expect(order.newestPrompt()).toBe(2)
  })

  test('preserves a slash command between two queued prompts on resume', async () => {
    const command = { role: 'user', uuid: 'cmd', text: '<command-name>/plugin</command-name>' }
    const attachment = { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' } }
    const lines = [
      { type: 'attachment', uuid: 'before', attachment },
      { type: 'user', uuid: 'cmd', rowSource: 'local', message: { content: command.text } },
      { type: 'user', uuid: 'output', rowSource: 'local', message: { content: '<local-command-stdout>done' } },
      { type: 'attachment', uuid: 'after', attachment },
    ].map(row => JSON.stringify(row)).join('\n')
    const history = await readTranscript(lines.length, async () => lines, { commands: new Set(['cmd']) })
    const order = createOrder()
    order.index([command], history.keys())
    expect(order.ids).toEqual(['before', 'cmd', 'after'])
  })

  test('puts the older transcript before the current slice without moving commands', () => {
    const order = createOrder()
    const command = { role: 'user', uuid: 'cmd', text: '<command-name>/plugin</command-name>' }
    order.index([command], ['previous'])
    expect(order.ids).toEqual(['previous', 'cmd'])
    order.reset()
    order.index([
      { role: 'user', uuid: 'first', text: 'first' },
      command,
      { role: 'user', uuid: 'latest', text: 'latest' },
    ], ['previous', 'first', 'latest'])
    expect(order.ids).toEqual(['previous', 'first', 'cmd', 'latest'])
  })

  test('weaves deliveries into a resumed session even after rendering them out of order', () => {
    const order = createOrder()
    drawn(order, 0, 'q3', 'q4', 'last')
    order.index(['first', 'middle', 'last'].map(uuid => ({ role: 'user', uuid, text: 'hi' })),
      ['earlier', 'first', 'q1', 'q2', 'middle', 'q3', 'q4', 'last', 'q5'])
    expect(order.ids).toEqual(['earlier', 'first', 'q1', 'q2', 'middle', 'q3', 'q4', 'last', 'q5'])
  })

  test('a delivery wins over queue preview bookkeeping, including a repeated prompt', () => {
    const order = createOrder()
    order.announce('first', 'start')
    order.queue('hi', 100)
    order.add('preview', 'hi', 110)
    order.announce('delivered')
    order.queue('hi', 125)
    order.add('delivered', 'hi', 130)
    order.announce('second')
    order.add('second', 'hi', 150)
    expect(order.ids).toEqual(['first', 'delivered', 'second'])
  })

  test('can jump before the first render and across gaps in a resumed transcript', () => {
    const order = createOrder()
    order.index([
      { role: 'user', uuid: 'p1', text: 'same' },
      { role: 'assistant', uuid: 'a1', text: 'a long answer' },
      { role: 'user', uuid: 't1', text: 'tool output', toolResults: [{}] },
      { role: 'user', uuid: 'c1', text: '<command-name>/context</command-name>' },
      { role: 'user', uuid: 'out', text: '<local-command-stdout>cost</local-command-stdout>' },
      { role: 'user', uuid: 'n', text: '<task-notification>done</task-notification>' },
      { role: 'user', uuid: 'peer', text: '<teammate-message teammate_id="x">hi</teammate-message>' },
      { role: 'user', uuid: 'p2', text: 'same' },
      { role: 'user', uuid: 'placeholder-1', text: 'queued' },
    ])
    expect(order.ids).toEqual(['p1', 'c1', 'p2'])
    const viewport = createViewport(() => order.ids)
    expect(viewport.pick(-1)).toBe(2)
    drawn(order, 10, 'p2')
    drawn(order, 500, 'p1')
    viewport.report('p2', { first: 0, last: 1, of: 2 })
    expect(viewport.pick(-1)).toBe(1)
    expect(order.ids).toEqual(['p1', 'c1', 'p2'])
  })

  test('merges a bounded read with older and newer prompts without reviving discarded rows', () => {
    const order = createOrder()
    drawn(order, 0, 'older', 'p2', 'p4')
    order.remove('gone')
    order.announce('live', 'queued while reading')
    order.index(['p1', 'p2', 'gone', 'p3', 'p4'].map(uuid => ({ role: 'user', uuid, text: 'hello' })))
    expect(order.ids).toEqual(['older', 'p1', 'p2', 'p3', 'p4', 'live'])
    order.index([{ role: 'user', text: 'an older CLI omits IDs' }])
    expect(order.ids).toEqual(['older', 'p1', 'p2', 'p3', 'p4', 'live'])
  })

  test('a newly stored prompt is reachable even when no row is drawn', () => {
    const order = createOrder()
    order.queue('again', 0)
    order.announce('p1', 'again')
    order.announce('p2', 'again')
    expect(order.ids).toEqual(['p1', 'p2'])
  })

  test('keeps the transcript order of the first chunk drawn', () => {
    const order = createOrder()
    drawn(order, 0, 'p4', 'p5', 'p6')
    expect(order.ids).toEqual(['p4', 'p5', 'p6'])
  })

  test('puts a later chunk of older prompts before the known ones, in its own order', () => {
    const order = createOrder()
    drawn(order, 0, 'p4', 'p5', 'p6')
    drawn(order, 1000, 'p1', 'p2', 'p3')
    drawn(order, 5000, 'p0')
    expect(order.ids).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'])
  })

  test('treats rows drawn within CHUNK_MS of each other as one chunk', () => {
    const order = createOrder()
    drawn(order, 0, 'p3')
    order.add('p1', 'one', 1000)
    order.add('p2', 'two', 1000 + CHUNK_MS)
    expect(order.ids).toEqual(['p1', 'p2', 'p3'])
  })

  test('puts an announced prompt at the end, however late it is drawn', () => {
    const order = createOrder()
    drawn(order, 0, 'p1', 'p2')
    order.announce('p3', 'three')
    drawn(order, 1000, 'p0')
    drawn(order, 2000, 'p3')
    expect(order.ids).toEqual(['p0', 'p1', 'p2', 'p3'])
  })

  test('puts a slash command at the end when stored, and keeps it there as older chunks are drawn', () => {
    const order = createOrder()
    drawn(order, 0, 'p2', 'p3')
    order.announce('c1', '/doctor check')
    drawn(order, 1000, 'p1')
    drawn(order, 2000, 'c1')
    expect(order.ids).toEqual(['p1', 'p2', 'p3', 'c1'])
  })

  test('a stored slash command stops marking rows with its text as previews', () => {
    const order = createOrder()
    order.queue('/doctor check', 0)
    order.announce('c1', '/doctor   check')
    order.add('p1', '/doctor check', 1000)
    expect(order.has('p1')).toBe(true)
  })

  test('ignores known ids and every placeholder row', () => {
    const order = createOrder()
    drawn(order, 0, 'p1', 'placeholder', 'placeholder-1', 'placeholder-2', 'p1')
    expect(order.ids).toEqual(['p1'])
  })

  test('a removed prompt leaves the order and is not added again', () => {
    const order = createOrder()
    drawn(order, 0, 'p1', 'p2', 'p3')
    order.remove('p2')
    order.restore(['p1', 'p2', 'p3'])
    drawn(order, 1000, 'p2')
    expect(order.ids).toEqual(['p1', 'p3'])
  })

  test('rows showing a queued prompt are previews, however often their id changes', () => {
    const order = createOrder()
    drawn(order, 0, 'p1', 'p2')
    order.queue('  do the\nthing ', 500)
    order.add('preview-a', 'do the thing', 1000)
    order.add('preview-b', 'do the thing', 2000)
    order.add('preview-a', 'do the thing', 3000)
    expect(order.ids).toEqual(['p1', 'p2'])
    expect(order.has('preview-a')).toBe(false)
    order.announce('p3', 'do the thing')
    order.add('p3', 'do the thing', 4000)
    expect(order.ids).toEqual(['p1', 'p2', 'p3'])
  })

  test('a queued prompt takes back the preview rows drawn just before it was noted', () => {
    const order = createOrder()
    drawn(order, 0, 'p1', 'p2')
    order.add('preview-a', 'do the thing', 5000)
    order.add('old', 'do the thing', 5000 + CHUNK_MS * 2)
    expect(order.queue('do the thing', 5300)).toEqual(['preview-a', 'old'])
    expect(order.ids).toEqual(['p1', 'p2'])
    expect(order.queue('do the thing', 5300 + PREVIEW_LOOKBACK_MS + 1)).toEqual([])
  })

  test('restore takes a saved order, with prompts drawn since after it', () => {
    const order = createOrder()
    drawn(order, 0, 'p9', 'p2')
    order.restore(['p1', 'p2', 'p3'])
    expect(order.ids).toEqual(['p1', 'p2', 'p3', 'p9'])
  })

  test('reset forgets everything', () => {
    const order = createOrder()
    drawn(order, 0, 'p1')
    order.announce('p2', 'two')
    order.reset()
    drawn(order, 0, 'p2')
    expect(order.ids).toEqual(['p2'])
  })
})

for (const surface of SURFACES) {
  test(`${surface}: a typed prompt gets the accent bar and the tinted row`, async $ => {
    const ui = await $.ui.mount({ plugin: 'prompt-marks', surface, component: 'UserMessage', props: prompt('hello') })
    expect(await ui.find({ type: 'Text', text: 'hello' })).toBeDefined()
    expect(JSON.stringify(await ui.drawn())).toContain('#5b2a86')
  })

  test(`${surface}: the pointer sits on the bar in a lightened accent`, async $ => {
    const ui = await $.ui.mount({ plugin: 'prompt-marks', surface, component: 'UserMessage', props: prompt('hello') })
    expect(await ui.find({ type: 'Text', text: '❯' })).toBeDefined()
    expect(JSON.stringify(await ui.drawn())).toContain(blend('#ffffff', '#5b2a86', 0.65))
  })

  test(`${surface}: the accent comes from userConfig`, { options: { accent_color: 'Custom', custom_color: '#ff0000' } }, async $ => {
    const ui = await $.ui.mount({ plugin: 'prompt-marks', surface, component: 'UserMessage', props: prompt('hi') })
    expect(JSON.stringify(await ui.drawn())).toContain('#ff0000')
  })

  test(`${surface}: a task notification keeps the engine's row`, async ($, on) => {
    on('ui.render', { component: 'UserMessage' }, ($, e) => $.ui.resolve(e).Text({ children: ['engine row'] }))
    const ui = await $.ui.mount({
      plugin: 'prompt-marks',
      surface,
      component: 'UserMessage',
      props: prompt('done', 'task-notification'),
    })
    expect(await ui.find({ type: 'Text', text: 'engine row' })).toBeDefined()
    expect(JSON.stringify(await ui.drawn())).not.toContain('#5b2a86')
  })
}

describe('toggles', () => {
  for (const [name, options] of [
    ['enabled off', { enabled: false }],
    ['styling off', { styling: false }],
  ] as const) {
    test(`${name}: prompts keep the engine's row`, { options }, async ($, on) => {
      on('ui.render', { component: 'UserMessage' }, ($, e) => $.ui.resolve(e).Text({ children: ['engine row'] }))
      const ui = await $.ui.mount({ plugin: 'prompt-marks', surface: 'terminal', component: 'UserMessage', props: prompt('hi') })
      expect(await ui.find({ type: 'Text', text: 'engine row' })).toBeDefined()
    })
  }

  test('navigation on: the band holds the hidden navigation Buttons', async ($, on) => {
    on('ui.render', { component: 'AbovePrompt' }, ($, e) => $.ui.resolve(e).Text({ children: [''] }))
    const ui = await $.ui.mount({ plugin: 'prompt-marks', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await ui.find({ key: 'previous-prompt' })).toBeDefined()
    expect(await ui.find({ key: 'next-prompt' })).toBeDefined()
  })

  test('navigation off: the band draws no navigation Buttons', { options: { navigation: false } }, async ($, on) => {
    on('ui.render', { component: 'AbovePrompt' }, ($, e) => $.ui.resolve(e).Text({ children: [''] }))
    const ui = await $.ui.mount({ plugin: 'prompt-marks', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await ui.find({ key: 'previous-prompt' })).toBeUndefined()
  })
})
