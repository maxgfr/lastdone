// Text normalisation and fuzzy matching for task names (FR/EN).
import { MAX_INTERVAL, parseDay } from '../intent/schema'

const STOPWORDS = new Set([
  'le', 'la', 'les', 'l', 'de', 'du', 'des', 'd', 'un', 'une', 'mes', 'mon', 'ma', 'tes', 'ton', 'ta',
  'ses', 'son', 'sa', 'nos', 'notre', 'vos', 'votre', 'leur', 'leurs', 'au', 'aux', 'a', 'et', 'en',
  'pour', 'j', 'ai', 'the', 'an', 'my', 'our', 'of', 'to', 'your', 'his', 'her', 'their', 'some',
])

const SUFFIXES = ['ees', 'ing', 'ee', 'er', 'ed', 'e']

/** Lowercase, strip accents and punctuation (emoji stay: they can be the whole name), collapse whitespace. */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[’']/g, ' ')
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]+/gu, ' ')
    .trim()
}

/** Crude stemmer: drops a plural mark, then verb suffixes until the stem stops changing. */
export function stem(word: string): string {
  let current = /[sx]$/.test(word) && word.length > 4 ? word.slice(0, -1) : word
  for (;;) {
    const suffix = SUFFIXES.find((s) => current.endsWith(s) && current.length - s.length >= 3)
    if (!suffix) return current
    current = current.slice(0, -suffix.length)
  }
}

export function keyTokens(text: string): string[] {
  return normalize(text)
    .split(' ')
    .filter((t) => t && !STOPWORDS.has(t))
    .map(stem)
}

/**
 * Edit distance counting an adjacent swap as one edit ("arosser" vs "arroser"), and a letter
 * replaced by another as two: that is how other words are made ("cats", "rats").
 */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  )
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 2
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, d[i - 2]![j - 2]! + 1)
      d[i]![j] = best
    }
  }
  return d[a.length]![b.length]!
}

function sameToken(a: string, b: string): boolean {
  if (a === b) return true
  return Math.min(a.length, b.length) >= 4 && editDistance(a, b) <= 1
}

/** Highest score of a query holding a word the label does not have. */
const PARTIAL = 0.69

/**
 * Similarity between a query and a task label, in [0, 1].
 * A query whose tokens all appear in the label ("les plantes" vs "arroser les plantes") scores high;
 * otherwise the score is the share of tokens in common.
 */
export function similarity(query: string, label: string): number {
  if (normalize(query) === normalize(label)) return 1
  const q = keyTokens(query)
  const l = keyTokens(label)
  if (q.length === 0 || l.length === 0) return 0
  const common = q.filter((t) => l.some((u) => sameToken(t, u))).length
  if (common === q.length) return 0.7 + 0.3 * (common / l.length)
  // Some words are unknown: always below the score of a query the label covers entirely.
  return Math.min(PARTIAL, common / Math.max(q.length, l.length))
}

/** Turns a past-tense phrase ("arrosé les plantes", "watered the plants") into a task name. */
export function toTaskName(phrase: string): string {
  const words = phrase.trim().replace(/[.!?]+$/, '').split(/\s+/)
  const first = words[0]
  if (!first) return ''
  words[0] = toInfinitive(first)
  const name = words.join(' ')
  return name.charAt(0).toUpperCase() + name.slice(1)
}

const IRREGULAR: Record<string, string> = {
  fait: 'faire', faite: 'faire', pris: 'prendre', mis: 'mettre', sorti: 'sortir', sortie: 'sortir',
  rempli: 'remplir', nourri: 'nourrir', vu: 'voir', did: 'do', done: 'do', took: 'take', fed: 'feed',
  ran: 'run', paid: 'pay', went: 'go', made: 'make', got: 'get', bought: 'buy', swept: 'sweep',
}

function toInfinitive(word: string): string {
  const lower = word.toLowerCase()
  if (IRREGULAR[lower]) return IRREGULAR[lower]
  const fr = lower.match(/^(.{2,})é(e?s?)$/)
  if (fr) return `${fr[1]}er`
  if (lower.endsWith('ied') && lower.length > 4) return `${lower.slice(0, -3)}y`
  if (lower.endsWith('ed') && lower.length > 4) {
    let base = lower.slice(0, -2)
    if (/([b-df-hj-km-np-tv-z])\1$/.test(base) && !/(ll|ss|ff|zz)$/.test(base)) return base.slice(0, -1)
    if (/(v|c|z|ng|at|al|ut|iz)$/.test(base)) base += 'e'
    return base
  }
  return word
}

