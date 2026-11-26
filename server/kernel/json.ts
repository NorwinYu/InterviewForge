/**
 * Extract a JSON object from model output. Models wrap it in fences, prepend prose, or get cut
 * off mid-array; all three happen constantly, so parsing is tolerant — but it must stay correct
 * for the easy case (a fenced block that is the whole answer) and for code that contains fences.
 */
export function parseModelJson(text: string): unknown {
  if (!text) throw new Error('empty')
  let s = String(text).trim()

  // Only treat a fence as a wrapper when it opens the answer. A fenced block further in is part
  // of the content (e.g. a reference answer that embeds ```python …```), and slicing to it used
  // to return the wrong object.
  const leading = /^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?```\s*$/.exec(s)
  if (leading) s = leading[1].trim()

  const start = s.indexOf('{')
  if (start < 0) throw new Error('no json object')
  s = s.slice(start)
  try {
    return JSON.parse(s)
  } catch {
    /* repair below */
  }

  // Repair truncated output: close whatever is still open, in the reverse order it was opened.
  let inString = false
  let escaped = false
  const stack: string[] = []
  let end = -1
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']')
    else if (ch === '}' || ch === ']') {
      stack.pop()
      if (stack.length === 0) {
        end = i
        break
      }
    }
  }
  if (end > 0) {
    try {
      return JSON.parse(s.slice(0, end + 1))
    } catch {
      /* fall through to the repaired copy */
    }
  }

  let repaired = s
  if (inString) repaired += '"'
  // Trim a dangling key or comma before closing: `{"a":1,"b":` cannot be fixed by brackets alone.
  repaired = repaired.replace(/,\s*$/, '').replace(/:\s*$/, ': null')
  for (let i = stack.length - 1; i >= 0; i -= 1) repaired += stack[i]
  return JSON.parse(repaired)
}
