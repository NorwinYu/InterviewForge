/**
 * Which pooling a model needs, decided by metadata rather than by guessing from a path.
 *
 * The previous check was `/bge/i.test(dir)` — but the directory is `model_<random>`, so every
 * model landed on mean pooling. bge is trained with CLS pooling, which means the vectors were
 * subtly wrong for as long as that check existed, and nothing failed loudly.
 *
 * Install/activate writes `ifg-embed.json` next to the model; the path heuristic stays only as a
 * fallback for models installed before this file existed.
 */
export type Pooling = 'cls' | 'mean'

export const EMBED_META_FILE = 'ifg-embed.json'

export function resolvePooling(dir: string, readFile: (file: string) => string | null): Pooling {
  const raw = readFile(`${dir}/${EMBED_META_FILE}`)
  if (raw) {
    try {
      const meta = JSON.parse(raw) as { pooling?: unknown; name?: unknown; id?: unknown }
      if (meta.pooling === 'cls' || meta.pooling === 'mean') return meta.pooling
      // Older metadata may only carry the name; bge/e5 naming is decisive enough.
      const label = String(meta.id ?? meta.name ?? '')
      if (/bge/i.test(label)) return 'cls'
    } catch {
      /* fall through to the path heuristic */
    }
  }
  return /bge/i.test(dir) ? 'cls' : 'mean'
}

/** Metadata written at install/activate time, so the reader never has to guess again. */
export function embedMetadataFor(entry: { id: string; name?: string; pooling?: Pooling }): string {
  const pooling: Pooling = entry.pooling ?? (/bge/i.test(`${entry.id} ${entry.name ?? ''}`) ? 'cls' : 'mean')
  return JSON.stringify({ id: entry.id, name: entry.name ?? entry.id, pooling, writtenAt: new Date().toISOString() }, null, 2)
}
