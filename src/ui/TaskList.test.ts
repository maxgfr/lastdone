import { describe, expect, it } from 'vitest'
import type { LogEntry, Task } from '../domain/store'
import { passKey, schedulePatch, writeField } from './TaskList'

const task: Task = { id: 'p', name: 'Water the plants', aliases: [], intervalDays: 5, createdAt: '2026-01-01T00:00:00Z' }

describe('schedulePatch', () => {
  it('leaves untouched fields alone, so a newer interval set elsewhere survives a rename', () => {
    // The form opened at "every 3 days"; a sentence has since set 5. Only the name was edited.
    expect(schedulePatch(task, { name: 'Water the balcony plants' })).toEqual({
      name: 'Water the balcony plants',
      aliases: ['Water the plants'],
    })
  })

  it('writes an edited interval, or clears it when emptied', () => {
    expect(schedulePatch(task, { every: '10' })).toEqual({ intervalDays: 10 })
    expect(schedulePatch(task, { every: '' })).toEqual({ intervalDays: null })
  })

  it('compares each field with what it showed when it was first written in', () => {
    // Set to 9 elsewhere while the name was being written, then to 5 here.
    const now = { ...task, intervalDays: 9 }
    expect(schedulePatch(now, { every: '5', from: { every: '9' } })).toEqual({ intervalDays: 5 })
    // Put back as it was: what is there now stays.
    expect(schedulePatch(now, { every: '5', from: { every: '5' } })).toEqual({})
  })

  it('saves a first value written again once another was saved from elsewhere', () => {
    const seven = writeField(task, {}, 'every', '7')
    expect(schedulePatch(task, writeField(task, seven, 'every', '5'))).toEqual({})
    // The composer has set 7 meanwhile.
    const now = { ...task, intervalDays: 7 }
    expect(schedulePatch(now, writeField(now, seven, 'every', '5'))).toEqual({ intervalDays: 5 })
  })

  it('ignores a name edited back to the same value', () => {
    expect(schedulePatch(task, { name: ' Water the plants ' })).toEqual({})
  })
})

describe('passKey', () => {
  const pass = (at: string): LogEntry => ({ taskId: 'p', at })

  it('does not carry a removal to confirm over to a pass logged meanwhile', () => {
    const shown = [pass('2026-01-02T09:00:00Z'), pass('2026-01-01T09:00:00Z')]
    const asked = passKey(shown[0]!, 0)
    const later = [pass('2026-01-05T09:00:00Z'), ...shown]
    expect(later.map(passKey)).not.toContain(asked)
  })

  it('tells two passes at the same time apart', () => {
    const twice = [pass('2026-01-02T09:00:00Z'), pass('2026-01-02T09:00:00Z')]
    expect(new Set(twice.map(passKey)).size).toBe(2)
  })
})
