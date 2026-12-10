/**
 * 课表核心计算模块（零依赖，浏览器 / Node 通用）
 *
 * 设计要点：
 * 1. 周次是唯一真相。任何"这节课今天上不上"的判断都必须走 sessionIsActive(session, week)，
 *    绝不能按"每周固定"处理——你的课表里有 5-16 周、9-12 周、13-16 周、单周、双周。
 * 2. 日期一律用「本地日期」做运算，不拿 UTC 时间戳加减，避免时区把周次算歪。
 * 3. 全部是纯函数、无副作用：好写单测，也好直接搬进 Next.js 前后端。
 */

export const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const MS_PER_DAY = 86400000;

/* ---------------------------------------------------------------- 日期基础 */

export function pad2(n) {
  return String(n).padStart(2, "0");
}

/** 解析 "YYYY-MM-DD"（也接受 Date / 带时间的 ISO）为本机时区当日 0 点 */
export function startOfDay(value) {
  if (value instanceof Date) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  if (typeof value === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  throw new Error("无法解析日期：" + String(value));
}

export function formatDate(value) {
  const d = startOfDay(value);
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

export function addDays(value, n) {
  const d = startOfDay(value);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

export function diffDays(from, to) {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / MS_PER_DAY);
}

/** 1=周一 … 7=周日 */
export function weekdayOf(value) {
  return ((startOfDay(value).getDay() + 6) % 7) + 1;
}

export function mondayOf(value) {
  return addDays(value, -(weekdayOf(value) - 1));
}

/** 当天第几分钟，例如 08:55 -> 535 */
export function minutesOfDay(value) {
  const d = value instanceof Date ? value : new Date(value);
  return d.getHours() * 60 + d.getMinutes();
}

/* ---------------------------------------------------------------- 学期与周次 */

export function normalizeSemester(semester) {
  const firstWeekMonday = mondayOf(semester.firstWeekMonday);
  const totalWeeks = Number(semester.totalWeeks) > 0 ? Number(semester.totalWeeks) : 16;
  return { firstWeekMonday, totalWeeks, name: semester.name || "" };
}

/** 某日期属于第几周；可能 <=0（还没开学）或 > totalWeeks（学期已结束） */
export function weekOfDate(value, semester) {
  const s = normalizeSemester(semester);
  return Math.floor(diffDays(s.firstWeekMonday, mondayOf(value)) / 7) + 1;
}

export function weekStartDate(week, semester) {
  const s = normalizeSemester(semester);
  return addDays(s.firstWeekMonday, (Number(week) - 1) * 7);
}

export function isOddWeek(week) {
  return week % 2 === 1;
}

export function isWeekInSemester(week, semester) {
  const s = normalizeSemester(semester);
  return week >= 1 && week <= s.totalWeeks;
}

/** 生成周号数组：expandWeeks({from:5,to:16}) 或 expandWeeks({from:5,to:16,parity:"odd"}) */
export function expandWeeks({ from, to, parity = "all" }) {
  const start = Number(from);
  const end = Number(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
  const out = [];
  for (let w = start; w <= end; w += 1) {
    if (parity === "odd" && !isOddWeek(w)) continue;
    if (parity === "even" && isOddWeek(w)) continue;
    out.push(w);
  }
  return out;
}

/** 反推周次规律，用于显示成「第5-16周（单周）」而不是一串数字 */
export function weekSpecFromWeeks(weeks) {
  const list = [...new Set(weeks)].sort((a, b) => a - b);
  if (list.length === 0) return { from: 0, to: 0, parity: "all", list };
  const from = list[0];
  const to = list[list.length - 1];
  const span = to - from + 1;
  if (span === list.length) return { from, to, parity: "all", list };
  const hasOdd = list.some(isOddWeek);
  const hasEven = list.some((w) => !isOddWeek(w));
  if (hasOdd !== hasEven && Math.ceil(span / 2) === list.length) {
    return { from, to, parity: hasOdd ? "odd" : "even", list };
  }
  return { from, to, parity: "custom", list };
}

/** 人类可读的周次：「第5-16周」/「第5-16周（单周）」/「第5,7,9,11,13,15周」 */
export function describeWeeks(weeks) {
  const spec = weekSpecFromWeeks(weeks);
  if (spec.list.length === 0) return "未设置周次";
  if (spec.from === spec.to) return "第" + spec.from + "周";
  if (spec.parity === "all") return "第" + spec.from + "-" + spec.to + "周";
  if (spec.parity === "odd") return "第" + spec.from + "-" + spec.to + "周（单周）";
  if (spec.parity === "even") return "第" + spec.from + "-" + spec.to + "周（双周）";
  return "第" + spec.list.join(",") + "周";
}

/* ---------------------------------------------------------------- 节次与时间 */

export function timeToMinutes(time) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(time).trim());
  if (!m) throw new Error("无法解析时间：" + time);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function minutesToTime(minutes) {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return pad2(Math.floor(total / 60)) + ":" + pad2(total % 60);
}

/** 把「第 3-4 节」换算成「10:00」–「11:40」 */
export function periodRange(periods, startPeriod, endPeriod) {
  const start = periods.find((p) => p.index === Number(startPeriod));
  const end = periods.find((p) => p.index === Number(endPeriod));
  if (!start || !end) throw new Error("节次不存在：" + startPeriod + "-" + endPeriod);
  return { start: start.start, end: end.end };
}

/** 把「HH:MM」落到某一天的 Date 上 */
export function atTime(date, time) {
  const base = startOfDay(date);
  const minutes = timeToMinutes(time);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), Math.floor(minutes / 60), minutes % 60);
}

