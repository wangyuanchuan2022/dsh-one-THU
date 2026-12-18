import type { Frame, Page } from 'playwright'
import { applicationMenu, dashboard, follow } from './application-menu.ts'
import { serviceList } from './directory.ts'
import { check, UnverifiedList, ServiceVerification, ServiceClosed, ServicePermission } from './input.ts'
import type { Portal } from './portal.ts'
import { type RecordName, type Sheet } from './record-types.ts'
import { infoTarget, infoTargets, isInfoName } from './info-catalog.ts'
import { infoContent } from './info-content.ts'
import { serviceRule, type ServiceRule } from './service-rules.ts'
import { logicalUrl, serviceRoot } from './webvpn.ts'

const fixedFields: Partial<Record<RecordName, string>> = {
  当前借阅:
    '书名 题名 书刊名 题名与责任者 馆藏地 借阅日期 借出日期 借阅时间 应还日期 应还时间 到期日期 到期时间 续借次数 可否续借 是否可续借 续借状态 不可续借原因 馆藏位置',
  文素讲座:
    '活动名称 讲座名称 讲座题目 讲座主题 题目 主题 课程名称 课程名 辅导科目 工作坊名称 项目名称 论文题目 学期 学年 时间 开始时间 结束时间 讲座时间 活动时间 地点 讲座地点 签到时间 学分 是否通过 认定结果 签到状态 参加状态 预约状态 报名状态 剩余名额 讲座日期',
  SRT: '项目名称 课题名称 项目编号 项目类型 研究方向 实验室 仪器名称 设备名称 设备类型 所属单位 课程名称 培训名称 培训时间 开放时间 可用数量 资源类型 可用额度 是否通过 培训状态 认定状态 名额 剩余名额 学年学期 批次 项目状态 是否确认 导师审核情况 院系审核情况 教务处审核情况',
  门户待办:
    '事项名称 事项 待办事项 待办名称 标题 流程名称 业务名称 任务名称 发起时间 到达时间 接收时间 截止时间 办理期限',
}
export const entryNames: Partial<Record<RecordName, string>> = {
  文素讲座: '文化素质课已听讲座',
  文素学分: '文化素质课申请查询',
  文素论文: '文化素质课论文查询',
  小班辅导: '学习发展中心小班辅导预约',
  工作坊: '学习发展中心工作坊预约',
  咨询预约: '学习发展中心咨询预约与反馈',
  阳光长跑: '阳光长跑成绩查询',
  学费发票: '电子发票(票据)下载',
  调宿申请: '国内学生住宿申请及调整',
  门诊排班: '网上挂号',
  毕业及学位申请: '毕业及学位申请（主修专业）',
  学生申诉: '学生申诉申请材料提交',
  在读证明进度: '定向生办理在读证明申请',
  成绩单申请进度: '定向生办理成绩单、排名证明申请',
  海外项目: '学生海外学习短期项目申请',
  招聘信息: '就业信息(招聘信息)',
}
export function pageTarget(name: RecordName) {
  if (isInfoName(name)) return infoTarget(name)
  const label = entryNames[name] ?? name
  return serviceList().find((entry) => entry.name === label)
}
function allowed(url: URL) {
  return (
    (url.protocol === 'https:' || url.origin === 'http://zhjw.cic.tsinghua.edu.cn') &&
    !url.port &&
    !url.username &&
    !url.password &&
    url.hostname.endsWith('.tsinghua.edu.cn') &&
    url.hostname !== 'webvpn.tsinghua.edu.cn' &&
    url.hostname !== 'id.tsinghua.edu.cn'
  )
}
// Search only the registrar's course catalogue. Never submit a generic form or
// mistake the default first page for search results when a selector changes.
async function searchCatalog(page: Page, title: string, signal: AbortSignal, timeout: number) {
  const expected = 'https://zhjw.cic.tsinghua.edu.cn/kc.kcKcb.do'
  const current = () => {
    const url = logicalUrl(new URL(page.url()))
    return allowed(url) && url.origin + url.pathname === expected
  }
  if (!current()) throw new UnverifiedList('未定位到教务课程库，未执行课名检索。')
  const field = page.locator('form input[name=p_kcm]:visible')
  const button = page.locator(
    'form:has(input[name=p_kcm]:visible) input[name=bt][type=button][value*="查询"]:visible',
  )
  const options = { signal, timeout: Math.min(timeout, 6500) }
  const valid =
    (await field.count()) === 1 &&
    (await button.count()) === 1 &&
    (await field.evaluate(
      (element: HTMLInputElement, root) => {
        const form = element.form
        const query = form?.querySelector<HTMLInputElement>('input[name=bt][type=button][value*="查询"]')
        if (
          location.origin + location.pathname !== root + 'kc.kcKcb.do' ||
          element.type !== 'text' ||
          !form ||
          form.method !== 'post' ||
          !form.action.startsWith(root) ||
          (form.target && form.target !== '_self') ||
          form.querySelector('input[type=password],input[type=file],textarea') ||
          query?.form !== form ||
          query.value.trim() !== '查询' ||
          !query.getClientRects().length
        )
          return false
        const grid = form.querySelector<HTMLTableElement>('table.table-striped')
        const columns = Array.from(grid?.rows[0]?.cells ?? []).map((c) => c.innerText.replace(/\s/g, ''))
        return columns.includes('课程号') && columns.includes('课程名')
      },
      serviceRoot(new URL(page.url()), new URL(expected).origin),
    ))
  if (!valid) throw new UnverifiedList('课程库查询控件未能核实，未使用默认列表代替检索结果。')
  await field.fill(title, options)
  if (!current()) throw new UnverifiedList('教务页面发生变化，请重新查询课程库。')
  const [response] = await Promise.all([
    page.waitForNavigation({ ...options, waitUntil: 'domcontentloaded' }),
    button.click(options),
  ])
  if (!response?.ok() || !current()) throw new UnverifiedList('未收到可核实的课程库检索结果。')
}
// Only a known information tab or the academic list query, never a row action.
async function selectList(page: Page, name: RecordName, signal: AbortSignal) {
  if (name === '开放交流时间' && logicalUrl(new URL(page.url())).origin === 'https://zhjw.cic.tsinghua.edu.cn') {
    // The academic service initially shows the department filters and an unpopulated header.
    const query = page.locator('form a:visible').filter({ hasText: /^\s*查询\s*$/ })
    if (
      (await query.count()) === 1 &&
      (await query.evaluate(
        (el, root) =>
          (location.origin + location.pathname + '/').startsWith(root) &&
          document.title.includes('开放交流') &&
          !document.querySelector('input[type=password]') &&
          !el.querySelector('button,input') &&
          Array.from(document.querySelectorAll('table')).some(
            (t) =>
              t.getClientRects().length &&
              t.rows.length === 1 &&
              Array.from(t.rows[0].cells, (c) => c.innerText.replace(/\s/g, '')).join('/') ===
                '院系/教师/时间/主题/预约',
          ),
        serviceRoot(new URL(page.url()), 'https://zhjw.cic.tsinghua.edu.cn'),
      ))
    )
      await query.click({ timeout: 3000, signal })
    return
  }
  const library = name === '当前借阅' || name === '预约到书'
  if (library && logicalUrl(new URL(page.url())).origin === 'https://discover.lib.tsinghua.edu.cn') {
    const sso = page.locator('.login_btn.unify button:visible').filter({ hasText: /^\s*统一认证\s*$/ })
    const active = page.locator('.my-lib-tab-item.on:visible')
    await sso
      .or(active)
      .or(page.locator('[role=tab]:visible'))
      .first()
      .waitFor({ timeout: 3500, signal })
      .catch((e) => {
        if (e.name !== 'TimeoutError') throw e
      })
    const current = logicalUrl(new URL(page.url()))
    if (
      current.origin === 'https://discover.lib.tsinghua.edu.cn' &&
      current.pathname === '/login' &&
      (await sso.count()) === 1 &&
      (await sso.evaluate((e) => !e.closest('form,a')))
    ) {
      await sso.click({ timeout: 3500, signal })
      await active
        .first()
        .waitFor({ timeout: 6500, signal })
        .catch((e) => {
          if (e.name !== 'TimeoutError') throw e
        })
    }
    if (name === '当前借阅' && (await active.filter({ hasText: /当前借阅/ }).count()) === 1) return
  }
  const url = logicalUrl(new URL(page.url()))
  if (name === 'SRT' && url.hostname === 'zhjw.cic.tsinghua.edu.cn' && allowed(url)) {
    const link = page.locator('.menu > a:visible').filter({ hasText: /^\s*当前项目\s*$/ })
    if (
      (await link.count()) === 1 &&
      (await link.evaluate((el, { root, base }) => {
        if (!(location.origin + location.pathname + '/').startsWith(root)) return false
        const href = new URL(el.getAttribute('href') || '', base)
        return (
          !el.closest('form') &&
          !el.classList.contains('focused') &&
          !href.username &&
          !href.password &&
          href.origin === new URL(base).origin &&
          href.pathname === '/s_srt.v_srt_xslx_dqxx.do'
        )
      }, { root: serviceRoot(new URL(page.url()), url.origin), base: url.origin + url.pathname }))
    ) {
      await link.click({ timeout: 3500, signal })
    }
    return
  }
  const labels = serviceRule(name)?.tabs ?? (name === '当前借阅' ? ['当前借阅', '在借图书', '借阅列表'] : [])
  if (!labels.length) return
  if (
    !allowed(url) ||
    ((name === '当前借阅' || name === '预约到书') && url.hostname !== 'discover.lib.tsinghua.edu.cn')
  )
    return
  const target = page
    .locator(
      '[role=tab]:visible,.el-tabs__item:visible,.ant-tabs-tab:visible' +
        (library ? ',.my-lib-tab-item:visible' : ''),
    )
    .filter({ hasText: new RegExp('^\\s*(?:' + labels.join('|') + ')\\s*$') })
  await target
    .first()
    .waitFor({ timeout: library ? 1500 : 550, signal })
    .catch((e) => {
      if (e.name !== 'TimeoutError') throw e
    })
  signal.throwIfAborted()
  if ((await target.count()) !== 1 || logicalUrl(new URL(page.url())).origin !== url.origin) return
  if (
    await target.evaluate(
      (el) =>
        el.getAttribute('aria-selected') !== 'true' &&
        !el.matches('.is-active,.active,.on,.ant-tabs-tab-active') &&
        !el.closest('form,a,button[type=submit]') &&
        !el.querySelector('a,form,button,input'),
    )
  ) {
    await target.click({ timeout: 2500, signal })
  }
}
async function visibleFrame(frame: Frame, page: Page, origin: string) {
  for (let current: Frame | null = frame; current; current = current.parentFrame()) {
    if (logicalUrl(new URL(current.url(), page.url())).origin !== origin) return false
    if (current === page.mainFrame()) return true
    const element = await current.frameElement()
    try {
      if (!(await element.isVisible())) return false
    } finally {
      await element.dispose()
    }
  }
  return false
}
const invoiceColumns = ['开票日期', '项目', '类型', '金额']
async function invoiceList(page: Page, signal: AbortSignal): Promise<Sheet> {
  const result = await page.evaluate(async (root) => {
    if (!(location.origin + location.pathname + '/').startsWith(root)) return
    const response = await fetch('/invoiceSys/getList.do', {
      method: 'POST',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*; q=0.01',
      },
      mode: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ page: '1', limit: '20', columnName: 'inv_date', sort: 'desc' }),
    })
    if ([401, 403].includes(response.status)) return 'verification'
    if (!response.ok) return 'unavailable'
    const text = await response.text()
    if (/^\s*</.test(text) && /电子身份服务|type=["']password["']|登\s*录/.test(text.slice(0, 12000)))
      return 'verification'
    let data
    try {
      data = JSON.parse(text.trim())
      if (typeof data === 'string' && data.trim().startsWith('{')) data = JSON.parse(data)
    } catch {
      return 'format'
    }
    if (!data || typeof data !== 'object') return 'invalid'
    if (
      ['401', '403'].includes(String(data.code)) ||
      /未登录|请.*登录|登录.*(?:超时|失效|过期)|没有权限|未授权/.test(String(data.msg ?? data.message ?? ''))
    )
      return 'verification'
    if (data.success === false || (data.code != null && !/^(?:0+|200)$/.test(String(data.code))))
      return 'rejected'
    const list = Array.isArray(data.data) ? data.data : (data.rows ?? data.data?.rows ?? data.data?.records)
    const count = data.count ?? data.total ?? data.data?.total
    const zero = count === 0 || count === '0'
    if (!Array.isArray(list)) {
      if (
        zero &&
        data.data === null &&
        (data.success === true || data.code === 0 || data.code === '0') &&
        !data.error
      )
        return { rows: [], skipped: 0 }
      return 'invalid'
    }
    if ((!list.length && !zero) || (list.length && zero)) return 'unknown'
    const rows: string[][] = []
    let skipped = 0
    const safe = (s: unknown) =>
      typeof s === 'string' && /^[\u4e00-\u9fa5\w（）()、. /-]{1,50}$/.test(s) && !/\d{8}/.test(s)
        ? s.trim()
        : ''
    for (const row of list.slice(0, 20)) {
      const items = [row?.financial_item_name, row?.payment_item_type_name].map(safe).filter(Boolean)
      const item = items.find((v) => /学费|住宿费/.test(v))
      if (!item) {
        if (!items.length) skipped++
        continue
      }
      const match = /^(\d{4})[-/]?(\d\d)[-/]?(\d\d)(?:$|[ T])/.exec(String(row.inv_date ?? '').trim())
      const date = match?.slice(1).join('-')
      const amount = String(row.inv_amount ?? '').trim()
      if (
        !date ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date ||
        !/^[-+]?\d+(?:\.\d+)?$/.test(amount)
      ) {
        skipped++
        continue
      }
      rows.push([date, item, safe(row.inv_typeStr), amount])
    }
    return { rows, skipped }
  }, serviceRoot(new URL(page.url()), 'https://dzpj.tsinghua.edu.cn'))
  signal.throwIfAborted()
  if (result === 'verification')
    throw new ServiceVerification('电子票据系统需要单独验证，请在「电子发票(票据)下载」入口核对授权。')
  if (result === 'unavailable') throw new UnverifiedList('电子票据列表暂不可用，请稍后重查。')
  if (result === 'format') throw new UnverifiedList('电子票据系统返回了非列表页面，未能核对票据。')
  if (result === 'rejected') throw new UnverifiedList('电子票据系统未确认查询成功，请在校方票据页核对。')
  if (result === 'unknown')
    throw new UnverifiedList('未能核实电子票据总数与列表是否一致，不能确认是否有票据。')
  if (!result || result === 'invalid')
    throw new UnverifiedList('电子票据系统未返回有效清单，请核对登录和查询范围。')
  if (result.skipped && !result.rows.length)
    throw new UnverifiedList('部分票据未标明收费项目、日期或金额，无法确认是否含学费或住宿费。')
  return {
    source: '校方电子票据 · 近期记录',
    columns: invoiceColumns,
    rows: result.rows,
    incompleteSources: result.skipped ? ['学费发票'] : undefined,
    note:
      (result.skipped ? '部分票据字段不全，已略过。' : '') +
      '仅查最新 20 项电子票据中明确标注学费或住宿费的项目。未下载票据，未列出不表示欠费。',
  }
}
// Some versions only hydrate the table inside the official invoice frame. Never read
// customer columns, attributes containing document IDs, or activate download controls.
async function invoicePage(page: Page, signal: AbortSignal, timeout: number): Promise<Sheet> {
  const origin = 'https://dzpj.tsinghua.edu.cn'
  try {
    return await invoiceList(page, signal)
  } catch (error) {
    if (!(error instanceof UnverifiedList)) throw error
    const end = Date.now() + Math.min(timeout, 3200)
    while (Date.now() < end && logicalUrl(new URL(page.url())).origin === origin) {
      signal.throwIfAborted()
      for (const frame of page.frames().slice(0, 8)) {
        if (!(await visibleFrame(frame, page, origin))) continue
        const rows = await frame
          .evaluate((root) => {
            if (!(location.origin + location.pathname + '/').startsWith(root) || document.querySelector('input[type=password]')) return []
            const visible = (el: Element) =>
              el.getClientRects().length && getComputedStyle(el).visibility === 'visible'
            const rows: string[][] = []
            for (const row of Array.from(document.querySelectorAll('tbody tr')).slice(0, 80)) {
              if (!visible(row)) continue
              const field = (key: string) => {
                const cell = row.querySelector<HTMLElement>(
                  'td[data-field="' + key + '"],td[field="' + key + '"]',
                )
                return cell && visible(cell) && !cell.querySelector('input,button,form,select,textarea')
                  ? cell.innerText.trim()
                  : ''
              }
              const item = [field('financial_item_name'), field('payment_item_type_name')].find((v) =>
                /学费|住宿费/.test(v),
              )
              const date = field('inv_date').slice(0, 10)
              const amount = field('inv_amount')
              if (
                !item ||
                !/^[\u4e00-\u9fa5（）()、. /-]{1,50}$/.test(item) ||
                !/^\d{4}-\d\d-\d\d$/.test(date) ||
                !Number.isFinite(Date.parse(date)) ||
                new Date(date).toISOString().slice(0, 10) !== date ||
                !/^[-+]?\d+(?:\.\d+)?$/.test(amount)
              )
                continue
              rows.push([date, item, '', amount])
            }
            return rows
          }, serviceRoot(new URL(frame.url()), origin))
          .catch((e) => {
            if (!/context was destroyed|detached/i.test(String(e))) throw e
          })
        if (rows?.length && logicalUrl(new URL(page.url())).origin === origin)
          return {
            source: '校方电子票据 · 可见清单',
            columns: invoiceColumns,
            rows,
            incompleteSources: ['学费发票'],
            note: error.message + '仅列页面上能核实的学费与住宿费记录，未下载票据。',
          }
      }
      await page.waitForTimeout(300)
    }
    throw error
  }
}
// This function executes inside the destination. Never transport a raw page, a form,
// a hidden column, or a form control value across the browser boundary.
function extract({
  origin,
  root,
  fields,
  required,
  name,
  rule,
  label,
}: {
  origin: string
  root: string
  fields: string[]
  required: string[]
  name: RecordName
  rule?: ServiceRule
  label: string
}) {
  if (
    !(location.origin + location.pathname + '/').startsWith(root) ||
    document.querySelector('input[type=password]')
  )
    return
  const visible = (el: Element) =>
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
  const text = (el: Element) => (visible(el) ? (el as HTMLElement).innerText.trim().replace(/\s+/g, ' ') : '')
  const loanTabs =
    name === '当前借阅' || name === '预约到书'
      ? Array.from(document.querySelectorAll('.my-lib-tab-item.on')).filter(visible)
      : []
  if (
    loanTabs.length &&
    (loanTabs.length !== 1 || !(rule?.tabs ?? ['当前借阅']).some((t) => text(loanTabs[0]).startsWith(t)))
  )
    return
  const safe = (s: string) =>
    s.length <= 128 &&
    !/(https?:|@|\d{9}|1[3-9]\d[ -]?\d{4}[ -]?\d{4}|证件|身份证|银行卡|密码|病历|诊断|处方|验证码|[\u202a-\u202e\u2066-\u2069])/i.test(
      s,
    )
  if (name === '门户待办' && origin === 'https://info.tsinghua.edu.cn') {
    const panel = Array.from(document.querySelectorAll('.dbsx:not(.news)')).find(
      (el) => visible(el) && Array.from(el.querySelectorAll('.hdrc')).some((h) => text(h) === '待办事项'),
    )
    if (panel) {
      const items = Array.from(panel.querySelectorAll('ul.todolist > a')).filter(visible)
      const rows = items.flatMap((item) => {
        const [label, count] = Array.from(item.querySelectorAll(':scope > span')).map(text)
        return label && safe(label) && !/^(null|undefined)$/i.test(label) && /^\d{1,5}\+?$/.test(count ?? '')
          ? [[label, count]]
          : []
      })
      if (rows.length)
        return { columns: ['待办来源', '页面数量'], rows, incomplete: rows.length !== items.length }
    }
  }
  // Apply the signature to both the headers and each individual row. A page
  // containing two unrelated tables must not supply one field from each.
  const scope = [
    document.title,
    ...Array.from(document.querySelectorAll('h1,h2,h3,.page-title')).slice(0, 10).map(text),
  ]
  const named = scope.some((v) => v.includes(name) || v.includes(label))
  if (rule?.requireHeading && !named) return
  const valid = (columns: string[], row?: string[]) => {
    const present = columns.filter(
      (c, i) =>
        !row || (!!row[i] && row[i] !== c && !/^(?:[-—]+|暂无数据|加载中|undefined|null)$/i.test(row[i])),
    )
    const evidence = present.filter((c) => required.includes(c))
    if (!evidence.length) return false
    if (!rule) return new Set(columns).size >= 2
    if (new Set(present).size < 2) return false
    const subject = present.filter((c) => rule.subject.includes(c))
    if (!subject.some((s) => evidence.some((e) => s !== e))) return false
    if (
      rule.application &&
      !named &&
      subject.every((s) =>
        /^(申请类别|申请类型|申请项目|申请专业|申请份数|项目名称|证明类型|业务名称|事项名称|专业名称|项目类型)$/.test(
          s,
        ),
      )
    )
      return false
    return true
  }
  const value = (cell: Element) => {
    if (cell.querySelector('input,textarea,select,button,form,script,iframe,[contenteditable=true]'))
      return ''
    const s = text(cell)
    return safe(s) ? s : ''
  }
  const more =
    rule &&
    Array.from(
      document.querySelectorAll(
        '.el-pagination .btn-next:not(:disabled),.ant-pagination-next:not(.ant-pagination-disabled),a[rel=next],button[aria-label="下一页"]:not(:disabled)',
      ),
    ).some((e) => visible(e) && e.getAttribute('aria-disabled') !== 'true')
  const normalized = (s: string) =>
    s
      .normalize('NFKC')
      .replace(/\s/g, '')
      .replace(/[:：]$/, '')
  const academic = new URL(origin).hostname === 'zhjw.cic.tsinghua.edu.cn'
  if (rule && name === '小班辅导' && origin === 'https://tutor.learning.tsinghua.edu.cn') {
    // The time cell is free text, sometimes containing contact details. Never
    // forward raw remarks or names of people/classes from the second list.
    const rows: string[][] = []
    let partial = !!more
    for (const table of Array.from(document.querySelectorAll('table')).slice(0, 20)) {
      if (!visible(table) || table.closest('form,[aria-busy=true]') || !table.rows.length) continue
      const header = Array.from(table.rows[0].cells, (c) => normalized(text(c)))
      if (
        header.length !== 5 ||
        header[0] !== '序号' ||
        header[2] !== '科目' ||
        !['可选时间', '已约班级'].includes(header[3])
      )
        continue
      const body = Array.from(table.rows).slice(1).filter(visible)
      if (body.length > 500) partial = true
      for (const line of body.slice(0, 500)) {
        if (line.cells.length === 1 && line.cells[0].colSpan === 5) continue
        if (line.cells.length !== 5) {
          partial = true
          continue
        }
        const subject = value(line.cells[2])
        if (!subject || !text(line.cells[3])) {
          partial = true
          continue
        }
        let time = ''
        if (header[3] === '可选时间') {
          const description = value(line.cells[3])
          if (/^[周星期一二三四五六日天至每上午下晚间点分年月号时第节\d，、：:—~ -]{2,70}$/.test(description))
            time = description
          else partial = true
        }
        rows.push([subject, header[3], time])
      }
    }
    if (rows.length) return { columns: ['科目', '页面栏目', '可选时间'], rows, incomplete: partial }
  }
  if (
    rule &&
    name === '境外短期研修信息' &&
    academic &&
    document.title.includes('境外短期研修') &&
    !more &&
    text(document.body).length < 240 &&
    Array.from(document.querySelectorAll('form td')).some((e) => /^没有记录[!！。.]?$/.test(text(e)))
  )
    return { columns: ['页面提示'], rows: [], incomplete: false }
  if (
    rule &&
    ((name === '离校办理' && origin === 'https://bylx.cic.tsinghua.edu.cn') ||
      (academic && (name === '申请辅修学位' || name === '毕业及学位申请'))) &&
    text(document.body).length < 240 &&
    !document.querySelector('form,button,input,select') &&
    Array.from(document.querySelectorAll('td')).some((e) => {
      const status = text(e).replace(/\s/g, '')
      return (
        status.length <= 40 &&
        (name === '毕业及学位申请' ? /尚未开始.*已结束/.test(status) : /未开放/.test(status))
      )
    })
  )
    return 'closed' as const
  if (rule) {
    // Cards are atomic. Only adjacent labels and their visible values may
    // pair up, including the two-column tables used by application portals.
    const cardSelector = 'dl,.el-descriptions,.ant-descriptions,.record-card,.list-group-item,table'
    const cards = Array.from(document.querySelectorAll(cardSelector)).slice(0, 120)
    const batches = new Map<string, { columns: string[]; rows: string[][] }>()
    for (const card of cards) {
      if (
        !visible(card) ||
        card.closest('form,[aria-busy=true]') ||
        card.querySelector('form,input,textarea,select,[aria-busy=true]') ||
        card.querySelector(cardSelector) ||
        (card.matches('table') && card.querySelector('thead,[rowspan],[colspan]')) ||
        Array.from(card.querySelectorAll('.el-loading-mask,.ant-spin-spinning')).some(visible)
      )
        continue
      const pairs = card.matches('table')
        ? Array.from(card.querySelectorAll('tr'))
            .filter((tr) => tr.closest('table') === card && tr.children.length === 2 && visible(tr))
            .map((tr) => [tr.children[0], tr.children[1]])
        : Array.from(
            card.querySelectorAll('dt,.el-descriptions__label,.ant-descriptions-item-label,.field-label'),
          ).map((el) => [el, el.nextElementSibling])
      const columns: string[] = [],
        row: string[] = []
      for (const [key, cell] of pairs) {
        if (
          !key ||
          !cell ||
          !visible(key) ||
          !visible(cell) ||
          cell.matches('dt,.el-descriptions__label,.ant-descriptions-item-label,.field-label') ||
          (key.matches('dt') && !cell.matches('dd'))
        )
          continue
        const title = normalized(text(key))
        if (!fields.includes(title)) continue
        columns.push(title)
        row.push(value(cell))
      }
      if (!valid(columns, row) || new Set(columns).size !== columns.length) continue
      const key = JSON.stringify(columns)
      const batch = batches.get(key) ?? { columns, rows: [] }
      batch.rows.push(row)
      batches.set(key, batch)
    }
    if (batches.size) {
      const batch = Array.from(batches.values()).sort((a, b) => b.rows.length - a.rows.length)[0]
      return {
        ...batch,
        incomplete:
          !!more || batches.size > 1 || cards.length === 120 || batch.rows.some((r) => r.includes('')),
      }
    }
  }
  const catalog = academic && name === '课程库信息'
  const tables = document.querySelectorAll(
    '.el-table,.ant-table,.ui-jqgrid-view,table,[role=grid],[role=table]',
  )
  let matchedHeader = false
  for (const table of Array.from(tables).slice(0, 60)) {
    if (
      !visible(table) ||
      table.closest('[aria-busy=true]') ||
      (rule &&
        table.closest('form') &&
        !(
          catalog &&
          table.matches('table.table-striped') &&
          !table.querySelector('select,textarea,button,input:not([type=checkbox],[type=radio],[type=hidden])')
        ) &&
        !(
          academic &&
          (name === '阳光长跑' || name === '文素论文') &&
          !table.querySelector('input,select,textarea,button')
        )) ||
      Array.from(table.querySelectorAll('.el-loading-mask,.ant-spin-spinning,[aria-busy=true]')).some(visible)
    )
      continue
    const lines = Array.from(table.querySelectorAll('tr,[role=row]')).filter(
      (line) =>
        visible(line) &&
        (line.closest('.el-table,.ant-table,.ui-jqgrid-view') ??
          line.closest('table,[role=grid],[role=table]')) === table,
    )
    for (let i = 0; i < Math.min(5, lines.length); i++) {
      const cells = (line: Element) =>
        Array.from(
          line.querySelectorAll(
            ':scope > th,:scope > td,:scope > [role=cell],:scope > [role=columnheader],:scope > [role=gridcell]',
          ),
        ).filter((cell) => rule || visible(cell))
      const headings = cells(lines[i])
      if (headings.length > 160 || headings.some((cell) => Number(cell.getAttribute('colspan') ?? 1) !== 1))
        continue
      const header = headings.map((cell) => normalized(text(cell)))
      const indices = header.flatMap((label, n) => (fields.includes(label) ? [n] : []))
      const columns = indices.map((n) => header[n])
      if (catalog && (!columns.includes('课程号') || !columns.includes('课程名'))) continue
      if (!valid(columns) || (rule && new Set(columns).size !== columns.length)) continue
      if (name === 'SRT' && !columns.includes('项目名称') && !columns.includes('课题名称')) continue
      if (name === '当前借阅' && !columns.some((c) => ['书名', '题名', '书刊名', '题名与责任者'].includes(c)))
        continue
      if (name === '文素讲座' && !columns.some((c) => /^讲座(题目|名称|主题)$/.test(c))) continue
      matchedHeader = true
      const rows: string[][] = []
      let incomplete = !!more || lines.length - i > 501 || (catalog && /下一页/.test(text(document.body)))
      // Preserve physical column positions, including hidden columns. Only carry
      // row spans across consecutive rows in the same section of a native table.
      const spans = new Map<number, { cell: Element; last: number }>()
      let previous = lines[i]
      for (const line of lines.slice(i + 1, i + 501)) {
        if (previous.nextElementSibling !== line) spans.clear()
        previous = line
        const source = cells(line)
        let cursor = 0
        const index = (line as HTMLTableRowElement).sectionRowIndex
        const values = header.map((_, n) => {
          const span = spans.get(n)
          if (span && index <= span.last) return span.cell
          return source[cursor++]
        })
        if (
          cursor !== source.length ||
          values.some(
            (cell) =>
              !cell ||
              Number(cell.getAttribute('colspan') ?? 1) !== 1 ||
              (cell.hasAttribute('rowspan') &&
                (!Number.isInteger(index) || !/^[1-9]\d{0,2}$/.test(cell.getAttribute('rowspan')!))),
          )
        ) {
          spans.clear()
          incomplete = true
          continue
        }
        values.forEach((cell, n) => {
          const span = Number(cell.getAttribute('rowspan') ?? '1')
          if (cell.parentElement === line && span > 1) spans.set(n, { cell, last: index + span - 1 })
        })
        const row = indices.map((n) => {
          const c = values[n]
          const v = value(c)
          if (!v && text(c)) incomplete = true
          return v
        })
        if (valid(columns, row)) rows.push(row)
        else incomplete = true
      }
      if (rows.length) return { columns, rows, incomplete }
      if (rule && named && !more) {
        const body = lines.slice(i + 1)
        const empty = (e: Element) =>
          /^(?:暂无数据|暂无记录|没有符合条件的记录|暂无相关记录|暂无预约记录|无匹配记录|没有数据)$/.test(
            text(e),
          )
        if (
          (body.length === 1 && empty(body[0])) ||
          (!body.length &&
            Array.from(
              table.querySelectorAll('.el-table__empty-text,.ant-empty-description,.yui-dt-empty'),
            ).some(empty))
        )
          return { columns, rows: [], incomplete: false }
      }
      if (table.querySelector('[aria-busy=true],.el-loading-mask:not([style*="display: none"])')) continue
      const emptyLoans =
        name === '当前借阅' &&
        origin === 'https://discover.lib.tsinghua.edu.cn' &&
        loanTabs.length === 1 &&
        columns.includes('借阅日期') &&
        columns.includes('到期日期') &&
        lines.length === 1 &&
        Array.from(table.querySelectorAll('.el-table__empty-text')).some((el) => text(el) === '暂无数据')
      const emptyLectures =
        academic &&
        !more &&
        ((name === '文素讲座' && columns.includes('讲座日期')) ||
          (name === '文素学分' &&
            ['申请相关讲座', '申请日期', '申请状态'].every((k) => columns.includes(k)))) &&
        table.querySelector('tbody.yui-dt-data') &&
        !table.querySelector('tbody.yui-dt-data tr') &&
        Array.from(table.querySelectorAll('tbody.yui-dt-message td.yui-dt-empty')).some(visible)
      const emptyRecognition =
        name === '公派境外修读课程认定' &&
        origin === 'https://thos.tsinghua.edu.cn' &&
        ['认定清华课程号', '认定清华课程名', '认定清华学分'].every((k) => columns.includes(k)) &&
        !more &&
        lines.length === i + 2 &&
        text(lines[i + 1]) === '无数据'
      if (emptyRecognition) return { columns, rows: [], incomplete: true }
      if (emptyLoans || emptyLectures) return { columns, rows: [], incomplete: false }
    }
  }
  if (name === '门户待办') {
    for (const label of Array.from(document.querySelectorAll('h2,h3,h4,.panel-title,.title,.tab-title'))) {
      if (!/^(我的)?待办(事项|任务)?$/.test(text(label))) continue
      const rows = Array.from(label.closest('section,.panel,.card,.box')?.querySelectorAll('li a') ?? [])
        .map(text)
        .filter((t) => t && safe(t) && !/^更多/.test(t))
        .slice(0, 50)
        .map((t) => [t])
      if (rows.length) return { columns: ['待办事项'], rows, incomplete: true }
    }
  }
  if (rule && matchedHeader) return 'header' as const
  if (
    rule &&
    (name === '课程替代' || name === '缓考申请') &&
    origin === 'https://thos.tsinghua.edu.cn' &&
    Array.from(document.querySelectorAll('h1,h2,h3,span,div')).some(
      (e) => text(e).length < 48 && text(e).includes('申请表'),
    )
  )
    return 'application' as const
}
export async function visibleSheet(
  page: Page,
  name: RecordName,
  signal: AbortSignal,
  timeout: number,
  courseTitle?: string,
): Promise<Sheet> {
  const rule = serviceRule(name)
  const fields =
    rule?.fields ??
    (
      (fixedFields[name] ?? '') +
      (name === '当前借阅'
        ? ''
        : ' 状态 日期 时间 类型 名称 截止时间 截止日期 开始时间 结束时间 申请状态 提交时间 审核状态')
    ).split(' ')
  const required =
    rule?.evidence ??
    (name === '当前借阅'
      ? '借阅日期 借出日期 借阅时间 应还日期 应还时间 到期日期 到期时间 续借次数 可否续借 是否可续借 续借状态 不可续借原因'.split(
          ' ',
        )
      : fields)
  const label = isInfoName(name) ? infoTarget(name).name : (entryNames[name] ?? name)
  const instructionsOnly = isInfoName(name) && infoTargets[name][1] === 'guide'
  await page.waitForLoadState('domcontentloaded', { timeout, signal })
  if (name === '课程库信息' && courseTitle) await searchCatalog(page, courseTitle, signal, timeout)
  await selectList(page, name, signal)
  const end = Date.now() + Math.min(7500, timeout)
  const inspectAfter = Date.now() + Math.min(timeout / 2, 900)
  let emptyFrame: string | undefined
  let reason: 'header' | 'application' | 'closed' | undefined
  let closedFrame: string | undefined
  do {
    signal.throwIfAborted()
    let currentEmpty: string | undefined
    let currentClosed: string | undefined
    let guide: Sheet | undefined
    reason = undefined
    const url = logicalUrl(new URL(page.url()))
    if (
      name === '学费发票' &&
      url.origin === 'https://dzpj.tsinghua.edu.cn' &&
      !(await page.locator('input[type=password]').count())
    ) {
      await page.waitForLoadState('load', { timeout: Math.min(timeout, 4500), signal }).catch((e) => {
        if (e.name !== 'TimeoutError') throw e
      })
      signal.throwIfAborted()
      if (logicalUrl(new URL(page.url())).origin === url.origin) return invoicePage(page, signal, timeout)
    }
    if (
      allowed(url) &&
      name !== '学费发票' &&
      ((name !== '当前借阅' && name !== '预约到书') || url.hostname === 'discover.lib.tsinghua.edu.cn')
    ) {
      for (const frame of page.frames().slice(0, 10)) {
        const frameURL = logicalUrl(new URL(frame.url(), url))
        if (!allowed(frameURL) || !(await visibleFrame(frame, page, url.origin))) continue
        const root = serviceRoot(new URL(frame.url()), url.origin)
        const data = await frame
          .evaluate(extract, {
            origin: url.origin,
            root,
            fields,
            required,
            name,
            rule,
            label,
          })
          .catch((e) => {
            if (!/context was destroyed|detached/i.test(String(e))) throw e
          })
        if ((!data || data === 'header') && isInfoName(name) && Date.now() >= inspectAfter) {
          const extra = await frame
            .evaluate(infoContent, { root, name, origin: url.origin, label })
            .catch((e) => {
              if (!/context was destroyed|detached/i.test(String(e))) throw e
            })
          if (logicalUrl(new URL(page.url())).origin !== url.origin) continue
          if (extra === 'verification') throw new ServiceVerification(name + '需要在校方页面另行登录。')
          if (extra === 'permission')
            throw new ServicePermission(name + '页面提示当前身份无权限。请联系业务管理员核对角色，无需反复登录。')
          if (extra === 'closed') {
            if (closedFrame === frame.url()) throw new ServiceClosed(name + '页面提示当前未开放。')
            currentClosed = frame.url()
          } else if (extra)
            guide = {
              source: name + ' · ' + url.hostname,
              ...extra,
              incompleteSources: [name],
            }
        }
        if (data && logicalUrl(new URL(page.url())).origin === url.origin) {
          if (typeof data === 'string') {
            if (data === 'closed') {
              if (closedFrame === frame.url())
                throw new ServiceClosed(
                  name +
                    (name === '毕业及学位申请'
                      ? '页面提示尚未开始或已结束，当前无法办理。'
                      : '页面提示当前未开放。'),
                )
              currentClosed = frame.url()
            }
            if (reason !== 'header') reason = data
            continue
          }
          if (!data.rows.length) {
            currentEmpty = JSON.stringify([frame.url(), data.columns])
            if (emptyFrame !== currentEmpty) continue
          }
          if (name === '课程库信息' && courseTitle) {
            const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s/g, '')
            const column = data.columns.indexOf('课程名')
            const keyword = normalize(courseTitle)
            if (column === -1 || data.rows.some((row) => !normalize(row[column]).includes(keyword)))
              throw new UnverifiedList('课程库返回的课名与检索词不符，未使用默认列表代替检索结果。')
          }
          return {
            source: name + ' · ' + url.hostname,
            incompleteSources: data.incomplete || instructionsOnly ? [name] : undefined,
            columns: data.columns,
            rows: data.rows,
            note: rule
              ? rule.note +
                (data.rows.length ? '仅统计本页。' : '校方明确显示本页为空。') +
                (data.incomplete && data.rows.length ? '有更多分页或部分字段未能核实。' : '')
              : name === 'SRT'
                ? '仅列当前可见项目表，不含其他标签页、结题项目或报名资格。'
                : data.columns[0] === '待办来源'
                  ? '门户按系统显示待办数量，不包含每项详情。'
                  : !data.rows.length
                    ? '校方当前列表明确显示为空，仅限本页范围。'
                    : '仅当前可见列表，可能有分页。' +
                      (data.incomplete ? '部分行或字段未展示。' : '') +
                      (name === '当前借阅' ? '续借资格仅以明确标记为准。' : '未提交或变更业务。'),
          }
        }
      }
    }
    if (guide && !currentEmpty && !currentClosed) return guide
    emptyFrame = currentEmpty
    closedFrame = currentClosed
    await page.waitForTimeout(300)
  } while (Date.now() < end)
  const url = logicalUrl(new URL(page.url()))
  if (
    url.hostname === 'id.tsinghua.edu.cn' ||
    (url.origin === 'https://discover.lib.tsinghua.edu.cn' && url.pathname === '/login') ||
    (await page.locator('input[type=password]:visible').count())
  )
    throw new ServiceVerification(name + '需要单独验证，请在办事导航打开对应校方入口。')
  if (reason === 'header')
    throw new UnverifiedList(
      name +
        '已识别表头，但未显示可核对的记录或明确空表标记。请在「' +
        label +
        '」核对当前筛选条件，不能据此判断没有记录。',
    )
  if (reason === 'application')
    throw new UnverifiedList(
      name + '入口显示申请表，未显示可核对的办理记录。请在办事大厅核对已提交的申请。未填写或提交表单。',
    )
  if (name === '文化素质课学分申请' || name === '文化素质课论文提交')
    throw new UnverifiedList(
      name +
        '页未显示可核实的记录。已有记录请另查「' +
        (name === '文化素质课学分申请' ? '文素学分' : '文素论文') +
        '」。未提交申请或论文。',
    )
  if (instructionsOnly)
    throw new UnverifiedList(name + '未显示可核实的办理说明。请在校方页面核对，插件不读取该项个人明细。')
  throw new UnverifiedList(
    name +
      '未显示可核对的列表。' +
      (rule
        ? '请在「' +
          label +
          '」核对' +
          rule.subject.slice(0, 2).join('或') +
          '及' +
          rule.evidence.slice(0, 2).join('或') +
          '。'
        : '可能需要选择条件或另行授权。') +
      '不能据此判断没有记录。',
  )
}
export async function readService(
  portal: Portal,
  name: RecordName,
  signal: AbortSignal,
  courseTitle?: string,
) {
  return portal.readWindow(signal, async (page, timeout) => {
    const library = name === '当前借阅' || name === '预约到书'
    const response = await page.goto(
      library ? 'https://discover.lib.tsinghua.edu.cn/ulink/hs/redirect/zh' : dashboard,
      { waitUntil: 'domcontentloaded', timeout },
    )
    check(response?.ok(), '校方入口暂不可用，请稍后重试。')
    if (library || name === '门户待办') return visibleSheet(page, name, signal, timeout)
    const target = pageTarget(name)
    check(target, '未找到匹配的校方事项。')
    const entries = await applicationMenu(page, signal, Math.min(12000, timeout))
    if (entries.filter((e) => e.name === target.name && e.category === target.category).length !== 1)
      throw new UnverifiedList('当前身份未显示唯一的「' + target.name + '」入口，无法核实记录。')
    const opened = new Set<Page>()
    const track = (child: Page) => {
      opened.add(child)
    }
    page.on('popup', track)
    try {
      const dest = await follow(page, target, signal, Math.min(10000, timeout))
      if (dest !== page) opened.add(dest)
      return await visibleSheet(dest, name, signal, timeout, courseTitle)
    } finally {
      page.off('popup', track)
      await Promise.all(Array.from(opened, (child) => child.close().catch(() => {})))
    }
  })
}
