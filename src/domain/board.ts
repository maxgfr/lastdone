import { sync } from '../sync/switch'
import { keepStorage, openStorage } from './idb'
import { STORAGE_KEY, Store } from './store'

// Two tabs, or a tab and the installed app: each tells the others when it has written.
const tabs = 'BroadcastChannel' in window ? new BroadcastChannel(STORAGE_KEY) : undefined
export const storage = await openStorage()
let askedToKeep = false
/** The chores of this browser, for the page and for the sync. */
export const store = new Store(storage, (byUser) => {
  tabs?.postMessage('written')
  if (byUser) sync.changed()
  // Once there is something to lose, and once per visit: some browsers ask the user.
  if (!askedToKeep) void keepStorage()
  askedToKeep = true
})
if (tabs) tabs.onmessage = store.sync
