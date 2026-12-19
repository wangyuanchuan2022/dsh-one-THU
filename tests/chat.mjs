import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

function toolText(result) {
  const blocks = result?.content
  assert.equal(blocks?.length, 1)
  assert.equal(blocks[0].type, 'text')
  const value = JSON.parse(blocks[0].text.replace(/^Error:\s*/, ''))
  assert.equal(typeof value.status, 'string')
  assert.equal(!!result.is_error, value.status === 'error')
  return value
}

/** Deterministic Messages-compatible loopback model for a real Web chat turn. */
export async function chatFixture(
  bundle,
  sport = false,
  pingpong = false,
  recording = false,
  directory = false,
  news = false,
  quality = false,
) {
  // Only the extracted copy uses offline school responses. Never touch the workstation's login.
  const now = new Date(Date.now() + 8 * 3600000)
  const expandSeats = recording && process.argv.includes('--seat-expand')
  const tomorrow = recording || now.getUTCHours() >= 19
  const day = new Date(+now + (tomorrow ? 86400000 : 0)).toISOString().slice(0, 10)
  const chrome = pingpong
    ? await chromium.launchServer({ channel: 'chrome', headless: true, host: '127.0.0.1' })
    : null
  await appendFile(
    join(bundle, 'dist/index.js'),
    recording
      ? `
const previousRead=VenueAccess.prototype.read,previousText=Portal.prototype.text,previousJson=Portal.prototype.json
const planReads=new Set(['35','64','sport'])
VenueAccess.prototype.read=async function(q){
 if(q.action!=='search')throw Error('Unexpected operation')
 if(q.area==='space')return {rooms:[[1,1],[3,10],[2,4]].map(([minUser,maxUser],i)=>({devName:'样例间'+i,devId:i+1,minUser,maxUser,kindName:'研讨间',available:['13:00–14:30','15:00–16:30']}))}
 // The sports response can precede the second library. Keep both tabs offline.
 if(!planReads.delete(q.library ?? q.area))throw Error('Unexpected plan read')
 if(!planReads.size){
  VenueAccess.prototype.read=previousRead
  Portal.prototype.text=previousText
  Portal.prototype.json=previousJson
 }
 if(q.area==='seat')return {libraries:[{name:'样例馆',floors:[{name:'三层',sections:Array.from({length:${expandSeats ? 6 : 1}},(_,i)=>({name:i?'阅览区'+i:'B 阅览区',available:140-i,total:140,segment:1,valid:true,id:i+1}))}]}]}
 if(q.area==='sport'){
  return {available:[{sceneName:'北体乒乓球',sceneUuid:'test',date:q.date,court:'乒16',beginTime:'17:00',endTime:'19:00'}]}
 }
 throw Error('Unknown venue')
}
Portal.prototype.text=async function(site,path){
 if(site!=='academic')throw Error('Unknown site')
 return JSON.stringify([{nq:'${day}',kssj:'14:00',jssj:'15:15',nr:'离线课表',dd:'蒙民伟楼（艺教）212',kch:'private-course',grrlID:'not-a-lesson'}])
}
Portal.prototype.json=async function(site,path){
 if(site==='learn'&&path.endsWith('/getCurrentAndNextSemester'))return {result:{id:'2026-2027-1'}}
 if(site==='learn'&&path.endsWith('/zh'))return {resultList:[]}
 throw Error('Unexpected service')
}
`
      : pingpong
        ? `
import { chromium as mockChrome } from 'playwright'
import { pingpong as mockSchool } from '${new URL('./pingpong-fixture.mjs', import.meta.url).href}'
// Only the chat's explicit temporary login gets an offline school session.
// Restore the real no-profile check before the panel exercises logout.
const launchCampus = Portal.prototype.launch
Portal.prototype.launch=async function(signal, remember, headless){
  if (headless || remember) return launchCampus.call(this, signal, remember, headless)
  Portal.prototype.launch = launchCampus
  this.browser=await mockChrome.connect('${chrome?.wsEndpoint()}')
  this.context=await this.browser.newContext({offline:true,serviceWorkers:'block'})
  await mockSchool(this.context,'${day}',true)
}
`
        : `
const liveText=Portal.prototype.text
${directory ? `const originalReadWindow=Portal.prototype.readWindow
Portal.prototype.readWindow=async function(){
  Portal.prototype.readWindow=originalReadWindow
  throw new ServicePermission('当前身份无权限，请核对业务角色。')
}` : ''}
Portal.prototype.text=async function(site,path,...args){
 if (site==='dorm' && path.endsWith('electricity_Detail.aspx'))
   return '<table><tr><td>昨日剩余电量</td><td>735.16 度</td></tr></table><span id="DetailCtrl1_lblele">0</span><span id="DetailCtrl1_lbltime">2025-12-17 01:00</span>'
 if(site==='academic' && path.includes('bks_jxrl_all') && path.includes('p_start_date=20270109&p_end_date=20270109')){
   return JSON.stringify(['20270108','20270109','20270110'].map(nq=>({nq,fl:'考试',nr:'示例考试',kssj:'09:00',jssj:'11:00'})))
 }
 if(site!=='academic'||!path.includes('queryFaScjgmx_gr'))return liveText.call(this,site,path,...args)
 return '<table class="table-striped"><tr><td>必修</td><td>示例计算课组</td><td>00000001</td><td>测试课程</td><td>2</td><td>选课</td><td></td><td>5</td><td>3</td><td>2</td><td>1</td><td>否</td></tr></table>'
}
Portal.prototype.json=async function(site,path,signal,options={}){
  if(site==='home' && options.csrf && path.includes('/xnzx/template/more?'))
    return {object:{dataList:[{bt:'校园活动',xxid:'test1'},{bt:'校园讲座',xxid:'test2',dwmc_show:'计算机系'}]}}
  if(site==='home' && options.csrf && path.endsWith('detail?xxid=test2&preview='))
    return {object:{xxDto:{xxid:'test2',bt:'校园讲座',nr:null,nr_show:'<p>仅限本科生，周四晚七点在六教。</p>'}}}
  if(site==='sport'&&path.endsWith('/reserveRecord'))
    return {code:0,data:{records:[{resvUuid:'sample',sceneName:'测试羽毛球场',resvTime:'明天 08:00'}]}}
  if(site!=='room'||options.body||!path.startsWith('/v2/api/activity/room-tickets?state=draft'))throw Error('Unexpected operation')
  return {value:[{id:'mock123',subject:'离线演示草稿',records:[],created:'2026-11-30'}]}
}
`,
  )
  let calls = 0,
    denied = false
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const b of req) body += b
    if (!req.url.endsWith('/messages')) {
      res.writeHead(404)
      res.end()
      return
    }
    const data = JSON.parse(body)
    const tools = data.tools?.map((t) => t.name) ?? []
    const results = data.messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((c) => c.type === 'tool_result')
    const result = JSON.stringify(results.at(-1)?.content || '')
    let name,
      input,
      text = '草稿测试'
    console.log(
      'Offline model turn',
      tools.filter((t) => t.startsWith('one_thu_')),
      results.length,
    )
    if (tools.includes('one_thu_search')) {
      if (quality) {
        if (!results.length) {
          name = 'one_thu_campus'
          input = { topic: 'electricity' }
        } else {
          const value = toolText(results[0])
          assert.equal(value.status, 'partial')
          const [entry] = value.entries
          assert.match(entry.title, /待核验/)
          assert.doesNotMatch(entry.title, /剩余 0/)
          assert.equal(entry.remainder.previous.value, 735.16)
          assert.equal(entry.remainder.value, 0)
          for (const key of ['needsVerification', 'stale', 'anomaly']) assert.equal(entry.remainder[key], true)
          text = '电量待核验，抄表已过期，不能判断是否需充值。'
        }
      } else if (news) {
        const campus = data.tools.find((t) => t.name === 'one_thu_campus')
        assert.match(campus.description, /newsId/)
        assert.equal(campus.input_schema.properties.newsId.type, 'string')
        if (!results.length) {
          name = 'one_thu_campus'
          input = { topic: 'news' }
        } else if (results.length === 1) {
          const list = toolText(results[0])
          assert.equal(list.entries.length, 2)
          assert.doesNotMatch(result, /仅限本科生|test2/)
          const { newsId } = list.entries.find((entry) => entry.detail === '计算机系')
          assert.match(newsId, /^[0-9a-f]{16}$/)
          name = 'one_thu_campus'
          input = { topic: 'news', newsId }
        } else if (results.length === 2) {
          const detail = toolText(results[1])
          assert.equal(detail.status, 'ok')
          assert.equal(detail.entries.length, 1)
          assert.equal(detail.entries[0].body, '仅限本科生，周四晚七点在六教。')
          assert.ok(campus.input_schema.properties.sources.items.enum.includes('清华新闻'))
          assert.match(campus.input_schema.properties.sources.description, /12/)
          assert.match(campus.input_schema.properties.newsPages.description, /news.*task/)
          assert.match(campus.input_schema.properties.days.description, /课表.*OJ/)
          name = 'one_thu_campus'
          input = {
            topic: 'task',
            sources: ['清华新闻', '未完成课组', '校园网'],
            exclude: ['校园网'],
            depth: 'body',
            keyword: '讲座',
          }
        } else {
          const task = toolText(results[2])
          assert.ok(Number.isInteger(task.dispatchedAt) && task.completedAt >= task.dispatchedAt)
          assert.deepEqual(
            {
              status: task.status,
              completed: task.completed,
              excluded: task.excluded,
              missing: task.missing,
              complete: task.complete,
            },
            {
              status: 'ok',
              completed: ['清华新闻', '未完成课组'],
              excluded: ['校园网'],
              missing: [],
              complete: true,
            },
          )
          assert.ok(Number.isInteger(task.latencyMs) && task.latencyMs >= 0)
          assert.ok(Number.isInteger(task.progress.清华新闻.latencyMs))
          assert.equal(task.results.清华新闻[0].body, '仅限本科生，周四晚七点在六教。')
          assert.match(JSON.stringify(task.results.未完成课组), /示例计算课组/)
          assert.doesNotMatch(result, /test1|test2|校园活动/)
          text = '推荐计算机系讲座，限本科生，周四晚七点在六教。'
        }
      } else if (directory) {
        const campus = data.tools.find((t) => t.name === 'one_thu_campus')
        assert.match(campus.description, /plan.*date.*libraries.*sport/)
        assert.match(campus.description, /records.*keyword.*classrooms.*building.*week/)
        assert.match(campus.description, /services.*INFO.*records.*keyword/)
        assert.ok(campus.input_schema.properties.topic.enum.includes('task'))
        const sources = campus.input_schema.properties.sources.items.enum
        assert.ok(sources.includes('学期计划') && sources.includes('教学计划完成情况'))
        assert.equal(campus.input_schema.properties.sport.type, 'string')
        assert.match(campus.input_schema.properties.scope.description, /不读记录/)
        assert.deepEqual(campus.input_schema.required, ['topic'])
        const value = results.length ? toolText(results.at(-1)) : undefined
        if (!results.length) {
          name = 'one_thu_campus'
          input = { topic: 'records', keyword: '考试安排', date: '2027-01-09', semester: '2026-2027-1' }
        } else if (
          results.length === 1 &&
          value.status === 'error' &&
          value.kind === 'input' &&
          value.example?.keyword === '考试安排' &&
          value.dateKeywords?.includes('考试安排') &&
          value.message.includes('二选一')
        ) {
          name = 'one_thu_campus'
          input = { topic: 'records', keyword: '考试安排', date: '2027-01-09' }
        } else if (
          results.length === 2 &&
          value.status === 'ok' &&
          value.matches === 1 &&
          value.rows[0].slice(0, 4).join(' ') === '2027-01-09 示例考试 09:00 11:00'
        ) {
          name = 'one_thu_campus'
          assert.equal(value.complete, true)
          assert.deepEqual(value.completed, ['考试安排'])
          input = { topic: 'records', keyword: '未完成课组' }
        } else if (results.length === 3 && result.includes('示例计算课组') && result.includes('差学分')) {
          name = 'one_thu_campus'
          input = { topic: 'records', keyword: '网站上线内容审核备案' }
        } else if (results.length === 4 && value.kind === 'permission' && value.status === 'unverified') {
          assert.equal(value.quality.needsVerification, true)
          assert.deepEqual(value.missing, ['网站上线内容审核备案'])
          assert.equal(value.complete, false)
          assert.equal(value.rows, undefined)
          name = 'one_thu_campus'
          input = { topic: 'services', keyword: '考场' }
        } else if (results.length === 5 && result.includes('考试安排')) {
          assert.ok(value.records.includes('考试安排'))
          assert.ok(Number.isFinite(Date.parse(value.refExpiresAt)))
          const ref = result.match(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i)?.[0]
          name = 'one_thu_action'
          input = { operation: 'guide', items: [{ ref }] }
        } else {
          assert.ok(Number.isInteger(value.approvalMs) && value.latencyMs >= value.approvalMs)
          denied =
            value.status === 'denied' && value.completedCount === 0 && result.includes('未获得本人本次批准')
          text = denied ? '已保留在当前对话，未打开校方网页' : '办事导航测试失败'
        }
      } else if (recording) {
        const date = new Date(+now + 86400000).toISOString().slice(0, 10)
        if (results.length < 2) {
          name = results.length ? 'one_thu_campus' : 'one_thu_search'
          input = results.length
            ? { topic: 'plan', date, libraries: ['北馆', '西馆'], sport: '北体乒乓球' }
            : {
                area: 'space',
                action: 'search',
                people: 2,
                start: '14:00',
                end: '17:00',
                durationMinutes: 60,
                limit: 2,
                date,
              }
        } else if (expandSeats && results.length === 2) {
          const plan = toolText(results[1])
          assert.equal(plan.status, 'partial')
          assert.equal(plan.seats[0].areas.length, 5)
          name = 'one_thu_search'
          input = plan.seats[0].expand
          assert.ok(input.seatSnapshot)
        } else {
          const room = JSON.stringify(results[0].content)
          const planWire = JSON.stringify(results[1].content)
          if (expandSeats) {
            const detail = toolText(results[2])
            assert.equal(detail.cached, true)
            assert.equal(detail.observedAt, toolText(results[1]).seats[0].observedAt)
            assert.equal(detail.rows.length, 6)
            assert.ok(detail.rows.every((r) => !r.ref && !r.actions.length))
          }
          const [lesson] = toolText(results[1]).agenda.entries
          assert.equal(lesson.sourceId, undefined)
          assert.equal(lesson.identity.basis, 'courseOnly')
          assert.equal(lesson.identity.needsVerification, true)
          assert.equal(lesson.buildingInfo.room, '212')
          assert.match(lesson.sourceHash, /^[a-f0-9]{64}$/)
          assert.doesNotMatch(JSON.stringify(lesson), /private-course|not-a-lesson/)
          const ok =
            results.length === (expandSeats ? 3 : 2) &&
            results.every((r, i) => toolText(r).status === (expandSeats && i === 1 ? 'partial' : 'ok')) &&
            !/样例间[01]|13:00/.test(room) &&
            ['样例间2', '15:00', '16:30', 'minPeople', 'maxPeople'].every((k) => room.includes(k)) &&
            [
              '北馆',
              '西馆',
              '快照',
              '140',
              '17:00–19:00',
              '北体乒乓球',
              '乒16',
              '整场',
              '14:00–15:15',
              'scheduleConflict',
            ].every((k) => planWire.includes(k)) &&
            !/is_error.*true|请核对参数|未能核对/.test(planWire)
          text = ok ? '录屏场景工具结果已核对' : '录屏场景测试失败'
          if (!ok) console.log('Offline recording test', room.slice(0, 300), result.slice(0, 750))
          await writeFile(
            expandSeats ? '.smoke/seat-expand-wire.json' : '.smoke/recording-wire.json',
            JSON.stringify(
              results.map((r) => r.content),
              null,
              2,
            ),
          )
        }
      } else if (pingpong) {
        const definitions = data.tools.filter((t) => t.name.startsWith('one_thu_'))
        const search = definitions.find((t) => t.name === 'one_thu_search')
        if (!results.length) await writeFile('.smoke/venue-wire-tools.json', JSON.stringify(definitions))
        const broad = { area: 'sport', action: 'search', keyword: '乒乓球', date: day }
        if (results.length < 3) {
          name = 'one_thu_search'
          input = [{ area: 'course', action: 'login' }, { ...broad, summaryOnly: true }, broad][
            results.length
          ]
        } else {
          const summary = JSON.stringify(results[1].content)
          const hasBoth = (s) => ['北体兵乓球', '乒2', '乒16', '19:00', day].every((v) => s.includes(v))
          const ref = /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i
          text =
            search.input_schema?.properties?.summaryOnly?.type === 'boolean' &&
            hasBoth(summary) &&
            !ref.test(summary) &&
            hasBoth(result) &&
            ref.test(result)
              ? '乒乓球场次已核对'
              : '乒乓球测试失败'
          if (text.endsWith('失败')) console.log('Offline result', result.slice(0, 170))
        }
      } else if (!results.length) {
        name = 'one_thu_search'
        input = sport ? { area: 'sport', action: 'mine' } : { area: 'room', action: 'drafts' }
      } else if (results.length === 1 && result.includes(sport ? '测试羽毛球场' : '离线演示草稿')) {
        const ref = result.match(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i)?.[0]
        name = 'one_thu_action'
        input = { operation: sport ? 'cancel' : 'remove', items: [{ ref }] }
      } else {
        denied = result.includes('未获得本人本次批准')
        text = denied ? (sport ? '已保留测试订单' : '已保留测试草稿') : '测试结果异常'
        if (!denied) console.log('Test result', result.slice(0, 210))
      }
    }
    calls++
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (type, params = {}) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...params }) + '\n\n')
    send('message_start', {
      message: {
        id: 'msg_' + calls,
        type: 'message',
        role: 'assistant',
        content: [],
        model: data.model,
        usage: { input_tokens: 5, output_tokens: 1 },
      },
    })
    send('content_block_start', {
      index: 0,
      content_block: name
        ? { type: 'tool_use', id: 'call_' + calls, name, input: {} }
        : { type: 'text', text: '' },
    })
    send('content_block_delta', {
      index: 0,
      delta: name
        ? { type: 'input_json_delta', partial_json: JSON.stringify(input) }
        : { type: 'text_delta', text },
    })
    send('content_block_stop', { index: 0 })
    send('message_delta', {
      delta: { stop_reason: name ? 'tool_use' : 'end_turn' },
      usage: { output_tokens: 8 },
    })
    send('message_stop')
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    tomorrow,
    baseURL: 'http://127.0.0.1:' + server.address().port,
    async exercise(page) {
      const input = page.locator('[contenteditable="true"]:visible, textarea:visible').first()
      // On some cold starts DSH registers the workspace but leaves the conversation
      // unselected. Only select the pre-created test workspace, never add a folder.
      try {
        await input.waitFor()
      } catch (error) {
        const picker = page.getByText('选择工作区', { exact: true })
        if (error.name !== 'TimeoutError' || !(await picker.isVisible())) throw error
        await picker.click()
        await page.getByText('默认工作区', { exact: true }).last().click()
        await input.waitFor()
      }
      const summaries = page.locator('.ot-tool-call > summary')
      const showCompletedCalls = async () => {
        // The reply streams before DSH closes the turn and applies its disclosure policy.
        const completed = page.locator('button[data-turn-process][aria-expanded]')
        await completed.waitFor()
        if ((await completed.getAttribute('aria-expanded')) === 'false') await completed.click()
        // The host can also group multiple reads under a second disclosure.
        const group = page.locator('button[data-process-activity]')
        await group.or(summaries).filter({ visible: true }).first().waitFor()
        for (const toggle of await group.all())
          if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
      }
      if (quality) {
        await input.fill('请根据宿舍电费读数判断是否需要充值。')
        await input.press('Enter')
        await page.getByText('电量待核验，抄表已过期，不能判断是否需充值。').first().waitFor({ timeout: 60000 })
        await showCompletedCalls()
        await summaries.filter({ hasText: /one_thu_campus electricity.*部分结果/ }).first().waitFor()
        console.log('DSH stale meter snapshot and partial summary verified')
        return
      }
      if (news) {
        await input.fill('根据校内资讯正文，推荐适合本科生的计算机系讲座。对照讲座正文与未完成课组，不查校园网。')
        await input.press('Enter')
        await page.getByText('推荐计算机系讲座，限本科生，周四晚七点在六教。').first().waitFor({ timeout: 60000 })
        await showCompletedCalls()
        assert.equal(await summaries.filter({ hasText: /one_thu_campus news.*已返回/ }).count(), 2)
        const task = summaries.filter({ hasText: /one_thu_campus task.*已核实 2\/2 项/ }).first()
        await task.waitFor()
        await task.click()
        await page
          .getByText(/"details": 1/)
          .first()
          .waitFor()
        console.log('DSH news list → selected detail → grounded reply verified')
        return
      }
      if (directory) {
        await input.fill('查 2027 年 1 月 9 日的考试、我的未完成课组和网站备案状态，再从办事导航里找到考场查询，帮我打开。')
        await input.press('Enter')
        const deny = page.getByRole('button', { name: /拒绝/ }).first()
        await deny.waitFor({ timeout: 60000 })
        await page.getByText(/确认截止（北京时间）/).first().waitFor()
        await summaries.filter({ hasText: '教务日历 · 2027-01-09' }).first().waitFor()
        await summaries.filter({ hasText: 'one_thu_campus records · 当前身份无权限' }).first().waitFor()
        await page.getByRole('alert').filter({ hasText: '二选一' }).first().waitFor()
        const services = summaries.filter({ hasText: 'one_thu_campus services · 已返回' }).first()
        await services.waitFor()
        const folded = () =>
          page.locator('.ot-tool-call').evaluateAll((calls) => ({
            calls: calls.length,
            descendants: calls.reduce((sum, el) => sum + el.querySelectorAll('*').length, 0),
            bodies: calls.filter((el) => el.querySelector('table,pre,.ot-link-list')).length,
          }))
        console.log('Folded calls', await folded())
        assert.deepEqual(await folded(), { calls: 6, descendants: 6, bodies: 0 })
        const link = page.getByRole('link', { name: '打开考试安排（学习）' }).first()
        await link.waitFor({ state: 'hidden' })
        await services.click()
        assert.equal(await page.locator('summary').filter({ hasText: '教务 · 培养方案完成情况' }).count(), 1)
        await page.locator('summary').filter({ hasText: '教务 · 培养方案完成情况' }).first().click()
        await page.getByRole('cell', { name: '示例计算课组' }).first().waitFor()
        await link.waitFor()
        assert.match(await link.getAttribute('href'), /^https:\/\/info\.tsinghua\.edu\.cn\/f\//)
        await page.screenshot({ path: '.smoke/directory-chat.png' })
        await page.locator('.ot-link-list summary').first().click()
        await link.waitFor({ state: 'hidden' })
        await page.locator('.ot-link-list summary').first().click()
        await link.waitFor()
        await page
          .getByText(/打开校方入口.*学习.*考试安排/)
          .first()
          .waitFor()
        await deny.click()
        await page.getByText('已保留在当前对话，未打开校方网页').first().waitFor({ timeout: 30000 })
        await showCompletedCalls()
        await summaries
          .filter({ hasText: /one_thu_action guide.*未批准，未执行/ })
          .first()
          .waitFor()
        assert.equal(await summaries.count(), 6)
        await services.click()
        await summaries.filter({ hasText: '教务 · 培养方案完成情况' }).first().click()
        await link.waitFor({ state: 'hidden' })
        await page
          .locator('.ot-tool-call table, .ot-tool-call .ot-link-list')
          .first()
          .waitFor({ state: 'detached' })
        console.log('Folded after inspection', await folded())
        assert.deepEqual(await folded(), { calls: 6, descendants: 6, bodies: 0 })
        await services.click()
        await link.waitFor()
        await services.click()
        await link.waitFor({ state: 'detached' })
        for (const [colorScheme, color] of [
          ['dark', 'rgb(173, 178, 184)'],
          ['light', 'rgb(129, 133, 140)'],
        ]) {
          await page.emulateMedia({ colorScheme })
          await page.waitForFunction(
            (expected) => {
              const rows = [...document.querySelectorAll('.ot-tool-call > summary')]
              return (
                rows.length === 6 &&
                rows.every(
                  (row) =>
                    getComputedStyle(row).color === expected && getComputedStyle(row).fontWeight === '400',
                )
              )
            },
            color,
            { timeout: 5000 },
          )
          await page.screenshot({ path: '.smoke/tool-calls-' + colorScheme + '.png' })
        }
        assert.ok(denied)
        console.log('DSH records → services → guide → approval → rejection verified')
        return
      }
      if (recording) {
        await input.fill(
          '只查询。明天14至17点两人讨论一小时，最多两个房间。另查课表、待交、北馆和西馆余座与北体乒乓球整场。' +
            (expandSeats ? '请把北馆的原快照全部展开。' : ''),
        )
        await input.press('Enter')
        const reply = page.getByText(/录屏场景工具结果已核对|录屏场景测试失败/).first()
        await reply.waitFor({ timeout: 60000 })
        assert.match(await reply.innerText(), /已核对/)
        await showCompletedCalls()
        const expected = ['one_thu_search space/search · 已返回', 'one_thu_campus plan · ' + (expandSeats ? '部分结果' : '已返回')]
        if (expandSeats) expected.push('one_thu_search seat/search · 已返回')
        for (const label of expected)
          await summaries.filter({ hasText: '清华校园 · ' + label }).first().waitFor()
        assert.equal(await summaries.count(), expected.length)
        assert.equal(
          new Set(await summaries.evaluateAll((rows) => rows.map((row) => getComputedStyle(row).color))).size,
          1,
        )
        await summaries.first().click()
        const body = page.locator('.ot-tool-call[open] pre').first()
        await body.waitFor()
        assert.equal(JSON.parse(await body.innerText()).status, 'ok')
        console.log('DSH chat → space/search + campus plan → offline recording contract verified')
        return
      }
      if (pingpong) {
        await input.fill('查' + day + '的乒乓球，按球台列出场次。')
        await input.press('Enter')
        const reply = page.getByText(/乒乓球场次已核对|乒乓球测试失败/).first()
        await reply.waitFor({ timeout: 90000 })
        assert.match(await reply.innerText(), /已核对/)
        console.log('Chat → one_thu_search → offline venue → both tables verified')
        return
      }
      await input.fill(
        sport
          ? '请查我的体育场馆预约，取消测试羽毛球场的订单。'
          : '请查一下我的活动室草稿，删除名为「离线演示草稿」的一条。',
      )
      await input.press('Enter')
      const deny = page.getByRole('button', { name: /拒绝/ }).first()
      await deny.waitFor({ timeout: 90000 })
      await page.getByText(/确认截止（北京时间）/).first().waitFor()
      await page
        .getByText(sport ? /取消预约.*体育场馆/ : /删除草稿.*活动室/)
        .first()
        .waitFor()
      await page.screenshot({ path: sport ? '.smoke/sport-approval.png' : '.smoke/approval.png' })
      await deny.click()
      await page
        .getByText(sport ? '已保留测试订单' : '已保留测试草稿')
        .first()
        .waitFor({ timeout: 45000 })
      assert.ok(denied)
      console.log('Chat search → action → DSH approval → rejection verified')
    },
    async close() {
      server.close()
      server.closeAllConnections()
      await chrome?.close()
    },
  }
}
