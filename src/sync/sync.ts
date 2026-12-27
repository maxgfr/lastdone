/**
 * The chores on a storage that belongs to the user (a private repository, a bucket, a folder), with
 * localkeep, which encrypts them end to end. The page's store reads and writes for it, as it does
 * beside another tab: a change that is being saved goes on top of what comes.
 */
import { createKeep, KeepError, type Adapter } from 'localkeep'
import { store } from '../domain/board'
import { isChore, keyOf, mergeChore, readChore, same, toRecords, withRecords, type Chore, type Records } from './records'

export { mountPanel } from 'localkeep/panel'

/** Came in a form this version cannot read: left alone on both sides, and looked at again next time. */
const unreadable = new Set<string>()

/**
 * The board, when it had to start again because the stored one could not be read (see
 * `Store.hasLost`). What is not in it was lost and not deleted: left alone this once, the storage
 * gives it back at the next sync.
 */
let startedAgain: Records | undefined

const isLeftAlone = (key: string): boolean => unreadable.has(key) || (startedAgain !== undefined && !startedAgain.has(key))

/** Two chores that have nothing in common but their id, which can come from a file written by hand. */
const homonyms = new Set<string>()

export const adapter: Adapter = {
  app: 'lastdone',
  schema: 1,
  // `exchange` compares in the transaction that writes.
  atomic: true,
  // One that is left alone is not there, and was not deleted.
  owns: (key) => (isLeftAlone(key) ? undefined : isChore(key)),
  skip: isLeftAlone,
  label: (_key, value) => (value as Chore).name,

  merge(key, base, mine, theirs) {
    const [here, there] = [readChore(key, mine), readChore(key, theirs)]
    if (!here || !there) return here ? theirs : mine
    if (base === undefined && here.createdAt !== there.createdAt) {
      homonyms.add(key)
      return undefined
    }
    return mergeChore(readChore(key, base), here, there)
  },

  // Asked right after `merge` gave nothing.
  fork(key, value, seed) {
    if (!homonyms.delete(key)) return undefined
    const chore = value as Chore
    const id = `${chore.id}-${seed.toString(36)}`
    return [keyOf(id), { ...chore, id }]
  },

  async read() {
    let records: Records = new Map()
    await store.exchange((stored) => {
      records = toRecords(stored)
      return undefined
    })
    startedAgain = (await store.hasLost()) ? records : undefined
    return records
  },

  async apply({ put, remove, expected, signal }) {
    let isDone = false
    await store.exchange((stored) => {
      // Disconnected while this waited for its turn.
      if (signal?.aborted) throw new KeepError('stopped')
      const now = toRecords(stored)
      if ([...put.keys(), ...remove].some((key) => !same(now.get(key), expected.get(key)))) return undefined
      isDone = true
      const taken: Records = new Map()
      for (const [key, value] of put) {
        const chore = readChore(key, value)
        if (chore) taken.set(key, chore)
        else unreadable.add(key)
      }
      return withRecords(stored, taken, remove)
    })
    return isDone
  },
}

export const keep = createKeep({ adapter })

// Another `Date` each time, for the same sync.
const lastSync = () => keep.state.last?.getTime()
let last = lastSync()
keep.subscribe((state) => {
  if (state.syncing) return
  unreadable.clear()
  if (lastSync() === last) return
  last = lastSync()
  // That sync left alone what this device had lost: the next one brings it back. Only one follows,
  // so not before that is written.
  if (startedAgain) store.recovered().then(() => keep.sync(), () => {})
})
