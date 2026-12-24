import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A fake WebLLM whose first load stays pending until the test releases it.
const created: { modelId: string; release: () => void }[] = []
const reloads: string[] = []
const hasModelInCache = vi.fn(async () => true)
vi.mock('@mlc-ai/web-llm', () => ({
  hasModelInCache: () => hasModelInCache(),
  CreateWebWorkerMLCEngine: (_worker: unknown, modelId: string) =>
    new Promise((resolve) => {
      created.push({
        modelId,
        release: () => resolve({ reload: async (id: string) => void reloads.push(id), interruptGenerate() {}, chat: {} }),
      })
    }),
}))

const { LlmEngine, MODELS, isModelCached, mayDownloadUnasked } = await import('./engine')
const [big, small] = [MODELS[0].id, MODELS[1].id]
const workers: unknown[] = []

beforeEach(() => {
  created.length = 0
  reloads.length = 0
  workers.length = 0
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({}) } })
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        workers.push(this)
      }
    },
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('LlmEngine', () => {
  it('loads a model on demand', async () => {
    const engine = new LlmEngine(big)
    const loading = engine.load()
    await settle()
    expect(engine.getSnapshot().status).toBe('loading')
    created[0]!.release()
    expect(await loading).toBe(true)
    expect(engine.getSnapshot()).toMatchObject({ status: 'ready', modelId: big })
  })

  it('switching model mid-download reloads the chosen one in the same worker', async () => {
    const engine = new LlmEngine(big)
    void engine.load()
    await settle()
    const switching = engine.setModel(small)
    expect(engine.getSnapshot()).toMatchObject({ modelId: small, status: 'loading' })

    created[0]!.release()
    await switching
    expect(workers).toHaveLength(1)
    expect(created.map((c) => c.modelId)).toEqual([big])
    expect(reloads).toEqual([small])
    expect(engine.getSnapshot()).toMatchObject({ status: 'ready', modelId: small })
  })

  it('choosing a model before any load only records it', async () => {
    const engine = new LlmEngine(big)
    await engine.setModel(small)
    expect(engine.getSnapshot()).toMatchObject({ status: 'idle', modelId: small })
    expect(workers).toHaveLength(0)
  })

  it('reports a browser without WebGPU', async () => {
    vi.stubGlobal('navigator', {})
    const engine = new LlmEngine(big)
    expect(await engine.load()).toBe(false)
    expect(engine.getSnapshot().status).toBe('unsupported')
  })
})

describe('isModelCached', () => {
  it('does not fetch WebLLM (6 MB) for someone who never turned the AI on', async () => {
    vi.stubGlobal('caches', { has: async () => false })
    expect(await isModelCached(big)).toBe(false)
    expect(hasModelInCache).not.toHaveBeenCalled()
  })

  it('asks WebLLM once its cache exists', async () => {
    vi.stubGlobal('caches', { has: async (name: string) => name === 'webllm/model' })
    expect(await isModelCached(big)).toBe(true)
  })
})

describe('mayDownloadUnasked', () => {
  const on = (navigator: object, pointer: 'coarse' | 'fine') => {
    vi.stubGlobal('navigator', navigator)
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === `(pointer: ${pointer})` }))
    return mayDownloadUnasked()
  }

  it('waits for a tap on an iPhone, which cannot say that it is on mobile data', () => {
    expect(on({ maxTouchPoints: 5 }, 'coarse')).toBe(false)
  })

  it('waits for a tap on mobile data or with data saver on', () => {
    expect(on({ maxTouchPoints: 5, connection: { type: 'cellular' } }, 'coarse')).toBe(false)
    expect(on({ maxTouchPoints: 0, connection: { saveData: true } }, 'fine')).toBe(false)
  })

  it('waits for a tap on a phone whose browser answers "unknown"', () => {
    expect(on({ maxTouchPoints: 5, connection: { type: 'unknown' } }, 'coarse')).toBe(false)
    expect(on({ maxTouchPoints: 0, connection: { type: 'unknown' } }, 'fine')).toBe(true)
  })

  it('starts on a computer, a touch screen included, and on a phone known to be on Wi-Fi', () => {
    expect(on({ maxTouchPoints: 0, connection: {} }, 'fine')).toBe(true)
    expect(on({ maxTouchPoints: 10 }, 'fine')).toBe(true)
    expect(on({ maxTouchPoints: 5, connection: { type: 'wifi' } }, 'coarse')).toBe(true)
  })
})
