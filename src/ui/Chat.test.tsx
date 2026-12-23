import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_MODEL, type EngineState } from '../llm/engine'
import { Chat } from './Chat'

const idle: EngineState = { status: 'idle', modelId: DEFAULT_MODEL, progress: 0, detail: '' }
const nothing = () => undefined

const composer = (props: { downloadsOnSubmit: boolean; webgpu?: boolean; llm?: EngineState }) =>
  renderToStaticMarkup(
    <Chat
      busy={false}
      llm={idle}
      webgpu
      {...props}
      onSubmit={async () => true}
      onAccept={nothing}
      onUndo={nothing}
      onDismiss={nothing}
      onEnableAi={nothing}
      onDeclineAi={nothing}
    />,
  )

describe('the line under the input', () => {
  it('says that the first sentence downloads the model, how much, and lets one refuse', () => {
    const html = composer({ downloadsOnSubmit: true })
    expect(html).toMatch(/Your first sentence also downloads the AI \(about 1 GB, once\)/)
    expect(html).toMatch(/<button[^>]*>Don’t download<\/button>/)
    // Read out with the input itself.
    expect(html).toMatch(/<input[^>]*aria-describedby="model-status"/)
  })

  it('offers the AI instead when sentences do not start it', () => {
    const html = composer({ downloadsOnSubmit: false })
    expect(html).toMatch(/Turn on AI \(about 1 GB, once\)/)
    expect(html).not.toMatch(/first sentence/)
  })

  it('announces nothing once the model is loading, or where it cannot run', () => {
    expect(composer({ downloadsOnSubmit: false, llm: { ...idle, status: 'loading' } })).not.toMatch(/first sentence/)
    expect(composer({ downloadsOnSubmit: false, webgpu: false })).toMatch(/sentence rules only/)
  })
})
