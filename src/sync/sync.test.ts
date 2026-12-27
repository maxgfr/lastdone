// This browser, with its real store, and another device that only holds records, on one storage in
// memory: what localkeep really asks of the adapter.
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Adapter } from 'localkeep'
import type { Store } from '../domain/store'
import type { Chore } from './records'

const files = new Map<string, { content: string; sha: string }>()
let version = 0
const storage = vi.hoisted(() => ({ fetch: async (_url: string, _init: RequestInit): Promise<Response> => new Response() }))
storage.fetch = async (url, { method = 'GET', body }) => {
  const path = decodeURIComponent(new URL(url).pathname)
  if (!path.includes('/contents/')) return Response.json({ private: true, permissions: { push: true } })
  const file = files.get(path)
  if (method === 'GET')
    return file ? Response.json({ type: 'file', size: file.content.length, encoding: 'base64', ...file }) : Response.json({}, { status: 404 })
  const { sha, content } = JSON.parse(String(body)) as { sha?: string; content: string }
  if (sha !== file?.sha) return Response.json({}, { status: 409 })
  files.set(path, { content, sha: `v${(version += 1)}` })
  return Response.json({})
}

// Only when asked.
vi.mock('localkeep', async (original) => {
  const real = await original<typeof import('localkeep')>()
  const locks = () => {
    const last = new Map<string, Promise<unknown>>()
    return {
      request: (name: string, _options: unknown, work: (lock: unknown) => unknown) => {
        const run = () => work({ name })
        const turn = (last.get(name) ?? Promise.resolve()).then(run, run)
        last.set(name, turn)
        return turn
      },
    } as unknown as LockManager
  }
  return {
    ...real,
    createKeep: ({ adapter }: { adapter: Adapter }, database: IDBFactory = indexedDB) =>
      real.createKeep(
        { adapter },
        {
          indexedDB: database,
          locks: locks(),
          channel: undefined,
          fetch: ((url: string, init: RequestInit) => storage.fetch(url, init)) as typeof fetch,
          rest: async () => {},
          later: () => () => {},
        },
      ),
  }
})
vi.mock('localkeep/panel', () => ({ mountPanel: () => () => {} }))

type Keep = (typeof import('./sync'))['keep']
const DAY = '2026-12-20T09:00:00.000Z'
const TARGET = { kind: 'github', repo: 'me/data', token: 'T' } as const
const ok = async (result: ReturnType<Keep['sync']>) => expect(await result).toMatchObject({ status: 'done' })

let database: IDBFactory
let store: Store
let keep: Keep
let adapter: Adapter

/** Loads the page again, on what this browser keeps. */
async function open() {
  await keep?.close()
  vi.resetModules()
  ;({ store } = await import('../domain/board'))
  ;({ keep, adapter } = await import('./sync'))
}

/** The other device. */
const phone = new Map<string, Chore>()
let phoneKeep: Keep

/** Writes over what is stored, as something else than lastdone would. */
const overwrite = (text: string) =>
  new Promise<void>((resolve) => {
    const request = database.open('lastdone-data')
    request.onsuccess = () => {
      const tx = request.result.transaction('kv', 'readwrite')
      tx.objectStore('kv').put(text, 'lastdone:data')
      tx.oncomplete = () => {
        request.result.close()
        resolve()
      }
    }
  })

/** Three chores, on both devices. */
async function shared() {
  for (const name of ['Water the plants', 'Descale the kettle', 'Change the sheets']) store.addTask({ name }, new Date(DAY))
  await ok(keep.configure(TARGET))
  await ok(phoneKeep.useSetupCode(await keep.setupCode()))
  expect(phone.size).toBe(3)
}
const names = () => store.tasks.map(({ name }) => name).sort()
const idOf = (name: string) => store.tasks.find((t) => t.name === name)!.id
const onPhone = (name: string) => [...phone.values()].find((c) => c.name === name)
async function phoneChanges(name: string, change: Partial<Chore> | undefined) {
  const chore = onPhone(name)!
  if (change) phone.set(`chores/${chore.id}`, { ...chore, ...change })
  else phone.delete(`chores/${chore.id}`)
  await ok(phoneKeep.sync())
}

