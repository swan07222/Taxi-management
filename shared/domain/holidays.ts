// Festival artwork windows, independent of public leave schedules and fare rules.
const greetings = {
  'new-year': '元旦快乐，一路顺风',
  laba: '腊八粥香，岁末安康',
  eve: '除夕团圆，平安到家',
  spring: '新春快乐，平安出行',
  lantern: '元宵花灯照归途',
  women: '妇女节快乐，向她致敬',
  qingming: '清明时节，慎终追远',
  labour: '五一，致敬每一位劳动者',
  children: '六一快乐，童心常在',
  dragon: '端午安康，一路顺遂',
  qixi: '七夕相会，佳期如梦',
  teachers: '教师节，感谢一路指引',
  moon: '中秋月圆，平安到家',
  national: '欢度国庆，畅游山河',
  ninth: '九九重阳，愿长辈安康',
  winter: '冬至，愿你一路温暖',
}

type Festival = keyof typeof greetings
export type Holiday = { id: Festival; greeting: string }

// MMDD in Beijing time. Use the first occurrence of a repeated lunar month.
// https://www.hko.gov.hk/en/gts/time/conversion.htm
type Dates = [
  laba: number,
  spring: number,
  qingming: number,
  dragon: number,
  qixi: number,
  moon: number,
  ninth: number,
  winter: number,
]
const calendar: Partial<Record<number, Dates>> = {
  2025: [107, 129, 404, 531, 829, 1006, 1029, 1221],
  2026: [126, 217, 405, 619, 819, 925, 1018, 1222],
  2027: [115, 206, 405, 609, 808, 915, 1008, 1222],
  2028: [104, 126, 404, 528, 826, 1003, 1026, 1221],
  2029: [122, 213, 404, 616, 816, 922, 1016, 1221],
  2030: [111, 203, 405, 605, 805, 912, 1005, 1222],
  2031: [101, 123, 405, 624, 824, 1001, 1024, 1222],
  2032: [120, 211, 404, 612, 812, 919, 1012, 1221],
  2033: [108, 131, 404, 601, 801, 908, 1001, 1221],
  2034: [127, 219, 405, 620, 820, 927, 1020, 1222],
  2035: [116, 208, 405, 610, 810, 916, 1009, 1222],
  2036: [105, 128, 404, 530, 828, 1004, 1027, 1221],
}
const fixed: Partial<Record<number, Festival>> = {
  101: 'new-year',
  308: 'women',
  501: 'labour',
  601: 'children',
  910: 'teachers',
}
const day = 86400000
const beijing = 8 * 3600000

export function untilBeijingMidnight(now: number): number {
  return day - ((now + beijing) % day)
}

function festival(date: Date): Festival | undefined {
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  const today = (month + 1) * 100 + date.getUTCDate()
  const dates = calendar[year]
  // A one-day traditional festival takes precedence over a coincident fixed date.
  if (dates) {
    const [laba, spring, qingming, dragon, qixi, moon, ninth, winter] = dates
    if (today === laba) return 'laba'
    if (today === qingming) return 'qingming'
    if (today === dragon) return 'dragon'
    if (today === qixi) return 'qixi'
    if (today === moon) return 'moon'
    if (today === ninth) return 'ninth'
    if (today === winter) return 'winter'
    const newYear = Date.UTC(year, Math.floor(spring / 100) - 1, spring % 100)
    const offset = (Date.UTC(year, month, date.getUTCDate()) - newYear) / day
    if (offset === -1) return 'eve'
    if (offset >= 0 && offset < 7) return 'spring'
    if (offset === 14) return 'lantern'
  }
  if (today >= 1001 && today <= 1007) return 'national'
  return fixed[today]
}

export function holidayAt(now: number): Holiday | null {
  const id = festival(new Date(now + beijing))
  return id ? { id, greeting: greetings[id] } : null
}
