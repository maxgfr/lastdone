import '@fontsource/barlow/400.css'
import '@fontsource/barlow/500.css'
import '@fontsource/barlow/600.css'
import '@fontsource/barlow-semi-condensed/500.css'
import '@fontsource/barlow-semi-condensed/600.css'
import '@fontsource/barlow-semi-condensed/700.css'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { App } from './App'
import { sync } from './sync/switch'

const root = createRoot(document.getElementById('root')!)
const render = (onUpdate?: () => void) =>
  root.render(
    <StrictMode>
      <App onUpdate={onUpdate} />
    </StrictMode>,
  )

// A new version waits for a tap: reloading by itself would wipe a sentence being typed.
const update = registerSW({ immediate: true, onNeedRefresh: () => render(() => void update()) })
render()

// Offline before it was ever cached: the next change, or Settings, tries again.
if (sync.isSetUp()) sync.load().catch(() => {})
