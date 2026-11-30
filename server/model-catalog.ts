/** Curated, one-click installable models. Sizes are approximate. */
export interface CatalogFile {
  url: string
  name: string
}

export interface CatalogEntry {
  id: string
  name: string
  capability: string
  files: CatalogFile[]
  sizeHint: string
  note: string
  runtime: 'onnx-embedding' | 'other'
}

const HF = 'https://huggingface.co'
const MIRROR = 'https://hf-mirror.com'

export function modelCatalog(useMirror = false): CatalogEntry[] {
  const base = useMirror ? MIRROR : HF
  return [
    {
      id: 'bge-small-zh',
      name: 'bge-small-zh-v1.5 · ONNX (量化)',
      capability: 'embedding',
      files: [
        { url: `${base}/Xenova/bge-small-zh-v1.5/resolve/main/onnx/model_quantized.onnx`, name: 'model_quantized.onnx' },
        { url: `${base}/Xenova/bge-small-zh-v1.5/resolve/main/tokenizer.json`, name: 'tokenizer.json' },
      ],
      sizeHint: '≈25 MB',
      note: '中文向量模型；安装后自动设为 embeddingModelDir，需要重建索引。',
      runtime: 'onnx-embedding',
    },
    {
      id: 'bge-base-zh',
      name: 'bge-base-zh-v1.5 · ONNX (量化)',
      capability: 'embedding',
      files: [
        { url: `${base}/Xenova/bge-base-zh-v1.5/resolve/main/onnx/model_quantized.onnx`, name: 'model_quantized.onnx' },
        { url: `${base}/Xenova/bge-base-zh-v1.5/resolve/main/tokenizer.json`, name: 'tokenizer.json' },
      ],
      sizeHint: '≈98 MB',
      note: '768 维中文向量模型；抽象改写语义更强，但本机基准产品路径无 recall 收益，重建约 6 倍耗时、检索 +40%。换用前先跑检索评测对比。',
      runtime: 'onnx-embedding',
    },
  ]
}