beforeEach(async () => {
  database = new IDBFactory()
  const stored = new Map<string, string>()
  vi.stubGlobal('indexedDB', database)
  vi.stubGlobal('window', { indexedDB: database })
  vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
  files.clear()
  phone.clear()
  await open()
  const { createKeep } = (await import('localkeep')) as unknown as { createKeep: (o: { adapter: Adapter }, d: IDBFactory) => Keep }
  phoneKeep = createKeep(
    {
      adapter: {
        app: 'lastdone',
        schema: 1,
        read: () => new Map(phone),
        apply: ({ put, remove }) => {
          for (const [key, value] of put) phone.set(key, value as Chore)
          for (const key of remove) phone.delete(key)
        },
      },
    },
    new IDBFactory(),
  )
})
afterEach(async () => {
  await Promise.all([keep.close(), phoneKeep.close()])
  vi.unstubAllGlobals()
})

it('sends a change that is still being saved, and shows what comes under one made meanwhile', async () => {
  await shared()
  await phoneChanges('Descale the kettle', { intervalDays: 30 })
  store.logDone(idOf('Water the plants'), new Date(DAY))
  await ok(keep.sync())
  await ok(phoneKeep.sync())
  expect(onPhone('Water the plants')?.log).toEqual([DAY])
  expect(store.tasks.find(({ name }) => name === 'Descale the kettle')?.intervalDays).toBe(30)
})

it('brings a chore deleted elsewhere back with its whole history when it was done here', async () => {
  await shared()
  const plants = idOf('Water the plants')
  store.logDone(plants, new Date(DAY))
  await ok(keep.sync())
  await ok(phoneKeep.sync())
  await phoneChanges('Water the plants', undefined)
  await phoneChanges('Change the sheets', undefined)
  store.logDone(plants, new Date('2026-12-26T09:00:00.000Z'))
  await ok(keep.sync())
  expect(names()).toEqual(['Descale the kettle', 'Water the plants'])
  await ok(phoneKeep.sync())
  expect(onPhone('Water the plants')?.log).toHaveLength(2)
})

it('sends nothing while the board cannot be read, and then loses no chore for good', async () => {
  await shared()
  await overwrite('{"version":1,"tasks":[{"id":')
  await open()
  expect(store.loadError).toBeDefined()
  expect(await keep.sync()).toMatchObject({ status: 'error', error: { code: 'data' } })

  // The user goes on from an empty board: the others were lost here, and not deleted.
  store.addTask({ name: 'Mop the floor' })
  await store.saved()
  await open()
  await ok(keep.sync())
  await vi.waitFor(() => expect(names()).toEqual(['Change the sheets', 'Descale the kettle', 'Mop the floor', 'Water the plants']))
  await ok(phoneKeep.sync())
  expect(phone.size).toBe(4)
})

it('deletes nothing after such a loss when the storage was disconnected meanwhile', async () => {
  await shared()
  const code = await keep.setupCode()
  await keep.disconnect()
  await overwrite('{"version":1,"tasks":[{"id":')
  await open()
  store.addTask({ name: 'Mop the floor' })
  await store.saved()
  await open()
  await ok(keep.useSetupCode(code))
  await vi.waitFor(() => expect(names()).toHaveLength(4))
  await ok(phoneKeep.sync())
  expect(phone.size).toBe(4)
})

it('deletes nothing after a loss that another tab went on from', async () => {
  await shared()
  await overwrite('{"version":1,"tasks":[{"id":')
  const { openStorage } = await import('../domain/idb')
  const { Store: Board } = await import('../domain/store')
  const other = new Board(await openStorage())
  other.addTask({ name: 'Mop the floor' })
  await other.saved()
  await ok(keep.sync())
  await vi.waitFor(() => expect(names()).toHaveLength(4))
  await ok(phoneKeep.sync())
  expect(phone.size).toBe(4)
})

