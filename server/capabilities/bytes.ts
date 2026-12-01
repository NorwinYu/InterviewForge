/**
 * Copy a Buffer's bytes into an ArrayBuffer-backed view.
 *
 * `new Blob([buf])` stopped type-checking: Node types a Buffer's backing store as
 * ArrayBufferLike, which includes SharedArrayBuffer, and BlobPart does not accept that. Copying
 * into a fresh Uint8Array gives a value whose buffer is a plain ArrayBuffer, so no cast is needed.
 */
export function toArrayBuffer(buf: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(buf.byteLength)
  copy.set(buf)
  return copy
}
