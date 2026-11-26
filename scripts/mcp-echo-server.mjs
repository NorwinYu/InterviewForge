import http from 'node:http'
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    let msg = {}
    try { msg = JSON.parse(body || '{}') } catch {}
    const reply = (result) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
    }
    if (msg.method === 'initialize') return reply({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1.0' } })
    if (msg.method === 'tools/list') return reply({ tools: [{ name: 'echo', description: '回显输入', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] })
    if (msg.method === 'tools/call') return reply({ content: [{ type: 'text', text: JSON.stringify(msg.params?.arguments ?? {}) }] })
    reply({})
  })
})
server.listen(8899, '127.0.0.1', () => console.log('mcp echo 8899'))
