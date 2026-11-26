import fs from 'node:fs'

export interface TokenizerJson {
  model?: { vocab?: Record<string, number>; type?: string }
  added_tokens?: { id: number; content: string }[]
}

export interface EncodedBatch {
  ids: number[][]
  mask: number[][]
  types: number[][]
}

/** Minimal WordPiece encoder compatible with HuggingFace tokenizer.json vocab files. */
export class WordPieceTokenizer {
  readonly vocab: Map<string, number>
  readonly unkId: number
  readonly clsId: number
  readonly sepId: number
  readonly padId: number
  readonly maxLength: number

  constructor(json: TokenizerJson, maxLength = 512) {
    const vocab = json.model?.vocab ?? {}
    this.vocab = new Map(Object.entries(vocab).map(([k, v]) => [k, Number(v)]))
    this.unkId = this.vocab.get('[UNK]') ?? 100
    this.clsId = this.vocab.get('[CLS]') ?? 101
    this.sepId = this.vocab.get('[SEP]') ?? 102
    this.padId = this.vocab.get('[PAD]') ?? 0
    for (const t of json.added_tokens ?? []) this.vocab.set(t.content, Number(t.id))
    this.maxLength = maxLength
  }

  static fromFile(file: string, maxLength = 512) {
    return new WordPieceTokenizer(JSON.parse(fs.readFileSync(file, 'utf8')) as TokenizerJson, maxLength)
  }

  private basicTokens(text: string): string[] {
    const out: string[] = []
    for (const chunk of text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/(\s+)/)) {
      if (!chunk.trim()) continue
      const parts = chunk.match(/[\u4e00-\u9fff]|[a-z0-9]+|[^\sa-z0-9\u4e00-\u9fff]+/g) ?? []
      out.push(...parts.filter((p) => p.trim()))
    }
    return out
  }

  private wordPiece(token: string): string[] {
    if (this.vocab.has(token)) return [token]
    const pieces: string[] = []
    let start = 0
    while (start < token.length) {
      let end = token.length
      let found = ''
      while (start < end) {
        const sub = (start === 0 ? '' : '##') + token.slice(start, end)
        if (this.vocab.has(sub)) {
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

  encode(text: string): { ids: number[]; mask: number[]; types: number[] } {
    const pieces = this.basicTokens(text).flatMap((t) => this.wordPiece(t))
    const limit = Math.max(2, this.maxLength - 2)
    const ids = [this.clsId, ...pieces.slice(0, limit).map((p) => this.vocab.get(p) ?? this.unkId), this.sepId]
    return { ids, mask: ids.map(() => 1), types: ids.map(() => 0) }
  }

  encodeBatch(texts: string[]): EncodedBatch {
    const encoded = texts.map((t) => this.encode(t))
    const width = Math.max(...encoded.map((e) => e.ids.length))
    const pad = (arr: number[], fill: number) => [...arr, ...Array.from({ length: width - arr.length }, () => fill)]
    return {
      ids: encoded.map((e) => pad(e.ids, this.padId)),
      mask: encoded.map((e) => pad(e.mask, 0)),
      types: encoded.map((e) => pad(e.types, 0)),
    }
  }
}