it('brings the lost chores back once, even when the clock was ahead', async () => {
  await shared()
  await overwrite('{"version":1,"tasks":[{"id":')
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 86_400_000 })
  await open()
  store.addTask({ name: 'Mop the floor' })
  await store.saved()
  vi.useRealTimers()
  await open()
  const { fetch } = storage
  let asked = 0
  storage.fetch = async (url, init) => {
    asked += 1
    return fetch(url, init)
  }
  try {
    await ok(keep.sync())
    await vi.waitFor(() => expect(names()).toHaveLength(4))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(asked).toBeLessThan(15)
  } finally {
    storage.fetch = fetch
  }
  // From then on a chore deleted here is deleted.
  store.deleteTask(idOf('Mop the floor'))
  await ok(keep.sync())
  await ok(phoneKeep.sync())
  expect(onPhone('Mop the floor')).toBeUndefined()
})

it('keeps two chores that files gave the same id, each with its history', async () => {
  const file = (name: string, createdAt: string, at: string) =>
    ({ version: 1, tasks: [{ id: '1', name, aliases: [], createdAt }], log: [{ taskId: '1', at }] })
  store.importJSON(JSON.stringify(file('Water the plants', DAY, DAY)))
  const other = '2026-11-02T09:00:00.000Z'
  phone.set('chores/1', { id: '1', name: 'Descale the kettle', aliases: [], createdAt: other, log: [other] })
  await ok(phoneKeep.configure(TARGET))
  await ok(keep.useSetupCode(await phoneKeep.setupCode()))
  await ok(phoneKeep.sync())
  expect(names()).toEqual(['Descale the kettle', 'Water the plants'])
  expect(store.history(idOf('Water the plants')).map(({ at }) => at)).toEqual([DAY])
  expect(store.history(idOf('Descale the kettle')).map(({ at }) => at)).toEqual([other])
  expect([...phone.values()].map(({ name }) => name).sort()).toEqual(names())
})

/** One chore under an id given by a file, which may not say when it was made. */
const file = (name: string, createdAt: string | undefined, ...log: string[]) =>
  JSON.stringify({ version: 1, tasks: [{ id: '1', name, aliases: [], ...(createdAt ? { createdAt } : {}) }], log: log.map((at) => ({ taskId: '1', at })) })
const OTHER = '2026-11-02T09:00:00.000Z'
const EPOCH = new Date(0).toISOString()
async function joinPhone() {
  await ok(phoneKeep.configure(TARGET))
  await ok(keep.useSetupCode(await phoneKeep.setupCode()))
  await ok(phoneKeep.sync())
}

it('does not take two chores for one because neither file says when it was made', async () => {
  store.importJSON(file('Water the plants', undefined, DAY))
  phone.set('chores/1', { id: '1', name: 'Change the sheets', aliases: [], createdAt: EPOCH, log: [OTHER] })
  await joinPhone()
  expect(names()).toEqual(['Change the sheets', 'Water the plants'])
  expect(store.history(idOf('Water the plants')).map(({ at }) => at)).toEqual([DAY])
  expect(onPhone('Change the sheets')?.log).toEqual([OTHER])
})

it('takes one creation date written in two ways for the same', async () => {
  store.importJSON(file('Water the plants', '2026-11-01T08:00:00Z', DAY))
  phone.set('chores/1', { id: '1', name: 'Water the plants', aliases: [], createdAt: '2026-11-01T08:00:00.000Z', log: [DAY] })
  await joinPhone()
  expect(names()).toEqual(['Water the plants'])
  expect(phone.size).toBe(1)
})

it('puts no date on another chore when a file reuses an id', async () => {
  store.importJSON(file('Water the plants', DAY, DAY))
  await ok(keep.configure(TARGET))
  await ok(phoneKeep.useSetupCode(await keep.setupCode()))
  store.importJSON(file('Change the sheets', OTHER, OTHER))
  await phoneChanges('Water the plants', { log: [DAY, '2026-12-22T09:00:00.000Z'] })
  await ok(keep.sync())
  await ok(phoneKeep.sync())
  expect(names()).toEqual(['Change the sheets', 'Water the plants'])
  expect(store.history(idOf('Water the plants'))).toHaveLength(2)
  expect(onPhone('Change the sheets')?.log).toEqual([OTHER])
})

