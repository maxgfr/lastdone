// Runs an intent against the store, deterministically, and phrases the answer.
import { daysBetween, formatDate, lastDone, nextDue, relativeDay, status } from '../domain/schedule'
import { sameChore, toTaskName, type Deleted, type LogEntry, type Store, type Task, type TaskPatch } from '../domain/store'
import { parseDay, type Intent } from './schema'

export interface Reply {
  text: string
  tone: 'ok' | 'info' | 'warn'
  /** A follow-up the user can accept in one tap (create an unknown task, confirm a deletion). */
  suggestion?: { label: string; intents: Intent[] }
  /** Takes the change back, and says whether it could. Absent when nothing changed. */
  undo?: () => Reply
  /**
   * The reply to give instead if another tab got there first. Ask again once the store has
   * saved: only then has this tab met what the others wrote.
   */
  check?: () => Reply | undefined
}

export function formatInterval(days: number): string {
  if (days === 1) return 'every day'
  if (days === 7) return 'every week'
  if (days % 7 === 0 && days <= 56) return `every ${days / 7} weeks`
  if (days === 30) return 'every month'
  if (days === 365) return 'every year'
  return `every ${days} days`
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`

/** "Overdue by 2 days (was due October 8)." / "Next: in 3 days (October 15)." */
export function describeDue(task: Task, store: Store, now: Date): string | undefined {
  const due = nextDue(task, store.log, now)
  if (!due) return undefined
  if (!lastDone(task, store.log)) return 'Never done yet: due now.'
  const left = daysBetween(now, due)
  if (left < 0) return `Overdue by ${plural(-left, 'day')} (was due ${formatDate(due, now)}).`
  if (left === 0) return 'Due again today.'
  return `Next: ${relativeDay(due, now)} (${formatDate(due, now)}).`
}

/** The reply once the outcome is known: the one `check` finds, or the reply itself. */
export const settle = (reply: Reply): Reply => reply.check?.() ?? reply

const deletedElsewhere = (name: string): Reply => ({ tone: 'warn', text: `“${name}” was deleted in another tab or on another device, so nothing was saved.` })

/** A sync or an import gave its id to another chore: what was done to this one stays. */
const otherChore = (name: string): Reply => ({ tone: 'warn', text: `“${name}” has changed on another device or by an import, so nothing was undone.` })

const undone = (check: Reply['check']): Reply => settle({ tone: 'info', text: 'Undone.', ...(check ? { check } : {}) })

/** Takes back several changes as one, last one first. Says so when one of them had to stay. */
export function undoAll(undos: (() => Reply)[]): Reply {
  const replies = undos.map((undo) => undo())
  return replies.find((r) => r.tone === 'warn') ?? undone(() => replies.map((r) => r.check?.()).find(Boolean))
}

/** Adds a chore, from a sentence or from the form. */
export function addChore(store: Store, input: { name: string; intervalDays?: number }): Reply {
  const created = store.addTask(input)
  const every = created.intervalDays ? `, ${formatInterval(created.intervalDays)}` : ''
  return {
    tone: 'ok',
    text: `New task “${created.name}”${every}.`,
    undo: () => {
      store.removeNew(created)
      return undone(() =>
        store.getTask(created.id) && { tone: 'warn', text: `“${created.name}” has been changed or done since, so it was kept.` },
      )
    },
  }
}

/** Renames a chore or changes its schedule, from a sentence or from the form. */
export function editChore(store: Store, task: Task, patch: TaskPatch, text?: (updated: Task) => string): Reply {
  const { task: updated, undo } = store.editTask(task.id, patch)
  const changes = [
    patch.name !== undefined ? `renamed to “${updated.name}”` : '',
    patch.intervalDays === undefined ? '' : updated.intervalDays ? `now ${formatInterval(updated.intervalDays)}` : 'no schedule any more',
  ].filter(Boolean)
  return settle({
    tone: 'ok',
    text: text?.(updated) ?? `“${task.name}”: ${changes.join(', ')}.`,
    check: () => (store.getTask(task.id) ? undefined : deletedElsewhere(task.name)),
    undo: () => {
      undo()
      return undone(() => {
        const current = store.getTask(task.id)
        if (!current) return deletedElsewhere(task.name)
        if (!sameChore(current, updated)) return otherChore(updated.name)
        const kept =
          (patch.name !== undefined && current.name !== task.name) || (patch.intervalDays !== undefined && current.intervalDays !== task.intervalDays)
        return kept ? { tone: 'warn', text: `“${current.name}” has been changed since, so that change was kept.` } : undefined
      })
    },
  })
}

/** Takes a date out of the history of a chore. */
export function removeEntry(store: Store, task: Task, entry: LogEntry): Reply {
  const restore = store.removeEntry(entry, task)
  return {
    tone: 'ok',
    text: `Removed from “${task.name}”: ${formatDate(new Date(entry.at))}.`,
    undo: () => undoEntry(store, task, restore),
  }
}

function undoEntry(store: Store, task: Task, undo: () => void): Reply {
  const current = store.getTask(task.id)
  if (current && !sameChore(current, task)) return otherChore(task.name)
  undo()
  return undone(undefined)
}

/**
 * Puts a chore that was deleted elsewhere back with its history, for a `change` that was being
 * written in it. They are one change: undoing it deletes the chore again.
 */
export function putBack(store: Store, { task, entries }: Deleted, change: () => Reply | undefined): Reply {
  store.restoreTask(task, entries)
  const reply = change() ?? { tone: 'ok', text: `“${task.name}” is back on the board.` }
  return {
    ...reply,
    undo: () => {
      reply.undo?.()
      store.removeNew(task, entries)
      return undone(() => {
        const current = store.getTask(task.id)
        return current && { tone: 'warn', text: `“${current.name}” has been changed or done since, so it was kept.` }
      })
    },
  }
}

function unknownTask(intent: Intent): Reply {
  const name = toTaskName(intent.task)
  const intents: Intent[] = [{ action: 'create', task: name }]
  if (intent.action === 'log') intents.push({ ...intent, task: name })
  return {
    tone: 'warn',
    text: `I don’t know a task called “${intent.task}”.`,
    suggestion: {
      label: intent.action === 'log' ? `Create “${name}” and log it` : `Create “${name}”`,
      intents,
    },
  }
}

export function execute(intent: Intent, store: Store, now = new Date(), options: { confirmed?: boolean } = {}): Reply {
  // A sentence with a word the chore does not have ("the big kettle") names another chore: better
  // to add it than to change the schedule of its neighbour.
  const threshold = intent.action === 'create' ? 0.7 : undefined
  const task = intent.taskId ? store.getTask(intent.taskId) : intent.task ? store.findTask(intent.task, threshold) : undefined

  switch (intent.action) {
    case 'log': {
      if (!task) return unknownTask(intent)
      const day = intent.date ? parseDay(intent.date) : undefined
      const at = day && daysBetween(now, day) !== 0 ? day : now
      if (at > now) return { tone: 'warn', text: 'That date is in the future, so nothing was logged.' }
      const before = store.log.length
      const entry = store.logDone(task.id, at)
      const undo = store.log.length > before ? { undo: () => undoEntry(store, task, () => store.removeEntry(entry, task)) } : {}
      const when = daysBetween(now, at) === 0 ? 'today' : `${relativeDay(at, now)}, on ${formatDate(at, now)}`
      const due = describeDue(task, store, now)
      return settle({
        tone: 'ok',
        text: `Logged: “${task.name}” done ${when}.${due ? ` ${due}` : ''}`,
        check: () => (store.getTask(task.id) ? undefined : deletedElsewhere(task.name)),
        ...undo,
      })
    }

    case 'query': {
      if (!task) return unknownTask(intent)
      const last = lastDone(task, store.log)
      if (!last) return { tone: 'info', text: `“${task.name}”: never done yet.` }
      const ago = relativeDay(last, now)
      const due = describeDue(task, store, now)
      return {
        tone: status(task, store.log, now) === 'overdue' ? 'warn' : 'info',
        text: `“${task.name}”: last done ${ago}${ago === 'today' ? '' : `, on ${formatDate(last, now)}`}.${due ? ` ${due}` : ''}`,
      }
    }

    case 'create': {
      if (task) {
        if (!intent.intervalDays || intent.intervalDays === task.intervalDays) {
          return { tone: 'info', text: `“${task.name}” already exists.` }
        }
        return editChore(store, task, { intervalDays: intent.intervalDays }, (t) => `“${t.name}” is now ${formatInterval(t.intervalDays!)}.`)
      }
      return addChore(store, {
        name: toTaskName(intent.task),
        ...(intent.intervalDays ? { intervalDays: intent.intervalDays } : {}),
      })
    }

    case 'update': {
      if (!task) return unknownTask(intent)
      if (!intent.intervalDays && !intent.newName) {
        return { tone: 'info', text: `What should change for “${task.name}”? For example: “every 10 days”.` }
      }
      return editChore(store, task, {
        ...(intent.newName ? { name: intent.newName, aliases: [...new Set([...task.aliases, task.name])] } : {}),
        ...(intent.intervalDays ? { intervalDays: intent.intervalDays } : {}),
      })
    }

    case 'delete': {
      if (!task) return { tone: 'warn', text: `There is no task “${intent.task}” to delete.` }
      const count = store.history(task.id).length
      // An import or a rename may have given the id to another name since the question was asked.
      const sameChore = !intent.taskId || intent.task === task.name
      if (!options.confirmed || !sameChore) {
        return {
          tone: 'warn',
          text: `Delete “${task.name}”${count ? ` and its ${plural(count, 'entry', 'entries')}` : ''}?`,
          suggestion: { label: 'Delete', intents: [{ action: 'delete', task: task.name, taskId: task.id }] },
        }
      }
      const restore = store.deleteTask(task.id)
      return { tone: 'ok', text: `“${task.name}” deleted.`, undo: () => (restore(), undone(undefined)) }
    }

    case 'list': {
      if (store.tasks.length === 0) {
        return { tone: 'info', text: 'No tasks yet. Try “I watered the plants”.' }
      }
      const late = store.tasks.filter((t) => status(t, store.log, now) === 'overdue').map((t) => t.name)
      const soon = store.tasks.filter((t) => status(t, store.log, now) === 'soon').map((t) => t.name)
      if (!late.length && !soon.length) return { tone: 'ok', text: 'All caught up.' }
      const parts = [late.length ? `Overdue: ${late.join(', ')}.` : '', soon.length ? `Due soon: ${soon.join(', ')}.` : '']
      return { tone: late.length ? 'warn' : 'info', text: parts.filter(Boolean).join(' ') }
    }

    case 'unknown':
      return {
        tone: 'info',
        text: 'I didn’t get that. Try “I watered the plants”, “when did I last descale the kettle?” or “remind me to water the plants every 5 days”.',
      }
  }
}
