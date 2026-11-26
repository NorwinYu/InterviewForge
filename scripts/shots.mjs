import { chromium } from 'playwright-core'
import { launchUi } from './ui-browser.mjs'
import fs from 'node:fs'

const lang = process.argv[2] === 'en' ? 'en' : 'zh'
const theme = process.argv[3] === 'dark' ? 'dark' : 'light'
const routes = process.argv[4]
  ? process.argv[4].split(',')
  : ['dashboard', 'new', 'review/s-15', 'heatmap', 'interview', 'lineage', 'knowledge', 'profile']

fs.mkdirSync('docs/screenshots', { recursive: true })
const browser = await launchUi()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
await context.addInitScript(({ lang, theme }) => {
  localStorage.setItem('ifg-lang', lang)
  localStorage.setItem('ifg-theme', theme)
}, { lang, theme })
const page = await context.newPage()
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message))

await page.goto('http://127.0.0.1:5178/#/dashboard', { waitUntil: 'networkidle' })
if (await page.locator('.gate').count()) {
  await page.locator('.pin-field input').fill('1234')
  await page.getByRole('button', { name: /^进入$/ }).click()
  await page.waitForURL(/#\/dashboard/, { timeout: 8000 })
}

for (const route of routes) {
  await page.goto(`http://127.0.0.1:5178/#/${route}`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(route === 'interview' ? 2500 : 900)
  const name = route.replace(/\//g, '-')
  await page.screenshot({ path: `docs/screenshots/${name}-${theme}-${lang}.png` })
  console.log('shot', name, theme, lang)
}
if (errors.length) console.log('ERRORS\n' + [...new Set(errors)].join('\n'))
await browser.close()