/* ---------------------------------------------------------------- 上课判断 */

/**
 * 这节课在第 week 周上不上 —— 全模块最关键的判断。
 * 周次数组里没有这一周，就是不上，没有例外。
 */
export function sessionIsActive(session, week) {
  if (!session) return false;
  if (!Number.isFinite(week) || week < 1) return false;
  const weeks = Array.isArray(session.weeks) ? session.weeks : [];
  return weeks.indexOf(week) !== -1;
}

/** 某一天实际要上的课，按开始时间排序 */
export function classesOnDay(courses, date, semester, periods) {
  const week = weekOfDate(date, semester);
  const weekday = weekdayOf(date);
  if (week < 1) return [];
  const out = [];
  for (const course of courses) {
    for (const session of course.sessions || []) {
      if (Number(session.weekday) !== weekday) continue;
      if (!sessionIsActive(session, week)) continue;
      const range = periodRange(periods, session.startPeriod, session.endPeriod);
      out.push({
        courseId: course.id,
        courseName: course.name,
        // 同一门课的不同节次可能在不同教室（例如周一周二在普通教室、周四在语音实验室）
        location: session.location || course.location || "",
        teacher: course.teacher || "",
        session: session,
        week: week,
        weekday: weekday,
        startTime: range.start,
        endTime: range.end,
        start: atTime(date, range.start),
        end: atTime(date, range.end),
        minutes: timeToMinutes(range.end) - timeToMinutes(range.start),
      });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 某一周（周一到周日）实际要上的课，按星期 + 开始时间排序 */
export function classesInWeek(courses, week, semester, periods) {
  const out = [];
  for (const course of courses) {
    for (const session of course.sessions || []) {
      if (!sessionIsActive(session, week)) continue;
      const range = periodRange(periods, session.startPeriod, session.endPeriod);
      out.push({
        courseId: course.id,
        courseName: course.name,
        location: session.location || course.location || "",
        session: session,
        week: week,
        weekday: Number(session.weekday),
        startPeriod: Number(session.startPeriod),
        endPeriod: Number(session.endPeriod),
        startTime: range.start,
        endTime: range.end,
        startMinutes: timeToMinutes(range.start),
        endMinutes: timeToMinutes(range.end),
      });
    }
  }
  return out.sort((a, b) => a.weekday - b.weekday || a.startMinutes - b.startMinutes);
}

/** 一门课整个学期实际上课次数（做数据校验用，例如大英C(II) 应为 12 次） */
export function occurrenceCount(course) {
  let n = 0;
  for (const session of course.sessions || []) n += new Set(session.weeks || []).size;
  return n;
}

/* ---------------------------------------------------------------- 冲突与空档 */

/** 半开区间相交：[aStart, aEnd) 与 [bStart, bEnd)；首尾相接不算冲突 */
export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/** 给定时间段，返回与之冲突的课（可能为空数组） */
export function findConflicts(start, end, courses, semester, periods) {
  const classes = classesOnDay(courses, startOfDay(start), semester, periods);
  return classes.filter((c) => overlaps(start, end, c.start, c.end));
}

/**
 * 当天被占用的时间块。
 * 事务默认是「时间点」（0 分钟），只有显式给了 durationMinutes 才参与占用计算。
 */
export function dayBusy(date, { courses, tasks = [], semester, periods }) {
  const blocks = [];
  for (const c of classesOnDay(courses, date, semester, periods)) {
    blocks.push({ kind: "class", title: c.courseName, location: c.location, start: c.start, end: c.end });
  }
  for (const task of tasks) {
    if (!task || task.done || !task.dueAt) continue;
    const due = new Date(task.dueAt);
    if (startOfDay(due).getTime() !== startOfDay(date).getTime()) continue;
    const duration = Number(task.durationMinutes) > 0 ? Number(task.durationMinutes) : 0;
    blocks.push({
      kind: "task",
      title: task.title,
      location: task.place,
      start: new Date(due.getTime() - duration * 60000),
      end: due,
    });
  }
  return blocks.sort((a, b) => a.start - b.start);
}

/**
 * 当天空闲区段（只看课程占用），已过滤掉小于 minMinutes 的碎片。
 * @returns {{start:Date,end:Date,startTime:string,endTime:string,minutes:number}[]}
 */
export function freeSlots(date, options) {
  const opts = options || {};
  const courses = opts.courses || [];
  const semester = opts.semester;
  const periods = opts.periods;
  const dayStart = opts.dayStart || "08:00";
  const dayEnd = opts.dayEnd || "23:30";
  const minMinutes = Number(opts.minMinutes) > 0 ? Number(opts.minMinutes) : 30;

  const dayBegin = atTime(date, dayStart);
  const dayFinish = atTime(date, dayEnd);
  let cursor = dayBegin;

  if (opts.notBefore instanceof Date && opts.notBefore > cursor) {
    // 向上取整到下一个 5 分钟，避免出现「11:43–13:00」这种别扭区间
    const rounded = new Date(Math.ceil(opts.notBefore.getTime() / 300000) * 300000);
    if (rounded > cursor) cursor = rounded;
  }

  const classes = classesOnDay(courses, date, semester, periods)
    .filter((c) => c.end > dayBegin && c.start < dayFinish)
    .map((c) => ({ start: c.start, end: c.end }))
    .sort((a, b) => a.start - b.start);

  const slots = [];
  const push = (from, to) => {
    const minutes = Math.round((to - from) / 60000);
    if (minutes >= minMinutes) {
      slots.push({
        start: from,
        end: to,
        startTime: minutesToTime(minutesOfDay(from)),
        endTime: minutesToTime(minutesOfDay(to)),
        minutes: minutes,
      });
    }
  };

  for (const block of classes) {
    if (block.start > cursor) push(cursor, block.start);
    if (block.end > cursor) cursor = block.end;
  }
  if (dayFinish > cursor) push(cursor, dayFinish);

  return slots;
}

/** 在空闲区段里给一段任务找位置 */
export function recommendSlot(date, durationMinutes, options) {
  const need = Number(durationMinutes) || 0;
  const slots = freeSlots(date, options);
  const hit = slots.find((s) => s.minutes >= need);
  if (!hit) return null;
  return {
    start: hit.start,
    end: new Date(hit.start.getTime() + need * 60000),
    startTime: hit.startTime,
    endTime: minutesToTime(minutesOfDay(hit.start) + need),
    minutes: need,
  };
}

/* ---------------------------------------------------------------- 提醒计算 */

/** 一节课的提醒时刻（开始前 leadMinutes 分钟） */
export function classReminderAt(hours, leadMinutes) {
  const lead = Number(leadMinutes) > 0 ? Number(leadMinutes) : 20;
  return new Date(hours.start.getTime() - lead * 60000);
}

/** 某一周所有课的「上课提醒」列表（带去重键，服务端靠它幂等） */
export function weekClassReminders(courses, week, semester, periods, leadMinutes) {
  const lead = Number(leadMinutes) > 0 ? Number(leadMinutes) : 20;
  const out = [];
  for (const c of classesInWeek(courses, week, semester, periods)) {
    const date = addDays(weekStartDate(week, semester), c.weekday - 1);
    const start = atTime(date, c.startTime);
    out.push({
      key: c.courseId + "-w" + week + "-d" + c.weekday + "-p" + c.startPeriod,
      courseId: c.courseId,
      courseName: c.courseName,
      location: c.location,
      date: formatDate(date),
      weekday: c.weekday,
      startTime: c.startTime,
      endTime: c.endTime,
      remindAt: new Date(start.getTime() - lead * 60000),
      leadMinutes: lead,
    });
  }
  return out.sort((a, b) => a.remindAt - b.remindAt);
}

/** 下一节课（正在上的那节也算） */
export function nextClass(courses, now, semester, periods) {
  const today = startOfDay(now);
  for (let i = 0; i <= 6; i += 1) {
    const date = addDays(today, i);
    const hit = classesOnDay(courses, date, semester, periods).find((c) => c.end > now);
    if (hit) return hit;
  }
  return null;
}

/* ---------------------------------------------------------------- 展示辅助 */

export function formatDuration(minutes) {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return rest + " 分钟";
  if (rest === 0) return h + " 小时";
  return h + " 小时 " + rest + " 分";
}

export function formatRelative(target, now) {
  const diff = target - now;
  const abs = Math.abs(diff);
  if (abs < 60000) return "就是现在";
  return diff > 0 ? "还有 " + formatDuration(abs / 60000) : "已过去 " + formatDuration(abs / 60000);
}
