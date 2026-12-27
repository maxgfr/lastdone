import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { daysBetween, formatDate, lastDone, nextDue, relativeDay, status, type Status } from '../domain/schedule'
import type { Deleted, LogEntry, Store, Task, TaskPatch } from '../domain/store'
import { formatInterval } from '../intent/execute'
import { MAX_INTERVAL } from '../intent/schema'

interface Props {
  tasks: Task[]
  store: Store
  log: LogEntry[]
  now: Date
  /** `gone` is the chore as it was, when it was deleted elsewhere: it comes back with the change. */
  onDone: (taskId: string, at?: Date, gone?: Deleted) => void
  onDelete: (task: Task) => void
  onRemoveEntry: (task: Task, entry: LogEntry) => void
  onAdd: (input: { name: string; intervalDays?: number }) => void
  onEdit: (task: Task, patch: TaskPatch, gone?: Deleted) => void
  onExample: (text: string) => void
}

const EXAMPLES = ['I watered the plants', 'Remind me to descale the kettle every month', 'Change the sheets every 2 weeks']

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Split-flap style: when the text changes, each character flips in, left to right. */
function FlipText({ text }: { text: string }) {
  const previous = useRef(text)
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    if (previous.current === text) return
    previous.current = text
    setGeneration((g) => g + 1)
  }, [text])
  return (
    <span className="flip">
      {[...text].map((char, i) => (
        <span
          key={`${generation}-${i}`}
          className={generation ? 'flip__char is-flipping' : 'flip__char'}
          style={{ animationDelay: `${i * 55}ms` }}
        >
          {char === ' ' ? ' ' : char}
        </span>
      ))}
    </span>
  )
}

/** "Thu 15" within the coming week, else "Oct 20" (with the year when it differs). */
function shortDay(date: Date, now: Date): string {
  const left = daysBetween(now, date)
  if (left >= 0 && left < 7) return `${date.toLocaleDateString('en-US', { weekday: 'short' })} ${date.getDate()}`
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
}

function dueCell(task: Task, log: LogEntry[], now: Date): { big: string; small: string; label: string } {
  const due = nextDue(task, log, now)
  if (!due) return { big: '—', small: '', label: 'No schedule' }
  if (!lastDone(task, log)) return { big: 'Now', small: 'never done', label: 'Due now, never done' }
  const left = daysBetween(now, due)
  if (left < 0) return { big: `+${-left} d`, small: `was ${shortDay(due, now)}`, label: `Overdue by ${-left} ${left === -1 ? 'day' : 'days'}, was due ${formatDate(due, now)}` }
  if (left === 0) return { big: 'Today', small: '', label: 'Due today' }
  return { big: `${left} d`, small: shortDay(due, now), label: `Due ${relativeDay(due, now)}, ${formatDate(due, now)}` }
}

/** Recent passes as marks; the open stretch since the last one shows red when it overran. */
function Marks({ task, log }: { task: Task; log: LogEntry[] }) {
  const entries = log.filter((e) => e.taskId === task.id).sort((a, b) => a.at.localeCompare(b.at)).slice(-7)
  return (
    <span className="marks" aria-hidden="true">
      {entries.map((entry, i) => {
        const previous = entries[i - 1]
        const late = previous && task.intervalDays && daysBetween(new Date(previous.at), new Date(entry.at)) > task.intervalDays
        return <i key={entry.at} className={late ? 'marks__late' : undefined} />
      })}
      <i className="marks__open" />
    </span>
  )
}

export interface ScheduleDraft {
  name?: string
  every?: string
  /** What each field showed when the writing began in it. */
  from?: { name?: string; every?: string }
}

/** What is being written in the open chore. */
interface Draft {
  schedule: ScheduleDraft
  pastDay: string
}
const NO_DRAFT: Draft = { schedule: {}, pastDay: '' }

const everyOf = (task: Task): string => (task.intervalDays ? String(task.intervalDays) : '')

