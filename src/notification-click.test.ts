import { describe, expect, it } from 'vitest'
import source from '../public/notification-click.js?raw'

type Handler = (event: { notification: { close: () => void }; waitUntil: (work: Promise<unknown>) => void }) => void

/** Taps a notification with these pages open on the origin; returns what came to the front. */
async function tap(urls: string[]) {
  let handler: Handler | undefined
  let front = ''
  const scope = 'https://maxgfr.github.io/lastdone/'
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
  it('brings the open window to the front, never another site of the same origin', async () => {
    expect(await tap(['https://maxgfr.github.io/tok/', 'https://maxgfr.github.io/lastdone/'])).toBe('focus https://maxgfr.github.io/lastdone/')
    expect(await tap(['https://maxgfr.github.io/tok/'])).toBe('open https://maxgfr.github.io/lastdone/')
  })
})
