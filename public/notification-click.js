// Loaded by the generated service worker: a tap on a reminder brings lastdone to the front.
// Only a window on the board itself will do: the scope holds other pages (/about/), and the origin
// can hold other sites.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const home = self.registration.scope
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.url.replace(/(index\.html)?([?#].*)?$/, '') === home)
      return open ? open.focus() : self.clients.openWindow(home)
    }),
  )
})
