import { OPERATING_CALENDAR_2026_EXT, isDateCovered, isNonWorkingDate } from '../workflow/sla/working-time';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Dùng chung danh sách ngày nghỉ với SLA ngân hàng; có lịch vận hành mới thì đổi ở đây. */
const HOLIDAY_CALENDAR = OPERATING_CALENDAR_2026_EXT;

export const REMINDER_AFTER_DAYS = 5;
export const OVERDUE_AFTER_DAYS = 10;

/** Cộng ngày lịch; mốc rơi vào cuối tuần hoặc ngày nghỉ lễ (giờ Việt Nam) thì dời sang ngày làm việc kế tiếp, giữ nguyên giờ trong ngày. */
function addCalendarDays(from: Date, days: number): Date {
  let result = new Date(from.getTime() + days * DAY_MS);
  while (isNonWorkingDate(result, HOLIDAY_CALENDAR)) result = new Date(result.getTime() + DAY_MS);
  return result;
}

/** Lịch nghỉ có bao phủ mốc này không; ngoài kỳ bao phủ thì mốc chỉ được dời theo cuối tuần. */
export function isCalendarCovered(milestone: Date): boolean {
  return isDateCovered(milestone, HOLIDAY_CALENDAR);
}

/** Mốc quá hạn: hạn CBTD nhập (deadlineAt) nếu có, ngược lại ngày 10 kể từ lúc tạo yêu cầu. */
export function overdueAt(requestedAt: Date, deadlineAt?: Date | null): Date {
  return deadlineAt ?? addCalendarDays(requestedAt, OVERDUE_AFTER_DAYS);
}

/** Mốc nhắc ngày 5; null khi hạn đến sớm hơn mốc nhắc. */
export function reminderAt(requestedAt: Date, deadlineAt?: Date | null): Date | null {
  const at = addCalendarDays(requestedAt, REMINDER_AFTER_DAYS);
  return at.getTime() >= overdueAt(requestedAt, deadlineAt).getTime() ? null : at;
}
