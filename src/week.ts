import { clockMinutes, formatClock, type Course, type Lesson, type Row } from './shared.ts'

const day = (n: number) => '周' + '一二三四五六日'[n - 1]
export function week(rows: Row[]): Lesson[] {
  return rows
    .flatMap((row) => {
      const course = row.course!
      const spans = course.spans.length ? course.spans : [{ day: 8, begin: 0, end: 0 }]
      return spans.map((span) => ({
        order: span.day * 1440 + span.begin,
        day: span.day === 8 ? '待定' : day(span.day),
        ...(span.day === 8 ? {} : { start: formatClock(span.begin), end: formatClock(span.end) }),
        hours: span.day === 8 ? '时间待核对' : formatClock(span.begin) + '–' + formatClock(span.end),
        title: row.title,
        detail: row.detail,
      }))
    })
    .sort((a, b) => a.order - b.order)
    .map(({ order, ...entry }) => entry)
}

export type Schedule = { semester: string; courses: Course[]; expires: number }
// One result set belongs to one owner and Beijing date. Reuse each period only within that read.
export function scheduleWarnings(schedule?: Schedule, date?: string) {
  if (!schedule || schedule.expires <= Date.now() || !date) return () => ''
  const weekday = new Date(date).getUTCDay() || 7
  const warnings = new Map<string, string>()
  return (start?: string, end?: string) => {
    if (!start || !end) return ''
    const period = start + '–' + end
    const cached = warnings.get(period)
    if (cached !== undefined) return cached
    const from = clockMinutes(start),
      to = clockMinutes(end)
    const names = schedule.courses
      .filter((course) =>
        course.spans.some((span) => span.day === weekday && span.begin < to && from < span.end),
      )
      .map((course) => course.name)
    const warning = names.length
      ? '可能与 ' + schedule.semester + ' 的 ' + names.join('、') + ' 撞课，请核对教学周与调课。'
      : ''
    warnings.set(period, warning)
    return warning
  }
}
