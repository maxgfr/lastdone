/**
 * The board as records that devices merge one by one: a chore with its history. In one piece, so
 * that a chore deleted on one device and done on another comes back with all its dates.
 */
import { parseData, type Data, type Task } from '../domain/store'

/** `log`: the dates it was done, oldest first. Earlier versions could write one twice. */
export type Chore = Task & { log: string[] }
export type Records = Map<string, Chore>

const PREFIX = 'chores/'
export const keyOf = (id: string): string => PREFIX + id
export const isChore = (key: string): boolean => key.startsWith(PREFIX)

export function toRecords({ tasks, log }: Data): Records {
  const records: Records = new Map(tasks.map((task) => [keyOf(task.id), { ...task, log: [] }]))
  for (const { taskId, at } of log) records.get(keyOf(taskId))?.log.push(at)
  for (const chore of records.values()) chore.log.sort()
  return records
}

/** A chore as this version reads it, or nothing when it cannot: it would make the whole board unreadable. */
export function readChore(key: string, value: unknown): Chore | undefined {
  try {
    const { log, ...task } = value as Chore
    const entries = log.map((at) => ({ taskId: task.id, at }))
    return toRecords(parseData({ version: 1, tasks: [task], log: entries })).get(key)
  } catch {
    return undefined
  }
}

/** `data` with these chores: what is not among them stays as it is. */
export function withRecords(data: Data, put: Records, remove: readonly string[]): Data {
  const isTouched = (id: string) => put.has(keyOf(id)) || remove.includes(keyOf(id))
  const had = new Set(data.tasks.map(({ id }) => id))
  const taskOf = ({ log: _log, ...task }: Chore): Task => task
  return {
    ...data,
    tasks: [
      ...data.tasks.flatMap((task) => {
        const chore = put.get(keyOf(task.id))
        return chore ? [taskOf(chore)] : isTouched(task.id) ? [] : [task]
      }),
      ...[...put.values()].filter(({ id }) => !had.has(id)).map(taskOf),
    ],
    log: [
      ...data.log.filter(({ taskId }) => !isTouched(taskId)),
      ...[...put.values()].flatMap(({ id, log }) => log.map((at) => ({ taskId: id, at }))),
    ],
  }
}

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const count = (list: readonly string[]) => {
  const counts = new Map<string, number>()
  for (const item of list) counts.set(item, (counts.get(item) ?? 0) + 1)
  return (item: string) => counts.get(item) ?? 0
}

/** What either side added, without what either side removed. */
function mergeList(base: readonly string[], mine: readonly string[], theirs: readonly string[]): string[] {
  const [before, here, there] = [count(base), count(mine), count(theirs)]
  return [...new Set([...theirs, ...mine])].flatMap((item) => {
    const [b, h, t] = [before(item), here(item), there(item)]
    return Array<string>(h === b ? t : t === b ? h : h < b && t < b ? Math.min(h, t) : Math.max(h, t)).fill(item)
  })
}

/**
 * A chore changed on two devices. Every date and every alias is kept or removed on its own. A name
 * or a schedule changed on both sides: `undefined`, one version shows and the other is set aside,
 * unless one of them would take dates along. Both histories count then: the other name goes on as an
 * alias, as after a renaming, and the shorter schedule is the one that reminds.
 */
export function mergeChore(base: Chore | undefined, mine: Chore, theirs: Chore): Chore | undefined {
  const log = mergeList(base?.log ?? [], mine.log, theirs.log).sort()
  const isOnlyMine = (field: 'name' | 'intervalDays') => base !== undefined && theirs[field] === base[field]
  const isOnlyTheirs = (field: 'name' | 'intervalDays') => base !== undefined && mine[field] === base[field]
  const isDisputed = (field: 'name' | 'intervalDays') =>
    mine[field] !== theirs[field] && !isOnlyMine(field) && !isOnlyTheirs(field)

  if ((isDisputed('name') || isDisputed('intervalDays')) && same(mine.log, log) && same(theirs.log, log)) return undefined

  const [first, second] = mine.name < theirs.name ? [mine, theirs] : [theirs, mine]
  const name = isDisputed('name') ? first.name : isOnlyMine('name') ? mine.name : theirs.name
  const aliases = mergeList(base?.aliases ?? [], mine.aliases, theirs.aliases)
  if (isDisputed('name') && !aliases.includes(second.name)) aliases.push(second.name)
  const intervalDays = isDisputed('intervalDays')
    ? Math.min(mine.intervalDays ?? Infinity, theirs.intervalDays ?? Infinity)
    : (isOnlyMine('intervalDays') ? mine : theirs).intervalDays
  return {
    id: mine.id,
    name,
    aliases,
    ...(intervalDays === undefined ? {} : { intervalDays }),
    createdAt: mine.createdAt < theirs.createdAt ? mine.createdAt : theirs.createdAt,
    log,
  }
}

/**
 * The name and the schedule of a version that was set aside. The history is the same in both when
 * that is done (see `mergeChore`): what was logged or removed since stays.
 */
export const putBack = (current: Chore, { name, intervalDays, aliases }: Chore): Chore => ({
  id: current.id,
  name,
  aliases: [...new Set([...current.aliases, ...aliases])],
  ...(intervalDays === undefined ? {} : { intervalDays }),
  createdAt: current.createdAt,
  log: current.log,
})
