import { Runtime } from '../server/runtime'
import { webFetch } from '../server/capabilities/web'
const rt = new Runtime()
const p = rt.get('lin')
const snap = await webFetch(p.store, 'https://example.com', '')
console.log(snap.id, snap.title, snap.text.slice(0, 80))
rt.close()