/** The draft with this in one field. */
export function writeField(task: Task, draft: ScheduleDraft, field: 'name' | 'every', value: string): ScheduleDraft {
  const stored = field === 'name' ? task.name : everyOf(task)
  const shown = draft[field] ?? stored
  // What was written may have been saved from elsewhere meanwhile: the writing begins again from it.
  const from = shown === stored ? shown : draft.from?.[field] ?? shown
  return { ...draft, [field]: value, from: { ...draft.from, [field]: from } }
}

/**
 * The update for the fields the user actually edited. Untouched fields are left out, so a
 * change made meanwhile (a sentence in the composer) is never overwritten by a stale form. Nor is
 * it by a field that was put back as it was.
 */
export function schedulePatch(task: Task, draft: ScheduleDraft): TaskPatch {
  const patch: TaskPatch = {}
  const { from = {} } = draft
  const name = draft.name?.trim()
  if (name && name !== task.name && name !== from.name) {
    patch.name = name
    patch.aliases = [...new Set([...task.aliases, task.name])]
  }
  if (draft.every !== undefined && draft.every !== from.every) {
    const days = Number(draft.every)
    patch.intervalDays = draft.every.trim() && days >= 1 ? Math.round(days) : null
  }
  return patch
}

/**
 * One line of the history. Two passes can share a time, so the rank is part of it; the rank alone
 * would point at another pass as soon as one is logged above.
 */
export const passKey = (entry: LogEntry, rank: number) => `${entry.at} ${rank}`

type RowActions = Pick<Props, 'now' | 'onDone' | 'onDelete' | 'onRemoveEntry' | 'onEdit'>

/** The open chore, as it was before it was deleted elsewhere. */
interface Seen extends Deleted {
  /** Its place in the list. */
  rank: number
}

interface Drafted {
  /** Kept by the list: a change of schedule made elsewhere moves the row to another group. */
  draft: Draft
  onDraft: (draft: Draft) => void
  /** Deleted, and only shown for what is being written in it. */
  gone: boolean
  log: LogEntry[]
}

