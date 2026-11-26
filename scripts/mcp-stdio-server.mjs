import readline from 'node:readline'
// Minimal stdio MCP server: one JSON-RPC request per line, one response per line.
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  const reply = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`)
  if (msg.method === 'initialize') reply({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'stdio-echo', version: '1.0' } })
  else if (msg.method === 'tools/list') reply({ tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] })
  else if (msg.method === 'tools/call') reply({ content: [{ type: 'text', text: JSON.stringify(msg.params?.arguments ?? {}) }] })
  else reply({})
})
