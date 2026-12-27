/**
 * Whether the chores are also kept on a storage of the user's own (`sync.ts`, localkeep). Nothing
 * else of it is loaded until that is set up, or its panel is opened: without it, lastdone starts
 * and works as if it did not exist.
 */
import { syncSwitch } from 'localkeep/switch'

export const sync = syncSwitch('lastdone', () => import('./sync'))
