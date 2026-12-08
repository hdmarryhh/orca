const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { chromium } = require('playwright')
const { FeishuInbox } = require('./writer.cjs')
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-feishu-proof-'))
const dir = path.join(folder, 'feishu', 'ou_proof')
const base = 'http://127.0.0.1:47924'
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
  await page.setViewportSize({ width: 480, height: 760 })
  page.on('pageerror', (e) => console.error('PAGE ERROR:', e))
  await page.waitForFunction(() => !!window.__orcaComponentFixtureHost, undefined, {
    timeout: 120000
  })
  console.log('Loading the bot workspace chats fixture.')
  await page.evaluate(async () => {
    window.api.feishu = window.proofFeishu
    const fixtureId = 'bots/BotChatsPanel:normalDay'
    const { loadComponentFixture } =
      await import('/src/component-fixtures/component-fixture-registry.ts')
    const { fixtureChat, fixtureCos, stubBotPanel } =
      await import('/src/component-fixtures/fixture-bot-panel.tsx')
    const { fixture } = await loadComponentFixture(fixtureId)
    const rows = [
      fixtureChat('home', '普通聊天', { origin: 'home' }),
      fixtureChat('draft', '展会场地确认'),
      fixtureChat('slack', '展会报名表'),
      fixtureChat('rollout', '物料清单')
    ]
    const activity = {
      workers: [],
      inProgress: [],
      completed: [],
      automations: [],
      waits: [],
      upNext: { state: { running: false, seenAt: 1 }, items: [] }
    }
    fixture.setup = () => {
      stubBotPanel(activity, { ...fixtureCos, name: 'HAL' }, rows)()
      const runtime = window.api.runtime
      window.api.runtime = {
        ...runtime,
        call: async (request) => {
          if (request.method !== 'bots.chats.search') return runtime.call(request)
          const hits = rows.filter((r) => r.title.includes(request.params.query))
          return {
            ok: true,
            result: {
              chats: hits,
              matches: hits.map((r) => ({ chatId: r.chatId, workerKeys: null })),
              more: 0
            }
          }
        }
      }
    }
    await window.__orcaComponentFixtureHost.render(fixtureId, 'light')
  })
  console.log('Rendered sample chats.')
  await page.getByText('展会场地确认', { exact: true }).waitFor()
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/index.ts')
    useAppStore.setState({ settings: { ...useAppStore.getState().settings, uiLanguage: 'zh' } })
  })
  const all = page.getByRole('radio', { name: '全部', exact: true })
  const active = page.getByRole('radio', { name: '活跃事项', exact: true })
  const cold = page.getByRole('radio', { name: '已冷存事项', exact: true })
  const badge = page.getByText('已冷存', { exact: true })
  const visible = (title) => page.getByText(title, { exact: true }).isVisible()
  const draft = '展会场地确认',
    busy = '展会报名表',
    expiring = '物料清单',
    ordinary = '普通聊天'
  const shot = (name) =>
    page.screenshot({
      path: path.join(__dirname, name + '.png'),
      clip: { x: 0, y: 0, width: 350, height: 480 }
    })
  await shot('00-before')
  assert.equal(await all.count(), 0)
  const now = Date.now(),
    inbox = new FeishuInbox(dir)
  const second = new FeishuInbox(path.join(folder, 'feishu', 'ou_second'))
  const remote = new FeishuInbox(path.join(folder, 'feishu', 'ou_remote'))
  inbox.state.threadBindings = [
    topic('draft', now - day - 5000),
    topic('rollout', now - day + 20000)
  ]
  inbox.save()
  second.state.threadBindings = [topic('slack', now - day * 2)]
  second.state.followUps = [
    { session: route.session, chat: route.chat, topic: 'slack', kind: 'task', sentAt: now - day }
  ]
  second.save()
  remote.state.host = 'remote-box'
  remote.state.threadBindings = [topic('home', now - day * 2)]
  remote.save()
  await all.waitFor({ timeout: 12000 })
  assert.equal(await all.getAttribute('aria-checked'), 'true')
  assert.ok(await visible(ordinary))
  assert.equal(await badge.count(), 1)
  const projection = await page.evaluate(() =>
    window.proofFeishu.listMatterActivity(['local'], ['draft', 'rollout', 'slack', 'home'])
  )
  assert.deepEqual(projection.map((x) => x.sessionId).sort(), ['draft', 'rollout', 'slack'])
  assert.ok(projection.every((x) => Object.keys(x).sort().join(',') === 'coldAt,sessionId'))
  await shot('01-all')
  await active.click()
  assert.ok(
    (await visible(busy)) &&
      (await visible(expiring)) &&
      !(await visible(draft)) &&
      !(await visible(ordinary))
  )
  await shot('02-active')
  const search = page.getByRole('textbox')
  await search.fill('展会')
  await page.getByText('物料清单', { exact: true }).waitFor({ state: 'hidden' })
  await page.getByText('展会报名表', { exact: true }).waitFor()
  assert.ok(!(await visible(draft)) && !(await visible(ordinary)))
  await search.fill('')
  await page.getByText(expiring, { exact: true }).waitFor()
  await cold.click()
  assert.ok(
    (await visible(draft)) &&
      !(await visible(busy)) &&
      !(await visible(expiring)) &&
      !(await visible(ordinary))
  )
  await page.getByText(expiring, { exact: true }).waitFor({ timeout: 27000 })
  assert.equal(await badge.count(), 2)
  await shot('03-expired')
  const child = spawn(process.execPath, [path.join(__dirname, 'recall.cjs'), dir], {
    stdio: 'inherit'
  })
  await new Promise((resolve, reject) =>
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error('recall exited ' + code))
    )
  )
  await page.getByText(draft, { exact: true }).waitFor({ state: 'hidden', timeout: 12000 })
  assert.equal(await cold.getAttribute('aria-checked'), 'true')
  assert.ok(await visible(expiring))
  await shot('04-recalled')
  await active.click()
  assert.ok(
    (await visible(draft)) &&
      (await visible(busy)) &&
      !(await visible(ordinary)) &&
      !(await visible(expiring))
  )
  await shot('05-active-after-recall')
  await all.click()
  assert.ok(await visible(ordinary))
  assert.ok(!(await page.locator('body').innerText()).includes('PRIVATE_JOURNAL_CANARY'))
  const latest = fs.readFileSync(inbox.file)
  fs.writeFileSync(inbox.file, '{')
  await badge.waitFor({ state: 'hidden', timeout: 12000 })
  assert.ok((await visible(ordinary)) && (await visible(draft)) && (await visible(busy)))
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  fs.writeFileSync(inbox.file + '.new', latest)
  fs.renameSync(inbox.file + '.new', inbox.file)
  await pause(5200)
  assert.equal(await badge.count(), 0)
  await page.evaluate(() => {
    delete document.visibilityState
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await badge.waitFor({ timeout: 2000 })
  console.log(
    'PASS: missing journal, default All, ordinary chat, scoped multiple journals, busy old matter, idle deadline, same-tab recall by listener subprocess, search, corrupt journal recovery, visibility resume, restricted IPC projection.'
  )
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
