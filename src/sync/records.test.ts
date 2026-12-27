import { describe, expect, it } from 'vitest'
import type { Data } from '../domain/store'
import { mergeChore, readChore, toRecords, withRecords, type Chore } from './records'

const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}T09:00:00.000Z`
const chore = (change: Partial<Chore> = {}): Chore => ({
  id: 'p',
  name: 'Water the plants',
  aliases: [],
  intervalDays: 5,
  createdAt: day(1),
  log: [day(1), day(6)],
  ...change,
})
const task = (id: string, name: string) => ({ id, name, aliases: [], createdAt: day(1) })

describe('the board as records', () => {
  const board: Data = {
    version: 1,
    tasks: [{ ...task('p', 'Water the plants'), intervalDays: 5 }, task('k', 'Descale the kettle')],
    log: [
      { taskId: 'p', at: day(6) },
      { taskId: 'k', at: day(2) },
      { taskId: 'p', at: day(1) },
      // Earlier versions could log one twice.
      { taskId: 'p', at: day(6) },
    ],
  }

  it('gives a chore with every date, and the same board back', () => {
    const records = toRecords(board)
    expect(records.get('chores/p')).toEqual(chore({ log: [day(1), day(6), day(6)] }))
    const back = withRecords({ version: 1, tasks: [], log: [] }, records, [])
    expect(back.tasks).toEqual(board.tasks)
    expect(toRecords(back)).toEqual(records)
  })

  it('changes what is given, and nothing else', () => {
    const next = withRecords(board, new Map([['chores/k', chore({ id: 'k', name: 'Kettle', log: [day(9)] })]]), [])
    expect(next.tasks.map(({ name }) => name)).toEqual(['Water the plants', 'Kettle'])
    expect(next.log).toEqual([...board.log.filter(({ taskId }) => taskId === 'p'), { taskId: 'k', at: day(9) }])
    const without = withRecords(board, new Map(), ['chores/p'])
    expect(without).toEqual({ version: 1, tasks: [board.tasks[1]], log: [{ taskId: 'k', at: day(2) }] })
  })

  it('does not take a chore that would make the board unreadable', () => {
    expect(readChore('chores/p', chore())).toEqual(chore())
    for (const value of [undefined, {}, chore({ name: ' ' }), chore({ log: ['someday'] }), chore({ intervalDays: -1 }), chore({ id: 'q' })])
      expect(readChore('chores/p', value)).toBeUndefined()
  })
})

describe('a chore changed on two devices', () => {
  const base = chore()

  it('keeps the dates of both, but those one of them removed', () => {
    const mine = chore({ log: [day(1), day(6), day(10)] })
    const theirs = chore({ log: [day(6), day(12)] })
    expect(mergeChore(base, mine, theirs)).toEqual(chore({ log: [day(6), day(10), day(12)] }))
  })

  it('gives back no date that both removed, one of them more of its doubles', () => {
    const twice = chore({ log: [day(1), day(1), day(6)] })
    const both = [chore({ log: [day(1), day(6), day(10)] }), chore({ log: [day(6)] })] as const
    expect(mergeChore(twice, both[0], both[1])?.log).toEqual([day(6), day(10)])
    expect(mergeChore(twice, both[1], both[0])?.log).toEqual([day(6), day(10)])
  })

  it('removes one of two equal dates once, not both', () => {
    const twice = chore({ log: [day(1), day(1)] })
    const once = chore({ log: [day(1)] })
    expect(mergeChore(twice, once, once)).toEqual(once)
    expect(mergeChore(twice, once, twice)).toEqual(once)
  })

  it('keeps a new name of one, a new schedule of the other and a date', () => {
    const mine = chore({ name: 'Water the balcony', aliases: ['Water the plants'] })
    const theirs = chore({ intervalDays: 3, log: [...base.log, day(9)] })
    const both = chore({ name: 'Water the balcony', aliases: ['Water the plants'], intervalDays: 3, log: [...base.log, day(9)] })
    expect(mergeChore(base, mine, theirs)).toEqual(both)
    expect(mergeChore(base, theirs, mine)).toEqual(both)
    const { intervalDays: _none, ...unscheduled } = chore()
    expect(mergeChore(base, unscheduled, mine)).toEqual({ ...unscheduled, name: mine.name, aliases: mine.aliases })
  })

  it('leaves two new names or schedules for the user to choose from', () => {
    expect(mergeChore(base, chore({ name: 'Balcony' }), chore({ name: 'Garden' }))).toBeUndefined()
    expect(mergeChore(base, chore({ intervalDays: 3 }), chore({ intervalDays: 9 }))).toBeUndefined()
    // No version in common: nobody can tell who changed it.
    expect(mergeChore(undefined, chore({ intervalDays: 3 }), chore())).toBeUndefined()
    expect(mergeChore(undefined, chore(), chore())).toEqual(chore())
  })

  it('does not let that choice hide that the chore was done', () => {
    const mine = chore({ name: 'Garden', aliases: ['Water the plants'], intervalDays: 9, log: [...base.log, day(9)] })
    const theirs = chore({ name: 'Balcony', aliases: ['Water the plants'], intervalDays: 3 })
    const both = chore({ name: 'Balcony', aliases: ['Water the plants', 'Garden'], intervalDays: 3, log: mine.log })
    expect(mergeChore(base, mine, theirs)).toEqual(both)
    expect(mergeChore(base, theirs, mine)).toEqual(both)
  })
})
