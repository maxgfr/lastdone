import { useEffect, useRef, useState } from 'react'
import { sync } from './switch'

/** A chore does not say when it was changed: which of the two shows is not a matter of date. */
const ASIDE = 'Changed on two devices at once. One version shows on your board; here is the other.'

/**
 * A copy on a storage of the user's own: localkeep's panel, in the board's colours (`styles.css`).
 * Nothing of it is loaded before it is asked for.
 */
export function SyncPanel() {
  const [open, setOpen] = useState(sync.isSetUp)
  const [failed, setFailed] = useState(false)
  const parent = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    let unmount = () => {}
    sync.load().then(
      ({ keep, mountPanel }) => {
        if (active && parent.current) unmount = mountPanel(parent.current, keep, { heading: 4, files: false, messages: { asideHint: ASIDE } })
      },
      () => {
        if (!active) return
        setFailed(true)
        setOpen(false)
      },
    )
    return () => {
      active = false
      unmount()
    }
  }, [open])

  return (
    <>
      {!open && (
        <>
          <h4 className="settings__sub">Your own storage</h4>
          <p className="settings__text">
            Nothing leaves this device unless you set up a storage of your own: GitHub, GitLab, Codeberg, S3, WebDAV or a folder of yours, synced by Google Drive or iCloud for example. Your chores are then encrypted first, and your other devices can share them.
          </p>
          <button
            type="button"
            className="button"
            onClick={() => {
              setFailed(false)
              setOpen(true)
            }}
          >
            Set up your storage
          </button>
        </>
      )}
      {failed && (
        <p className="settings__note settings__note--warn" role="alert">
          This part of lastdone could not be loaded. Check the connection, or reload the page.
        </p>
      )}
      <div ref={parent} className="settings__panel" />
    </>
  )
}
