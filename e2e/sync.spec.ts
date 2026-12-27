/**
 * The chores on a storage of the user's own (localkeep, on a GitHub repository in memory). What must
 * hold: nothing is lost, nothing is asked of the network while it is off, and nothing readable
 * leaves the device.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import {
  connectGithub,
  copySetupCode,
  enterSetupCode,
  eraseBrowserData,
  expectConnected,
  fakeGithub,
  panel,
  requestsOutside,
  serveGithub,
  syncNow,
  type FakeGithub,
} from './fake-github.ts'

// A service worker hides the requests from the fake.
test.use({ serviceWorkers: 'block', timezoneId: 'Europe/Paris' })

/** What the version before this one stored, written by its own build. */
const BEFORE = JSON.parse(readFileSync(new URL('fixtures/storage-before-sync.json', import.meta.url), 'utf8')) as Record<string, string>
const FILE = 'localkeep/lastdone.lk'
const NOW = new Date('2026-12-28T12:00:00+01:00')

let github: FakeGithub
/** A browser of its own, at the time of the test. Its sentences never start the download of a model. */
async function prepare(context: BrowserContext) {
  await serveGithub(context, github)
  await context.clock.install({ time: NOW })
  await context.addInitScript(() => localStorage.setItem('lastdone:ai-declined', '1'))
}
test.beforeEach(async ({ context }) => {
  github = fakeGithub()
  await prepare(context)
})

/** The app with what the version before had stored. */
async function openBefore(page: Page) {
  await page.goto('/robots.txt')
  await page.evaluate(
    (entries) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('lastdone-data', 1)
        request.onupgradeneeded = () => request.result.createObjectStore('kv')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const tx = request.result.transaction('kv', 'readwrite')
          for (const [key, value] of Object.entries(entries)) tx.objectStore('kv').put(value, key)
          tx.oncomplete = () => {
            request.result.close()
            resolve()
          }
        }
      }),
    BEFORE,
  )
  await page.goto('/')
}

const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const request = indexedDB.open('lastdone-data', 1)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const kv = request.result.transaction('kv').objectStore('kv')
          const keys = kv.getAllKeys()
          const values = kv.getAll()
          values.onsuccess = () => {
            request.result.close()
            resolve(Object.fromEntries(keys.result.map((key, i) => [String(key), values.result[i]])))
          }
        }
      }),
  )

const chore = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const row = (page: Page, name: string) => page.getByRole('listitem').filter({ has: chore(page, name) })
const history = (page: Page, name: string) => row(page, name).getByRole('region', { name: 'History' }).getByRole('listitem')

async function toBoard(page: Page) {
  const back = page.getByRole('button', { name: 'Back to the board' })
  if (await back.isVisible()) await back.click()
}
async function openPanel(page: Page) {
  const settings = page.getByRole('button', { name: 'Settings' })
  if (await settings.isVisible()) await settings.click()
  const open = page.getByRole('button', { name: 'Set up your storage' })
  await expect(open.or(panel(page))).toBeVisible()
  if (await open.isVisible()) await open.click()
  await expect(panel(page)).toBeVisible()
}
async function sync(page: Page) {
  await openPanel(page)
  await syncNow(page)
  await expect(panel(page).getByRole('alert')).toBeEmpty()
}
async function connect(page: Page) {
  await openPanel(page)
  await connectGithub(page)
  await expectConnected(page)
}

/** Another browser that reaches the same storage, with what `page` has. */
async function secondDevice(browser: Browser, page: Page, before?: (phone: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL!, serviceWorkers: 'block', timezoneId: 'Europe/Paris' })
  await prepare(context)
  const phone = await context.newPage()
  await phone.goto('/')
  await before?.(phone)
  await openPanel(phone)
  await openPanel(page)
  await enterSetupCode(phone, await copySetupCode(page))
  await expectConnected(phone)
  return phone
}

async function say(page: Page, sentence: string) {
  await toBoard(page)
  await page.getByLabel('Say what you did').fill(sentence)
  await page.getByRole('button', { name: 'Log', exact: true }).click()
  await expect(page.getByLabel('Say what you did')).toHaveValue('')
}

async function remove(page: Page, name: string) {
  await toBoard(page)
  await chore(page, name).click()
  await row(page, name).getByRole('button', { name: 'Delete chore…' }).click()
  await row(page, name).getByRole('button', { name: /^Delete with/ }).click()
  await expect(chore(page, name)).toHaveCount(0)
}

