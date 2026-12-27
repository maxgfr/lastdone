/**
 * The chores on a storage that belongs to the user (a private repository, a bucket, a folder), with
 * localkeep, which encrypts them end to end. The page's store reads and writes for it, as it does
 * beside another tab: a change that is being saved goes on top of what comes.
 */
import { createKeep, KeepError, type Adapter } from 'localkeep'
import { store } from '../domain/board'
import { idOf, isChore, mergeChore, readChore, same, toRecords, withRecords, type Chore, type Records } from './records'

export { mountPanel } from 'localkeep/panel'

/** Came in a form this version cannot read: left alone on both sides, and looked at again next time. */
const unreadable = new Set<string>()

/**
 * The board, when it had to start again since the last sync because the stored one could not be
 * read (see `Store.lostAfter`). What is not in it was lost and not deleted: left alone this once,
 * the storage gives it back at the next sync.
 */
let startedAgain: Records | undefined

const isLeftAlone = (key: string): boolean => unreadable.has(key) || (startedAgain !== undefined && !startedAgain.has(key))

/** Someone is writing in this chore: taken away now, what they typed would go with it. */
const isWrittenIn = (key: string): boolean =>
  [...document.querySelectorAll<HTMLElement>('[data-unsaved]')].some((form) => form.dataset.unsaved === idOf(key))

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
    return mergeChore(readChore(key, base), here, there)
  },

  async read() {
    const { last } = keep.state
    const lost = last !== undefined && store.lostAfter(last)
    let records: Records = new Map()
    await store.exchange((stored) => {
      records = toRecords(stored)
      return undefined
    })
    startedAgain = lost ? records : undefined
    return records
  },

  async apply({ put, remove, expected, signal, wrote }) {
    let isDone = false
    let isHeld = false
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
      const leaving = remove.filter((key) => !isWrittenIn(key))
      isHeld = leaving.length < remove.length
      return withRecords(stored, taken, leaving)
    })
    if (!isDone || !isHeld) return isDone
    // What stays here goes back to the storage.
    wrote?.()
    return false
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
  // That sync left alone what this device had lost: the next one brings it back.
  if (startedAgain) void keep.sync()
})
