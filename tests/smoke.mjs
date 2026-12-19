import { spawn, execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { basename, join, dirname, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { once } from 'node:events'
import { chatFixture } from './chat.mjs'
import { setTimeout as delay } from 'node:timers/promises'

const pkg = JSON.parse(await readFile('package.json', 'utf8'))
// Prefer an explicit DSH_BIN, then the Node-adjacent install, then the global
// `dsh` command on PATH (macOS/Linux installs usually live outside Node's tree).
function dshCli() {
  if (process.env.DSH_BIN) return process.env.DSH_BIN
  const adjacent = join(dirname(process.execPath), 'node_modules/@deepseek-ai/dsh/lib/bin.js')
  if (existsSync(adjacent)) return adjacent
  try {
    const found = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['dsh'], {
      encoding: 'utf8',
    })
      .split(/\r?\n/)
      .find(Boolean)
    if (found) {
      const real = realpathSync(found.trim())
      if (basename(real) === 'bin.js') return real
    }
  } catch {}
  return adjacent
}
const cli = dshCli()
const version = JSON.parse(await readFile(join(dirname(cli), '../package.json'), 'utf8')).version
assert.ok(
  pkg.engines.dsh.split('||').some((range) => range.trim() === version),
  `DSH ${version} is not in engines.dsh ${pkg.engines.dsh}`,
)
await mkdir('.smoke', { recursive: true })
const home = await mkdtemp(resolve('.smoke/dsh-'))
const dir = join(home, 'profiles/web'),
  bundle = join(dir, 'node_modules', pkg.name)
await mkdir(bundle, { recursive: true })
execFileSync('tar', ['-xzf', pkg.name + '-' + pkg.version + '.tgz', '--strip-components=1', '-C', bundle])
await writeFile(
  join(dir, 'package.json'),
  JSON.stringify({
    name: 'dsh-profile-web',
    private: true,
    dependencies: { [pkg.name]: pkg.version },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pkg.name] } },
  }),
)
await writeFile(
  join(dir, 'probe.mjs'),
  `
export const inject=['tools','appReady','workspaceController']
export function apply(ctx) {
  ctx.effect(()=>ctx.appReady.onReady(async ()=>{
    await ctx.workspaceController.initializeDefault(AbortSignal.timeout(10000))
    const all = ctx.tools.getAll ? ctx.tools.getAll() : ctx.tools.schemas()
    const names = all.filter(t=>t.name.startsWith('one_thu_')).map(t=>t.name).sort()
    const value = await ctx.tools.get('one_thu_search').execute({area:'course',action:'status'}, {agent:{},signal:AbortSignal.timeout(3000)})
    const publicWeek = await ctx.tools.get('one_thu_campus').execute({topic:'calendar',date:'2026-12-15'}, {agent:{},signal:AbortSignal.timeout(3000)})
    const menu = await ctx.tools.get('one_thu_campus').execute({topic:'services',keyword:'考场'}, {agent:{},signal:AbortSignal.timeout(3000)})
    const catalog = await ctx.tools.get('one_thu_campus').execute({topic:'services',keyword:'课程库信息'}, {agent:{},signal:AbortSignal.timeout(3000)})
    console.log('INFO_QUERY_KEY '+JSON.parse(catalog).records[0])
    console.log('DIRECTORY_RESULT '+JSON.parse(menu).groups.学习[0])
    console.log('CAMPUS_RESULT '+JSON.stringify([names,JSON.parse(value),JSON.parse(publicWeek).calendar.week]))
  }))
}`,
)
const pingpong = process.argv.includes('--pingpong')
const chat = process.argv.includes('--chat')
  ? await chatFixture(
      bundle,
      process.argv.includes('--sport'),
      pingpong,
      process.argv.includes('--recording'),
      process.argv.includes('--directory'),
      process.argv.includes('--news'),
      process.argv.includes('--quality'),
    )
  : undefined
await writeFile(
  join(dir, 'cordis.patch.yml'),
  `${chat ? '- id: llm-deepseek\n  config: { baseURL: "' + chat.baseURL + '" }\n' : ''}- id: ui-settings-models
  config: { credentialOnboarding: false }
- id: workspace-controller
  config: { documentsDirectory: ${JSON.stringify(join(home, 'documents'))} }
- insert:
    - id: campus-probe
      name: ./probe.mjs
`,
)
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/TOKEN|SECRET|PASSWORD|KEY|^DSH_/i.test(k)),
)
if (chat)
  Object.assign(env, {
    DEEPSEEK_BASE_URL: chat.baseURL,
    DEEPSEEK_API_KEY: 'offline-fixture',
    NO_PROXY: '127.0.0.1,localhost',
  })