// Persistence: tasks plus an append-only log, kept in IndexedDB (see ./idb.ts).

export interface Task {
  id: string
  name: string
  aliases: string[]
  intervalDays?: number
  createdAt: string
}

export interface LogEntry {
  taskId: string
  at: string
}

export interface Data {
  version: 1
  tasks: Task[]
  log: LogEntry[]
}

export interface KeyValue {
  getItem(key: string): string | null
  /** Asynchronous backends return a promise; a rejection means the value was not stored. */
  setItem(key: string, value: string): void | Promise<void>
  keys?(): string[]
  /** True when data made while the main storage was unavailable has just been set aside. */
  setAside?: boolean
  /**
   * Writes what `change` returns for the value stored right now, in one step no other tab can
   * come between. Rejects, writing nothing, when `change` throws or the browser refuses.
   */
  update?(key: string, change: (current: string | null) => Record<string, string>): Promise<void>
}

/** Data set aside before an import replaced it, or because it could not be read. */
export interface Copy {
  key: string
  text: string
  savedAt: Date
}

export const STORAGE_KEY = 'lastdone:data'
export const COPY_PREFIX = `${STORAGE_KEY}:backup-`
/** Holds something from the moment a board that could not be read is replaced, until `recovered()`. */
const LOST_KEY = `${STORAGE_KEY}:lost`
/** A free key for a copy made now: two copies can be made in the same millisecond. */
export function copyKey(taken: (key: string) => boolean): string {
  let time = Date.now()
  while (taken(`${COPY_PREFIX}${time}`)) time++
  return `${COPY_PREFIX}${time}`
}
export const NOT_SAVED = 'This browser refused to save (its storage may be full), so the change only lasts until you close the tab.'
const SCHEMA_VERSION = 1

const empty = (): Data => ({ version: SCHEMA_VERSION, tasks: [], log: [] })

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function browserStorage(): KeyValue | undefined {
  try {
    return globalThis.localStorage
  } catch {
    // Access throws when site data is blocked: run in memory only.
    return undefined
  }
}

const cleanInterval = (days: number) => Math.min(MAX_INTERVAL, Math.max(1, Math.round(days)))

function isValidDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

/** False for a day the calendar does not have (February 30), which Date.parse turns into another. */
const isRealDay = (value: string) => !/^\d{4}-\d{2}-\d{2}/.test(value) || parseDay(value.slice(0, 10)) !== undefined

/**
 * Validates untrusted data (stored or from an imported file). Throws on bad shape.
 * `strict` is for files: what is already saved here is never refused for a check added since.
 */
export function parseData(raw: unknown, strict = false): Data {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid format: an object is expected.')
  const { version, tasks, log } = raw as Record<string, unknown>
  if (version !== SCHEMA_VERSION) throw new Error(`Unsupported data version: ${String(version)}.`)
  if (!Array.isArray(tasks) || !Array.isArray(log)) throw new Error('Invalid format: “tasks” and “log” are expected.')
  const given = new Set(tasks.map((t) => (t as { id?: unknown } | null)?.id))
  const ids = new Set<string>()
  const parsedTasks = tasks.map((t, i): Task => {
    const task = (t ?? {}) as Record<string, unknown>
    if (typeof task.id !== 'string' || typeof task.name !== 'string' || !task.name.trim()) {
      throw new Error(`Task #${i + 1} is invalid.`)
    }
    const interval = task.intervalDays
    if (interval !== undefined && (typeof interval !== 'number' || !(interval > 0))) {
      throw new Error(`Invalid interval for “${task.name}”.`)
    }
    // Two chores under one id would be deleted together: the second gets its own, always the same.
    let id = task.id
    for (let n = 2; ids.has(id) || (id !== task.id && given.has(id)); n++) id = `${task.id}-${n}`
    ids.add(id)
    return {
      id,
      name: task.name,
      aliases: Array.isArray(task.aliases) ? task.aliases.filter((a): a is string => typeof a === 'string') : [],
      ...(interval !== undefined ? { intervalDays: cleanInterval(interval) } : {}),
      createdAt: isValidDate(task.createdAt) ? task.createdAt : new Date(0).toISOString(),
    }
  })
  const parsedLog = log.map((e, i): LogEntry => {
    const entry = (e ?? {}) as Record<string, unknown>
    if (typeof entry.taskId !== 'string' || !ids.has(entry.taskId) || !isValidDate(entry.at)) {
      throw new Error(`Log entry #${i + 1} is invalid.`)
    }
    if (strict && !isRealDay(entry.at)) throw new Error(`Log entry #${i + 1} has a date that does not exist: ${entry.at}.`)
    // Entries are compared as text, so every date has to be written the same way.
    return { taskId: entry.taskId, at: (parseDay(entry.at) ?? new Date(entry.at)).toISOString() }
  })
  return { version: SCHEMA_VERSION, tasks: parsedTasks, log: parsedLog }
}

