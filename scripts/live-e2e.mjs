import { chromium } from 'playwright-core'
import { launchUi } from './ui-browser.mjs'
const browser = await launchUi()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 })
await context.addInitScript(() => { localStorage.setItem('ifg-lang','zh'); localStorage.setItem('ifg-theme','light') })
const page = await context.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
const step = async (name, fn) => {
  try { await fn(); console.log('OK  ', name) } catch (e) { console.log('FAIL', name, '-', e.message.slice(0, 200)) }
}
await page.goto('http://127.0.0.1:5178/#/new', { waitUntil: 'networkidle' })
await step('kernel status connected', async () => {
  await page.getByText('已连接', { exact: false }).first().waitFor({ timeout: 4000 })
})
await step('wizard to confirm', async () => {
  for (let i = 0; i < 3; i++) { await page.getByRole('button', { name: /下一步/ }).click(); await page.waitForTimeout(200) }
  await page.getByRole('button', { name: /开始面试/ }).first().click()
  await page.waitForURL(/#\/live\//, { timeout: 15000 })
})
await step('live question streamed', async () => {
  await page.locator('.ask').first().waitFor({ timeout: 15000 })
  await page.waitForTimeout(500)
})
await page.screenshot({ path: 'shots/live-room.png' })
await step('submit answer', async () => {
  await page.locator('.dock textarea').fill('结论先行：用本地消息表记录双写任务，旧库写成功后再写新库；失败保留任务并由补偿重试。重试三次仍失败进入死信表并告警，定时对账扫描漂移并修复，人工兜底处理无法自动修复的记录。一致性等级与业务绑定，订单和账务必须强一致，资料类可以最终一致。')
  await page.getByRole('button', { name: /^提交$/ }).click()
  await page.waitForTimeout(3500)
  const asks = await page.locator('.ask').count()
  if (asks < 2) throw new Error('no follow-up/next question: ' + asks)
})
await step('hint', async () => {
  await page.getByRole('button', { name: /要提示/ }).click()
  await page.waitForTimeout(1200)
  const hints = await page.getByText('提示 · L1').count()
  console.log('     hint blocks:', hints)
})
await page.screenshot({ path: 'shots/live-after-answer.png' })
await step('end and open report', async () => {
  await page.getByRole('button', { name: /结束面试/ }).click()
  await page.getByRole('button', { name: /结束并评分/ }).click()
  await page.waitForURL(/#\/live-report\//, { timeout: 20000 })
  await page.locator('.report-hero').waitFor({ timeout: 10000 })
  const score = await page.locator('.score-big').innerText()
  console.log('     report score:', score.replace(/\n/g, ' '))
})
await page.screenshot({ path: 'shots/live-report.png' })
await step('report tabs', async () => {
  await page.getByRole('tab', { name: /逐题回顾/ }).count().catch(() => 0)
  await page.locator('.tab').filter({ hasText: '逐题回顾' }).click()
  await page.locator('.q-card').first().click()
  await page.locator('.kp-table').first().waitFor()
})
console.log('errors', errors.length ? [...new Set(errors)].slice(0, 5).join('\n') : 'none')
await browser.close()
