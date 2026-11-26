const api = 'http://127.0.0.1:8787/api/v1'
const { token } = await (await fetch(`${api}/profiles/lin/unlock`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({pin:'1234'}) })).json()
const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
const get = async (p) => (await fetch(`${api}${p}`, { headers: H })).json()
const out = {}
out.health = (await get('/health')).ok
out.profiles = (await get('/profiles')).profiles.map((p) => `${p.id}:${p.role}`)
out.agents = (await get('/agents')).agents.length
out.tools = (await get('/agents')).tools.length
out.sessions = (await get('/sessions')).sessions.length
out.archived = (await get('/sessions?archived=1')).sessions.length
out.kb = await get('/kb/collections').then((d) => ({ collections: d.collections.length, documents: d.documents.length }))
out.shared = (await get('/kb/shared/documents?collection=team-interview')).documents.length
out.memory = await get('/memory').then((d) => ({ review: d.reviewTotal, log: d.reviewLogTotal }))
out.resumes = (await get('/resumes')).resumes.map((r) => `${r.id}:${r.active ? 'active' : 'idle'}`)
out.providers = (await get('/providers')).providers.map((p) => p.id)
out.routes = Object.keys((await get('/providers')).routes ?? {})
out.models = (await get('/models')).models.length
out.mcp = (await get('/mcp/servers')).servers.length
out.usage = await get('/usage').then((d) => ({ calls: d.summary?.calls, budget: d.budgetUsd }))
out.retention = await get('/settings/retention').then((d) => Object.keys(d.policy))
out.inbox = await get('/settings/inbox').then((d) => ({ dirs: d.watchedDirs.length, include: d.include, exclude: d.exclude }))
out.jobs = (await get('/admin/jobs?limit=5')).history.length
out.audit = (await get('/admin/audit?limit=1')).total
out.evalSets = (await get('/kb/eval/sets')).sets.length
out.reportVersions = (await get('/sessions/s_mwlnjfk5uhhlrq/versions')).versions.map((v) => `v${v.version}${v.hash ? '#' + v.hash.slice(0, 6) : ''}`)
out.currentVersion = (await get('/sessions/s_mwlnjfk5uhhlrq/versions')).current
out.verify = await get('/sessions/s_mwlnjfk5uhhlrq/versions/4/verify').then((d) => ({ valid: d.valid, signatureValid: d.signatureValid }))
out.codePool = await get('/code/pool')
console.log(JSON.stringify(out, null, 2))
