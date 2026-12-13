import type { ReportSchedule } from './types'

/** First scheduled instant strictly after `after`. */
export function nextRun(schedule: Pick<ReportSchedule, 'frequency' | 'time' | 'weekday'>, after: number): number {
  const next = new Date(after)
  if (schedule.frequency === 'hourly') {
    next.setMinutes(0, 0, 0)
    next.setHours(next.getHours() + 1)
    return next.getTime()
  }
  const [hours, minutes] = schedule.time.split(':').map(Number)
  next.setHours(hours, minutes, 0, 0)
  if (schedule.frequency === 'weekly') {
    next.setDate(next.getDate() + ((schedule.weekday - next.getDay() + 7) % 7))
    if (next.getTime() <= after) next.setDate(next.getDate() + 7)
  } else if (next.getTime() <= after) {
    next.setDate(next.getDate() + 1)
  }
  return next.getTime()
}
