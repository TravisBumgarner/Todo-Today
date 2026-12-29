import moment from 'moment'
import { DATE_ISO_DATE_MOMENT_STRING, type TCheckIn, type TDateISODate } from './types'
import { formatDateKeyLookup } from './utilities'

// Date helpers shared by the Later view and the "time to check on" strip above
// today's list.

export const todayKey = () => formatDateKeyLookup(moment())

const parse = (date: TDateISODate) => moment(date, DATE_ISO_DATE_MOMENT_STRING)

export interface TDateOption {
  id: string
  label: string
  amount: number
  unit: 'day' | 'week' | 'month'
}

/** How far out a new check-in usually goes. */
export const ADD_OPTIONS: TDateOption[] = [
  { id: '1w', label: '1 week', amount: 1, unit: 'week' },
  { id: '2w', label: '2 weeks', amount: 2, unit: 'week' },
  { id: '3w', label: '3 weeks', amount: 3, unit: 'week' },
  { id: '1m', label: '1 month', amount: 1, unit: 'month' },
  { id: '2m', label: '2 months', amount: 2, unit: 'month' },
]

/** Pushing one back tends to be shorter — "ask me again tomorrow". */
export const SNOOZE_OPTIONS: TDateOption[] = [
  { id: '1d', label: 'Tomorrow', amount: 1, unit: 'day' },
  { id: '1w', label: '1 week', amount: 1, unit: 'week' },
  { id: '2w', label: '2 weeks', amount: 2, unit: 'week' },
  { id: '1m', label: '1 month', amount: 1, unit: 'month' },
  { id: '2m', label: '2 months', amount: 2, unit: 'month' },
]

/** The day an option lands on, counted from today. */
export const dateForOption = (option: TDateOption) => formatDateKeyLookup(moment().add(option.amount, option.unit))

/**
 * "Jan 19" — with the weekday when it is close enough for that to help. The
 * year only appears once the date is far enough off to be ambiguous without
 * it; in late December, "Jan 19" plainly means the coming one.
 */
export const formatCheckInDate = (date: TDateISODate, withWeekday = false) => {
  const parsed = parse(date)
  if (withWeekday) return parsed.format('ddd, MMM D')
  const farOff = Math.abs(parsed.diff(moment().startOf('day'), 'days')) > 300
  return parsed.format(farOff ? 'MMM D, YYYY' : 'MMM D')
}

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`

/** "in 3 weeks", "tomorrow", "1 week ago". */
export const relativeLabel = (date: TDateISODate, today: TDateISODate) => {
  const days = parse(date).diff(parse(today), 'days')
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days === -1) return 'yesterday'

  const distance = Math.abs(days)
  const amount =
    distance < 14
      ? plural(distance, 'day')
      : distance < 60
        ? plural(Math.round(distance / 7), 'week')
        : plural(Math.round(distance / 30), 'month')

  return days > 0 ? `in ${amount}` : `${amount} ago`
}

export interface TCheckInBucket {
  key: string
  label: string
  overdue: boolean
  /** Rows this close to today show their weekday. */
  showWeekday: boolean
  checkIns: TCheckIn[]
}

/**
 * Group check-ins the way you would say them out loud: overdue, today, this
 * week, the rest of this month, next month by name, and everything after that.
 * Raw dates would make a header per item; these stay few however long the list.
 */
export const bucketCheckIns = (checkIns: TCheckIn[], today: TDateISODate): TCheckInBucket[] => {
  const now = parse(today)
  const endOfWeek = formatDateKeyLookup(now.clone().endOf('week'))
  const endOfMonth = formatDateKeyLookup(now.clone().endOf('month'))
  const nextMonth = now.clone().add(1, 'month')
  const endOfNextMonth = formatDateKeyLookup(nextMonth.clone().endOf('month'))

  const buckets: TCheckInBucket[] = [
    { key: 'overdue', label: 'Overdue', overdue: true, showWeekday: false, checkIns: [] },
    { key: 'today', label: 'Today', overdue: false, showWeekday: false, checkIns: [] },
    { key: 'week', label: 'This week', overdue: false, showWeekday: true, checkIns: [] },
    { key: 'month', label: 'Later this month', overdue: false, showWeekday: false, checkIns: [] },
    { key: 'nextMonth', label: nextMonth.format('MMMM'), overdue: false, showWeekday: false, checkIns: [] },
    { key: 'later', label: 'Later', overdue: false, showWeekday: false, checkIns: [] },
  ]
  const [overdue, dueToday, week, month, next, later] = buckets

  for (const checkIn of checkIns) {
    const { date } = checkIn
    if (date < today) overdue.checkIns.push(checkIn)
    else if (date === today) dueToday.checkIns.push(checkIn)
    else if (date <= endOfWeek) week.checkIns.push(checkIn)
    else if (date <= endOfMonth) month.checkIns.push(checkIn)
    else if (date <= endOfNextMonth) next.checkIns.push(checkIn)
    else later.checkIns.push(checkIn)
  }

  return buckets.filter((bucket) => bucket.checkIns.length > 0)
}