/** What the fixture holds, on screen. */
async function expectEverything(page: Page) {
  await toBoard(page)
  await expect(row(page, 'Water the plants')).toContainText('every 5 days')
  await expect(row(page, 'Change the sheets')).toContainText('every 2 weeks')
  await expect(row(page, 'coffee machine')).toContainText('No schedule')
  await chore(page, 'Water the plants').click()
  await expect(history(page, 'Water the plants')).toHaveText([/Dec 6/, /Dec 1/])
  await chore(page, 'Water the plants').click()
  // Its first name still works.
  await say(page, 'When did I last descale the kettle?')
  await expect(page.getByText('“coffee machine”: last done 9 days ago')).toBeVisible()
}

test('off, nothing is asked of the network nor loaded, Settings included', async ({ page, context, baseURL }) => {
  const outside = requestsOutside(context, baseURL!)
  const loaded: string[] = []
  context.on('request', (request) => loaded.push(request.url()))
  await openBefore(page)
  await say(page, 'I watered the plants')
  await expect(page.getByText('Logged: “Water the plants” done today')).toBeVisible()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('button', { name: 'Set up your storage' })).toBeVisible()
  expect(loaded.filter((url) => /localkeep|\/sync-|pqbox/.test(url))).toEqual([])
  expect((await page.evaluate(() => indexedDB.databases())).map(({ name }) => name)).toEqual(['lastdone-data'])

  await openPanel(page)
  await expect(panel(page).getByText(/^Off\./)).toBeVisible()
  expect(outside).toEqual([])
})

test('what the version before stored opens, and stays as it was', async ({ page }) => {
  await openBefore(page)
  await expectEverything(page)
  await page.reload()
  await expectEverything(page)
  expect(await stored(page)).toEqual(BEFORE)
})

test('erased with the browser’s data, everything comes back with the setup code', async ({ page }) => {
  await openBefore(page)
  await connect(page)
  const code = await copySetupCode(page)
  expect(github.files.get(FILE)!.bytes.toString('latin1')).not.toMatch(/plants|sheets|coffee/)

  await page.goto('/robots.txt')
  await eraseBrowserData(page)
  await page.goto('/')
  await expect(page.getByText('No chores yet.')).toBeVisible()
  await openPanel(page)
  await enterSetupCode(page, code)
  await expectConnected(page)
  await expectEverything(page)

  // After a reload it goes on by itself, Settings closed.
  await page.reload()
  const { sha } = github.files.get(FILE)!
  await say(page, 'I watered the plants')
  await page.clock.runFor(60_000)
  await expect.poll(() => github.files.get(FILE)!.sha).not.toBe(sha)
})

test('two devices that changed the same chore keep both changes', async ({ page, browser }) => {
  await openBefore(page)
  await connect(page)
  const phone = await secondDevice(browser, page)
  await say(page, 'I watered the plants')
  await say(phone, 'I watered the plants yesterday')
  await say(phone, 'Water the plants every 9 days')
  await expect(row(phone, 'Water the plants')).toContainText('every 9 days')
  await remove(phone, 'Change the sheets')

  await sync(page)
  await sync(phone)
  await sync(page)
  for (const device of [page, phone]) {
    await toBoard(device)
    await expect(chore(device, 'Change the sheets')).toHaveCount(0)
    await expect(row(device, 'Water the plants')).toContainText('every 9 days')
    await chore(device, 'Water the plants').click()
    await expect(history(device, 'Water the plants')).toHaveText([/Dec 28/, /Dec 27/, /Dec 6/, /Dec 1/])
  }
  await phone.context().close()
})

test('two devices that had a board each keep both', async ({ page, browser }) => {
  await openBefore(page)
  await connect(page)
  const phone = await secondDevice(browser, page, (other) => say(other, 'Remind me to mop the floor every 7 days'))
  await sync(page)
  for (const device of [page, phone]) {
    await expectEverything(device)
    await expect(chore(device, 'Mop the floor')).toBeVisible()
  }
  await phone.context().close()
})

async function rename(page: Page, name: string, to: string) {
  await toBoard(page)
  await chore(page, name).click()
  await row(page, name).getByLabel('Name').fill(to)
  await row(page, name).getByRole('button', { name: 'Save' }).click()
  await expect(chore(page, to)).toBeVisible()
}

