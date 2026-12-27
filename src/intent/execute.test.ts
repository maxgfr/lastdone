import { describe, expect, it } from 'vitest'
import { Store, type KeyValue, type Task } from '../domain/store'
import { addChore, editChore, execute, formatInterval, putBack, type Reply } from './execute'
import type { Intent } from './schema'

const memory = (): KeyValue => {
  const data: Record<string, string> = {}
  return { getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) }
}
const now = new Date(2026, 9, 12, 9)

function setup() {
  const store = new Store(memory())
  const plants = store.addTask({ name: 'Arroser les plantes', intervalDays: 7 })
  store.logDone(plants.id, new Date(2026, 9, 3, 18))
  return { store, plants }
}

describe('execute', () => {
  it('answers when a task was last done, with the delay', () => {
    const { store } = setup()
    const reply = execute({ action: 'query', task: 'arrosé les plantes' }, store, now)
    expect(reply.text).toBe(
      '“Arroser les plantes”: last done 9 days ago, on October 3. Overdue by 2 days (was due October 10).',
    )
    expect(reply.tone).toBe('warn')
  })

  it('logs a passage today or on a given day', () => {
    const { store, plants } = setup()
    expect(execute({ action: 'log', task: 'les plantes' }, store, now).text).toBe(
      'Logged: “Arroser les plantes” done today. Next: in 7 days (October 19).',
    )
    execute({ action: 'log', task: 'plantes', date: '2026-10-11' }, store, now)
    expect(store.history(plants.id).map((e) => new Date(e.at).getDate())).toEqual([12, 11, 3])
  })

  it('refuses a date in the future', () => {
    const { store, plants } = setup()
    expect(execute({ action: 'log', task: 'plantes', date: '2026-10-20' }, store, now).tone).toBe('warn')
    expect(store.history(plants.id)).toHaveLength(1)
  })

  it('offers to create an unknown task instead of inventing one', () => {
    const { store } = setup()
    const reply = execute({ action: 'log', task: 'détartré la bouilloire', date: '2026-10-11' }, store, now)
    expect(reply.tone).toBe('warn')
    expect(store.tasks).toHaveLength(1)
    expect(reply.suggestion?.intents).toEqual<Intent[]>([
      { action: 'create', task: 'Détartrer la bouilloire' },
      { action: 'log', task: 'Détartrer la bouilloire', date: '2026-10-11' },
    ])
    for (const intent of reply.suggestion!.intents) execute(intent, store, now, { confirmed: true })
    const kettle = store.findTask('bouilloire')!
    expect(kettle.name).toBe('Détartrer la bouilloire')
    expect(store.history(kettle.id)).toHaveLength(1)
  })

  it('creates a task, or updates the interval of an existing one', () => {
    const { store, plants } = setup()
    expect(execute({ action: 'create', task: 'vidange', intervalDays: 365 }, store, now).text).toBe(
      'New task “Vidange”, every year.',
    )
    expect(execute({ action: 'create', task: 'arroser', intervalDays: 5 }, store, now).text).toBe(
      '“Arroser les plantes” is now every 5 days.',
    )
    expect(store.getTask(plants.id)?.intervalDays).toBe(5)
  })

  it('renames a task and keeps the old name as an alias', () => {
    const { store, plants } = setup()
    execute({ action: 'update', task: 'plantes', newName: 'Plantes du salon' }, store, now)
    expect(store.getTask(plants.id)).toMatchObject({ name: 'Plantes du salon', aliases: ['Arroser les plantes'] })
    expect(store.findTask('arroser les plantes')?.id).toBe(plants.id)
  })

  it('asks for confirmation before deleting', () => {
    const { store } = setup()
    const reply = execute({ action: 'delete', task: 'plantes' }, store, now)
    expect(reply.text).toBe('Delete “Arroser les plantes” and its 1 entry?')
    expect(store.tasks).toHaveLength(1)
    execute(reply.suggestion!.intents[0]!, store, now, { confirmed: true })
    expect(store.tasks).toHaveLength(0)
  })

  it('lists what is overdue or due soon', () => {
    const { store } = setup()
    const kettle = store.addTask({ name: 'Détartrer la bouilloire', intervalDays: 30 })
    store.logDone(kettle.id, new Date(2026, 9, 1))
    store.addTask({ name: 'Lessive' })
    expect(execute({ action: 'list', task: '' }, store, now).text).toBe('Overdue: Arroser les plantes.')
    expect(execute({ action: 'list', task: '' }, new Store(memory()), now).tone).toBe('info')
  })

  it('formats intervals', () => {
    expect([1, 7, 14, 30, 5, 365].map(formatInterval)).toEqual([
      'every day',
      'every week',
      'every 2 weeks',
      'every month',
      'every 5 days',
      'every year',
    ])
  })
})

