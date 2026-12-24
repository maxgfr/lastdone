import { COPY_PREFIX, STORAGE_KEY, copyKey, type KeyValue } from './store'

// localStorage holds about 5 MB for the whole origin, and the first address of this app shared it
// with other apps. The chore history grows without bound, so it lives in IndexedDB, under a database
// named after the app, and only small settings stay in localStorage.

export const DB_NAME = 'lastdone-data'
const OBJECT_STORE = 'kv'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  const req = factory.open(DB_NAME, 1)
  req.onupgradeneeded = () => req.result.createObjectStore(OBJECT_STORE)
  return request(req)
}

/** Reads `key`, writes what `change` returns for it, all in one transaction. */
function update(db: IDBDatabase, key: string, change: (current: string | null) => Record<string, string>): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OBJECT_STORE, 'readwrite')
    const store = tx.objectStore(OBJECT_STORE)
    let entries: Record<string, string> = {}
    let failure: unknown
    const read = store.get(key)
    read.onsuccess = () => {
      try {
        entries = change(typeof read.result === 'string' ? read.result : null)
        for (const [name, value] of Object.entries(entries)) store.put(value, name)
      } catch (err) {
        failure = err
        tx.abort()
        return
      }
      // Without waiting for the page, which may be closing.
      tx.commit?.()
    }
    tx.oncomplete = () => resolve(entries)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(failure ?? tx.error)
  })
}

const put = (db: IDBDatabase, key: string, value: string) => update(db, key, () => ({ [key]: value }))

/**
 * Moves this app's own keys (data and its backups) out of localStorage. Data found there next to
 * other data in IndexedDB was made while IndexedDB was unavailable: it is set aside as a copy.
 */
async function migrate(db: IDBDatabase, values: Map<string, string>, legacy: Storage | undefined): Promise<boolean> {
  let setAside = false
  if (!legacy) return setAside
  const keys: string[] = []
  for (let i = 0; i < legacy.length; i++) {
    const key = legacy.key(i)
    if (key === STORAGE_KEY || key?.startsWith(COPY_PREFIX)) keys.push(key)
  }
  for (const key of keys) {
    const value = legacy.getItem(key)
    if (value === null) continue
    if (![...values.values()].includes(value)) {
      const target = values.has(key) ? copyKey((k) => values.has(k) || keys.includes(k)) : key
      await put(db, target, value)
      values.set(target, value)
      setAside ||= target !== key
    }
    // Only removed once IndexedDB holds a copy: a failed put leaves localStorage untouched. What a
    // tab still using localStorage wrote meanwhile stays for the next start.
    if (legacy.getItem(key) === value) legacy.removeItem(key)
  }
  return setAside
}

function browserFactory(): IDBFactory | undefined {
  try {
    return globalThis.indexedDB
  } catch {
    // Some browsers throw on the mere access when site data is blocked.
    return undefined
  }
}

function legacyStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

/**
 * Opens the app's IndexedDB storage, migrating data left in localStorage by earlier versions.
 * Reads are served from memory; each write returns the promise of its IndexedDB transaction.
 * Falls back to localStorage, then to memory only, when IndexedDB is unavailable.
 */
export async function openStorage(
  factory: IDBFactory | undefined = browserFactory(),
  legacy: Storage | undefined = legacyStorage(),
): Promise<KeyValue | undefined> {
  if (!factory) return legacy
  let db: IDBDatabase
  const values = new Map<string, string>()
  try {
    db = await openDb(factory)
    const tx = db.transaction(OBJECT_STORE, 'readonly')
    const store = tx.objectStore(OBJECT_STORE)
    const [keys, items] = await Promise.all([request(store.getAllKeys()), request(store.getAll())])
    keys.forEach((key, i) => {
      if (typeof key === 'string' && typeof items[i] === 'string') values.set(key, items[i])
    })
  } catch {
    return legacy
  }
  let setAside = false
  try {
    setAside = await migrate(db, values, legacy)
  } catch {
    // Whatever could not be moved stays in localStorage and is retried on the next start.
    if (!values.has(STORAGE_KEY)) return legacy
  }
  const write = async (key: string, change: (current: string | null) => Record<string, string>) => {
    let written: Record<string, string>
    try {
      written = await update(db, key, change)
    } catch (err) {
      // Browsers close the connection of a page left in the background: open another one.
      if ((err as DOMException | undefined)?.name !== 'InvalidStateError') throw err
      db = await openDb(factory)
      written = await update(db, key, change)
    }
    for (const [name, value] of Object.entries(written)) values.set(name, value)
  }
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => write(key, () => ({ [key]: value })),
    keys: () => [...values.keys()],
    update: write,
    setAside,
  }
}

/** Asks the browser not to evict the history when the disk fills up. */
export async function keepStorage(manager: StorageManager | undefined = globalThis.navigator?.storage) {
  try {
    if (!(await manager?.persisted?.())) await manager?.persist?.()
  } catch {
    // The browser decides; the data stays evictable.
  }
}