/** Reads an export. Throws when the text is not one. */
export function parseExport(text: string): Data {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('The file is not valid JSON.')
  }
  return parseData(raw, true)
}

/** Whether two states of a chore say the same thing. */
const sameTask = (a: Task, b: Task) =>
  a.name === b.name && a.intervalDays === b.intervalDays && a.aliases.join('\n') === b.aliases.join('\n')

/**
 * Whether two chores under one id are the same chore: a file written by hand can give the id of one
 * to another. Told by when they were made or, when a file did not say it, by a name in common.
 */
export function sameChore(a: Task, b: Task): boolean {
  const [madeA, madeB] = [Date.parse(a.createdAt), Date.parse(b.createdAt)]
  if (madeA && madeB) return madeA === madeB
  const names = new Set([a.name, ...a.aliases].map(normalize))
  return [b.name, ...b.aliases].some((name) => names.has(normalize(name)))
}

/** A chore that is no longer on the board, with its history. */
export interface Deleted {
  task: Task
  entries: LogEntry[]
}

export interface TaskPatch {
  name?: string
  /** null removes the schedule. */
  intervalDays?: number | null
  aliases?: string[]
}

interface Change {
  /** Must give the same result when applied twice: a change can meet data that already holds it. */
  apply: (data: Data) => Data
  /** Set aside what was there before. */
  keepCopy?: boolean
}

export class Store {
  private data: Data
  private listeners = new Set<() => void>()
  /** What storage held when this tab last read or wrote it. */
  private stored: { raw: string | null; data: Data }
  /** Changes made here that storage does not hold yet. */
  private unsaved: Change[] = []
  /** Set when stored data could not be read; the raw value stays, and is copied before it is replaced. */
  readonly loadError?: string
  /** Stored data this version cannot read. */
  private unreadable?: { text: string; since: Date }

  constructor(
    private storage: KeyValue | undefined = browserStorage(),
    /** Called after each write, to tell the other tabs. `byUser` is false for what a sync brought. */
    private onWritten?: (byUser: boolean) => void,
  ) {
    const { raw, data, error } = this.load()
    this.data = data
    this.stored = { raw, data }
    if (error) this.loadError = error
  }

  private load(): { raw: string | null; data: Data; error?: string } {
    let raw: string | null = null
    try {
      raw = this.storage?.getItem(STORAGE_KEY) ?? null
      if (raw === null) return { raw, data: empty() }
      return { raw, data: parseData(JSON.parse(raw)) }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      // Until the next change the unreadable value stays in place, so each start meets it again.
      if (raw !== null) {
        if (!this.isCopied(raw)) this.writeCopy(raw)
        this.unreadable = { text: raw, since: new Date() }
      }
      return { raw, data: empty(), error }
    }
  }

  private writeCopy(raw: string) {
    try {
      void this.storage?.setItem(copyKey((key) => this.storage?.getItem(key) != null), raw)?.catch(() => undefined)
    } catch {
      // Refused: the original is still under its own key, and merge() copies it before replacing it.
    }
  }

  private isCopied(text: string): boolean {
    return this.keptCopies().some((c) => c.text === text)
  }

  private pending: Promise<boolean> = Promise.resolve(true)

  /** False when the browser refused the write synchronously (quota, private mode). */
  lastSaveOk = true

  /** True while a change made in this tab is not in storage. */
  notSaved = false

