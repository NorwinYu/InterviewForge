/**
 * A visible place for errors that must not abort the current operation.
 *
 * The codebase had ~84 `catch {}` blocks: some are genuinely best-effort (a progress probe, an
 * optional cache), but silent ones also hide real failures — a backup that was not written, a
 * token that was not revoked. Anything that swallows an error should say so through here, so it
 * shows up in the log with enough context to act on.
 */
const enabled = process.env.IFG_LOG_SOFT_ERRORS !== '0'

export function softError(scope: string, err: unknown): void {
  if (!enabled) return
  const message = String((err as any)?.message ?? err).slice(0, 300)
  console.warn(`[soft] ${scope}: ${message}`)
}
