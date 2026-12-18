import type { InfoName } from './info-catalog.ts'

// Executed in a visible, same-service frame. Never return the form, href, login
// ticket, user-entered text, or the names of people involved in a process.
export function infoContent({
  root,
  origin,
  name,
  label,
}: {
  root: string
  origin: string
  name: InfoName
  label: string
}) {
  if (!(location.origin + location.pathname + '/').startsWith(root)) return
  const visible = (el: Element) =>
    !!el.getClientRects().length &&
    getComputedStyle(el).visibility === 'visible' &&
    !el.closest('[aria-busy=true],[aria-hidden=true],[hidden]')
  const all = (selector: string) => Array.from(document.querySelectorAll(selector)).filter(visible)
  const text = (el: Element | null) => {
    if (
      !el ||
      !visible(el) ||
      el.closest('form,[contenteditable=true]') ||
      el.querySelector('input,button,select,textarea,iframe,form,[contenteditable=true]')
    )
      return ''
    const value = (el as HTMLElement).innerText.trim().replace(/\s+/g, ' ')
    return value.length <= 120 &&
      !/https?:|www\.|[<>@]|\d{8}|密码|验证码|身份[证号]|病历|银行卡|[\p{C}]/iu.test(value)
      ? value
      : ''
  }
  if (all('input[type=password],.login-content,.form-signin-heading').length) return 'verification' as const
  const host = new URL(origin).hostname
  if (
    host === 'thos.tsinghua.edu.cn' &&
    all('p,.alert,.error-message').some((el) => {
      const warning = text(el)
      if (el.childElementCount || warning.length > 44 || !/无权限/.test(warning)) return false
      const hint = el.nextElementSibling
      return (
        warning.includes('请联系管理员') ||
        (hint?.matches('p') && text(hint).length < 45 && text(hint).includes('请联系管理员'))
      )
    })
  )
    return 'permission' as const
  const list = (column: string, values: string[], note: string) => {
    const rows = [...new Set(values.filter(Boolean))].slice(0, 100).map((v) => [v])
    if (rows.length) return { columns: [column], rows, note }
  }
  if (host === '84859.tsinghua.edu.cn' && name === '信息化业务在线咨询')
    return list('咨询分类', all('.menu-item .menu-name').map(text), '当前咨询菜单，不包含对话、工单或答复。')
  if (host === 'sbcgczxxfb.sysc.tsinghua.edu.cn' && name === '采购信息公开') {
    const rows = all('ul.textlist > li').flatMap((item) => {
      const title = text(item.querySelector('a'))
      if (!title || /合同|金额|万元|报价|人民币|联系人|电话/.test(title)) return []
      const date = text(item.querySelector(':scope > span')).match(
        /^\[?((?:\d{4}[-/.])?\d{1,2}[-/.]\d{1,2})\]?$/,
      )?.[1]
      return [[title, date ?? '']]
    })
    if (rows.length)
      return {
        columns: ['公告标题', '页面日期'],
        rows: rows.slice(0, 100),
        note: '仅列公开栏目中的公告标题，不读取附件、合同或报价。日期未显示时留空。',
      }
  }
  if (host === 'kyybgxx.cic.tsinghua.edu.cn') {
    const publicLabel = (link: Element | null) => {
      const title = text(link)
      return title.length > 2 &&
        !/合同|经费|财务|预算|金额|万元|报价|人民币|公示|名单|联系人|电话|账号|开户|银行|薪酬|报销|发票|报账|报帐/.test(
          title,
        )
        ? title
        : ''
    }
    if (name === '科研表格下载')
      return list(
        '表格目录',
        all('table.MsoNormalTable td a').map(publicLabel),
        '仅列页面可见的表格目录，不打开附件，不含合同与财务材料。',
      )
    if (name === '科研办公网') {
      const rows = all('tr').flatMap((row) => {
        if (row.querySelector('table,input,textarea,button,select') || row.querySelectorAll('a').length !== 1)
          return []
        const title = publicLabel(row.querySelector('a'))
        const date = text(row).match(
          /(?:^|[\s\[（(])((?:\d{4}[-/.])?\d{1,2}[-/.]\d{1,2})(?:$|[\s\]）)])/,
        )?.[1]
        return title && date ? [[title, date]] : []
      })
      if (rows.length)
        return {
          columns: ['办公通知标题', '页面日期'],
          rows: rows.slice(0, 80),
          note: '仅列首页带日期的通知索引，不读取正文或附件，不补推年份。',
        }
    }
  }
  if (host === 'dygl.cic.tsinghua.edu.cn' && name === '校机关服务满意度调查') {
    const groups = all('table tr').filter(
      (row) =>
        !row.querySelector('table') &&
        Array.from(row.querySelectorAll('input[type=radio]')).filter(visible).length >= 2,
    )
    if (groups.length)
      return {
        columns: ['页面结构', '可见行数'],
        rows: [['单选项', String(groups.length)]],
        note: '仅统计带单选项的可见行，未读取题目、答案或提交状态，不能据此推断是否已完成。',
      }
  }
  if (
    host === 'zhlwxlgl.tsinghua.edu.cn' &&
    name === '综合论文训练' &&
    all('.ui-jqgrid-htable th').some((el) => text(el).replace(/\s/g, '') === '课题名称') &&
    all('.page-panel .panel-banner.warn').some((el) => /未开放/.test(text(el)))
  )
    return 'closed' as const

  if (host === 'hqview.zwb.tsinghua.edu.cn' && name === '后勤服务地图')
    return list(
      '地图服务分类',
      all('.mf-desktop-cat-name').map(text),
      '当前地图分类，未核实各网点位置或营业状态。',
    )
  if (host === 'ecollection.lib.tsinghua.edu.cn' && name === '电子资源导航服务')
    return list(
      '电子资源分类',
      all('li.catItem a.el-popover__reference').map((link) => {
        const value = (link as HTMLElement).innerText.trim().replace(/^>\s*/, '').replace(/\s+/g, ' ')
        return !link.querySelector('input,button,textarea') &&
          !/\d{8}/.test(value) &&
          /^[\p{L}\p{N}（）()、 \-/]{2,36}$/u.test(value)
          ? value
          : ''
      }),
      '当前页面资源分类，不代表本人具备数据库访问权限。',
    )
  if (host === 'gzzdjs.tsinghua.edu.cn' && name === '清华大学规章制度检索')
    return list(
      '可用检索范围',
      all('.gs-radio:not(.is-disabled) .gs-radio-label').map(text),
      '仅列校方可用的检索选项，未读取法规内容。',
    )
  if (host === 'info.tsinghua.edu.cn' && name === '教室平面图') {
    const rows = all('.bgtz_list_box .item').flatMap((item) => {
      const title = text(item.querySelector('.atitle'))
      const time = text(item.querySelector('.time'))
      return /教室|平面图|教学楼/.test(title) ? [[title, /^\d{4}[-/.年]/.test(time) ? time : '']] : []
    })
    if (rows.length)
      return {
        columns: ['图纸公告', '发布时间'],
        rows: rows.slice(0, 50),
        note: '仅列教室相关公告，未读取附件或判断余量。',
      }
  }
  if (host === 'zhjw.cic.tsinghua.edu.cn' && name === '文化素质课') {
    const rows = all('a.a_left').flatMap((link) => {
      // The announcement list lives inside a legacy navigation form.
      const tr = link.closest('tr')
      const title = (link as HTMLElement).innerText.trim()
      if (
        !tr ||
        link.querySelector('input,button') ||
        !/^[\p{L}\p{P}\p{Z}\d]{2,80}$/u.test(title) ||
        /@|\d{8}|https?:|密码|验证码/.test(title)
      )
        return []
      const date = Array.from(tr.cells).find(
        (c) => visible(c) && /^\[?\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\]?$/.test(c.innerText.trim()),
      )
      return tr.cells.length === 2 && tr.querySelectorAll('a').length === 1
        ? [[title, date?.innerText.trim() ?? '']]
        : []
    })
    if (rows.length)
      return { columns: ['文素公告', '日期'], rows, note: '仅列首页通知，已听记录另查文素讲座。' }
  }
  if (host === 'thos.tsinghua.edu.cn') {
    if (name === '在线服务系统') {
      const names = all('.box > .right-block > p:first-child').map(text)
      return list('服务名称', names, '办事大厅当前页的服务目录，不含个人待办或收藏。')
    }
    if (name === '校园接诉即办')
      return list(
        '公开分类',
        all('.complaint-panel-container .tab-item').map(text),
        '接诉页面的可见分类，不读取他人诉求或回复。',
      )
    const nodes = all('.pmui-layer.np-node-manual')
    const labels = (nodes.length ? [...nodes, ...all('.pmui-label > span')] : [])
      .map(text)
      .map((v) => v.replace(/\s/g, ''))
    const steps = labels.filter(
      (value) =>
        /^(?:本人|申请人|学生|老师|教师|导师|班主任|辅导员|负责人|管理员|经办人|工作人员|主管|业务|学校|部门|单位|书院|院系|学院|系|教务处|教务员|学生部|财务处|校史馆|相关|材料|信息|表单|意见|结果|预约|参观|申请|填报|填写|初审|复审|审核|审批|确认|办理|受理|提交|处理|登记|反馈|核实|复核|签字|备案){1,7}$/.test(
          value,
        ) && /申请|填报|填写|审|确认|办理|受理|提交|处理|登记|反馈|核实|复核|签字|备案/.test(value),
    )
    const flow = list(
      '办理流程节点',
      steps,
      '校方流程图中的节点，可能有分支。未核实本人申请、当前进度或资格。',
    )
    if (flow) return flow
    const actions = labels.flatMap(
      (v) => v.match(/初审|复审|审核|审批|答复|办理|受理|确认|复核|提交|备案/g) ?? [],
    )
    const kinds = list(
      '流程图中的操作类型',
      actions,
      '仅核实图中出现的操作类型，不代表必经步骤、办理顺序或个人状态。',
    )
    if (kinds) return kinds
    if (nodes.length && nodes.length <= 100 && all('.pmui-connection').length)
      return {
        columns: ['流程图', '可见节点数'],
        rows: [['人工办理', String(nodes.length)]],
        note: '只核实了流程结构。节点包括分支，不能据此推断本人需要办理的步数、办理进度或是否提交。',
      }
  }
  // Static service descriptions must be tied to this service by its own heading.
  const named = [document.title, ...all('h1,h2,.page-title').map(text)].some((t) => t.includes(label))
  if (!named) return
  const rows = all('dt,.field-label,.el-descriptions__label,.ant-descriptions-item-label,th').flatMap(
    (el) => {
      const field = text(el).replace(/[：:]$/, '')
      if (
        !/^(服务对象|办理时限|受理部门|办理部门|开放时间|申请条件|申请材料|所需材料|办理条件|办理时间|受理时间|申请时间范围|服务时间|办理地点)$/.test(
          field,
        )
      )
        return []
      const next = el.nextElementSibling
      if (
        !next ||
        !next.matches('dd,td,.field-value,.el-descriptions__content,.ant-descriptions-item-content')
      )
        return []
      const value = text(next)
      return value && value !== field ? [[field, value]] : []
    },
  )
  if (rows.length)
    return {
      columns: ['办理说明', '校方页面'],
      rows: rows.slice(0, 20),
      note: '仅核实服务说明，未核实个人记录或办理进度。',
    }
}
