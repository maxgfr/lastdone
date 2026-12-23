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

/** Edit distance counting an adjacent swap as one edit ("arosser" vs "arroser"). */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  )
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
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

/** Validates untrusted data (stored or from an imported file). Throws on bad shape. */
export function parseData(raw: unknown): Data {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid format: an object is expected.')
  const { version, tasks, log } = raw as Record<string, unknown>
  if (version !== SCHEMA_VERSION) throw new Error(`Unsupported data version: ${String(version)}.`)
  if (!Array.isArray(tasks) || !Array.isArray(log)) throw new Error('Invalid format: “tasks” and “log” are expected.')
  const parsedTasks = tasks.map((t, i): Task => {
    const task = (t ?? {}) as Record<string, unknown>
    if (typeof task.id !== 'string' || typeof task.name !== 'string' || !task.name.trim()) {
      throw new Error(`Task #${i + 1} is invalid.`)
    }
    const interval = task.intervalDays
    if (interval !== undefined && (typeof interval !== 'number' || !(interval > 0))) {
      throw new Error(`Invalid interval for “${task.name}”.`)
    }
    return {
      id: task.id,
      name: task.name,
      aliases: Array.isArray(task.aliases) ? task.aliases.filter((a): a is string => typeof a === 'string') : [],
      ...(interval !== undefined ? { intervalDays: cleanInterval(interval) } : {}),
      createdAt: isValidDate(task.createdAt) ? task.createdAt : new Date(0).toISOString(),
    }
  })
  const ids = new Set(parsedTasks.map((t) => t.id))
  const parsedLog = log.map((e, i): LogEntry => {
    const entry = (e ?? {}) as Record<string, unknown>
    if (typeof entry.taskId !== 'string' || !ids.has(entry.taskId) || !isValidDate(entry.at)) {
      throw new Error(`Log entry #${i + 1} is invalid.`)
    }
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
  return parseData(raw)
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
  /** Set when stored data could not be read; the raw value is kept under a backup key. */
  readonly loadError?: string

  constructor(
    private storage: KeyValue | undefined = browserStorage(),
    /** Called after each write, to tell the other tabs. */
    private onWritten?: () => void,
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
      if (raw !== null && !this.copies().some((c) => c.text === raw)) this.writeCopy(raw)
      return { raw, data: empty(), error }
    }
  }

  private writeCopy(raw: string) {
    try {
      void this.storage?.setItem(`${COPY_PREFIX}${Date.now()}`, raw)?.catch(() => undefined)
    } catch {
      // Refused: the original is still under its own key.
    }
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

  /** Copies set aside, newest first. */
  copies(): Copy[] {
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
    for (const { apply, keepCopy } of changes) {
      if (keepCopy && data.tasks.length) {
        const text = JSON.stringify(data)
        if (!this.copies().some((c) => c.text === text)) entries[`${COPY_PREFIX}${Date.now()}`] = text
      }
      data = apply(data)
    }
    if (changes.length) entries[STORAGE_KEY] = JSON.stringify(data)
    return {
      entries,
      settle: () => {
        this.unsaved = this.unsaved.filter((change) => !changes.includes(change))
        this.stored = { raw: entries[STORAGE_KEY] ?? raw, data }
        if (changes.length) this.onWritten?.()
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

  updateTask(id: string, patch: { name?: string; intervalDays?: number | null; aliases?: string[] }): Task {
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
    this.commit((data) => ({ ...data, tasks: data.tasks.map((t) => (t.id === id ? patched(t) : t)) }))
    return this.getTask(id) ?? patched(found)
  }

  deleteTask(id: string) {
    this.commit((data) => ({
      ...data,
      tasks: data.tasks.filter((t) => t.id !== id),
      log: data.log.filter((e) => e.taskId !== id),
    }))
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

  /** Removes one log entry (undo of a mistaken "Fait"). */
  removeEntry(entry: LogEntry) {
    this.commit((data) => ({ ...data, log: data.log.filter((e) => e.taskId !== entry.taskId || e.at !== entry.at) }))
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
    const data = parseExport(text)
    this.commit(() => data, true)
  }
}