  /** Resolves to whether the last change actually reached storage, asynchronous backends included. */
  saved(): Promise<boolean> {
    return this.pending
  }

  /** Copies set aside, newest first; unreadable data that could not be copied is one of them. */
  copies(): Copy[] {
    const kept = this.keptCopies()
    if (!this.unreadable || kept.some((c) => c.text === this.unreadable?.text)) return kept
    return [{ key: STORAGE_KEY, text: this.unreadable.text, savedAt: this.unreadable.since }, ...kept]
  }

  private keptCopies(): Copy[] {
    const storage = this.storage as (KeyValue & Partial<Storage>) | undefined
    if (!storage) return []
    const keys =
      typeof storage.keys === 'function' ? storage.keys() : Array.from({ length: storage.length ?? 0 }, (_, i) => storage.key?.(i) ?? '')
    return keys
      .filter((key) => key.startsWith(COPY_PREFIX))
      .map((key) => ({ key, text: storage.getItem(key) ?? '', savedAt: new Date(Number(key.slice(COPY_PREFIX.length))) }))
      .sort((a, b) => b.savedAt.getTime() - a.savedAt.getTime())
  }

  /** Puts the unsaved changes on top of what is stored now, which another tab may have changed. */
  private merge(raw: string | null): { entries: Record<string, string>; settle: () => void } {
    const elsewhere = raw !== null && raw !== this.stored.raw
    let data = elsewhere ? parseData(JSON.parse(raw)) : this.stored.data
    const entries: Record<string, string> = {}
    const changes = [...this.unsaved]
    // Written with the change, before it: refused together, so nothing is replaced without its copy.
    const setAside = (text: string) => {
      if (!this.isCopied(text)) entries[copyKey((key) => key in entries || this.storage?.getItem(key) != null)] = text
    }
    if (changes.length && raw !== null && raw === this.unreadable?.text) {
      setAside(raw)
      if (this.storage?.update) entries[LOST_KEY] = new Date().toISOString()
    }
    for (const { apply, keepCopy } of changes) {
      if (keepCopy && data.tasks.length) setAside(JSON.stringify(data))
      data = apply(data)
    }
    if (changes.length) entries[STORAGE_KEY] = JSON.stringify(data)
    return {
      entries,
      settle: () => {
        this.unsaved = this.unsaved.filter((change) => !changes.includes(change))
        this.stored = { raw: entries[STORAGE_KEY] ?? raw, data }
        if (changes.length) this.onWritten?.(true)
        if (elsewhere) this.data = this.unsaved.reduce((d, change) => change.apply(d), data)
        this.setNotSaved(false, elsewhere)
      },
    }
  }

  private setNotSaved(notSaved: boolean, changed = false) {
    if (notSaved === this.notSaved && !changed) return
    this.notSaved = notSaved
    this.notify()
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }

  /** Writes the unsaved changes, and takes in what other tabs wrote. Also the way to try again. */
  sync = () => {
    const storage = this.storage
    this.lastSaveOk = true
    try {
      if (!storage) throw new Error('No storage')
      let settle = () => {}
      let written: Promise<unknown> | undefined
      const change = (raw: string | null) => {
        const merged = this.merge(raw)
        settle = merged.settle
        return merged.entries
      }
      if (typeof storage.update === 'function') written = storage.update(STORAGE_KEY, change)
      else {
        const writes = Object.entries(change(storage.getItem(STORAGE_KEY))).map(([key, value]) => storage.setItem(key, value))
        if (writes.some(Boolean)) written = Promise.all(writes)
      }
      if (!written) {
        this.pending = Promise.resolve(true)
        settle()
        return
      }
      this.pending = written.then(
        () => {
          settle()
          return true
        },
        () => {
          this.setNotSaved(this.unsaved.length > 0)
          return false
        },
      )
    } catch {
      this.lastSaveOk = false
      this.pending = Promise.resolve(false)
      this.setNotSaved(this.unsaved.length > 0)
    }
  }

