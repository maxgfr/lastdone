import { describe, expect, it } from 'vitest'
import source from '../public/notification-click.js?raw'

type Handler = (event: { notification: { close: () => void }; waitUntil: (work: Promise<unknown>) => void }) => void

/** Taps a notification with these pages open on the origin; returns what came to the front. */
async function tap(urls: string[], scope = 'https://lastdone.maxgfr.fr/') {
  let handler: Handler | undefined
  let front = ''
  new Function('self', source)({
    registration: { scope },
    addEventListener: (_: string, listener: Handler) => (handler = listener),
    clients: {
      matchAll: async () => urls.map((url) => ({ url, focus: async () => (front = `focus ${url}`) })),
      openWindow: async (url: string) => (front = `open ${url}`),
    },
  })
  let work: Promise<unknown> | undefined
  handler!({ notification: { close() {} }, waitUntil: (promise) => (work = promise) })
  await work
  return front
}

describe('a tap on a reminder', () => {
  it('brings the open window to the front, or opens one', async () => {
    expect(await tap(['https://lastdone.maxgfr.fr/'])).toBe('focus https://lastdone.maxgfr.fr/')
    expect(await tap([])).toBe('open https://lastdone.maxgfr.fr/')
  })

  it('brings the board, not a page about the app', async () => {
    const [about, board] = ['https://lastdone.maxgfr.fr/about/', 'https://lastdone.maxgfr.fr/?source=pwa#top']
    expect(await tap([about, board])).toBe(`focus ${board}`)
    expect(await tap([about])).toBe('open https://lastdone.maxgfr.fr/')
  })

  it('never picks another site of the same origin when served from a folder', async () => {
    const folder = 'https://example.com/lastdone/'
    expect(await tap(['https://example.com/tok/', folder], folder)).toBe(`focus ${folder}`)
    expect(await tap(['https://example.com/tok/'], folder)).toBe(`open ${folder}`)
  })
})