describe('execute with a task id', () => {
  it('logs the tapped task even when another name matches as well', () => {
    const store = new Store(memory())
    const a = store.addTask({ name: 'Water the plants' })
    const b = store.addTask({ name: 'Water plants' })
    execute({ action: 'log', task: b.name, taskId: b.id }, store, now)
    expect(store.history(a.id)).toHaveLength(0)
    expect(store.history(b.id)).toHaveLength(1)
  })

  it('deletes the task named in the confirmation, by id', () => {
    const store = new Store(memory())
    const a = store.addTask({ name: 'Water the plants' })
    const b = store.addTask({ name: 'Water plants' })
    const reply = execute({ action: 'delete', task: 'water plants', taskId: b.id }, store, now)
    execute(reply.suggestion!.intents[0]!, store, now, { confirmed: true })
    expect(store.tasks.map((t) => t.id)).toEqual([a.id])
  })
})

describe('a confirmation left on screen', () => {
  it('asks again when the chore it names is another one by now', () => {
    const { store, plants } = setup()
    const backup = store.exportJSON()
    store.updateTask(plants.id, { name: 'Laundry' })
    const asked = execute({ action: 'delete', task: 'laundry' }, store, now)
    store.importJSON(backup)
    const reply = execute(asked.suggestion!.intents[0]!, store, now, { confirmed: true })
    expect(store.history(plants.id)).toHaveLength(1)
    expect(reply.text).toBe('Delete “Arroser les plantes” and its 1 entry?')
    execute(reply.suggestion!.intents[0]!, store, now, { confirmed: true })
    expect(store.tasks).toHaveLength(0)
  })
})

describe('undo', () => {
  it.each<[string, Intent, boolean?]>([
    ['a log', { action: 'log', task: 'plantes' }],
    ['a new schedule', { action: 'create', task: 'arroser', intervalDays: 3 }],
    ['a rename', { action: 'update', task: 'plantes', newName: 'Jardin' }],
    ['a new chore', { action: 'create', task: 'vidange' }],
    ['a deletion, history included', { action: 'delete', task: 'plantes' }, true],
  ])('takes back %s', (_, intent, confirmed) => {
    const { store } = setup()
    const before = store.getSnapshot()
    const reply = execute(intent, store, now, { confirmed: confirmed ?? false })
    expect(store.getSnapshot()).not.toEqual(before)
    reply.undo!()
    expect(store.getSnapshot()).toEqual(before)
  })

  it('leaves an entry that was already there', () => {
    const { store } = setup()
    execute({ action: 'log', task: 'plantes', date: '2026-10-11' }, store, now)
    expect(execute({ action: 'log', task: 'plantes', date: '2026-10-11' }, store, now).undo).toBeUndefined()
  })
})

describe('undo, when something else changed since', () => {
  it('keeps a new chore that another tab marked as done', () => {
    const storage = memory()
    const a = new Store(storage)
    const reply = execute({ action: 'create', task: 'vidange' }, a, now)
    const b = new Store(storage)
    b.logDone(b.tasks[0]!.id, now)
    expect(reply.undo!()).toMatchObject({ tone: 'warn' })
    const stored = new Store(storage)
    expect(stored.tasks).toHaveLength(1)
    expect(stored.log).toHaveLength(1)
  })

  it('takes back a schedule but keeps a later rename', () => {
    const { store, plants } = setup()
    const reply = execute({ action: 'create', task: 'arroser', intervalDays: 3 }, store, now)
    store.updateTask(plants.id, { name: 'Jardin' })
    reply.undo!()
    expect(store.getTask(plants.id)).toMatchObject({ name: 'Jardin', intervalDays: 7 })
  })

  it('keeps a schedule set after the one it takes back, and says so', () => {
    const { store, plants } = setup()
    const reply = execute({ action: 'create', task: 'arroser', intervalDays: 3 }, store, now)
    store.updateTask(plants.id, { intervalDays: 10 })
    expect(reply.undo!()).toMatchObject({ tone: 'warn' })
    expect(store.getTask(plants.id)?.intervalDays).toBe(10)
  })
})

