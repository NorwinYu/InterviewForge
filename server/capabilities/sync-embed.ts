import { Worker } from 'node:worker_threads'

/**
 * Blocking bridge to onnxruntime-node: the worker loads the model once and the
 * main thread waits on Atomics so existing synchronous KB code can use ONNX.
 */
export class SyncOnnxEmbedder {
  private worker?: Worker
  private flag?: Int32Array
  private buffer?: Float32Array
  private lastError: string | null = null
  readonly capacityFloats = 4 * 1024 * 1024 / 4

  constructor(private dir: string) {}

  private start() {
    if (this.worker) return
    const signal = new SharedArrayBuffer(16)
    const data = new SharedArrayBuffer(this.capacityFloats * 4)
    this.flag = new Int32Array(signal)
    this.buffer = new Float32Array(data)
    this.worker = new Worker(new URL('./local-embed-worker.mjs', import.meta.url), {
      workerData: { dir: this.dir, signal, data, capacityFloats: this.capacityFloats },
    })
    this.worker.unref()
    this.worker.on('message', (msg: unknown) => {
      const error = (msg as { error?: string } | null)?.error
      if (error) this.lastError = String(error)
    })
    this.worker.on('error', (err: Error) => {
      this.lastError = String(err?.message ?? err)
      if (this.flag) {
        this.flag[0] = 1
        Atomics.notify(this.flag, 0)
      }
    })
  }

  embed(texts: string[], timeoutMs = 120_000): Float32Array[] {
    this.start()
    const flag = this.flag!
    const buffer = this.buffer!
    this.lastError = null
    flag[0] = 0
    flag[1] = 0
    flag[3] = 0
    this.worker!.postMessage({ type: 'embed', texts })
    const deadline = Date.now() + timeoutMs
    while (Atomics.load(flag, 0) === 0) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error('embedding worker timeout')
      Atomics.wait(flag, 0, 0, Math.min(250, remaining))
    }
    if (flag[3]) throw new Error(this.lastError ?? 'embedding failed')
    const dims = flag[1]
    const count = flag[2]
    const out: Float32Array[] = []
    for (let i = 0; i < count; i += 1) out.push(buffer.slice(i * dims, (i + 1) * dims))
    return out
  }

  close() {
    this.worker?.terminate()
    this.worker = undefined
  }
}
