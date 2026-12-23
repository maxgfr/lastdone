// Loaded by the generated service worker: a tap on a reminder brings lastdone to the front.
// Other sites share this origin, so only a window of this one will do.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const home = self.registration.scope
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.url.startsWith(home))
      return open ? open.focus() : self.clients.openWindow(home)
    }),
  )
})