  /**
   * For the sync: gives `change` what is stored right now, all that was changed here included, and
   * stores what it returns. Rejects when the data cannot be read or written: a sync that took an
   * unreadable board for an empty one would delete it everywhere.
   */
  async exchange(change: (stored: Data) => Data | undefined): Promise<void> {
    const { storage } = this
    // What replaces the main storage for a time does not hold the chores that are in it.
    if (typeof storage?.update !== 'function') throw new Error('this browser did not open its main storage: reload the page')
    this.sync()
    if (!(await this.saved())) throw new Error('this browser refused to save the last changes')
    let written = false
    await storage.update(STORAGE_KEY, (raw) => {
      const next = change(raw === null ? empty() : parseData(JSON.parse(raw)))
      written = next !== undefined
      const entries: Record<string, string> = {}
      if (next) entries[STORAGE_KEY] = JSON.stringify(next)
      return entries
    })
    if (!written) return
    this.onWritten?.(false)
    this.sync()
    await this.saved()
  }

  /**
   * For the sync: whether the board had to start again, in any tab, because the stored one could not
   * be read. Asked after reading the board: the two are written together.
   */
  async hasLost(): Promise<boolean> {
    let lost = false
    await this.storage?.update?.(LOST_KEY, (since) => {
      lost = Boolean(since)
      return {}
    })
    return lost
  }

  /** What was lost will come back from elsewhere: from now on, what is not here was deleted. */
  async recovered(): Promise<void> {
    await this.storage?.update?.(LOST_KEY, () => ({ [LOST_KEY]: '' }))
  }

