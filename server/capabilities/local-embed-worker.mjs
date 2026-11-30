import { parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'

const { dir, signal, data, capacityFloats } = workerData
const flag = new Int32Array(signal)
const out = new Float32Array(data)

function basicTokens(text) {
  const parts = []
  for (const chunk of text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/)) {
    if (!chunk) continue
    for (const p of chunk.match(/[\u4e00-\u9fff]|[a-z0-9]+|[^\sa-z0-9\u4e00-\u9fff]+/g) ?? []) parts.push(p)
  }
  return parts
}

function buildTokenizer(json) {
  const vocab = new Map(Object.entries(json?.model?.vocab ?? {}).map(([k, v]) => [k, Number(v)]))
  for (const t of json?.added_tokens ?? []) vocab.set(t.content, Number(t.id))
  const unk = vocab.get('[UNK]') ?? 100
  const cls = vocab.get('[CLS]') ?? 101
  const sep = vocab.get('[SEP]') ?? 102
  const pad = vocab.get('[PAD]') ?? 0
  const wordPiece = (token) => {
    if (vocab.has(token)) return [token]
    const pieces = []
    let start = 0
    while (start < token.length) {
      let end = token.length
      let found = ''
      while (start < end) {
        const sub = (start === 0 ? '' : '##') + token.slice(start, end)
        if (vocab.has(sub)) {
          found = sub
          break
        }
        end -= 1
      }
      if (!found) return ['[UNK]']
      pieces.push(found)
      start = end
    }
    return pieces
  }
  const encode = (text, maxLen = 512) => {
    const pieces = basicTokens(text).flatMap(wordPiece).slice(0, maxLen - 2)
    const ids = [cls, ...pieces.map((p) => vocab.get(p) ?? unk), sep]
    return { ids, mask: ids.map(() => 1), types: ids.map(() => 0) }
  }
  return { encode, pad }
}

let session = null
let tokenizer = null
let modelError = null

async function load() {
  const candidates = ['model.onnx', 'model_quantized.onnx', 'model_int8.onnx', 'bge-m3.onnx']
  const modelFile = candidates.map((n) => path.join(dir, n)).find((f) => fs.existsSync(f))
  const tokenizerFile = path.join(dir, 'tokenizer.json')
  if (!modelFile) throw new Error(`embedding model not found in ${dir}`)
  if (!fs.existsSync(tokenizerFile)) throw new Error(`tokenizer.json not found in ${dir}`)
  tokenizer = buildTokenizer(JSON.parse(fs.readFileSync(tokenizerFile, 'utf8')))
  const ort = await import('onnxruntime-node')
  session = await ort.InferenceSession.create(modelFile)
  return ort
}

let ortRef = null
const ready = load().then((ort) => {
  ortRef = ort
}).catch((err) => {
  modelError = String(err?.message ?? err)
})

parentPort.on('message', async (msg) => {
  if (msg?.type !== 'embed') return
  await ready
  try {
    if (modelError) throw new Error(modelError)
    const texts = msg.texts
    const encoded = texts.map((t) => tokenizer.encode(t))
    const width = Math.max(...encoded.map((e) => e.ids.length))
    const padRow = (arr, fill) => [...arr, ...Array.from({ length: width - arr.length }, () => fill)]
    const ids = encoded.map((e) => padRow(e.ids, tokenizer.pad))
    const mask = encoded.map((e) => padRow(e.mask, 0))
    const types = encoded.map((e) => padRow(e.types, 0))
    const shape = [texts.length, width]
    const feeds = {}
    const bigint = (rows) => BigInt64Array.from(rows.flat().map((x) => BigInt(x)))
    if (session.inputNames.includes('input_ids')) feeds.input_ids = new ortRef.Tensor('int64', bigint(ids), shape)
    if (session.inputNames.includes('attention_mask')) feeds.attention_mask = new ortRef.Tensor('int64', bigint(mask), shape)
    if (session.inputNames.includes('token_type_ids')) feeds.token_type_ids = new ortRef.Tensor('int64', bigint(types), shape)
    const result = await session.run(feeds)
    const key = Object.keys(result)[0]
    const tensor = result[key]
    const dims = tensor.dims[2]
    const seq = tensor.dims[1]
    const dataAll = tensor.data
    // Metadata first: the directory is `model_<random>`, so a path check always said "mean".
    let clsPooling = /bge/i.test(dir)
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'ifg-embed.json'), 'utf8'))
      if (meta.pooling === 'cls') clsPooling = true
      else if (meta.pooling === 'mean') clsPooling = false
    } catch {
      /* pre-metadata installs keep the path heuristic */
    }
    let offset = 0
    const vectors = []
    for (let i = 0; i < texts.length; i += 1) {
      const vec = new Float32Array(dims)
      if (clsPooling) {
        for (let d = 0; d < dims; d += 1) vec[d] = dataAll[i * seq * dims + d]
      } else {
        let count = 0
        for (let t = 0; t < seq; t += 1) {
          if (!mask[i][t]) continue
          count += 1
          for (let d = 0; d < dims; d += 1) vec[d] += dataAll[i * seq * dims + t * dims + d]
        }
        if (count) for (let d = 0; d < dims; d += 1) vec[d] /= count
      }
      let norm = 0
      for (const v of vec) norm += v * v
      norm = Math.sqrt(norm) || 1
      for (let d = 0; d < dims; d += 1) vec[d] /= norm
      if (offset + dims > capacityFloats) throw new Error('embedding output buffer too small')
      out.set(vec, offset)
      offset += dims
      vectors.push(dims)
    }
    flag[1] = dims
    flag[2] = texts.length
    flag[0] = 1
    Atomics.notify(flag, 0)
    // Async callers await this message instead of Atomics.wait, so the main thread stays free.
    parentPort.postMessage({ dims, count: texts.length })
  } catch (err) {
    out[0] = -1
    flag[3] = 1
    flag[0] = 1
    Atomics.notify(flag, 0)
    parentPort.postMessage({ error: String(err?.message ?? err) })
  }
})
