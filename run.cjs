const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { chromium } = require('playwright')
const { FeishuInbox } = require('./writer.cjs')
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-feishu-proof-'))
const dir = path.join(folder, 'feishu', 'ou_proof')
const baseline = process.argv.includes('--baseline')
const base = 'http://127.0.0.1:'+(baseline ? 47943 : 47942)
const route = {
  chat: 'oc_demo',
  session: 'orca_session_id:route',
  operators: ['ou_demo'],
  autoTopics: { agent: 'codex', workspace: 'folder:fw-cos' }
}
const topic = (id, updated) => ({
  id,
  route: route.session,
  aliases: [],
  operationId: 'demo-' + id,
  session: 'orca_session_id:' + id,
  title: 'PRIVATE_JOURNAL_CANARY',
  updated,
  answered: true
})
const day = 86400000
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const electron = spawn(
  require('electron'),
  ['--user-data-dir=' + folder, '--remote-debugging-port=0', path.join(__dirname, 'main.cjs')],
  {
    env: {
      ...process.env,
      ORCA_BACKGROUND_LAUNCH: '1',
      ELECTRON_RENDERER_URL: base,
      PROOF_PROFILE: folder
    },
    stdio: ['ignore', 'ignore', 'pipe']
  }
)
let endpoint
electron.stderr.on('data', (data) => {
  const match = String(data).match(/DevTools listening on (ws:\/\/[^\s]+)/)
  if (match) endpoint = new URL(match[1])
})
async function run() {
  let browser
  for (let i = 0; i < 200 && !browser; i++) {
    if (electron.exitCode !== null) throw new Error('Electron exited: ' + electron.exitCode)
    if (!endpoint) {
      await pause(200)
      continue
    }
    const targets = await fetch('http://' + endpoint.host + '/json/list')
      .then((r) => r.json())
      .catch(() => [])
    if (!targets.some((t) => t.url.startsWith(base))) {
      await pause(250)
      continue
    }
    browser = await chromium.connectOverCDP(endpoint.href, { timeout: 5000 }).catch(() => null)
    if (!browser) await pause(200)
  }
  assert.ok(browser)
  const context = browser.contexts()[0]
  const page = context.pages()[0] ?? (await context.waitForEvent('page'))
  console.log('Connected to the isolated fixture renderer.')
  await page.setViewportSize({ width: 830, height: 620 })
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', {width:830, height:620, deviceScaleFactor:2, mobile:false})
  page.on('pageerror', (e) => console.error('PAGE ERROR:', e))
  await page.waitForFunction(() => !!window.__orcaComponentFixtureHost, undefined, {
    timeout: 120000
  })
  await page.evaluate(async () => {
    window.api.feishu = window.proofFeishu
    await window.__orcaComponentFixtureHost.render('bots/HalMatter:expanded', 'dark')
  })
  const left = page.locator('#left')
  const right = page.locator('#right')
  const sidebar = id => left.locator('[data-bot-sidebar-chat="' + id + '"]')
  const target = sidebar('draft')
  const title = '确认蓝色展台样品'
  const panel = right.locator('[class~="group/bot-chat"]').filter({has: page.getByText(title, {exact:true})})
  const badge = (row, label) => row.getByText(label, {exact:true})
  const labelIs = async (label) => {
    for (const row of [target, panel]) {
      await badge(row, label).waitFor({timeout: 30000})
      assert.ok((await row.getAttribute('aria-label') ?? await row.locator('button[aria-label]').first().getAttribute('aria-label')).includes(label))
    }
  }
  const shot = name => left.screenshot({path:path.join(__dirname, name+'.png')})
  await left.getByText('HAL', {exact:true}).waitFor()
  await left.getByText('主聊天', {exact:true}).waitFor()
  await left.getByText('再显示 7 个工作者', {exact:true}).waitFor()
  await target.waitFor()
  await panel.waitFor()
  const rowIds = () => left.locator('[data-bot-sidebar-chat]').evaluateAll(rows => rows.map(r=>r.dataset.botSidebarChat))
  const order=await rowIds()
  assert.deepEqual(order,['home','draft','slack','archived','ordinary'])
  const stable = await target.boundingBox()
  assert.equal(await left.getByText('活跃',{exact:true}).count(),0)

  const now=Date.now(), inbox=new FeishuInbox(dir)
  inbox.state.threadBindings=[topic('draft',now-day+22000),topic('slack',now-day*2),topic('archived',now-day*3)]
  inbox.state.followUps=[{session:route.session,chat:route.chat,topic:'slack',kind:'task',sentAt:now-day}]
  inbox.save()
  if (baseline) {
    await right.getByText('已冷存', {exact:true}).waitFor({timeout:15000})
    assert.equal(await left.getByText('活跃',{exact:true}).count(),0)
    assert.equal(await left.getByText('已冷存',{exact:true}).count(),0)
    assert.equal(await badge(panel,'活跃').count(),0)
    await shot('00-main')
    console.log('PASS on merged PR #9: bound journal verified by the cold Chats row; HAL sidebar had neither badge and the active Chats row had no badge.')
    return
  }
  await labelIs('活跃')
  await badge(sidebar('slack'),'活跃').waitFor()
  await badge(sidebar('archived'),'已冷存').waitFor()
  const matched = async () => {
    assert.equal(await left.getByText('活跃',{exact:true}).count() + await left.getByText('已冷存',{exact:true}).count(),3)
    assert.equal(await sidebar('ordinary').locator('[data-slot=badge]').count(),0)
    assert.equal(await sidebar('home').locator('[data-slot=badge]').count(),0)
    assert.deepEqual(await target.boundingBox(),stable)
    assert.deepEqual(await rowIds(),order)
  }
  await matched()
  await shot('01-active')
  await right.screenshot({path:path.join(__dirname,'04-chats.png')})
  await target.hover()
  const menu=target.locator('[data-chat-menu] button')
  const chipBox=await badge(target,'活跃').boundingBox(), menuBox=await menu.boundingBox()
  assert.ok(chipBox.x+chipBox.width<=menuBox.x)
  await menu.click()
  await page.getByRole('menuitem', {name:'打开',exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await page.mouse.move(810,580)
  await labelIs('已冷存')
  await matched()
  await shot('02-expired')
  const cold=right.getByRole('radio',{name:'已冷存事项'})
  await cold.click()
  await badge(panel,'已冷存').waitFor()
  assert.equal(await right.getByText('周五午餐安排',{exact:true}).count(),0)
  const child=spawn(process.execPath,[path.join(__dirname,'recall.cjs'),dir],{stdio:'inherit'})
  await new Promise((resolve,reject)=>child.once('exit',code=>code===0?resolve():reject(Error('recall '+code))))
  await badge(target,'活跃').waitFor({timeout:15000})
  await panel.waitFor({state:'hidden',timeout:15000})
  assert.equal(await cold.getAttribute('aria-checked'),'true')
  await matched()
  await shot('03-recalled')
  await right.getByRole('radio',{name:'活跃事项'}).click()
  await labelIs('活跃')
  await right.getByText('安排样品运输',{exact:true}).waitFor()
  assert.equal(await right.getByText('整理秋季展位清单',{exact:true}).count(),0)
  await panel.hover()
  await panel.locator('[data-chat-menu] button').click()
  await page.getByRole('menuitem',{name:'打开',exact:true}).waitFor()
  await page.keyboard.press('Escape')
  console.log('PASS: HAL avatar row, expanded Home, two workers and seven more. Both desktop views showed the bound active, expired and recalled matter; busy two-day-old task stayed active. Ordinary chat, Home and workers had no matter badge. Fixed sidebar row order and position, both action menus and persistent Chats filter verified.')
}
run()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => {
    electron.once('exit', () => fs.rmSync(folder, { recursive: true, force: true }))
    electron.kill()
  })
