import { Worker } from 'node:worker_threads'

/**
 * Worker-backed async embedder for background reindex.
 *
 * LocalOnnxEmbedder's `await session.run()` looks non-blocking but onnxruntime-node executes the
 * native graph synchronously on the main thread inside setImmediate, and SyncOnnxEmbedder blocks
 * it outright with Atomics.wait. This runs ONNX in a worker thread and awaits its reply, so the
 * event loop stays free to serve SSE and live interviews while a rebuild embeds thousands of chunks.
 */
export class AsyncOnnxEmbedder {
  private worker?: Worker
  private buffer?: Float32Array
  private readonly capacityFloats = (4 * 1024 * 1024) / 4
  private pending?: { resolve: (v: Float32Array[]) => void; reject: (e: Error) => void }
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private dir: string) {}

  private start() {
    if (this.worker) return
    const signal = new SharedArrayBuffer(16)
    const data = new SharedArrayBuffer(this.capacityFloats * 4)
    this.buffer = new Float32Array(data)
    this.worker = new Worker(new URL('./local-embed-worker.mjs', import.meta.url), {
      workerData: { dir: this.dir, signal, data, capacityFloats: this.capacityFloats },
    })
    this.worker.unref()
    this.worker.on('message', (msg: any) => {
      const p = this.pending
      this.pending = undefined
      if (!p) return
      if (msg?.error) return p.reject(new Error(String(msg.error)))
      const dims = Number(msg?.dims ?? 0)
      const count = Number(msg?.count ?? 0)
      const out: Float32Array[] = []
      for (let i = 0; i < count; i += 1) out.push(this.buffer!.slice(i * dims, (i + 1) * dims))
      p.resolve(out)
    })
    this.worker.on('error', (err) => {
      const p = this.pending
      this.pending = undefined
      p?.reject(err instanceof Error ? err : new Error(String(err)))
    })
  }

  private run(texts: string[]): Promise<Float32Array[]> {
    this.start()
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject }
      this.worker!.postMessage({ type: 'embed', texts })
    })
  }

  /** Serialized so concurrent callers never share the single worker buffer mid-flight. */
  embed(texts: string[]): Promise<Float32Array[]> {
    if (!texts.length) return Promise.resolve([])
    const task = this.queue.then(() => this.run(texts))
    this.queue = task.catch(() => undefined)
    return task
  }

  close() {
    void this.worker?.terminate()
    this.worker = undefined
    this.pending = undefined
  }
}