const child = spawn(
  process.execPath,
  [cli, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
  {
    cwd: home,
    env: { ...env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', USERPROFILE: home, HOME: home },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  },
)
let output = '',
  browser,
  page
const redact = (s) => s.replace(/https?:\/\/\S+/g, '[URL]').replace(/[a-zA-Z0-9_-]{34,}/g, '[redacted]')
child.stdout.on('data', (b) => (output += b))
child.stderr.on('data', (b) => (output += b))
try {
  let url
  for (let i = 0; i < 1200; i++) {
    url = output.match(/dsh web: (http:\/\/(?:127\.0\.0\.1|localhost):\d+\S*)/)?.[1]
    // HTTP can listen before the workspace and tools are ready for a first turn.
    if ((url && output.includes('CAMPUS_RESULT ')) || child.exitCode !== null) break
    await delay(100)
  }
  assert.ok(url, 'DSH startup failed')
  assert.match(output, /CAMPUS_RESULT /, 'DSH profile did not initialize')
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1376, height: 840 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(redact(e.message)))
  page.on('console', (m) => {
    if (m.type() === 'error' || /one-thu|slot entry crashed/.test(m.text()))
      errors.push(redact(m.text().slice(0, 250)))
  })
  await page.route('**/*', (r) =>
    new URL(r.request().url()).hostname === '127.0.0.1' || new URL(r.request().url()).hostname === 'localhost'
      ? r.continue()
      : r.abort(),
  )
  page.setDefaultTimeout(10000)
  // DSH animates its sidebar offscreen when the viewport becomes narrow.
  const narrow = async (width, height) => {
    await page.setViewportSize({ width, height })
    await page.waitForFunction(
      ({ width }) => {
        const rect = document.querySelector('.ot-panel')?.getBoundingClientRect()
        return !!rect && rect.left <= 1 && rect.width >= width - 10
      },
      { width },
      { timeout: 5000 },
    )
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  try {
    // The first-run notice can arrive after the sidebar becomes interactive.
    // Only dismiss that notice, never a campus confirmation or DSH approval.
    await page.addLocatorHandler(page.getByText('预览版说明', { exact: true }), async () => {
      await button('继续').click()
    })
    await button('清华校园').waitFor()
    if (chat) await chat.exercise(page)
    await button('清华校园').click()
    await page.locator('.ot-panel').waitFor()
    const gate = page.locator('header img.ot-gate')
    const gateCenter = () =>
      gate.evaluate(async (image) => {
        await image.decode()
        const rect = image.getBoundingClientRect()
        return rect.left + rect.width / 2
      })
    const initialCenter = await gateCenter()
    const header = await page.locator('.ot-panel header').boundingBox()
    assert.ok(Math.abs(initialCenter - header.x - header.width / 2) < 1, 'gate centered on desktop')
    console.log('Panel initial DOM nodes', await page.locator('.ot-panel *').count())
    if (chat && pingpong) {
      await button('体育场馆').click()
      if (chat.tomorrow) await page.getByRole('button', { name: /明天/ }).first().click()
      await button('场馆目录').click()
      await button('北体兵乓球').click()
      const court = button('北体兵乓球 乒16 19:00–20:30 可约')
      await court.waitFor()
      assert.equal(await button('北体兵乓球 乒1 19:00–20:30 不可选').isEnabled(), false)
      await court.scrollIntoViewIfNeeded()
      await page.locator('.ot-courts').screenshot({ path: '.smoke/courts.png' })
      const filter = page.getByRole('checkbox', { name: '仅看可选' })
      await filter.check()
      assert.equal(await button('北体兵乓球 乒1 19:00–20:30 不可选').count(), 0)
      assert.equal(await court.count(), 1)
      await button('按球台').click()
      await button('本科选课').click()
      assert.equal(await page.locator('.ot-courts').count(), 0)
      await button('体育场馆').click()
      await court.waitFor()
      assert.equal(await filter.isChecked(), true)
      assert.equal(await button('按球台').getAttribute('aria-pressed'), 'true')
      await filter.uncheck()
      await court.click()
      await button('核对详情').click()
      await button('确认前往预约').waitFor()
      assert.match(await page.locator('dialog[open]').innerText(), /乒16/)
      await page.keyboard.press('Escape')
      await button('按时间').click()
      await narrow(390, 810)
      await court.scrollIntoViewIfNeeded()
      await delay(350)
      await page.locator('.ot-courts').screenshot({ path: '.smoke/courts-mobile.png' })
      assert.ok(await page.locator('.ot-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
      await page.setViewportSize({ width: 1376, height: 840 })
      const timings = page.locator('.ot-history')
      await timings.locator('summary').click()
      await timings.getByText('体育网页菜单', { exact: true }).first().waitFor()
      await timings.getByText('体育网页场次', { exact: true }).first().waitFor()
      assert.doesNotMatch(await timings.innerText(), /乒乓球|兵乓球|乒16|https?:/)
      await timings.locator('summary').click()
      await button('检查连接').click()
      await button('退出').click()
      await button('确认退出').click()
      await button('校园登录').waitFor()
      await button('本科选课').click()
    }
    await page.screenshot({ path: '.smoke/desktop.png' })
    const started = performance.now()
    const elapsed = () => Math.round(performance.now() - started)
    const trackStatus = (response) => {
      if (response.url().endsWith('/api/plugins/one-thu/request') && response.request().method() === 'POST')
        console.log('Initial panel status HTTP', response.status(), elapsed(), 'ms')
    }
    page.on('response', trackStatus)
    await button('检查连接').click()
    await page.getByText('校园尚未连接，请先点击「校园登录」。', { exact: true }).waitFor()
    page.off('response', trackStatus)
    console.log('Initial panel status visible', elapsed(), 'ms')
    await button('微积分').click()
    async function expectLoginRequired(control, method) {
      const denied = page.waitForResponse((r) => {
        if (!r.url().endsWith('/api/plugins/one-thu/request') || r.request().method() !== 'POST') return false
        const request = r.request().postDataJSON()
        return request.method === method && (method !== 'query' || request.params.action === 'search')
      })
      await control.click()
      const response = await denied
      assert.equal(response.status(), 400, method)
      const result = await response.json()
      assert.equal(result.kind, 'portal', method + ' should require campus login')
      assert.equal(result.loginRequired, true, method)
      assert.match(result.error, /请先点击「校园登录」/)
      await page.getByRole('alert').filter({ hasText: result.error }).waitFor()
    }
    await expectLoginRequired(button('查课'), 'query')
    async function chatAndBack() {
      await page.getByText('新会话', { exact: true }).first().click()
      await page.locator('.ot-panel').waitFor({ state: 'hidden' })
      await button('清华校园').click()
      await page.locator('.ot-panel').waitFor()
    }
    await page.locator('.ot-history summary').click()
    await page
      .locator('.ot-history')
      .getByText('one_thu_search course/search', { exact: true })
      .first()
      .waitFor()
    assert.doesNotMatch(await page.locator('.ot-history').innerText(), /微积分|2026-2027/)
    await chatAndBack()
    assert.equal(await page.getByLabel('关键词').inputValue(), '微积分')
    assert.match(output, /DIRECTORY_RESULT 考试安排/)
    assert.match(output, /INFO_QUERY_KEY 课程库信息/)
    await button('办事导航').click()
    const group = page.locator('.ot-groups details').first()
    assert.equal(await group.evaluate((el) => el.open), false)
    assert.equal(await page.locator('.ot-groups a').count(), 0)
    await group.locator('summary').click()
    await group.getByRole('link', { name: '打开考试安排（学习）' }).waitFor()
    await group.locator('summary').click()
    assert.equal(await group.evaluate((el) => el.open), false)
    await page.getByLabel('查找办事入口').fill('续借')
    const serviceLink = (name) => page.getByRole('link', { name, exact: true }).first()
    await serviceLink('打开清华大学图书馆（校方网站）').waitFor()
    await chatAndBack()
    assert.equal(await page.getByLabel('查找办事入口').inputValue(), '续借')
    await expectLoginRequired(serviceLink('打开清华大学图书馆（校方网站）'), 'visit')
    await button('清空筛选').click()
    await button('毕业要求').click()
    await serviceLink('打开培养方案完成情况（学习）').waitFor()
    await button('清空筛选').click()
    await page.getByLabel('服务分类').selectOption('财务')
    await serviceLink('打开学费、住宿费电子发票下载（财务）').waitFor()
    await page.screenshot({ path: '.smoke/directory.png' })
    await narrow(390, 810)
    await page.getByLabel('服务分类').selectOption('公共服务')
    await delay(550)
    if (await button('清华校园').isVisible()) await button('清华校园').click()
    await delay(450)
    await page.screenshot({ path: '.smoke/directory-mobile.png' })
    assert.ok(await page.locator('.ot-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.setViewportSize({ width: 1376, height: 840 })
    for (const tab of ['体育场馆', '研讨间', '自习座位', '活动室']) {
      await button(tab).click()
      await page.getByRole('heading', { name: tab, exact: true }).waitFor()
    }
    assert.equal(await page.getByRole('button', { name: '校园登录', exact: true }).count(), 1)
    assert.doesNotMatch(await page.locator('.ot-panel').innerText(), /终端|npm run|导入本人/)
    const snapshot = output.match(/CAMPUS_RESULT (.+)/)
    assert.ok(snapshot, 'No tool probe')
    const [registered, { dispatchedAt, completedAt, latencyMs, ...portalStatus }, week] = JSON.parse(snapshot[1])
    assert.ok(Number.isInteger(dispatchedAt) && completedAt >= dispatchedAt)
    assert.ok(Number.isInteger(latencyMs) && latencyMs >= 0)
    assert.deepEqual([registered, portalStatus, week], [
      ['one_thu_action', 'one_thu_campus', 'one_thu_search'],
      { status: 'ok', connected: false, message: '校园尚未连接，请先点击「校园登录」。' },
      14,
    ])
    await button('体育场馆').click()
    await page.screenshot({ path: '.smoke/sport.png' })
    // Public academic dates must work without any account or campus requests.
    await button('学习日程').click()
    await page.getByLabel('起始日期').fill('2026-12-16')
    await chatAndBack()
    await page.getByLabel('起始日期').waitFor()
    assert.equal(await page.getByLabel('起始日期').inputValue(), '2026-12-16')
    const calendarCalls = []
    const watchCalendar = (request) => {
      if (
        request.url().endsWith('/api/plugins/one-thu/request') &&
        request.method() === 'POST' &&
        request.postDataJSON().method === 'campus'
      )
        calendarCalls.push(request.postDataJSON().params)
    }
    page.on('request', watchCalendar)
    await button('周历校历').click()
    const calendarDate = page.getByLabel('校历日期', { exact: true })
    await calendarDate.fill('2026-12-15')
    await page.getByText('第 14 周 · 双周', { exact: true }).waitFor()
    await page.locator('.ot-cal').screenshot({ path: '.smoke/calendar.png' })
    const overview = page.locator('.ot-cal-term')
    await overview.locator('summary').click()
    await overview.getByText('中秋节放假', { exact: true }).click()
    assert.equal(await calendarDate.inputValue(), '2026-09-25')
    await overview.locator('summary').click()
    await calendarDate.fill('2026-12-15')
    await button('下周').click()
    assert.equal(await calendarDate.inputValue(), '2026-12-22')
    await button('下周').click()
    await page.getByText('2026-12-28 至 2027-01-03', { exact: true }).waitFor()
    await page.locator('.ot-cal-summary').getByText('元旦放假', { exact: true }).click()
    assert.equal(await calendarDate.inputValue(), '2027-01-01')
    await calendarDate.fill('2027-01-22')
    await page.getByRole('heading', { name: '寒假', exact: true }).waitFor()
    assert.equal(await page.getByLabel('跳转教学周').isEnabled(), false)
    await page.getByLabel('校历学期').selectOption('2026-2027-3')
    await page.getByLabel('跳转教学周').selectOption('11')
    await page.getByText('2027-09-06 至 2027-09-12', { exact: true }).waitFor()
    await narrow(390, 850)
    await page.emulateMedia({ colorScheme: 'dark' })
    await calendarDate.fill('2027-04-30')
    await page.locator('.ot-cal-summary').getByText('校庆及劳动节放假调休', { exact: true }).waitFor()
    // DSH animates its sidebar offscreen when the viewport becomes narrow.
    await page.getByLabel('校历学期').click({ trial: true })
    await page.locator('.ot-cal').screenshot({ path: '.smoke/calendar-mobile.png', animations: 'disabled' })
    assert.ok(await page.locator('.ot-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await button('下个月').click()
    await button('上个月').click()
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 1376, height: 840 })
    assert.deepEqual(calendarCalls, [])
    await calendarDate.fill('2026-12-15')
    await button('查看本周日程').click()
    await page.getByRole('alert').filter({ hasText: '请先点击' }).waitFor()
    assert.equal(calendarCalls.at(-1).topic, 'agenda')
    assert.equal(calendarCalls.at(-1).date, '2026-12-14')
    page.off('request', watchCalendar)
    // Only the following UI exercise uses synthetic data. Never forward a write.
    await button('本科选课').click()
    const calls = []
    let signedIn = false,
      savedProfile = false,
      autoLogin = true,
      background = false
    let warmups = 0
    let needChoice = false
    let windowsLogin = false
    let loginPaused = false
    let delayStatus
    let card = 12
    const sportCalls = []
    const spaceCalls = []
    await page.route('**/api/plugins/one-thu/request', async (r) => {
      const { method, params } = r.request().postDataJSON()
      if (delayStatus && method === 'query' && params.action === 'status') await delayStatus.promise
      if (method === 'records') {
        assert.equal(params.topic, 'records')
        if (params.keyword === '餐饮服务') assert.equal(params.refresh, true)
        const detail = params.keyword === '方案课程'
        if (detail) assert.equal(params.filter, '示例数学基础')
        return r.fulfill({
          json: {
            name: params.keyword,
            source: '模拟教务 · ' + params.keyword,
            summary: { 方案内: 58.5, 必修: 36, 限选: 22.5, 未完成课组: 1 },
            columns: detail
              ? ['课组', '课号', '课程', '修读状态']
              : ['属性', '课组', '要求学分', '已认学分', '差学分', '差门数'],
            rows: detail
              ? [['示例数学基础', '12345673', '微积分', '未完成']]
              : [['必修', '示例数学基础', '8', '5', '3', '1']],
            page: 1,
            matches: 1,
            observedAt: new Date().toISOString(),
            note: '模拟数据，仅供测试。',
          },
        })
      }
      if (method === 'warmup') {
        assert.deepEqual(params, {})
        assert.ok(savedProfile && autoLogin && !signedIn && !loginPaused)
        warmups++
        signedIn = background = true
        return r.fulfill({
          json: {
            opened: true,
            connected: true,
            remembered: true,
            background,
            autoLogin,
            windowsLogin,
            loginPaused,
          },
        })
      }
      if (method === 'chooseAccount') {
        assert.deepEqual(params, { confirmed: true })
        assert.ok(needChoice && autoLogin)
        needChoice = background = false
        return r.fulfill({ json: { opened: true, connected: true, remembered: true, autoLogin } })
      }
      if (method === 'resumeLogin') {
        assert.deepEqual(params, { confirmed: true, enabled: true })
        assert.ok(autoLogin && windowsLogin && loginPaused)
        loginPaused = false
        return r.fulfill({ json: { autoLogin, windowsLogin, loginPaused } })
      }
      if (method === 'windowsLogin') {
        assert.deepEqual(params, { confirmed: true, enabled: !windowsLogin })
        assert.ok(autoLogin)
        windowsLogin = params.enabled
        return r.fulfill({ json: { autoLogin, windowsLogin } })
      }
      if (method === 'autoLogin') {
        assert.deepEqual(params, { confirmed: true, enabled: !autoLogin })
        autoLogin = params.enabled
        windowsLogin = false
        return r.fulfill({
          json: {
            autoLogin,
            windowsLogin,
            message: autoLogin ? '已开启本机自动登录。' : '已关闭本机自动登录。',
          },
        })
      }
      if (method === 'remember') {
        assert.deepEqual(params, { confirmed: true })
        signedIn = true
        return r.fulfill({ json: { opened: true, remembered: true, autoLogin, message: '已打开校园窗口。' } })
      }
      if (method === 'background') {
        assert.deepEqual(params, { confirmed: true })
        background = true
      }
      if (method === 'query' && params.action === 'login') {
        background = savedProfile && !signedIn
        signedIn ||= savedProfile
      }
      if (method === 'background' || (method === 'query' && ['status', 'login'].includes(params.action)))
        return r.fulfill({
          json: {
            opened: signedIn,
            connected: signedIn && !needChoice,
            windowsLogin,
            loginPaused,
            remembered: signedIn || savedProfile,
            background,
            autoLogin,
          },
        })
      if (params.area === 'space') {
        spaceCalls.push([method, params])
        if (params.action === 'verify')
          return r.fulfill({ json: { opened: true, message: '已打开研讨间验证页。' } })
        if (spaceCalls.length === 1)
          return r.fulfill({ status: 400, json: { error: '研讨间系统要求绑定邮箱。', kind: 'verification' } })
        return r.fulfill({
          json: {
            serviceState: '查询已授权',
            rows: [
              {
                title: '北馆 2F-02',
                ref: 'sample',
                detail: '研讨间 · 2–4 人',
                info: '14:00 – 15:00',
                actions: ['reserve'],
                start: '14:00',
                end: '15:00',
              },
            ],
          },
        })
      }
      if (params.area === 'sport') {
        sportCalls.push(params.action)
        if (params.action === 'mine')
          return r.fulfill({
            json: {
              rows: [{ ref: 'order', title: '网页订单', actions: [] }],
              message: '请在学校页面核对取消。',
            },
          })
        if (params.action === 'lotteries')
          return r.fulfill({
            json: { rows: [{ ref: 'draw', title: '抽签示例', actions: [], info: '待出签' }] },
          })
        assert.equal(params.keyword, '羽毛球')
        return r.fulfill({
          json: {
            rows: [
              {
                ref: 'court',
                title: '甲馆羽毛球',
                detail: params.date + ' · 08:00 – 09:00',
                actions: ['sport'],
              },
            ],
          },
        })
      }
      if (params.operation === 'sport') {
        assert.deepEqual(params.items, [{ ref: 'court' }])
        sportCalls.push('preview')
        return r.fulfill({
          json: { ticket: 'sports-ticket', preview: '前往预约', lines: ['甲馆羽毛球 · 08:00 – 09:00'] },
        })
      }
      if (params.ticket === 'sports-ticket') {
        sportCalls.push(method)
        return r.fulfill({ json: { lines: ['已核对测试场地，请本人选场。'] } })
      }
      if (method === 'close') {
        signedIn = false
        assert.equal(params.confirmed, true)
        return r.fulfill({ json: { message: '已退出校园登录。' } })
      }
      if (method === 'campus') {
        if (!signedIn)
          return r.fulfill({
            status: 400,
            json: { error: '请先点击「校园登录」，在学校统一认证窗口完成验证。', loginRequired: true },
          })
        if (params.topic === 'courses')
          return r.fulfill({ json: { notes: [], entries: [{ kind: '学堂', courseId: 'cs1', title: '测试课程' }] } })
        if (params.topic === 'notices') {
          assert.equal(params.courseId, 'cs1')
          return r.fulfill({ json: { notes: [], entries: [
            { kind: '公告', title: '调课', body: '周四调整\n<em>教室</em>' },
            { kind: '公告', title: '图片', bodyIssue: '含图片，请在网络学堂查看原图。' },
          ] } })
        }
        if (params.topic === 'news') {
          const item = { kind: '新闻', newsId: '0123456789abcdef', title: '校园讲座', detail: '示例单位' }
          if (params.newsId) {
            assert.equal(params.newsId, item.newsId)
            item.body = '周四晚七点，面向全校本科生。'
            item.bodyMethod = 'ocr'
            item.bodySource = '我们的家园'
            item.bodyIssue = '本机图片识别，请核对时间。'
            item.attachments = ['讲座日程.pdf']
          }
          const entries = params.newsId ? [item] : [item, { kind: '新闻', title: '其他资讯' }]
          return r.fulfill({ json: { notes: [], entries } })
        }
        if (params.topic === 'calendar') {
          assert.deepEqual(params, { topic: 'calendar', date: '2027-09-22', sync: true })
          return r.fulfill({
            json: {
              entries: [],
              notes: [],
              terms: [
                { semester: '2027-2028-1', first: '2027-09-20', last: '2028-01-23', source: '网络学堂' },
              ],
            },
          })
        }
        if (params.topic === 'electricity') {
          if (background) {
            background = false
            return r.fulfill({ status: 400, json: { error: '宿舍电费需要本人验证。' } })
          }
          return r.fulfill({
            json: {
              entries: [{ kind: '宿舍电费', time: '', title: '剩余 42.5 度', detail: '上次抄表记录' }],
              notes: [],
            },
          })
        }
        if (params.topic === 'rain' && !background)
          return r.fulfill({
            json: {
              entries: [
                {
                  kind: '作业',
                  title: '已批改样本',
                  time: '',
                  detail: '雨课堂 · 数学 · 已批改',
                  pending: false,
                },
                {
                  kind: '作业',
                  title: '待核对样本',
                  time: '',
                  detail: '雨课堂试卷 · 数学 · 部分完成',
                  pending: true,
                },
              ],
              notes: [],
            },
          })
        if (params.topic === 'rain' || params.topic === 'oj') {
          background = false
          return r.fulfill({
            status: 400,
            json: { error: params.topic === 'rain' ? '雨课堂需要扫码验证。' : 'OJ 需要身份验证。' },
          })
        }
        if (params.topic === 'card') {
          const balance = card
          card = 35
          return r.fulfill({
            json: {
              entries: [{ kind: '校园卡', title: balance + ' 元', time: '', detail: '正常' }],
              notes: [],
              balance,
            },
          })
        }
        return r.fulfill({
          json: {
            entries: [
              { kind: '课程', title: '微积分', time: '周一 08:00', detail: '六教 · 示例教室' },
              { kind: '日程', title: '小组讨论', time: '周一 15:00', detail: '图书馆研讨间' },
              {
                kind: '作业',
                title: '程序设计 · 第四次作业',
                pending: true,
                time: '周二 23:59',
                detail: '网络学堂',
              },
            ],
            notes: ['离线示例数据'],
          },
        })
      }
      if (params.action === 'ratings') {
        assert.equal(params.courseCode, '12345673')
        assert.equal(params.keyword, '微积分')
        assert.equal(params.section, '01')
        return r.fulfill({
          json: {
            ratings: {
              name: '微积分',
              code: params.courseCode,
              section: params.section,
              semester: params.semester,
              notes: [],
              official: [
                { teacher: '示例教师', mean: 6.5, count: 2, highPercent: 100, counts: [0, 0, 0, 0, 0, 1, 1] },
              ],
              community: [
                {
                  department: '示例院系',
                  mean: 4.5,
                  count: 2,
                  teacher: '示例教师',
                  communityId: '722',
                },
              ],
            },
          },
        })
      }
      if (params.action === 'timetable')
        return r.fulfill({
          json: { schedule: [{ day: '周一', hours: '08:00–09:35', title: '微积分', detail: '测试数据' }] },
        })
      calls.push([method, params])
      const row = {
        title: '微积分',
        ref: 'fixture',
        detail: '12345673 / 01 · 示例教师',
        info: '余量 6 / 30',
        course: { code: '12345673', seq: '01', teacher: '示例教师', credits: 3, spans: [] },
        actions: ['enroll'],
      }
      return r.fulfill({
        json:
          method === 'query'
            ? { rows: [row] }
            : method === 'preview'
              ? { ticket: 'fixture-ticket', lines: ['微积分 · 第一志愿'], preview: '提交选课' }
              : { lines: ['模拟提交完成'] },
      })
    })
    await button('学习日程').click()
    const rainBox = page.getByRole('checkbox', { name: '雨课堂', exact: true })
    const ojBox = page.getByRole('checkbox', { name: 'OJ', exact: true })
    await rainBox.check()
    await ojBox.check()
    await button('查询七日日程').click()
    const oldPrompt = page.getByRole('alert').filter({ hasText: '请先点击「校园登录」' })
    await oldPrompt.waitFor()
    const save = page.getByRole('checkbox', { name: '在本机保留登录' })
    assert.equal(await save.isChecked(), false)
    await save.check()
    await page.getByText(/仅限个人设备/).waitFor()
    await button('校园登录').click()
    await page.getByText('已启用本机保留登录').waitFor()
    await button('检查连接').click()
    await page.getByText('门户已连接', { exact: true }).waitFor()
    const automatic = page.getByRole('checkbox', { name: '自动登录', exact: true })
    assert.equal(await automatic.isChecked(), true)
    const win = page.getByRole('checkbox', { name: 'Windows 凭据', exact: true })
    assert.equal(await win.isChecked(), false)
    await win.click()
    await page.getByText('DSH-OneTHU-id.tsinghua.edu.cn', { exact: true }).waitFor()
    await narrow(390, 810)
    const consent = page.locator('dialog[open]')
    await button('已配置，允许使用').click({ trial: true })
    await consent.screenshot({ path: '.smoke/windows-consent.png', animations: 'disabled' })
    assert.equal(await consent.locator('input').count(), 0)
    assert.ok(await consent.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.keyboard.press('Escape')
    assert.equal(windowsLogin, false)
    await win.click()
    await button('已配置，允许使用').click()
    await page.getByText('密码为空时使用本机凭据，替换页面记住的账号', { exact: true }).waitFor()
    assert.ok(await win.isChecked())
    await page.locator('.ot-panel').screenshot({ path: '.smoke/windows-switch.png', animations: 'disabled' })
    await win.click()
    await page.getByText('可选，开启前请先配置本机凭据', { exact: true }).waitFor()
    assert.equal(await win.isChecked(), false)
    await page.setViewportSize({ width: 1376, height: 840 })
    await automatic.click()
    await page.getByText('已关闭本机自动登录。', { exact: true }).waitFor()
    assert.equal(await automatic.isChecked(), false)
    assert.equal(await win.count(), 0)
    await automatic.click()
    await page.getByText(/插件不读取密码/).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await automatic.isChecked(), false)
    await automatic.click()
    await button('确认开启').click()
    await page.getByText('已开启本机自动登录。', { exact: true }).waitFor()
    assert.equal(await automatic.isChecked(), true)
    await automatic.click()
    await page.getByText('已关闭本机自动登录。', { exact: true }).waitFor()
    assert.equal(await automatic.isChecked(), false)
    await button('转入后台').click()
    await page.getByText(/保存填写的内容/).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(background, false)
    await button('转入后台').click()
    await button('确认转入后台').click()
    await page.getByText('后台已连接', { exact: true }).waitFor()
    assert.equal(await button('转入后台').count(), 0)
    await oldPrompt.waitFor({ state: 'hidden' })
    assert.ok(await rainBox.isChecked())
    assert.ok(await ojBox.isChecked())
    await button('本科选课').click()
    await button('校园窗口').click()
    await page.getByText('门户已连接', { exact: true }).waitFor()
    assert.equal(background, false)
    await button('研讨间').click()
    const roomDate = new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10)
    await page.getByLabel('预约日期').fill(roomDate)
    await page.getByLabel('总人数', { exact: true }).fill('2')
    await page.getByLabel('连续分钟', { exact: true }).fill('60')
    await page.getByLabel('最早开始', { exact: true }).fill('14:00')
    await page.getByLabel('最晚结束', { exact: true }).fill('17:00')
    await button('查询空闲').click()
    await page.getByRole('alert').filter({ hasText: '绑定邮箱' }).waitFor()
    await button('前往研讨间验证').click()
    await page.getByText('已打开研讨间验证页。').waitFor()
    assert.equal(spaceCalls.length, 2)
    await button('验证后重查').click()
    await page.getByText('本次业务 · 查询已授权', { exact: true }).waitFor()
    await page.getByText('北馆 2F-02', { exact: true }).waitFor()
    assert.deepEqual(spaceCalls[0], spaceCalls[2])
    assert.equal(spaceCalls[0][1].people, 2)
    assert.equal(spaceCalls[0][1].durationMinutes, 60)
    assert.deepEqual(
      spaceCalls.map(([m, q]) => [m, q.action]),
      [
        ['query', 'search'],
        ['query', 'verify'],
        ['query', 'search'],
      ],
    )
    await page.locator('.ot-panel').screenshot({ path: '.smoke/space-filter.png' })
    await narrow(390, 840)
    await page.getByLabel('总人数', { exact: true }).click({ trial: true })
    assert.ok(await page.locator('.ot-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.locator('.ot-panel').screenshot({ path: '.smoke/space-narrow.png', animations: 'disabled' })
    await page.setViewportSize({ width: 1376, height: 840 })
    await chatAndBack()
    await page.getByLabel('总人数', { exact: true }).waitFor()
    assert.equal(await page.getByLabel('总人数', { exact: true }).inputValue(), '2')
    assert.equal(await page.getByText('北馆 2F-02', { exact: true }).count(), 0)
    await button('本科选课').click()
    await button('查课').click()
    await button('查看评分').click()
    const ratings = page.locator('dialog[open] .ot-scores')
    await ratings.waitFor()
    assert.match(await ratings.innerText(), /6.50 \/ 7/)
    assert.match(await ratings.innerText(), /4.50 \/ 5/)
    assert.equal(await ratings.locator('meter').count(), 7)
    assert.match(await ratings.innerText(), /课序号 01/)
    assert.match(await ratings.innerText(), /社区条目 #722/)
    await narrow(390, 810)
    await delay(350)
    assert.ok(await ratings.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.locator('dialog[open]').screenshot({ path: '.smoke/ratings-mobile.png' })
    await button('关闭评分').click()
    await page.setViewportSize({ width: 1376, height: 840 })
    await button('加入清单').click()
    assert.equal(await button('核对并选课').isEnabled(), false)
    await page.getByRole('combobox', { name: '课程类别' }).selectOption('required')
    await button('核对并选课').click()
    await button('核对详情').click()
    await button('确认提交选课').waitFor()
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['query', 'preview'],
    )
    await page.keyboard.press('Escape')
    await button('核对并选课').click()
    await button('核对详情').click()
    await button('确认提交选课').click()
    await page.getByText('模拟提交完成', { exact: true }).waitFor()
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['query', 'preview', 'discard', 'preview', 'confirm'],
    )
    assert.deepEqual(calls.at(-1)[1], { ticket: 'fixture-ticket' })
    await button('周课表').click()
    await page.getByText('08:00–09:35').waitFor()
    await button('培养方案').click()
    await button('查询学分进度').click()
    await page.getByText('58.5 学分', { exact: true }).waitFor()
    await page.locator('.ot-records').screenshot({ path: '.smoke/records.png' })
    await narrow(390, 840)
    await button('示例数学基础').click()
    await button('按课号查班').waitFor()
    assert.ok(await page.locator('.ot-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.getByLabel('查询类别', { exact: true }).click({ trial: true })
    assert.ok(await page.locator('.ot-sheet').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page
      .locator('.ot-records')
      .screenshot({ path: '.smoke/records-narrow.png', animations: 'disabled' })
    await button('按课号查班').click()
    await page.getByText('余量 6 / 30', { exact: false }).first().waitFor()
    assert.equal(calls.at(-1)[1].by, 'code')
    assert.equal(calls.at(-1)[1].keyword, '12345673')
    await page.setViewportSize({ width: 1376, height: 840 })
    await button('办事导航').click()
    await button('直接查询').click()
    const recordCategory = page.getByLabel('查询类别', { exact: true })
    const itemSelect = page.getByLabel('查询事项', { exact: true })
    const sourceSelect = page.getByLabel('查询来源', { exact: true })
    await button('校方入口').click()
    await page.getByLabel('查找办事入口').fill('课程库信息')
    await button('插件内查询课程库信息').click()
    assert.equal(await recordCategory.inputValue(), 'INFO · 学习')
    assert.equal(await itemSelect.inputValue(), '课程库信息')
    assert.equal(await page.getByText('模拟教务 · 课程库信息', { exact: true }).count(), 0)
    await button('查询课程库信息').click()
    await page.getByText('模拟教务 · 课程库信息', { exact: true }).waitFor()
    await recordCategory.selectOption('INFO · 在线服务')
    await itemSelect.selectOption('工程硕博士培养改革专项试点全日制研究生联合培养协议（示范文本）')
    await narrow(390, 840)
    assert.ok(await page.locator('.ot-records').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.setViewportSize({ width: 1376, height: 840 })
    await recordCategory.selectOption('生活服务')
    await itemSelect.selectOption('餐饮服务')
    assert.equal(await sourceSelect.inputValue(), 'public')
    await page.getByText(/食堂及楼层的常规营业时段/).waitFor()
    await button('刷新官网').click()
    await page.getByText('模拟教务 · 餐饮服务', { exact: true }).waitFor()
    await sourceSelect.selectOption('campus')
    assert.equal(await button('刷新官网').count(), 0)
    await page.getByText(/校内来源尚待实号核验/).waitFor()
    await itemSelect.selectOption('网上报修')
    assert.equal(await sourceSelect.count(), 0)
    await page.getByLabel('报修日期').fill('2026-12-16')
    await itemSelect.selectOption('门诊排班')
    assert.equal(await sourceSelect.inputValue(), 'public')
    await recordCategory.selectOption('图书与空间')
    await itemSelect.selectOption('小班辅导')
    assert.equal(await page.locator('.ot-records input[type=date]').inputValue(), '')
    await narrow(390, 840)
    assert.ok(await page.locator('.ot-records').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await page.setViewportSize({ width: 1376, height: 840 })
    for (const [category, item, hint] of [
      ['学习与待办', '门户待办', '按来源汇总的待办数量'],
      ['学习与待办', '文素讲座', '已听讲座列表'],
      ['图书与空间', '当前借阅', '不会替你续借'],
      ['科研与交流', 'SRT', '当前项目页'],
      ['财务与资助', '学费发票', '不下载票据'],
      ['就业与离校', '招聘信息', '公开招聘首页'],
    ]) {
      await page.getByLabel('查询类别', { exact: true }).selectOption({ label: category })
      await page.getByLabel('查询事项', { exact: true }).selectOption({ label: item })
      await page.locator('.ot-records').getByText(hint, { exact: false }).waitFor()
    }
    await page
      .locator('.ot-records')
      .screenshot({ path: '.smoke/records-public.png', animations: 'disabled' })
    await page.getByLabel('查询类别', { exact: true }).selectOption({ label: '图书与空间' })
    assert.ok(await button('检索馆藏').isDisabled())
    await page.getByLabel('查询筛选词').fill('线性代数')
    assert.ok(await button('检索馆藏').isEnabled())
    await button('学习日程').click()
    await page.locator('.ot-desk').waitFor({ state: 'detached' })
    await button('查询七日日程').click()
    for (const mode of ['极简', '完整', '实用']) {
      await button(mode).click()
      await page.getByText('程序设计 · 第四次作业').waitFor()
      await page.getByText('七天内待交或待核对 1 项').waitFor()
    }
    assert.ok(Math.abs((await gateCenter()) - initialCenter) < 1, 'gate stays centered after login')
    await page.screenshot({ path: '.smoke/agenda.png' })
    await button('网络学堂').click()
    await button('公告').click()
    const notice = page.locator('.ot-notice')
    await notice.locator('summary').click()
    assert.equal(await notice.locator('p').innerText(), '周四调整\n<em>教室</em>')
    assert.equal(await notice.locator('em').count(), 0)
    await page.getByText('含图片，请在网络学堂查看原图。').waitFor()
    await notice.locator('summary').click()
    assert.ok(await notice.locator('p').isHidden())
    // Supplemental dates should survive the round trip through the personal agenda.
    await button('周历校历').click()
    await calendarDate.fill('2027-09-22')
    await page.getByRole('heading', { name: '暂无周次' }).waitFor()
    await button('同步网络学堂学期').click()
    await page.getByText(/已核对网络学堂的学期日期/).waitFor()
    await button('查看本周日程').click()
    await page.getByText('七天内待交或待核对 1 项').waitFor()
    await page.locator('.ot-agenda-calendar').click()
    await page.getByText('第 1 周 · 单周', { exact: true }).waitFor()
    assert.equal(await calendarDate.inputValue(), '2027-09-20')
    assert.equal(await page.getByLabel('校历学期').inputValue(), '2027-2028-1')
    for (const service of ['雨课堂', 'OJ 作业']) {
      await button('转入后台').click()
      await button('确认转入后台').click()
      await page.getByText('后台已连接', { exact: true }).waitFor()
      await button(service).click()
      await page
        .getByRole('alert')
        .filter({ hasText: service === '雨课堂' ? '扫码验证' : 'OJ 需要身份验证' })
        .waitFor()
      await page.getByText('门户已连接', { exact: true }).waitFor()
      assert.equal(background, false)
      if (service === '雨课堂') {
        await button('查询雨课堂').click()
        const done = page.getByRole('article').filter({ hasText: '已批改样本' })
        await done.getByText('雨课堂 · 数学 · 已批改', { exact: true }).waitFor()
        assert.equal(await done.locator('.ot-due').count(), 0)
        await page.getByRole('article').filter({ hasText: '待核对样本' }).locator('.ot-due').waitFor()
      }
    }
    await button('校园生活').click()
    await button('查询校园卡').click()
    await page.getByText(/校园卡余额偏低/).waitFor()
    await button('刷新').click()
    await page.getByText('35 元').waitFor()
    assert.equal(await page.getByText(/校园卡余额偏低/).count(), 0)
    await button('清华新闻').click()
    await button('查看正文').click()
    await page.getByText('周四晚七点，面向全校本科生。').waitFor()
    await page.getByText('附件 · 讲座日程.pdf').waitFor()
    await page.getByText('我们的家园 · 本机图片识别', { exact: true }).waitFor()
    await page.getByText('本机图片识别，请核对时间。', { exact: true }).waitFor()
    await page.getByText('其他资讯', { exact: true }).waitFor()
    await page.getByText('资讯正文', { exact: true }).click()
    await page.getByText('周四晚七点，面向全校本科生。').waitFor({ state: 'hidden' })
    await button('转入后台').click()
    await button('确认转入后台').click()
    await page.getByText('后台已连接', { exact: true }).waitFor()
    await button('宿舍电费').click()
    await page.getByRole('alert').filter({ hasText: '宿舍电费需要本人验证' }).waitFor()
    await page.getByText('门户已连接', { exact: true }).waitFor()
    await button('查询宿舍电费').click()
    await page.getByText('剩余 42.5 度').waitFor()
    await button('体育场馆').click()
    await button('羽毛球').click()
    await page.getByRole('button', { name: /明天/ }).first().click()
    const selected = await page.getByLabel('预约日期').first().inputValue()
    await button('查询空闲').click()
    await page.getByText(selected + ' · 08:00 – 09:00').waitFor()
    await button('前往预约').click()
    await button('核对详情').click()
    await button('确认前往预约').waitFor()
    await page.keyboard.press('Escape')
    await button('前往预约').click()
    await button('核对详情').click()
    await button('确认前往预约').click()
    await page.getByText('已核对测试场地，请本人选场。').waitFor()
    await button('查看最新记录').click()
    await page.getByText('网页订单').waitFor()
    assert.equal(await page.getByRole('button', { name: '取消预约' }).count(), 0)
    await button('抽签记录').click()
    await page.getByText('待出签').waitFor()
    assert.deepEqual(sportCalls, ['search', 'preview', 'discard', 'preview', 'confirm', 'mine', 'lotteries'])
    await button('查空闲').click()
    await page.emulateMedia({ colorScheme: 'dark' })
    await delay(450)
    await page.screenshot({ path: '.smoke/dark.png' })
    await page.emulateMedia({ colorScheme: 'light' })
    await narrow(390, 810)
    await delay(500)
    await page.screenshot({ path: '.smoke/mobile.png' })
    const mobileGate = await gate.boundingBox()
    const account = await page.locator('header .ot-account').boundingBox()
    assert.ok(mobileGate.width > 120 && mobileGate.y + mobileGate.height <= account.y)
    await page.locator('.ot-panel').waitFor()
    assert.ok(await page.locator('.ot-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await button('退出').click()
    await page.getByText(/删除本机保存的校园浏览器资料/).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(signedIn, true)
    await button('退出').click()
    await button('确认退出').click()
    await page.getByText('已退出校园登录。', { exact: true }).waitFor()
    await button('校园登录').waitFor()
    assert.equal(await page.getByText('35 元').count(), 0)
    assert.equal(await page.getByLabel('关键词').inputValue(), '')
    await button('研讨间').click()
    assert.equal(await page.getByLabel('总人数', { exact: true }).inputValue(), '')
    await button('本科选课').click()
    // Simulate a cold restart with only a saved profile. Status must stay passive.
    savedProfile = true
    background = false
    await button('检查连接').click()
    await button('恢复登录').waitFor()
    assert.equal(signedIn, false)
    await button('恢复登录').click()
    await page.getByText('后台已连接', { exact: true }).waitFor()
    assert.equal(background, true)
    await button('校园窗口').click()
    await page.getByText('门户已连接', { exact: true }).waitFor()
    assert.equal(background, false)
    assert.equal(warmups, 0)
    signedIn = background = false
    autoLogin = windowsLogin = loginPaused = true
    await page.setViewportSize({ width: 1376, height: 840 })
    delayStatus = Promise.withResolvers()
    await chatAndBack()
    await page.getByText('正在读取登录设置…', { exact: true }).waitFor()
    assert.equal(await automatic.count(), 0)
    assert.equal(await save.count(), 0)
    assert.equal(await button('检查连接').isEnabled(), false)
    delayStatus.resolve()
    delayStatus = undefined
    const resume = button('恢复自动登录')
    await resume.waitFor()
    assert.ok(await automatic.isChecked())
    assert.ok(await win.isChecked())
    await narrow(390, 810)
    await resume.click({ trial: true })
    await page.locator('.ot-panel').screenshot({ path: '.smoke/login-paused.png', animations: 'disabled' })
    assert.ok(await page.locator('.ot-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await resume.click()
    await page.getByText(/已启用 Windows 凭据。/).waitFor()
    await page.keyboard.press('Escape')
    assert.ok(loginPaused)
    await resume.click()
    await button('确认恢复').click()
    await resume.waitFor({ state: 'hidden' })
    assert.equal(warmups, 0)
    assert.ok(await win.isChecked())
    await page.setViewportSize({ width: 1376, height: 840 })
    await chatAndBack()
    await page.getByText('后台已连接', { exact: true }).waitFor()
    assert.ok(await win.isChecked())
    assert.equal(warmups, 1)
    assert.ok(await automatic.isChecked())
    const chooser = button('选用已保存账号登录')
    assert.equal(await chooser.count(), 0)
    needChoice = true
    await button('检查连接').click()
    await chooser.waitFor()
    await narrow(390, 810)
    await chooser.click({ trial: true })
    await page.locator('.ot-panel').screenshot({ path: '.smoke/native-login.png', animations: 'disabled' })
    assert.ok(await page.locator('.ot-panel').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await chooser.click()
    await page.getByText('门户已连接', { exact: true }).waitFor()
    assert.equal(await chooser.count(), 0)
    assert.ok(!errors.some((m) => /one-thu|slot entry crashed/i.test(m)))
    console.log(
      'DSH ' +
        version +
        ' packed web profile OK, tools, 8 tabs, directory, calendar, agenda, card alert, owner Fetch and simulated confirmation verified',
    )
  } finally {
    const unexpected = errors.filter((m) => !m.includes('400 (Bad Request)'))
    if (unexpected.length) console.log('Client diagnostics:', unexpected.slice(-5))
  }
} catch (e) {
  console.error(redact(output).slice(-2300))
  if (page) {
    console.log(redact((await page.locator('body').innerText()).slice(0, 500)))
    await page.screenshot({ path: '.smoke/failure.png' })
  }
  console.error(redact(String(e)).slice(0, 500))
  process.exitCode = 1
} finally {
  await chat?.close()
  await browser?.close()
  if (child.exitCode === null && child.signalCode === null) {
    const done = once(child, 'exit')
    child.kill()
    await done
  }
}
