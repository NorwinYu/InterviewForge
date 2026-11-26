/**
 * OpenAI / Anthropic function-name patterns reject dots (^[a-zA-Z0-9_-]+$),
 * while our tools are namespaced as `kb.search`. Sanitise on the wire and map back.
 */
export function toWireToolName(name: string): string {
  return String(name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
}

export function makeToolNameMap(names: string[]): { toWire: (n: string) => string; fromWire: (n: string) => string } {
  const forward = new Map<string, string>()
  const reverse = new Map<string, string>()
  for (const name of names) {
    const wire = toWireToolName(name)
    forward.set(name, wire)
    reverse.set(wire, name)
  }
  return {
    toWire: (n: string) => forward.get(n) ?? toWireToolName(n),
    fromWire: (n: string) => reverse.get(n) ?? n,
  }
}
