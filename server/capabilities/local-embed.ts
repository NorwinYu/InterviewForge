import path from 'node:path'
import fs from 'node:fs'
import { resolvePooling } from './embed-metadata'
import { WordPieceTokenizer } from './tokenizer'

export interface EmbeddingRuntimeInfo {
  dir: string
  modelFile: string
  tokenizerFile: string
  dimensions?: number
  /** How sentence vectors are pooled. Same width with a different pooling is a different index. */
  pooling?: 'cls' | 'mean'
}

/** Mean pooling over token embeddings, then L2 normalization (bge-m3 style). */
export function meanPool(hidden: Float32Array, attention: number[], seqLen: number, dims: number): Float32Array {
  const out = new Float32Array(dims)
  let count = 0
  for (let t = 0; t < seqLen; t += 1) {
    if (!attention[t]) continue
    count += 1
    for (let d = 0; d < dims; d += 1) out[d] += hidden[t * dims + d]
  }
  if (count) for (let d = 0; d < dims; d += 1) out[d] /= count
  return l2normalize(out)
}

export function l2normalize(vec: Float32Array): Float32Array {
  let norm = 0
  for (const v of vec) norm += v * v
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < vec.length; i += 1) vec[i] /= norm
  return vec
}

interface Loaded {
  session: any
  tokenizer: WordPieceTokenizer
  inputNames: string[]
  dims: number
}

/** Local ONNX sentence-embedding runtime (bge-m3 / bge-small compatible). */
export class LocalOnnxEmbedder {
  private loaded?: Loaded
  private loading?: Promise<Loaded>

  constructor(private dir: string) {}

  info(): EmbeddingRuntimeInfo {
    const modelFile = this.findModel()
    return {
      dir: this.dir,
      modelFile,
      tokenizerFile: path.join(this.dir, 'tokenizer.json'),
      dimensions: this.loaded?.dims,
      pooling: this.pooling(),
    }
  }

  private findModel() {
    for (const name of ['model.onnx', 'model_quantized.onnx', 'model_int8.onnx', 'bge-m3.onnx']) {
      const file = path.join(this.dir, name)
      if (fs.existsSync(file)) return file
    }
    return path.join(this.dir, 'model.onnx')
  }

  private async load(): Promise<Loaded> {
    if (this.loaded) return this.loaded
    if (this.loading) return this.loading
    const pending = (async () => {
      const modelFile = this.findModel()
      if (!fs.existsSync(modelFile)) throw new Error(`embedding model not found: ${modelFile}`)
      const tokenizerFile = path.join(this.dir, 'tokenizer.json')
      if (!fs.existsSync(tokenizerFile)) throw new Error(`tokenizer.json not found in ${this.dir}`)
      const ort = await import('onnxruntime-node')
      const session = await ort.InferenceSession.create(modelFile)
      const tokenizer = WordPieceTokenizer.fromFile(tokenizerFile)
      const loaded: Loaded = { session, tokenizer, inputNames: session.inputNames ?? [], dims: 0 }
      this.loaded = loaded
      return loaded
    })()
    this.loading = pending
    // A failed load (missing file, bad ONNX) must not poison every later call: drop the
    // rejected promise so the next embed retries once the model is installed/fixed.
    pending.catch(() => {
      if (this.loading === pending) this.loading = undefined
    })
    return pending
  }

  /** Decided by the model's metadata; see capabilities/embed-metadata.ts for why not by path. */
  private pooling(): 'cls' | 'mean' {
    return resolvePooling(this.dir, (file) => {
      try {
        return fs.readFileSync(file, 'utf8')
      } catch {
        return null
      }
    })
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    const { session, tokenizer, inputNames } = await this.load()
    const batch = tokenizer.encodeBatch(texts)
    const ort = await import('onnxruntime-node')
    const feeds: Record<string, any> = {}
    const shape = [batch.ids.length, batch.ids[0].length]
    const bigint = (data: number[][]) => BigInt64Array.from(data.flat().map((x) => BigInt(x)))
    if (inputNames.includes('input_ids')) feeds.input_ids = new ort.Tensor('int64', bigint(batch.ids), shape)
    if (inputNames.includes('attention_mask')) feeds.attention_mask = new ort.Tensor('int64', bigint(batch.mask), shape)
    if (inputNames.includes('token_type_ids')) feeds.token_type_ids = new ort.Tensor('int64', bigint(batch.types), shape)
    const result = await session.run(feeds)
    const key = Object.keys(result)[0]
    const tensor = result[key]
    const [, seqLen, dims] = tensor.dims as number[]
    const data = tensor.data as Float32Array
    const out: Float32Array[] = []
    const mode = this.pooling()
    for (let i = 0; i < texts.length; i += 1) {
      const slice = data.subarray(i * seqLen * dims, (i + 1) * seqLen * dims) as Float32Array
      if (mode === 'cls') {
        out.push(l2normalize(slice.slice(0, dims)))
      } else {
        out.push(meanPool(slice, batch.mask[i], seqLen, dims))
      }
    }
    this.loaded!.dims = dims
    return out
  }
}