test('a chore renamed on both devices shows one name, and the panel holds the other', async ({ page, browser }) => {
  await openBefore(page)
  await connect(page)
  const phone = await secondDevice(browser, page)
  await rename(page, 'Water the plants', 'Water the balcony')
  await rename(phone, 'Water the plants', 'Water the garden')
  await sync(page)
  await sync(phone)
  await sync(page)
  const shown: string[] = []
  for (const device of [page, phone]) {
    // Which one is not the most recent: nothing here says when a chore was changed.
    await expect(panel(device).getByText('One version shows on your board; here is the other.')).toBeVisible()
    await toBoard(device)
    shown.push(...(await device.getByRole('button', { name: /^Water the (balcony|garden)$/ }).allTextContents()))
  }
  expect(shown).toHaveLength(2)
  expect(shown[0]).toBe(shown[1])
  await phone.context().close()
})

/** What another device did comes by itself, coming back to the page. */
async function comeBack(page: Page) {
  const { length } = github.calls
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  // It leaves a minute between two syncs that nobody asked for.
  await expect
    .poll(async () => {
      if (github.calls.length === length) await page.clock.runFor(10_000)
      return github.calls.length
    })
    .toBeGreaterThan(length)
}

test('what is being written stays when the chore changes or goes elsewhere', async ({ page, browser }) => {
  await openBefore(page)
  await connect(page)
  const phone = await secondDevice(browser, page)
  await toBoard(page)
  await chore(page, 'Water the plants').click()
  const name = row(page, 'Water the plants').getByLabel('Name')
  await name.fill('Water the balcony')

  // Without a schedule, the chore goes to another part of the board.
  await toBoard(phone)
  await chore(phone, 'Water the plants').click()
  await row(phone, 'Water the plants').getByLabel(/^Every/).fill('')
  await row(phone, 'Water the plants').getByRole('button', { name: 'Save' }).click()
  await sync(phone)
  await comeBack(page)
  await expect(row(page, 'Water the plants').locator('.row__every')).toContainText('No schedule')
  await expect(name).toHaveValue('Water the balcony')
  await expect(name).toBeFocused()

  // Deleted, it only stays on screen: the others do not get it back unless it is saved.
  await remove(phone, 'Water the plants')
  await sync(phone)
  await comeBack(page)
  await expect(row(page, 'Water the plants')).toContainText('This chore has been deleted.')
  await expect(name).toHaveValue('Water the balcony')
  await expect(name).toBeFocused()
  await sync(phone)
  await toBoard(phone)
  await expect(chore(phone, 'Water the plants')).toHaveCount(0)
  await row(page, 'Water the plants').getByRole('button', { name: 'Save' }).click()
  await sync(page)
  await sync(phone)
  for (const device of [page, phone]) {
    await toBoard(device)
    await expect(row(device, 'Water the balcony')).toContainText('No schedule')
    await chore(device, 'Water the balcony').click()
    await expect(history(device, 'Water the balcony')).toHaveText([/Dec 6/, /Dec 1/])
  }
  await phone.context().close()
})

test('the first chores to come leave the one being added as it is', async ({ page, browser }) => {
  await page.goto('/')
  await connect(page)
  const phone = await secondDevice(browser, page)
  await toBoard(page)
  await page.getByRole('button', { name: 'Add a chore' }).click()
  await page.getByLabel('Chore', { exact: true }).fill('Mop the fl')
  await say(phone, 'Remind me to water the plants every 5 days')
  await sync(phone)
  await comeBack(page)
  await expect(chore(page, 'Water the plants')).toBeVisible()
  await expect(page.getByLabel('Chore', { exact: true })).toHaveValue('Mop the fl')
  await phone.context().close()
})