function History({ task, log, gone, now, draft: { schedule, pastDay }, onDraft, onDone, onDelete, onRemoveEntry, onEdit }: RowActions & Drafted & { task: Task }) {
  const entries = log.filter((e) => e.taskId === task.id).sort((a, b) => b.at.localeCompare(a.at))
  const history = useRef<HTMLElement>(null)
  const [confirming, setConfirming] = useState<string | undefined>()
  const [showAll, setShowAll] = useState(false)
  const every = schedule.every ?? everyOf(task)
  const name = schedule.name ?? task.name
  const write = (field: 'name' | 'every', value: string) =>
    onDraft({ pastDay, schedule: writeField(task, schedule, field, value) })
  const [deleting, setDeleting] = useState(false)
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const shown = showAll ? entries : entries.slice(0, 6)

  const saveSchedule = (event: FormEvent) => {
    event.preventDefault()
    onEdit(task, schedulePatch(task, schedule))
    onDraft({ schedule: {}, pastDay })
  }

  const logPastDay = (event: FormEvent) => {
    event.preventDefault()
    const [y, m, d] = pastDay.split('-').map(Number)
    if (!y || !m || !d) return
    onDone(task.id, new Date(y, m - 1, d, 12))
    onDraft({ schedule, pastDay: '' })
  }

  return (
    <div className="details" id={`details-${task.id}`}>
      {gone && (
        <p className="details__gone" role="status">
          This chore has been deleted. Save or log it to put it back with its history, or close it to let it go.
        </p>
      )}
      <section ref={history} tabIndex={-1} className="details__block" aria-label="History">
        <h3 className="details__title">History</h3>
        {entries.length === 0 ? (
          <p className="details__empty">Not done yet.</p>
        ) : (
          <ol className="history">
            {shown.map((entry, i) => {
              const at = new Date(entry.at)
              const key = passKey(entry, i)
              return (
                <li key={key} className="history__row">
                  <span className="history__date">
                    {at.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })}
                  </span>
                  <span className="history__ago">{relativeDay(at, now)}</span>
                  {gone ? null : confirming === key ? (
                    <button type="button" className="text-button text-button--danger" onClick={() => { onRemoveEntry(task, entry); setConfirming(undefined); history.current?.focus() }}>
                      Confirm remove
                    </button>
                  ) : (
                    <button type="button" className="text-button" onClick={() => setConfirming(key)}>
                      Remove
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
        )}
        {entries.length > 6 && (
          <button type="button" className="text-button" onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Show fewer' : `Show all ${entries.length}`}
          </button>
        )}
        <form className="inline-form" onSubmit={logPastDay}>
          <label className="field">
            <span className="field__label">Done on another day</span>
            <input type="date" max={today} value={pastDay} onChange={(e) => onDraft({ schedule, pastDay: e.target.value })} required />
          </label>
          <button type="submit" className="button">Log it</button>
        </form>
      </section>

      <form className="details__block" onSubmit={saveSchedule} aria-label="Schedule">
        <h3 className="details__title">Schedule</h3>
        <label className="field">
          <span className="field__label">Name</span>
          <input value={name} dir="auto" autoFocus={schedule.name !== undefined} onChange={(e) => write('name', e.target.value)} required />
        </label>
        <label className="field field--every">
          <span className="field__label">Every</span>
          <span className="field__row">
            <input type="number" inputMode="numeric" min={1} max={MAX_INTERVAL} value={every} autoFocus={schedule.every !== undefined} onChange={(e) => write('every', e.target.value)} placeholder="—" />
            <span>days</span>
          </span>
          <span className="field__hint">Leave empty for no schedule.</span>
        </label>
        <div className="details__actions">
          <button type="submit" className="button">Save</button>
          {gone ? null : deleting ? (
            <button type="button" className="button button--danger" onClick={() => onDelete(task)}>
              Delete {entries.length ? `with ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}` : 'chore'}
            </button>
          ) : (
            <button type="button" className="text-button text-button--danger" onClick={() => setDeleting(true)}>
              Delete chore…
            </button>
          )}
        </div>
      </form>
    </div>
  )
}

function Row({ task, open, next, onToggle, rowRef, ...actions }: RowActions & Drafted & {
  task: Task
  open: boolean
  /** First departure that is not late: its figure gets the timetable highlight. */
  next: boolean
  onToggle: () => void
  rowRef: (el: HTMLLIElement | null) => void
}) {
  const { now, log, onDone } = actions
  const state: Status = status(task, log, now)
  const due = dueCell(task, log, now)
  const last = lastDone(task, log)
  const lastText = last ? `${relativeDay(last, now)}${daysBetween(now, last) < -1 ? `, ${shortDay(last, now)}` : ''}` : undefined
  const scheduled = Boolean(task.intervalDays)
  // The chevron travels with the last word so it never wraps alone.
  const cut = task.name.lastIndexOf(' ')
  const nameHead = cut > 0 ? task.name.slice(0, cut + 1) : ''
  const nameEnd = task.name.slice(cut + 1)
  const glued = nameEnd.length <= 16

  return (
    <li ref={rowRef} className={`row row--${scheduled ? state : 'free'}${open ? ' is-open' : ''}${next ? ' row--next' : ''}`}>
      <div className="row__due">
        <span className="visually-hidden">{due.label}</span>
        <span className="row__due-big" aria-hidden="true"><FlipText text={due.big} /></span>
        {due.small && <span className="row__due-small" aria-hidden="true">{due.small}</span>}
      </div>
      <div className="row__chore">
        <button type="button" className="row__name" dir="auto" aria-expanded={open} aria-controls={`details-${task.id}`} onClick={onToggle}>
          {nameHead}
          <span className={glued ? 'row__name-end' : undefined}>
            {nameEnd}
            <svg className="row__chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 10l4 4 4-4" /></svg>
          </span>
        </button>
        <p className="row__meta">
          <span className="row__last">{lastText ? `Done ${lastText}` : 'Never done'}</span>
          {state === 'overdue' && scheduled && <Marks task={task} log={log} />}
        </p>
      </div>
      <p className="row__lastcol">{lastText ?? 'Never done'}</p>
      <div className="row__every">
        <span className="row__every-value">
          <span className="visually-hidden">{task.intervalDays ? formatInterval(task.intervalDays) : 'No schedule'}</span>
          <span aria-hidden="true">{task.intervalDays ? `${task.intervalDays} d` : '—'}</span>
        </span>
        <button type="button" className={`done-button${state === 'overdue' && scheduled ? ' done-button--urgent' : ''}`} onClick={() => onDone(task.id)} aria-label={`Mark “${task.name}” done today`}>
          Done
        </button>
      </div>
      {open && <History task={task} {...actions} />}
    </li>
  )
}

interface NewChore {
  open: boolean
  name: string
  every: string
}
const NO_CHORE: NewChore = { open: false, name: '', every: '' }

/** `form` is kept by the list: the first chore to come, from another tab or device, moves this one. */
function AddChore({ store, onAdd, form, onForm }: Pick<Props, 'store' | 'onAdd'> & { form: NewChore; onForm: (form: NewChore) => void }) {
  const { open, name, every } = form
  const [error, setError] = useState('')
  // The form had the focus: give it back to the button that takes its place.
  const [used, setUsed] = useState(false)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const existing = store.findTask(name, 0.95)
    if (existing) {
      setError(`“${existing.name}” is already on the board.`)
      return
    }
    const days = Number(every)
    onAdd({ name, ...(every && days >= 1 ? { intervalDays: Math.round(days) } : {}) })
    setError('')
    onForm(NO_CHORE)
  }

  if (!open) {
    return (
      <button type="button" className="add-toggle" autoFocus={used} onClick={() => { onForm({ ...form, open: true }); setUsed(true) }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        Add a chore
      </button>
    )
  }
  return (
    <form className="add-form" onSubmit={submit}>
      <label className="field add-form__name">
        <span className="field__label">Chore</span>
        <input value={name} dir="auto" onChange={(e) => { onForm({ ...form, name: e.target.value }); setError('') }} placeholder="Water the plants" required autoFocus />
      </label>
      <label className="field add-form__every">
        <span className="field__label">Every (days)</span>
        <input type="number" inputMode="numeric" min={1} max={MAX_INTERVAL} value={every} onChange={(e) => onForm({ ...form, every: e.target.value })} placeholder="7" />
      </label>
      <div className="add-form__actions">
        <button type="submit" className="button button--primary">Add</button>
        <button type="button" className="text-button" onClick={() => onForm({ ...form, open: false })}>Cancel</button>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
    </form>
  )
}

export function TaskList({ tasks: stored, store, log: storedLog, now, onDone, onDelete, onRemoveEntry, onAdd, onEdit, onExample }: Props) {
  const [openId, setOpenId] = useState<string | undefined>()
  const [draft, setDraft] = useState(NO_DRAFT)
  const [newChore, setNewChore] = useState(NO_CHORE)
  // Deleted in another tab or on another device, the open chore goes, but not with what is being
  // written in it: it stays on screen, and only saving that puts it back.
  const seen = useRef<Seen>(undefined)
  const rank = stored.findIndex((t) => t.id === openId)
  useEffect(() => {
    if (rank >= 0) seen.current = { task: stored[rank]!, entries: storedLog.filter((e) => e.taskId === openId), rank }
  })
  const isWritten = (task: Task) => Boolean(draft.pastDay) || Object.keys(schedulePatch(task, draft.schedule)).length > 0
  const last = seen.current
  const gone = last && rank < 0 && last.task.id === openId && isWritten(last.task) ? last : undefined
  const tasks = gone ? [...stored.slice(0, gone.rank), gone.task, ...stored.slice(gone.rank)] : stored
  const log = gone ? [...storedLog, ...gone.entries] : storedLog
  const board = useRef<HTMLElement>(null)
  const rows = useRef(new Map<string, HTMLLIElement>())
  const positions = useRef(new Map<string, number>())
  const lastOrder = useRef('')

  // Row tops relative to the board, so a masthead or scroll change doesn't count as movement.
  const measure = useCallback(() => {
    const origin = board.current?.getBoundingClientRect().top ?? 0
    const tops = new Map<string, number>()
    for (const [id, el] of rows.current) tops.set(id, el.getBoundingClientRect().top - origin)
    return tops
  }, [])

  // FLIP: measured after every commit; a row that changes rank slides from its old place to the new one.
  const order = tasks.map((t) => t.id).join('|')
  useLayoutEffect(() => {
    const tops = measure()
    const reordered = lastOrder.current !== '' && lastOrder.current !== order
    lastOrder.current = order
    if (reordered && !reducedMotion()) {
      for (const [id, top] of tops) {
        const before = positions.current.get(id)
        if (before === undefined || Math.abs(before - top) < 2) continue
        rows.current.get(id)?.animate([{ transform: `translateY(${before - top}px)` }, { transform: 'none' }], {
          duration: 520,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        })
      }
    }
    positions.current = tops
  })

  useEffect(() => {
    const onResize = () => {
      positions.current = measure()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [measure])

  const scheduled = tasks.filter((t) => t.intervalDays)
  const nextId = scheduled.find((t) => status(t, log, now) !== 'overdue')?.id
  const free = tasks.filter((t) => !t.intervalDays)
  const ref = (id: string) => (el: HTMLLIElement | null) => {
    if (el) rows.current.set(id, el)
    else {
      rows.current.delete(id)
      positions.current.delete(id)
    }
  }
  const renderRow = (task: Task) => (
    <Row
      key={task.id}
      task={task}
      log={log}
      now={now}
      gone={task === gone?.task}
      onDone={(id, at) => onDone(id, at, id === gone?.task.id ? gone : undefined)}
      onDelete={(deleted) => { setDraft(NO_DRAFT); onDelete(deleted); board.current?.focus() }}
      onRemoveEntry={onRemoveEntry}
      onEdit={(edited, patch) => onEdit(edited, patch, edited === gone?.task ? gone : undefined)}
      open={openId === task.id}
      next={task.id === nextId}
      draft={draft}
      onDraft={setDraft}
      onToggle={() => { setOpenId((id) => (id === task.id ? undefined : task.id)); setDraft(NO_DRAFT) }}
      rowRef={ref(task.id)}
    />
  )

  return (
    <section ref={board} tabIndex={-1} className="board" aria-label="Chores">
      <div className="board__heads" aria-hidden="true">
        <span>Due</span>
        <span>Chore</span>
        <span className="board__head-last">Last done</span>
        <span className="board__head-every">Every</span>
      </div>

      {tasks.length === 0 ? (
        <div className="empty">
          <p className="empty__title">No chores yet.</p>
          <p className="empty__text">Tell lastdone what you did or what to keep track of. Everything stays on this device unless you set up your own storage.</p>
          <ul className="empty__examples">
            {EXAMPLES.map((text) => (
              <li key={text}>
                <button type="button" className="example" onClick={() => onExample(text)}>
                  “{text}”
                </button>
              </li>
            ))}
          </ul>
          <AddChore store={store} onAdd={onAdd} form={newChore} onForm={setNewChore} />
        </div>
      ) : (
        <>
          {scheduled.length > 0 && <ol className="rows">{scheduled.map(renderRow)}</ol>}
          {free.length > 0 && (
            <>
              <h2 className="board__group">No schedule</h2>
              <ol className="rows">{free.map(renderRow)}</ol>
            </>
          )}
          <AddChore store={store} onAdd={onAdd} form={newChore} onForm={setNewChore} />
        </>
      )}
    </section>
  )
}