it('undoes nothing on another chore that took the id', async () => {
  store.importJSON(file('Change the sheets', OTHER, OTHER))
  phone.set('chores/1', { id: '1', name: 'Water the plants', aliases: [], createdAt: DAY, log: [DAY] })
  const { removeEntry } = await import('../intent/execute')
  const reply = removeEntry(store, store.tasks[0]!, store.log[0]!)
  await joinPhone()
  expect(reply.undo!()).toMatchObject({ tone: 'warn' })
  await ok(keep.sync())
  await ok(phoneKeep.sync())
  expect(store.history(idOf('Water the plants')).map(({ at }) => at)).toEqual([DAY])
  expect(onPhone('Water the plants')?.log).toEqual([DAY])
})

it('puts back the name that was set aside, and not the history it had then', async () => {
  await shared()
  const plants = idOf('Water the plants')
  store.logDone(plants, new Date(DAY))
  await ok(keep.sync())
  await ok(phoneKeep.sync())
  store.updateTask(plants, { name: 'Water the balcony' })
  await phoneChanges('Water the plants', { name: 'Water the garden' })
  await ok(keep.sync())
  const [shown] = names().filter((name) => name.startsWith('Water'))
  const other = shown === 'Water the garden' ? 'Water the balcony' : 'Water the garden'

  const later = '2026-12-22T09:00:00.000Z'
  store.removeEntry(store.history(plants)[0]!)
  store.logDone(plants, new Date(later))
  await ok(keep.sync())
  await keep.restoreAside(keep.state.aside[0]!.id)
  await ok(keep.sync())
  await ok(phoneKeep.sync())
  expect(store.getTask(plants)?.name).toBe(other)
  expect(store.history(plants).map(({ at }) => at)).toEqual([later])
  expect(onPhone(other)?.log).toEqual([later])
  // The one it replaced can be put back in its turn.
  await keep.restoreAside(keep.state.aside[0]!.id)
  expect(store.getTask(plants)?.name).toBe(shown)
  expect(store.history(plants).map(({ at }) => at)).toEqual([later])
})

it('does not insist when the storage stops answering before the lost chores are back', async () => {
  await shared()
  await overwrite('{"version":1,"tasks":[{"id":')
  await open()
  store.addTask({ name: 'Mop the floor' })
  await store.saved()
  await open()
  const { fetch } = storage
  let asked = 0
  storage.fetch = async (url, init) => {
    if (asked > 0 || init.method === 'PUT') asked += 1
    if (asked > 1) throw new TypeError('Failed to fetch')
    return fetch(url, init)
  }
  try {
    await ok(keep.sync())
    await vi.waitFor(() => expect(keep.state.error?.code).toBe('network'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    // localkeep tries a request again a few times by itself.
    expect(asked).toBeLessThan(10)
    expect(names()).toHaveLength(1)
  } finally {
    storage.fetch = fetch
  }
  await ok(keep.sync())
  expect(names()).toHaveLength(4)
})

it('sends nothing from what stands in for the main storage', async () => {
  await shared()
  const real = await import('../domain/idb')
  vi.stubGlobal('indexedDB', undefined)
  const { Store: Board } = await import('../domain/store')
  const other = new Board(await real.openStorage(undefined, globalThis.localStorage))
  await expect(other.exchange(() => undefined)).rejects.toThrow('main storage')
})

it('leaves alone a chore it cannot read, and takes it once it can', async () => {
  await shared()
  const later = { id: 'x', name: 'Later', aliases: [], createdAt: DAY, log: [{ at: DAY }] } as unknown as Chore
  phone.set('chores/x', later)
  await phoneChanges('Water the plants', { log: 'often' as unknown as string[] })
  await ok(keep.sync())
  await ok(keep.sync())
  expect(names()).toEqual(['Change the sheets', 'Descale the kettle', 'Water the plants'])
  await ok(phoneKeep.sync())
  expect(phone.get('chores/x')).toEqual(later)

  phone.set('chores/x', { ...later, log: [DAY] })
  await ok(phoneKeep.sync())
  await ok(keep.sync())
  expect(names()).toContain('Later')
})

it('writes nothing once the sync was stopped, nor over what changed since it was read', async () => {
  await shared()
  const before = (await adapter.read()) as Map<string, Chore>
  const [key, chore] = [...before][0]!
  const given = { put: new Map(), remove: [key], expected: before }
  await expect(adapter.apply({ ...given, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'stopped' })
  store.logDone(chore.id)
  expect(await adapter.apply(given)).toBe(false)
  expect(names()).toHaveLength(3)
})