  private commit(apply: Change['apply'], keepCopy = false) {
    this.data = apply(this.data)
    this.unsaved.push({ apply, keepCopy })
    this.sync()
    this.notify()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Immutable snapshot, stable between changes (for useSyncExternalStore). */
  getSnapshot = (): Data => this.data

  get tasks(): Task[] {
    return this.data.tasks
  }

  get log(): LogEntry[] {
    return this.data.log
  }

  getTask(id: string): Task | undefined {
    return this.data.tasks.find((t) => t.id === id)
  }

  addTask(input: { name: string; intervalDays?: number; aliases?: string[] }, now = new Date()): Task {
    const name = input.name.trim()
    if (!name) throw new Error('The task name is empty.')
    const task: Task = {
      id: newId(),
      name,
      aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
      ...(input.intervalDays ? { intervalDays: cleanInterval(input.intervalDays) } : {}),
      createdAt: now.toISOString(),
    }
    this.restoreTask(task, [])
    return task
  }

  /** Puts a deleted task back with its history. */
  restoreTask(task: Task, entries: LogEntry[]) {
    this.commit((data) =>
      data.tasks.some((t) => t.id === task.id) ? data : { ...data, tasks: [...data.tasks, task], log: [...data.log, ...entries] },
    )
  }

  /** Undo of addTask and restoreTask: takes the chore out again, unless it has been changed or done since. */
  removeNew(created: Task, entries: LogEntry[] = []) {
    const dates = (log: LogEntry[]) => log.filter((e) => e.taskId === created.id).map((e) => e.at).sort().join()
    this.commit((data) => {
      const task = data.tasks.find((t) => t.id === created.id)
      if (!task || !sameTask(task, created) || dates(data.log) !== dates(entries)) return data
      return { ...data, tasks: data.tasks.filter((t) => t !== task), log: data.log.filter((e) => e.taskId !== created.id) }
    })
  }

  updateTask(id: string, patch: TaskPatch): Task {
    return this.editTask(id, patch).task
  }

  /** Changes a chore. `undo` puts back only what this change replaced, and only where nothing has replaced it since. */
  editTask(id: string, patch: TaskPatch): { task: Task; undo: () => void } {
    const found = this.getTask(id)
    if (!found) throw new Error('Task not found.')
    const patched = (current: Task): Task => {
      const next: Task = { ...current }
      if (patch.name !== undefined && patch.name.trim()) next.name = patch.name.trim()
      if (patch.aliases) next.aliases = patch.aliases
      if (patch.intervalDays === null) delete next.intervalDays
      else if (patch.intervalDays !== undefined) next.intervalDays = cleanInterval(patch.intervalDays)
      return next
    }
    const edit = (change: (current: Task) => Task) =>
      this.commit((data) => ({ ...data, tasks: data.tasks.map((t) => (t.id === id ? change(t) : t)) }))
    // Taken from the data the change really met, which another tab may have written.
    let before = found
    edit((current) => {
      const next = patched(current)
      if (!sameTask(current, next)) before = current
      return next
    })
    const undo = () => {
      const was = before
      const made = patched(was)
      edit((current) => {
        if (!sameChore(current, made)) return current
        const next: Task = { ...current }
        if (current.name === made.name) next.name = was.name
        if (current.aliases.join('\n') === made.aliases.join('\n')) next.aliases = was.aliases
        if (current.intervalDays === made.intervalDays) {
          if (was.intervalDays === undefined) delete next.intervalDays
          else next.intervalDays = was.intervalDays
        }
        return next
      })
    }
    return { task: this.getTask(id) ?? patched(found), undo }
  }

  /** Deletes a chore and its history. Returns the undo, which brings back all that was really deleted. */
  deleteTask(id: string): () => void {
    let deleted: Deleted | undefined
    this.commit((data) => {
      const task = data.tasks.find((t) => t.id === id)
      if (!task) return data
      deleted = { task, entries: data.log.filter((e) => e.taskId === id) }
      return { ...data, tasks: data.tasks.filter((t) => t.id !== id), log: data.log.filter((e) => e.taskId !== id) }
    })
    return () => {
      if (deleted) this.restoreTask(deleted.task, deleted.entries)
    }
  }

  /** Logs a task once per instant: the same past day given twice is one entry. */
  logDone(taskId: string, at = new Date()): LogEntry {
    if (!this.getTask(taskId)) throw new Error('Task not found.')
    const entry: LogEntry = { taskId, at: at.toISOString() }
    this.commit((data) =>
      // The task may be gone by now, deleted in another tab.
      !data.tasks.some((t) => t.id === taskId) || data.log.some((e) => e.taskId === taskId && e.at === entry.at)
        ? data
        : { ...data, log: [...data.log, entry] },
    )
    return entry
  }

  /**
   * Removes one log entry, and only one: earlier versions could log the same day twice.
   * Returns the undo. Neither does anything once a sync or an import gave the id to another chore
   * than `task`.
   */
  removeEntry(entry: LogEntry, task = this.getTask(entry.taskId)): () => void {
    const isThere = (data: Data) => data.tasks.some((t) => t.id === entry.taskId && (!task || sameChore(t, task)))
    const same = (e: LogEntry) => e.taskId === entry.taskId && e.at === entry.at
    const count = (log: LogEntry[]) => log.filter(same).length
    // Counted, so that the change met twice removes one entry all the same.
    const before = count(this.data.log)
    this.commit((data) => {
      const at = isThere(data) && count(data.log) >= before ? data.log.findLastIndex(same) : -1
      return at < 0 ? data : { ...data, log: data.log.filter((_, i) => i !== at) }
    })
    return () =>
      this.commit((data) =>
        count(data.log) < before && isThere(data) ? { ...data, log: [...data.log, entry] } : data,
      )
  }

  /** Entries for one task, newest first. */
  history(taskId: string): LogEntry[] {
    return this.data.log.filter((e) => e.taskId === taskId).sort((a, b) => b.at.localeCompare(a.at))
  }

  /** Best task for a free-text name, matching the name and aliases loosely. */
  findTask(query: string, threshold = 0.6): Task | undefined {
    let best: { task: Task; score: number } | undefined
    for (const task of this.data.tasks) {
      const score = Math.max(...[task.name, ...task.aliases].map((label) => similarity(query, label)))
      if (score >= threshold && (!best || score > best.score)) best = { task, score }
    }
    return best?.task
  }

  exportJSON(): string {
    return JSON.stringify(this.data, null, 2)
  }

  /**
   * Replaces all data with the content of an export, after setting the current data aside.
   * Throws without touching anything if invalid.
   */
  importJSON(text: string) {
    const file = parseExport(text)
    // An id that is another chore here: on the other devices, the two would be taken for one.
    const taken = file.tasks.filter((task) => this.data.tasks.some((t) => t.id === task.id && !sameChore(t, task)))
    const ids = new Map(taken.map(({ id }) => [id, newId()]))
    const idOf = (id: string) => ids.get(id) ?? id
    const data: Data = {
      ...file,
      tasks: file.tasks.map((task) => ({ ...task, id: idOf(task.id) })),
      log: file.log.map((entry) => ({ ...entry, taskId: idOf(entry.taskId) })),
    }
    this.commit(() => data, true)
  }
}