describe('a chore deleted in another tab', () => {
  it('is not said to be logged', () => {
    const storage = memory()
    const task = new Store(storage).addTask({ name: 'Mop the floor' })
    const a = new Store(storage)
    const b = new Store(storage)
    a.deleteTask(task.id)
    const reply = execute({ action: 'log', task: task.name, taskId: task.id }, b, now)
    expect(reply).toMatchObject({ tone: 'warn', text: '“Mop the floor” was deleted in another tab or on another device, so nothing was saved.' })
    expect(reply.undo).toBeUndefined()
  })
})

describe('a chore deleted elsewhere while it was written in', () => {
  const deleted = () => {
    const { store, plants } = setup()
    store.logDone(plants.id, new Date(2026, 9, 11, 12))
    const gone = { task: plants, entries: store.history(plants.id) }
    store.deleteTask(plants.id)
    return { store, plants, gone }
  }

  it.each<[string, (store: Store, task: Task) => Reply | undefined]>([
    ['a rename', (store, task) => editChore(store, task, { name: 'Jardin', aliases: [task.name] })],
    ['a log', (store, task) => execute({ action: 'log', task: task.name, taskId: task.id }, store, now)],
    ['a date it had', (store, task) => execute({ action: 'log', task: task.name, taskId: task.id, date: '2026-10-11' }, store, now)],
    ['nothing else', () => undefined],
  ])('comes back with %s, and goes when that is undone', (_, change) => {
    const { store, plants, gone } = deleted()
    const reply = putBack(store, gone, () => change(store, plants))
    expect(reply.tone).toBe('ok')
    expect(store.history(plants.id).length).toBeGreaterThan(0)
    expect(reply.undo!()).toMatchObject({ tone: 'info', text: 'Undone.' })
    expect(store.tasks).toEqual([])
    expect(store.log).toEqual([])
  })

  it('stays when it was done since', () => {
    const { store, plants, gone } = deleted()
    const reply = putBack(store, gone, () => editChore(store, plants, { intervalDays: 3 }))
    store.logDone(plants.id, now)
    expect(reply.undo!()).toMatchObject({ tone: 'warn' })
    expect(store.getTask(plants.id)?.intervalDays).toBe(plants.intervalDays)
    expect(store.history(plants.id)).toHaveLength(3)
  })
})

describe('the forms', () => {
  it('can undo a chore they added', () => {
    const { store } = setup()
    const reply = addChore(store, { name: 'Mop the floor', intervalDays: 7 })
    expect(reply.text).toBe('New task “Mop the floor”, every week.')
    reply.undo!()
    expect(store.tasks).toHaveLength(1)
  })

  it('can undo an edit, a removed schedule included', () => {
    const { store, plants } = setup()
    const before = store.getSnapshot()
    const reply = editChore(store, plants, { name: 'Jardin', aliases: [plants.name], intervalDays: null })
    expect(reply.text).toBe('“Arroser les plantes”: renamed to “Jardin”, no schedule any more.')
    expect(store.getTask(plants.id)).not.toHaveProperty('intervalDays')
    reply.undo!()
    expect(store.getSnapshot()).toEqual(before)
  })
})

describe('neighbouring chores', () => {
  it('does not take one word for another that differs by a letter', () => {
    const store = new Store(memory())
    const cats = store.addTask({ name: 'Feed cats', intervalDays: 7 })
    execute({ action: 'create', task: 'feed rats', intervalDays: 1 }, store, now)
    expect(store.getTask(cats.id)?.intervalDays).toBe(7)
    expect(store.tasks.map((t) => t.name)).toEqual(['Feed cats', 'Feed rats'])
  })

  it('adds a chore rather than changing the schedule of one with a shorter name', () => {
    const store = new Store(memory())
    const kettle = store.addTask({ name: 'Descale the kettle', intervalDays: 30 })
    execute({ action: 'create', task: 'descale the big kettle', intervalDays: 3 }, store, now)
    expect(store.getTask(kettle.id)?.intervalDays).toBe(30)
    expect(store.tasks).toHaveLength(2)
  })
})
