/**
 * SSE frame packing, kept separate from the route so it can be tested without a live stream.
 *
 * The session stream used to await one `writeSSE` per event; a busy answer produces dozens of
 * events, and each write is a flush the client has to receive on its own. Packing a batch into
 * one string keeps frame semantics identical (id / event / data, blank line between frames)
 * while turning N flushes into one.
 */
export function encodeEventBatch(events: { seq: number; type: string }[]): string {
  return events.map((e) => `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
}