test('a file imported over newer chores replaces them everywhere, and its copy puts them back', async ({ page, browser }) => {
  await openBefore(page)
  await connect(page)
  const phone = await secondDevice(browser, page)
  await say(page, 'Remind me to mop the floor every 7 days')
  await sync(page)
  await sync(phone)
  await page.getByLabel('Import a lastdone export').setInputFiles({
    name: 'lastdone.json',
    mimeType: 'application/json',
    buffer: Buffer.from(BEFORE['lastdone:data']!),
  })
  await expect(page.getByText('The devices that share your storage follow at their next sync')).toBeVisible()
  await page.getByRole('button', { name: 'Replace my data' }).click()
  await sync(page)
  await sync(phone)
  await toBoard(phone)
  await expect(chore(phone, 'Mop the floor')).toHaveCount(0)

  await page.getByRole('button', { name: /^Restore the copy/ }).click()
  await page.getByRole('button', { name: 'Replace my data' }).click()
  await sync(page)
  await sync(phone)
  for (const device of [page, phone]) {
    await expectEverything(device)
    await expect(chore(device, 'Mop the floor')).toBeVisible()
  }
  await phone.context().close()
})

test('two tabs, one of them open since before the setup, send what each one changes', async ({ page, context, browser }) => {
  await openBefore(page)
  const other = await context.newPage()
  await other.goto('/')
  await connect(page)
  await say(other, 'I watered the plants')
  await toBoard(page)
  await chore(page, 'Water the plants').click()
  await expect(history(page, 'Water the plants')).toHaveCount(3)
  await other.clock.runFor(60_000)
  await sync(page)
  const phone = await secondDevice(browser, page)
  await toBoard(phone)
  await chore(phone, 'Water the plants').click()
  await expect(history(phone, 'Water the plants')).toHaveCount(3)

  // And a sync of one tab shows in the other.
  await say(phone, 'Remind me to mop the floor every 7 days')
  await sync(phone)
  await sync(page)
  await expect(chore(other, 'Mop the floor')).toBeVisible()
  await phone.context().close()
})

test('a chore deleted in another tab stays on screen only while something is written in it', async ({ page, context }) => {
  await openBefore(page)
  const other = await context.newPage()
  await other.goto('/')
  await chore(page, 'Water the plants').click()
  const name = row(page, 'Water the plants').getByLabel('Name')
  await name.fill('Water the balcony')
  await remove(other, 'Water the plants')
  await expect(row(page, 'Water the plants')).toContainText('This chore has been deleted.')
  await name.fill('Water the plants')
  await expect(chore(page, 'Water the plants')).toHaveCount(0)

  // A date being written puts it back too, with its history.
  await chore(page, 'coffee machine').click()
  await row(page, 'coffee machine').getByLabel('Done on another day').fill('2026-12-24')
  await remove(other, 'coffee machine')
  await expect(row(page, 'coffee machine')).toContainText('This chore has been deleted.')
  await row(page, 'coffee machine').getByRole('button', { name: 'Log it' }).click()
  await expect(history(other, 'coffee machine')).toHaveText([/Dec 24/, /Dec 19/])
  await expect(history(page, 'coffee machine')).toHaveText([/Dec 24/, /Dec 19/])

  // Undone, it is deleted again, as it was.
  await page.getByRole('button', { name: 'Undo' }).click()
  for (const tab of [page, other]) await expect(chore(tab, 'coffee machine')).toHaveCount(0)
})

test('a schedule written after another tab changed it is saved, even back to the first one', async ({ page, context }) => {
  await openBefore(page)
  const other = await context.newPage()
  await other.goto('/')
  await chore(page, 'Water the plants').click()
  await row(page, 'Water the plants').getByLabel('Name').fill('Water the balcony')
  await say(other, 'Water the plants every 9 days')
  const every = row(page, 'Water the plants').getByLabel(/^Every/)
  await expect(every).toHaveValue('9')
  await every.fill('5')
  await row(page, 'Water the plants').getByRole('button', { name: 'Save' }).click()
  await expect(row(page, 'Water the balcony')).toContainText('every 5 days')
})

test('off, the service worker asks nothing outside, and keeps the encryption from its first use on', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, serviceWorkers: 'allow' })
  const outside = requestsOutside(context, baseURL!)
  const page = await context.newPage()
  await page.goto('/')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  expect(outside).toEqual([])
  const encryption = readdirSync(new URL('../dist/assets', import.meta.url)).find((name) => name.startsWith('pqbox-'))!
  const kept = () => page.evaluate(() => caches.has('pqbox'))
  expect(await kept()).toBe(false)
  const use = () => page.evaluate((url) => import(url).then(() => true), `/assets/${encryption}`)
  expect(await use()).toBe(true)
  await expect.poll(kept).toBe(true)
  await context.setOffline(true)
  await page.reload()
  expect(await use()).toBe(true)
  await context.close()
})
