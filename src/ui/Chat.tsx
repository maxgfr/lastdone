import { useRef, useState, type FormEvent } from 'react'
import type { Reply } from '../intent/execute'
import type { Intent } from '../intent/schema'
import { MODELS, onMeteredConnection, type EngineState } from '../llm/engine'

export interface Answer {
  reply: Reply
  /** Who understood the sentence: the on-device model, the rule parser, or a tap. */
  source?: 'model' | 'rules' | 'tap'
}

interface Props {
  answer?: Answer
  busy: boolean
  llm: EngineState
  webgpu?: boolean
  /** The next sentence starts the model's download by itself. */
  downloadsOnSubmit: boolean
  /** Resolves to whether the sentence was understood. */
  onSubmit: (text: string) => Promise<boolean>
  onAccept: (intents: Intent[]) => void
  onUndo: () => void
  onDismiss: () => void
  onEnableAi: () => void
  /** Keeps the sentence rules: sentences no longer start the download. */
  onDeclineAi: () => void
}

const modelName = (id: string) => MODELS.find((m) => m.id === id)?.label.split(' · ')[0] ?? id
const modelSize = (id: string) => MODELS.find((m) => m.id === id)?.label.split(' · ')[1] ?? ''

export function ModelLine({ llm, webgpu, downloadsOnSubmit, onEnableAi, onDeclineAi }: Pick<Props, 'llm' | 'webgpu' | 'downloadsOnSubmit' | 'onEnableAi' | 'onDeclineAi'>) {
  if (webgpu === false || llm.status === 'unsupported') {
    return <>On this device · sentence rules only, WebGPU isn’t available in this browser</>
  }
  switch (llm.status) {
    case 'idle':
      if (downloadsOnSubmit) {
        return (
          <>
            Your first sentence also downloads the AI ({modelSize(llm.modelId)}, once)
            <button type="button" className="status__action" onClick={onDeclineAi}>Don’t download</button>
          </>
        )
      }
      return (
        <>
          On this device · sentence rules
          <button type="button" className="status__action" onClick={onEnableAi}>
            Turn on AI ({modelSize(llm.modelId)}, once{onMeteredConnection() ? ', you’re on mobile data' : ''})
          </button>
        </>
      )
    case 'checking':
    case 'loading':
      return <>Loading {modelName(llm.modelId)} · {Math.round(llm.progress * 100)} % · sentence rules meanwhile</>
    case 'ready':
      return <>On this device · {modelName(llm.modelId)}</>
    case 'error':
      return (
        <>
          AI couldn’t start, using sentence rules
          <button type="button" className="status__action" onClick={onEnableAi}>Retry</button>
        </>
      )
  }
}

export function Chat({ answer, busy, llm, webgpu, downloadsOnSubmit, onSubmit, onAccept, onUndo, onDismiss, onEnableAi, onDeclineAi }: Props) {
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const loading = llm.status === 'loading' || llm.status === 'checking'

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const sentence = text.trim()
    if (!sentence || busy) return
    // Kept when it was not understood, or when the user typed on meanwhile.
    if (await onSubmit(sentence)) setText((current) => (current.trim() === sentence ? '' : current))
    input.current?.focus()
  }

  return (
    <footer className="composer">
      {loading && (
        <div className="composer__progress" role="progressbar" aria-label="Model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(llm.progress * 100)}>
          <span style={{ transform: `scaleX(${llm.progress})` }} />
        </div>
      )}
      <div className="composer__inner">
        <div className="answer" aria-live="polite">
          {answer && (
            <div className={`answer__body answer__body--${answer.reply.tone}`}>
              <p className="answer__text" dir="auto">{answer.reply.text}</p>
              <div className="answer__actions">
                {answer.reply.suggestion && (
                  <button type="button" className="button button--primary" onClick={() => onAccept(answer.reply.suggestion!.intents)}>
                    {answer.reply.suggestion.label}
                  </button>
                )}
                {answer.reply.undo && (
                  <button type="button" className="answer__undo" onClick={onUndo}>Undo</button>
                )}
                <button type="button" className="answer__close" onClick={onDismiss} aria-label="Dismiss">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>
                </button>
              </div>
              {answer.source === 'model' && <p className="answer__source">Understood by the on-device model</p>}
            </div>
          )}
        </div>
        <form className="composer__form" onSubmit={submit}>
          <label className="visually-hidden" htmlFor="sentence">Say what you did, ask when, or set a schedule</label>
          <input
            ref={input}
            id="sentence"
            className="composer__input"
            dir="auto"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="I watered the plants…"
            autoComplete="off"
            enterKeyHint="send"
            aria-describedby="model-status"
          />
          <button type="submit" className="composer__send" disabled={busy || !text.trim()} aria-busy={busy}>
            {busy ? 'Reading…' : 'Log'}
          </button>
        </form>
        <p className="status" id="model-status">
          <ModelLine llm={llm} webgpu={webgpu} downloadsOnSubmit={downloadsOnSubmit} onEnableAi={onEnableAi} onDeclineAi={onDeclineAi} />
        </p>
      </div>
    </footer>
  )
}
