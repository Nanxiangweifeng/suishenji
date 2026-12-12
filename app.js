import {
  WEEKDAY_LABELS, addDays, atTime, classesInWeek, describeWeeks, findConflicts, formatDate,
  formatDuration, formatRelative, minutesOfDay, minutesToTime, nextClass, periodRange, startOfDay,
  weekClassReminders, weekOfDate, weekStartDate, weekdayOf, freeSlots, recommendSlot,
} from "./lib/week.js";
import { COURSES as SAMPLE_COURSES, PERIODS, SEMESTER } from "./lib/my-courses.js";
import {
  account,
  classroom,
  recognizeWithKey,
  recognizeTimetableImage,
  fileToDataUrl,
  aiKey,
  rememberSyllabusImage,
  hasSyllabusImage,
  rereadWeeks,
  ocrTimetable,
  parseSyllabusText,
} from "./cloud.js";

/* ================================================================== 状态 */

const STORE_KEY = "kejian-two-pages-v1";
const TASK_MINUTES = 30;
const CLASS_LEAD = 20;
const TASK_LEAD = 180;

const weekdayShort = ["一", "二", "三", "四", "五", "六", "日"];
const today = () => new Date();

const saved = (() => {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); } catch { return {}; }
})();

const state = {
  account: null,
  /** 当前账号的课表；游客用内置示例课表 */
  courses: SAMPLE_COURSES,
  semester: {
    name: SEMESTER.name,
    firstWeekMonday: saved.firstWeekMonday || SEMESTER.firstWeekMonday,
    totalWeeks: SEMESTER.totalWeeks,
  },
  week: 1,
  view: "tasks",
  guest: false,
  tasks: [],
};
state.week = Math.min(Math.max(weekOfDate(today(), state.semester), 1), state.semester.totalWeeks);

/* ================================================================== 小工具 */

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const uid = () => "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const pad = (n) => String(n).padStart(2, "0");
const toInputValue = (d) => formatDate(d) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());

function writeStore() {
  if (state.guest) return;
  localStorage.setItem(STORE_KEY, JSON.stringify({ firstWeekMonday: state.semester.firstWeekMonday, tasks: state.tasks }));
}

function nextWeekday(from, weekday) {
  let d = addDays(from, 0);
  for (let i = 0; i < 8; i += 1) {
    if (weekdayOf(d) === weekday) break;
    d = addDays(d, 1);
  }
  return d;
}

/** 体验模式的示例数据：一条故意撞课（演示冲突），一条绑在课上（演示两个页面联动） */
function guestTasks() {
  const now = today();
  let tue = atTime(nextWeekday(now, 2), "13:00");
  if (tue <= now) tue = atTime(addDays(tue, 7), "13:00");
  const tomorrow = atTime(addDays(now, 1), "19:30");

  // 绑在「人工智能导论（周三 3-4 节）」上的一条
  const aiSession = state.courses.find((c) => c.name.indexOf("人工智能导论") === 0) || SAMPLE_COURSES.find((c) => c.name.indexOf("人工智能导论") === 0);
  const aiWeek = Math.min(Math.max(state.week, 5), SEMESTER.totalWeeks);
  const aiDate = addDays(weekStartDate(aiWeek, state.semester), 3 - 1);
  return [
    {
      id: uid(), title: "交数据结构作业", place: "T17-001",
      dueAt: atTime(aiDate, "10:00").toISOString(), done: false,
      classRef: {
        courseId: aiSession.id, courseName: aiSession.name,
        weekday: 3, startPeriod: 3, endPeriod: 4, location: aiSession.location,
      },
    },
    { id: uid(), title: "交医保参保材料", place: "学生事务中心 2 号窗口", dueAt: tue.toISOString(), done: false, classRef: null },
    { id: uid(), title: "复习线代第三章", place: "图书馆 3 楼", dueAt: tomorrow.toISOString(), done: false, classRef: null },
  ];
}

/* ================================================================== 简易解析器 */

const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function cnToNum(raw) {
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (s === "十") return 10;
  if (/^十[一二三四五六七八九]$/.test(s)) return 10 + CN[s[1]];
  if (/^[一二三四五六七八九]十$/.test(s)) return CN[s[0]] * 10;
  if (/^[一二三四五六七八九]十[一二三四五六七八九]$/.test(s)) return CN[s[0]] * 10 + CN[s[2]];
  if (s.length === 1 && s in CN) return CN[s];
  return null;
}

const WEEKDAY_MAP = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

/** 从一句话里抽出结构化信息。返回 {title, date, place, classRef, missing, raw} */
function parseUtterance(input, now) {
  let text = String(input || "").replace(/\s+/g, "").trim();
  const raw = text;
  const eat = (s) => { if (s) text = text.split(s).join(" "); };

  /* 1）相对日：今天 / 明天 / 后天 */
  let date = null;
  const relDay = /(大后天|后天|明天|明儿|今天|今儿)/.exec(text);
  const REL = { 今天: 0, 今儿: 0, 明天: 1, 明儿: 1, 后天: 2, 大后天: 3 };
  if (relDay) { date = addDays(now, REL[relDay[1]]); eat(relDay[0]); }

  /* 2）星期：周三 / 星期三 / 下周一 */
  let weekday = null;
  let weekOffset = 0;
  const wd = /(下下|下|这|本)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(text);
  if (wd) {
    weekday = WEEKDAY_MAP[wd[2]];
    weekOffset = wd[1] === "下" ? 1 : wd[1] === "下下" ? 2 : 0;
    eat(wd[0]);
  }

  /* 3）节次：第3-4节 / 第三节 */
  let startPeriod = null;
  let endPeriod = null;
  let periodRaw = "";
  const pr = /第?([1-9]|1[0-3])[-~到至]([1-9]|1[0-3])节/.exec(text);
  if (pr) { startPeriod = Number(pr[1]); endPeriod = Number(pr[2]); periodRaw = pr[0]; }
  else {
    const ps = /第?([1-9]|1[0-3])节/.exec(text);
    if (ps) { startPeriod = Number(ps[1]); endPeriod = Number(ps[1]); periodRaw = ps[0]; }
  }
  eat(periodRaw);

  /* 4）几点 */
  let hour = null;
  let minute = 0;
  let clockRaw = "";
  const c1 = /(\d{1,2})[:：](\d{1,2})/.exec(text);
  const c2 = /([一二三四五六七八九十两\d]{1,3})[点时](半|[一二三四五六七八九十\d]{1,3})?分?/.exec(text);
  if (c1) { hour = Number(c1[1]); minute = Number(c1[2]); clockRaw = c1[0]; }
  else if (c2) {
    hour = cnToNum(c2[1]);
    minute = c2[2] === "半" ? 30 : c2[2] ? cnToNum(c2[2]) : 0;
    clockRaw = c2[0];
  }
  if (hour != null) {
    const before = text.slice(0, text.indexOf(clockRaw));
    if (/(下午|晚上|傍晚|今夜|晚)/.test(before) && hour < 12) hour += 12;
    else if (/中午/.test(before) && hour < 12) hour += 12;
    else if (/(上午|早上|早晨|凌晨)/.test(before) && hour === 12) hour = 0;
    eat(clockRaw);
  }
  ["上午", "下午", "晚上", "傍晚", "中午", "早上", "早晨", "凌晨"].forEach(eat);

  /* 5）课程名（含"XX课上"） */
  let course = null;
  for (const c of state.courses) {
    if (text.indexOf(c.name) !== -1) { course = c; break; }
    const short = c.name.replace(/（[^）]*）/g, "");
    if (short.length >= 3 && text.indexOf(short) !== -1) { course = c; break; }
  }
  if (course) eat(course.name);
  if (course) eat(course.name.replace(/（[^）]*）/g, ""));
  eat("课上"); eat("课");

  ["帮我记一下", "帮我记下", "提醒我", "帮我", "记得", "我要", "我想", "需要"].forEach(eat);
  text = text.replace(/[，。；,;、]/g, " ").replace(/\s+/g, " ").trim();

  /* 6）切分「地点」和「事项」：
     中文句子里动作一般靠后，所以从第一个动词开始往后都是「要干的事」，
     动词前面那段（去掉"在"）就是地点。比"在字后面全是地点"稳得多。 */
  const VERB = /[交写做复准背看买领取拿打提完参开找还办填报考练读听洗整确认给]/;
  let title = text;
  let place = "";
  const verbAt = text.search(VERB);
  if (verbAt > 0) {
    title = text.slice(verbAt).trim();
    let prefix = text.slice(0, verbAt).trim();
    prefix = prefix.replace(/^在/, "").replace(/(课上|上|的时候|时|那边|这里)$/, "").trim();
    if (prefix.length >= 2) place = prefix;
  }
  title = title.replace(/^(在|到|去|把)/, "").trim();
  if (title.length < 2) title = raw;

  /* 8）解析绑定：星期 + 节次，或者直接说课程名 */
  let classRef = null;
  if (course || (weekday && startPeriod)) {
    const found = (() => {
      if (course) {
        const cands = course.sessions.filter((s) => {
          if (weekday && s.weekday !== weekday) return false;
          if (startPeriod && !(startPeriod >= s.startPeriod && startPeriod <= s.endPeriod)) return false;
          return true;
        });
        return { course, session: cands[0] || null };
      }
      for (const c of state.courses) {
        for (const s of c.sessions) {
          if (s.weekday === weekday && startPeriod >= s.startPeriod && startPeriod <= s.endPeriod) {
            return { course: c, session: s };
          }
        }
      }
      return null;
    })();

    if (found && found.session) {
      const s = found.session;
      const { start, end } = periodRange(PERIODS, s.startPeriod, s.endPeriod);
      classRef = {
        courseId: found.course.id,
        courseName: found.course.name,
        weekday: s.weekday,
        startPeriod: s.startPeriod,
        endPeriod: s.endPeriod,
        location: s.location || found.course.location || "",
        startTime: start,
        endTime: end,
      };
      // 绑定后的时间 = 那节课下一次上课的时刻
      const baseWeek = weekOffset ? state.week + weekOffset : state.week;
      let d = addDays(weekStartDate(baseWeek, state.semester), s.weekday - 1);
      if (!date) date = d;
      if (!place) place = classRef.location;
    }
  }

  if (!date && weekday) {
    const baseWeek = state.week + weekOffset;
    date = addDays(weekStartDate(baseWeek, state.semester), weekday - 1);
  }
  if (!date) date = addDays(now, 0);

  let when;
  if (classRef) when = atTime(date, classRef.startTime);
  else when = atTime(date, minutesToTime(hour != null ? hour * 60 + (minute || 0) : 20 * 60));

  const missing = [];
  if (hour == null && !classRef) missing.push("几点");

  return {
    title, when, place, classRef, missing, raw,
    hasTime: hour != null || !!classRef,
  };
}

/* ================================================================== 渲染：两个页面 */

function renderTabs() {
  $("tabTasks").classList.toggle("active", state.view === "tasks");
  $("tabCalendar").classList.toggle("active", state.view === "calendar");
  $("viewTasks").hidden = state.view !== "tasks";
  $("viewCalendar").hidden = state.view !== "calendar";
  const open = state.tasks.filter((t) => !t.done).length;
  $("taskCount").textContent = open ? "（" + open + "）" : "";
}

function renderHeader() {
  const week = state.week;
  $("weekLabel").textContent = "第 " + week + " 周（" + (week % 2 === 1 ? "单周" : "双周") + "）";
  const monday = weekStartDate(week, state.semester);
  $("weekRange").textContent = formatDate(monday) + " — " + formatDate(addDays(monday, 6));
  $("firstWeek").value = formatDate(state.semester.firstWeekMonday);
}

function renderNextStrip() {
  const strip = $("nextStrip");
  strip.innerHTML = "";
  const now = today();
  const next = nextClass(state.courses, now, state.semester, PERIODS);
  if (!next) {
    strip.appendChild(el("span", "t", "这学期没有更多课了"));
    return;
  }
  const running = now >= next.start && now < next.end;
  strip.appendChild(el("span", "k", running ? "正在上课" : "下一节课"));
  strip.appendChild(el("span", "t", next.courseName));
  strip.appendChild(el("span", "d", (next.location || "教室待补") + " · " + next.startTime + "–" + next.endTime + " · " + formatDate(next.start) + " 周" + weekdayShort[next.weekday - 1]));
  strip.appendChild(el("span", "cd", running ? "还有 " + formatDuration((next.end - now) / 60000) + " 下课" : formatRelative(next.start, now)));
}

/** 绑在某节课上的任务（只画在课表里） */
function linkedTasksOf(courseId, weekday, startPeriod, week) {
  return state.tasks.filter((t) => {
    if (t.done || !t.classRef) return false;
    if (t.classRef.courseId !== courseId) return false;
    if (t.classRef.weekday !== weekday || t.classRef.startPeriod !== startPeriod) return false;
    return weekOfDate(new Date(t.dueAt), state.semester) === week;
  });
}

function renderGrid() {
  const grid = $("grid");
  grid.innerHTML = "";

  const empty = !state.courses.length;
  $("emptyCal").hidden = !empty;
  grid.parentElement.hidden = empty;
  const strip = $("nextStrip");
  if (strip) strip.hidden = empty;
  if (empty) {
    $("weekStat").textContent = "";
    return;
  }

  const week = state.week;
  const monday = weekStartDate(week, state.semester);
  const now = today();
  const todayWeekday = weekdayOf(now);
  const isCurrentWeek = weekOfDate(now, state.semester) === week;

  const corner = el("div", "cell-head corner");
  corner.appendChild(el("b", null, "第" + week + "周"));
  corner.appendChild(el("em", null, week % 2 === 1 ? "单周" : "双周"));
  grid.appendChild(corner);

  for (let d = 1; d <= 7; d += 1) {
    const head = el("div", "cell-head" + (isCurrentWeek && d === todayWeekday ? " today" : ""));
    head.appendChild(el("b", null, "周" + weekdayShort[d - 1]));
    head.appendChild(el("em", null, formatDate(addDays(monday, d - 1)).slice(5)));
    grid.appendChild(head);
  }

  for (const p of PERIODS) {
    // 每个学校上课时间不一样，这里只显示第几节，不写具体时刻
    const timeCell = el("div", "cell-time");
    timeCell.appendChild(el("b", null, String(p.index)));
    timeCell.appendChild(el("span", null, "第" + p.index + "节"));
    grid.appendChild(timeCell);
    for (let d = 1; d <= 7; d += 1) {
      const bg = el("div", "cell-bg" + (isCurrentWeek && d === todayWeekday ? " today" : ""));
      bg.style.gridColumn = String(d + 1);
      bg.style.gridRow = String(p.index + 1);
      grid.appendChild(bg);
    }
  }

  const colors = {};
  state.courses.forEach((c, i) => { colors[c.id] = "c" + (i % 8); });

  const weekClasses = classesInWeek(state.courses, week, state.semester, PERIODS);

  // 同一时段（星期相同、节次重叠）的课归成一组，画成一个块，块里按行列出每一门课
  const groups = [];
  for (const c of weekClasses) {
    let g = groups.find(
      (grp) => grp.weekday === c.weekday && grp.items.some((o) => !(o.endPeriod < c.startPeriod || o.startPeriod > c.endPeriod)),
    );
    if (!g) {
      g = { weekday: c.weekday, items: [] };
      groups.push(g);
    }
    if (!g.items.some((o) => o.courseId === c.courseId && o.startPeriod === c.startPeriod)) g.items.push(c);
  }

  for (const g of groups) {
    const startP = Math.min(...g.items.map((o) => o.startPeriod));
    const endP = Math.max(...g.items.map((o) => o.endPeriod));
    const head = g.items[0];

    const block = el("div", "block " + (colors[head.courseId] || "c0") + (g.items.length > 2 ? " dense" : ""));
    block.style.gridColumn = String(g.weekday + 1);
    block.style.gridRow = startP + 1 + " / span " + (endP - startP + 1);

    for (const c of g.items) {
      const line = el("div", "cl");
      const linked = linkedTasksOf(c.courseId, c.weekday, c.startPeriod, week);
      line.appendChild(el("div", "name", c.courseName));
      line.appendChild(el("div", "meta", c.location || "教室待补"));
      if (linked.length === 0) {
        line.appendChild(el("div", "weeks", describeWeeks(c.session.weeks)));
      }
      for (const t of linked) {
        const chip = el("div", "linked-chip", t.title);
        chip.title = t.title + "（在这节课上交）";
        line.appendChild(chip);
      }
      line.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (state.pickWeeks) {
          rereadForBlock(c);
          return;
        }
        startAddForClass(c);
      });
      block.appendChild(line);
    }

    grid.appendChild(block);
  }

  const classes = classesInWeek(state.courses, week, state.semester, PERIODS);
  const total = classes.reduce((s, c) => s + (c.endMinutes - c.startMinutes), 0);
  $("weekStat").textContent = "本周 " + classes.length + " 节课 · 共 " + formatDuration(total);
}

/** 重读某一节的周次（只更新这一节的周次，不动其它） */
async function rereadForBlock(blockInfo) {
  const course = state.courses.find((x) => x.id === blockInfo.courseId);
  if (!course) return;
  const session =
    course.sessions.find(
      (s) => s.weekday === blockInfo.weekday && s.startPeriod === blockInfo.startPeriod && s.endPeriod === blockInfo.endPeriod,
    ) ||
    course.sessions.find((s) => s.weekday === blockInfo.weekday && blockInfo.startPeriod >= s.startPeriod && blockInfo.startPeriod <= s.endPeriod);
  if (!session) {
    showToast("定位不到这一节，先别重读了");
    return;
  }
  state.pickWeeks = false;
  renderGrid();
  showToast("正在重读「" + course.name + "」这一节的周次…");
  try {
    const weeks = await rereadWeeks({
      weekday: session.weekday,
      startPeriod: session.startPeriod,
      endPeriod: session.endPeriod,
    });
    session.weeks = weeks;
    writeStore();
    pushAll();
    renderGrid();
    showToast("周次已更新：" + describeWeeks(weeks));
  } catch (e) {
    showToast((e && e.message) || "重读失败，再试一次");
  }
}

/* ================================================================== 课表总结 */

const gridSel = new Set();

function mgKey(day, period) {
  return day + "-" + period;
}

function miniCoursesAt(day, period) {
  const hits = [];
  for (const c of state.courses) {
    for (const s of c.sessions || []) {
      if (s.weekday === day && period >= s.startPeriod && period <= s.endPeriod) {
        if (!hits.some((h) => h.course === c)) hits.push({ course: c, weeks: s.weeks });
        break;
      }
    }
  }
  return hits;
}

function openGridSheet() {
  gridSel.clear();
  $("courseForm").hidden = true;
  $("gridSheet").hidden = false;
  renderMiniGrid();
}

function closeGridSheet() {
  $("gridSheet").hidden = true;
  $("courseForm").hidden = true;
}

function renderMiniGrid() {
  const wrap = $("miniGrid");
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.appendChild(el("div", "mg-corner", "节次"));
  for (let d = 1; d <= 7; d += 1) {
    wrap.appendChild(el("div", "mg-day", WEEKDAY_LABELS[d - 1] || "周" + "一二三四五六日"[d - 1]));
  }
  PERIODS.forEach((p, i) => {
    const period = i + 1;
    wrap.appendChild(el("div", "mg-period", String(period)));
    for (let d = 1; d <= 7; d += 1) {
      const cell = el("div", "mg-cell");
      const hits = miniCoursesAt(d, period);
      if (hits.length) {
        cell.classList.add("has");
        cell.textContent = hits.map((h) => h.course.name).join(" ・ ");
        if (hits.length > 1) cell.style.fontSize = "9.5px";
        cell.title = hits
          .map((h) => h.course.name + "（" + describeWeeks(h.weeks) + "）")
          .join("\n");
      }
      if (gridSel.has(mgKey(d, period))) cell.classList.add("sel");
      cell.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        const k = mgKey(d, period);
        if (gridSel.has(k)) gridSel.delete(k);
        else gridSel.add(k);
        renderMiniGrid();
      });
      wrap.appendChild(cell);
    }
  });
  const cnt = $("gridCount");
  if (cnt) cnt.textContent = gridSel.size ? "已选 " + gridSel.size + " 个格子" : "还没选格子";
}

function applyCourseSettings() {
  const name = String($("cfName").value || "").trim();
  if (!name) {
    showToast("先填课程名");
    return;
  }
  if (!gridSel.size) {
    showToast("先在左边的格子里选几格");
    return;
  }
  const total = SEMESTER.totalWeeks;
  const parsed = parseWeeksText($("cfWeeks").value, total);
  const weeks = parsed === "all" ? Array.from({ length: total }, (_, i) => i + 1) : parsed;
  if (!weeks.length) {
    showToast("周次看不懂，试试 1-16 或 1-5,7-8,11-16");
    return;
  }
  const teacher = String($("cfTeacher").value || "").trim();
  const room = String($("cfRoom").value || "").trim();

  let course = state.courses.find((c) => c.name === name);
  if (!course) {
    course = { id: "u" + Math.random().toString(36).slice(2, 8), name, teacher, location: room, sessions: [] };
    state.courses.push(course);
  } else {
    if (teacher) course.teacher = teacher;
    if (room) course.location = room;
  }

  const byDay = new Map();
  for (const key of gridSel) {
    const parts = key.split("-");
    const d = Number(parts[0]);
    const p = Number(parts[1]);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(p);
  }

  let added = 0;
  for (const [d, ps] of byDay) {
    ps.sort((x, y) => x - y);
    const runs = [];
    let runStart = ps[0];
    let prev = ps[0];
    for (let i = 1; i < ps.length; i += 1) {
      if (ps[i] === prev + 1) {
        prev = ps[i];
        continue;
      }
      runs.push([runStart, prev]);
      runStart = ps[i];
      prev = ps[i];
    }
    runs.push([runStart, prev]);

    for (const [s, e] of runs) {
      course.sessions = (course.sessions || []).filter(
        (sess) => !(sess.weekday === d && !(e < sess.startPeriod || s > sess.endPeriod)),
      );
      const dup = (course.sessions || []).some(
        (sess) =>
          sess.weekday === d &&
          sess.startPeriod === s &&
          sess.endPeriod === e &&
          Array.isArray(sess.weeks) &&
          sess.weeks.length === weeks.length &&
          sess.weeks.every((w, i) => w === weeks[i]),
      );
      if (dup) continue;
      course.sessions.push({
        weekday: d,
        startPeriod: s,
        endPeriod: e,
        weeks: weeks.slice(),
        location: room || course.location || "",
      });
      added += 1;
    }
  }

  gridSel.clear();
  $("courseForm").hidden = true;
  renderMiniGrid();
  renderGrid();
  writeStore();
  pushAll();
  showToast("已把「" + name + "」写到 " + added + " 段课表上");
}

function renderRereadButton() {
  const btn = $("btnRereadWeeks");
  if (!btn) return;
  btn.hidden = !hasSyllabusImage();
}

function renderTaskList() {
  const list = $("taskList");
  list.innerHTML = "";
  const now = today();
  const tasks = [...state.tasks].sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));

  $("taskSummary").textContent = tasks.length
    ? "共 " + tasks.length + " 条 · 未完成 " + tasks.filter((t) => !t.done).length + " 条"
    : "";

  if (!tasks.length) {
    list.appendChild(el("li", "empty", "还没有任务。用上面那个框说一句，或者点课表里的课加一条。"));
    return;
  }

  for (const task of tasks) {
    const due = new Date(task.dueAt);
    const li = el("li", [task.done ? "done" : "", task.classRef ? "linked" : ""].filter(Boolean).join(" "));

    const row1 = el("div", "row1");
    row1.appendChild(el("span", "title", task.title));
    const ops = el("div", "ops");
    const doneBtn = el("button", null, task.done ? "恢复" : "完成");
    doneBtn.addEventListener("click", () => {
      if (!requireLogin("修改任务")) return;
      task.done = !task.done;
      pushAll();
      writeStore();
      renderAll();
    });
    const delBtn = el("button", null, "删除");
    delBtn.addEventListener("click", () => {
      if (!requireLogin("删除任务")) return;
      state.tasks = state.tasks.filter((t) => t.id !== task.id);
      pushAll();
      writeStore();
      renderAll();
    });
    ops.appendChild(doneBtn);
    ops.appendChild(delBtn);
    row1.appendChild(ops);
    li.appendChild(row1);

    const delta = Math.round((new Date(formatDate(due)) - new Date(formatDate(now))) / 86400000);
    const dayLabel = delta === 0 ? "今天" : delta === 1 ? "明天" : delta === -1 ? "昨天" : "周" + weekdayShort[weekdayOf(due) - 1];
    li.appendChild(el("div", "sub", dayLabel + " " + minutesToTime(minutesOfDay(due)) + (task.place ? " · " + task.place : "")));

    if (task.classRef) {
      li.appendChild(el("div", "sub",
        "在《" + task.classRef.courseName + "》" + "周" + weekdayShort[task.classRef.weekday - 1]
        + " 第 " + task.classRef.startPeriod + "–" + task.classRef.endPeriod + " 节课上交"));
    } else {
      const conflicts = findConflicts(due, new Date(due.getTime() + TASK_MINUTES * 60000), state.courses, state.semester, PERIODS);
      if (!task.done && conflicts.length) {
        const tags = el("div", "sub");
        tags.appendChild(el("span", "badge red", "与「" + conflicts[0].courseName + "」重叠"));
        li.appendChild(tags);
      }
    }

    if (!task.done) {
      const remindAt = new Date(due.getTime() - TASK_LEAD * 60000);
      const tags = el("div", "sub");
      tags.appendChild(el("span", "badge" + (task.classRef ? " gold" : ""),
        remindAt <= now ? "提醒点已过" : "将在 " + formatDate(remindAt).slice(5) + " " + minutesToTime(minutesOfDay(remindAt)) + " 提醒"));
      li.appendChild(tags);
    }
    list.appendChild(li);
  }
}

function renderTomorrow() {
  const list = $("reminderList");
  list.innerHTML = "";

  const today = new Date();
  const startDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 0, 0, 0, 0);
  const endDay = new Date(startDay);
  endDay.setDate(endDay.getDate() + 1);

  const items = state.tasks
    .filter((t) => !t.done)
    .filter((t) => {
      const d = new Date(t.dueAt);
      return d >= startDay && d < endDay;
    })
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));

  const sub = $("tomorrowSub");
  if (sub) {
    sub.textContent = (startDay.getMonth() + 1) + " 月 " + startDay.getDate() + " 日 · 周" + weekdayShort[weekdayOf(startDay) - 1];
  }

  if (!items.length) {
    list.appendChild(el("li", "empty", "明天没有要交的事，安心过。"));
    return;
  }

  for (const t of items) {
    const li = el("li");
    const row = el("div", "row1");
    row.appendChild(el("span", "title", t.title));
    row.appendChild(el("span", "badge" + (t.classRef ? " gold" : ""), t.classRef ? "课上交" : "任务"));
    li.appendChild(row);
    const due = new Date(t.dueAt);
    li.appendChild(el("div", "sub", minutesToTime(minutesOfDay(due)) + " 截止" + (t.place ? " · " + t.place : "")));
    list.appendChild(li);
  }
}

function renderUrgent() {
  const list = $("urgentList");
  if (!list) return;
  list.innerHTML = "";

  const now = Date.now();
  const window3h = 3 * 3600 * 1000;
  const items = state.tasks
    .filter((t) => !t.done)
    .map((t) => ({ t, left: new Date(t.dueAt).getTime() - now }))
    .filter((x) => x.left > 0 && x.left <= window3h)
    .sort((a, b) => a.left - b.left);

  const sub = $("urgentSub");
  if (sub) sub.textContent = items.length ? items.length + " 件 · 3 小时内截止" : "";

  if (!items.length) {
    list.appendChild(el("li", "urgent-empty", "3 小时内没有要交的事。"));
    return;
  }

  for (const item of items) {
    const t = item.t;
    const mins = Math.round(item.left / 60000);
    const label = mins >= 60 ? "还有 " + Math.floor(mins / 60) + " 小时 " + (mins % 60) + " 分" : "还有 " + mins + " 分";
    const li = el("li");
    const row = el("div", "row1");
    row.appendChild(el("span", "title", t.title));
    row.appendChild(el("span", "urgent-left", label));
    li.appendChild(row);
    const due = new Date(t.dueAt);
    li.appendChild(el("div", "sub", minutesToTime(minutesOfDay(due)) + " 截止" + (t.place ? " · " + t.place : "")));
    list.appendChild(li);
  }
}

function renderAll() {
  renderTabs();
  renderHeader();
  renderNextStrip();
  renderGrid();
  renderTaskList();
  renderTomorrow();
  renderUrgent();
  renderShareButton();
  renderRereadButton();
}

/* ================================================================== AI 输入框 */

let pending = null; // { title, when, place, classRef, missing }

function renderExamples() {
  const box = $("aiExamples");
  box.innerHTML = "";
  const examples = [
    "周三第3-4节在人工智能导论课上交数据结构作业",
    "明晚八点在图书馆复习线代",
    "周五下午三点交高数作业",
    "下周二第1-2节英语口语课上做 presentation",
  ];
  for (const text of examples) {
    const chip = el("button", "ex", text);
    chip.type = "button";
    chip.addEventListener("click", () => { $("aiText").value = text; runParse(); });
    box.appendChild(chip);
  }
}

function runParse() {
  const text = $("aiText").value.trim();
  if (!text) { $("aiText").focus(); return; }
  pending = parseUtterance(text, today());
  renderResult();
}

function renderResult() {
  const box = $("aiResult");
  if (!pending) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = "";

  box.appendChild(el("div", "parsed-label", "我理解成——不对可以直接改："));

  const row1 = el("div", "parsed-row");
  row1.appendChild(el("span", null, "事项"));
  const titleInput = el("input");
  titleInput.id = "aiTitle";
  titleInput.value = pending.title;
  row1.appendChild(titleInput);
  box.appendChild(row1);

  const row2 = el("div", "parsed-row");
  row2.appendChild(el("span", null, "时间"));
  const whenInput = el("input");
  whenInput.id = "aiWhen";
  whenInput.type = "datetime-local";
  whenInput.value = toInputValue(pending.when);
  whenInput.addEventListener("change", () => { renderResult(); });
  row2.appendChild(whenInput);
  box.appendChild(row2);

  const row3 = el("div", "parsed-row");
  row3.appendChild(el("span", null, "地点"));
  const placeInput = el("input");
  placeInput.id = "aiPlace";
  placeInput.value = pending.place || "";
  placeInput.placeholder = "可以留空";
  row3.appendChild(placeInput);
  box.appendChild(row3);

  if (pending.classRef) {
    const row4 = el("div", "parsed-row");
    row4.appendChild(el("span", null, "绑定"));
    const chip = el("div", "bind-chip");
    const ref = pending.classRef;
    chip.appendChild(el("strong", null, "《" + ref.courseName + "》"));
    chip.appendChild(el("span", null, "周" + weekdayShort[ref.weekday - 1] + " 第 " + ref.startPeriod + "–" + ref.endPeriod + " 节"
      + (ref.location ? " · " + ref.location : "")));
    const unbind = el("button", null, "不绑定");
    unbind.type = "button";
    unbind.addEventListener("click", () => { pending.classRef = null; renderResult(); });
    chip.appendChild(unbind);
    row4.appendChild(chip);
    box.appendChild(row4);
  }

  // 没绑课、但时间正好撞在上课时间上：在这里就把冲突说出来，并给一键改期
  if (!pending.classRef) {
    const whenValue = $("aiWhen") ? $("aiWhen").value : "";
    const start = whenValue ? new Date(whenValue) : pending.when;
    const conflicts = findConflicts(start, new Date(start.getTime() + TASK_MINUTES * 60000), state.courses, state.semester, PERIODS);
    if (conflicts.length) {
      const c = conflicts[0];
      const warn = el("div", "conflict-note");
      warn.appendChild(el("span", "why",
        "这个时段你在上《" + c.courseName + "》（" + (c.location || "教室待补") + "，" + c.startTime + "–" + c.endTime + "），确定要安排吗？"));
      const move = el("button", null, "改到 " + c.endTime + " 之后");
      move.type = "button";
      move.addEventListener("click", () => {
        const d = new Date(whenValue || pending.when);
        const fixed = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(c.endTime.slice(0, 2)), Number(c.endTime.slice(3)));
        pending.when = fixed;
        renderResult();
      });
      const keep = el("button", null, "仍然保存");
      keep.type = "button";
      keep.addEventListener("click", () => { warn.remove(); });
      warn.appendChild(move);
      warn.appendChild(keep);

      // 空档推荐：这一天里最近的一段空着的时间
      const baseDate = new Date(whenValue || pending.when);
      const slot = recommendSlot(baseDate, TASK_MINUTES, {
        courses: state.courses,
        semester: state.semester,
        periods: PERIODS,
        notBefore: baseDate,
        minMinutes: TASK_MINUTES,
      });
      if (slot) {
        const free = el("button", null, "推荐 " + slot.startTime + "–" + slot.endTime);
        free.type = "button";
        free.title = "这段时间你没有课";
        free.addEventListener("click", () => {
          pending.when = slot.start;
          renderResult();
        });
        warn.appendChild(free);
      }
      box.appendChild(warn);
      if (slot) {
        box.appendChild(el("div", "hint-line", "这段时间你没有课，点上面的「推荐」直接用它。"));
      }
    }
  }

  if (pending.missing && pending.missing.length) {
    box.appendChild(el("div", "hint-line warn", "没听出" + pending.missing.join("、") + "，先给了默认值 20:00，可以自己改。"));
  }
  if (pending.classRef) {
    box.appendChild(el("div", "hint-line", "这条会同时出现在任务清单和课表里，用琥珀色标出来。"));
  } else {
    box.appendChild(el("div", "hint-line", "这条只进任务清单，不会出现在课表上。"));
  }

  const actions = el("div", "result-actions");
  const ok = el("button", "primary", "确认添加");
  ok.type = "button";
  ok.addEventListener("click", confirmAdd);
  const cancel = el("button", "ghost", "重说");
  cancel.type = "button";
  cancel.addEventListener("click", () => { pending = null; $("aiText").value = ""; renderResult(); $("aiText").focus(); });
  actions.appendChild(ok);
  actions.appendChild(cancel);
  box.appendChild(actions);
}

function confirmAdd() {
  if (!pending) return;
  if (!requireLogin("新建任务")) return;
  const title = ($("aiTitle") && $("aiTitle").value.trim()) || pending.title;
  const whenValue = $("aiWhen") ? $("aiWhen").value : "";
  const due = whenValue ? new Date(whenValue) : pending.when;
  const place = $("aiPlace") ? $("aiPlace").value.trim() : pending.place;
  const linked = !!pending.classRef;

  const task = {
    id: uid(),
    title,
    place,
    dueAt: due.toISOString(),
    done: false,
    classRef: pending.classRef,
  };
  state.tasks.push(task);
  writeStore();

  pushAll();

  const wasLinked = linked;
  pending = null;
  $("aiText").value = "";
  $("aiResult").hidden = true;
  renderAll();
  if (wasLinked) {
    showToast("已加入任务清单，课表上那节课也标出来了（琥珀色）。切换页签看看。");
  } else {
    showToast("已加入任务清单。没绑课，所以课表上不会出现。");
  }
}

/** 点课表里的课：把那节课的信息填进 AI 输入框，接着说自己要交什么就行 */
function startAddForClass(courseBlock) {
  state.pickWeeks = false;
  const rb = $("btnRereadWeeks");
  if (rb) { rb.textContent = "重新识别周次"; rb.classList.remove("primary"); }
  const text = "在" + "周" + weekdayShort[courseBlock.weekday - 1] + "第" + courseBlock.startPeriod + "-" + courseBlock.endPeriod + "节" + courseBlock.courseName + "课上";
  setView("tasks");
  $("aiText").value = text;
  $("aiText").focus();
  $("aiText").setSelectionRange(text.length, text.length);
  showToast("补一句要交的东西，比如「交数据结构作业」，再点解析。");
}

/* ================================================================== 交互 */

/* ================================================================== 课表上传与识别 */

/** 「1-16」「1-16单」「5,7,9」这类周次文本 → 周次数组 */
function parseWeeksText(text, totalWeeks) {
  const raw = String(text || "").replace(/\s/g, "");
  if (!raw) return "all";
  const odd = /单/.test(raw);
  const even = /双/.test(raw);
  const weeks = new Set();
  const body = raw.replace(/(单|双|周)/g, "");
  for (const part of body.split(/[,，]/)) {
    if (!part) continue;
    const m = part.match(/^(\d+)\s*[-~到]\s*(\d+)$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      for (let w = Math.min(a, b); w <= Math.max(a, b); w += 1) weeks.add(w);
    } else if (/^\d+$/.test(part)) {
      weeks.add(Number(part));
    }
  }
  let list = [...weeks].sort((a, b) => a - b).filter((w) => w >= 1 && w <= totalWeeks);
  if (odd) list = list.filter((w) => w % 2 === 1);
  if (even) list = list.filter((w) => w % 2 === 0);
  return list;
}

function weeksToText(weeks) {
  if (!weeks || !weeks.length) return "";
  const total = SEMESTER.totalWeeks;
  if (weeks.length === total && weeks[0] === 1) return "1-" + total;
  const allOdd = weeks.every((w) => w % 2 === 1);
  const allEven = weeks.every((w) => w % 2 === 0);
  const contiguous = weeks.every((w, i) => i === 0 || w === weeks[i - 1] + 1);
  if (contiguous && weeks.length > 2) {
    const span = weeks[0] + "-" + weeks[weeks.length - 1];
    return allOdd ? span + "单" : allEven ? span + "双" : span;
  }
  return weeks.join(",");
}

let syllabusRows = [];

/** 上传课表面板里的"开学时间 + 各周日期" */
function renderSyllabusTerm() {
  const input = $("syllabusStart");
  const box = $("syllabusWeeks");
  if (!input || !box) return;
  if (!input.value) input.value = formatDate(state.semester.firstWeekMonday);
  const total = SEMESTER.totalWeeks;
  const lines = [];
  for (let w = 1; w <= total; w += 1) {
    const monday = addDays(state.semester.firstWeekMonday, (w - 1) * 7);
    const sunday = addDays(monday, 6);
    lines.push("第" + w + "周（" + (w % 2 === 1 ? "单" : "双") + "）" + formatDate(monday).slice(5) + " ~ " + formatDate(sunday).slice(5));
  }
  box.textContent = "开学时间定下来后，各周对应的日期如下（点上传后按这个算周次）：\n" + lines.join("\n");
}

function openSyllabusSheet() {
  syllabusRows = [];
  renderSyllabusTerm();
  renderAiKeyState();
  $("syllabusSheet").hidden = false;
  document.body.classList.add("sheet-open");
  $("syllabusPreview").hidden = true;
  $("syllabusStatus").hidden = true;
  $("syllabusRows").innerHTML = "";
  $("btnConfirmSyllabus").hidden = true;
  $("syllabusFile").value = "";
}

function closeSyllabusSheet() {
  $("syllabusSheet").hidden = true;
  document.body.classList.remove("sheet-open");
}

function renderSyllabusRows() {
  const box = $("syllabusRows");
  box.innerHTML = "";
  if (!syllabusRows.length) {
    $("btnConfirmSyllabus").hidden = true;
    return;
  }

  const head = el("div", "row head");
  head.appendChild(el("span", null, "课程"));
  head.appendChild(el("span", null, "周几"));
  head.appendChild(el("span", null, "节次"));
  head.appendChild(el("span", null, "周次"));
  head.appendChild(el("span", null, "教室"));
  head.appendChild(el("span", null, ""));
  box.appendChild(head);

  syllabusRows.forEach((row, i) => {
    const line = el("div", "row");
    const nameInput = el("input");
    nameInput.value = row.name || "";
    nameInput.placeholder = "课程名";
    nameInput.addEventListener("input", () => { row.name = nameInput.value; });
    line.appendChild(nameInput);

    const daySelect = el("select");
    [1, 2, 3, 4, 5, 6, 7].forEach((d) => {
      const opt = el("option", null, "周" + weekdayShort[d - 1]);
      opt.value = String(d);
      if (Number(row.weekday) === d) opt.selected = true;
      daySelect.appendChild(opt);
    });
    daySelect.addEventListener("change", () => { row.weekday = Number(daySelect.value); });
    line.appendChild(daySelect);

    const periodWrap = el("div", "periods");
    const sp = el("input");
    sp.type = "number"; sp.min = "1"; sp.max = "13"; sp.value = String(row.startPeriod || 1);
    sp.addEventListener("input", () => { row.startPeriod = Number(sp.value); });
    const sep = el("span", null, "–");
    const ep = el("input");
    ep.type = "number"; ep.min = "1"; ep.max = "13"; ep.value = String(row.endPeriod || row.startPeriod || 1);
    ep.addEventListener("input", () => { row.endPeriod = Number(ep.value); });
    periodWrap.appendChild(sp); periodWrap.appendChild(sep); periodWrap.appendChild(ep);
    line.appendChild(periodWrap);

    const weekInput = el("input");
    weekInput.value = row.weeksText || "";
    weekInput.placeholder = "如 1-16 或 1-16单";
    weekInput.addEventListener("input", () => { row.weeksText = weekInput.value; });
    line.appendChild(weekInput);

    const locInput = el("input");
    locInput.value = row.location || "";
    locInput.placeholder = "教室";
    locInput.addEventListener("input", () => { row.location = locInput.value; });
    line.appendChild(locInput);

    const del = el("button", "row-del", "×");
    del.title = "删掉这一行";
    del.addEventListener("click", () => {
      syllabusRows.splice(i, 1);
      renderSyllabusRows();
    });
    line.appendChild(del);

    box.appendChild(line);
  });

  $("btnConfirmSyllabus").hidden = false;
}

function rowsToCourses(rows) {
  const byName = new Map();
  for (const row of rows) {
    const name = (row.name || "").trim();
    if (!name) continue;
    const start = Math.max(1, Math.min(13, Number(row.startPeriod) || 1));
    const end = Math.max(start, Math.min(13, Number(row.endPeriod) || start));
    const weeks = parseWeeksText(row.weeksText, SEMESTER.totalWeeks);
    let weeksArr = weeks === "all"
      ? Array.from({ length: SEMESTER.totalWeeks }, (_, i) => i + 1)
      : weeks;
    // 周次没读出来时按整学期处理，先把课导入进来，用户再改，总比整条丢掉好
    if (!weeksArr.length) weeksArr = Array.from({ length: SEMESTER.totalWeeks }, (_, i) => i + 1);

    if (!byName.has(name)) {
      byName.set(name, {
        id: "u" + Math.random().toString(36).slice(2, 8),
        name,
        teacher: row.teacher || "",
        location: row.location || "",
        sessions: [],
      });
    }
    byName.get(name).sessions.push({
      weekday: Number(row.weekday) || 1,
      startPeriod: start,
      endPeriod: end,
      weeks: weeksArr,
      location: row.location || "",
    });
  }
  return [...byName.values()];
}

async function handleSyllabusFile(file) {
  if (!file) return;
  const status = $("syllabusStatus");
  status.hidden = false;
  status.className = "sheet-status";
  status.textContent = "正在压缩图片…";

  try {
    // 预览图缩小一点就够，真正的识别用的是原分辨率切片
    const previewUrl = await fileToDataUrl(file, 1400);
    const preview = $("syllabusPreview");
    preview.src = previewUrl;
    preview.hidden = false;

    status.textContent = "正在识别这张课表：先找表格线，再一天一天读…";

    let rawRows = [];
    const useAi = !!aiKey();

    if (!useAi) {
      // 没有 AI Key：用本机文字识别（普通 OCR），不花钱
      status.textContent = "没有设置 AI Key，改用普通文字识别（结果可能不够准，识别完请核对）…";
      const ocrUrl = await fileToDataUrl(file, 2200);
      const text = await ocrTimetable(ocrUrl, (stage, pct) => {
        const p = Math.round((pct || 0) * 100);
        status.textContent = "正在做文字识别…" + (p < 100 ? p + "%" : "整理中…");
      });
      const parsed = parseSyllabusText(text, SEMESTER.totalWeeks);
      rawRows = (parsed || []).map((r) => ({
        name: String(r.name || "").trim(),
        teacher: "",
        location: r.location || "",
        weekday: Number(r.weekday) >= 1 && Number(r.weekday) <= 7 ? Number(r.weekday) : 1,
        startPeriod: Number(r.startPeriod) || 1,
        endPeriod: Number(r.endPeriod) || Number(r.startPeriod) || 1,
        weeksText: Array.isArray(r.weeks) && r.weeks.length ? weeksToText(r.weeks) : "1-" + SEMESTER.totalWeeks,
      }));
      if (!rawRows.length) {
        status.className = "sheet-status warn";
        status.textContent = "普通文字识别没读出课程。想要更准，可以点上方的「设置我的 AI Key」用 AI 识别；也可以手动加一行。";
        syllabusRows = [{ name: "", weekday: 1, startPeriod: 1, endPeriod: 2, weeksText: "1-" + SEMESTER.totalWeeks, location: "" }];
        renderSyllabusRows();
        return;
      }
      syllabusRows = rawRows;
      status.className = "sheet-status warn";
      status.textContent = "普通文字识别读出 " + rawRows.length + " 条（没有 AI 那么准，周几/节次请重点核对）。改好点导入。";
      renderSyllabusRows();
      return;
    }

    try {
      const result = await recognizeTimetableImage(file, (msg) => {
        status.textContent = msg;
      });
      // 记住原图，之后可以单节课重读周次
      try {
        rememberSyllabusImage(await fileToDataUrl(file, 2600));
        renderRereadButton();
      } catch (e) { /* 记不住就算了 */ }
      if (result.mode === "single") {
        status.className = "sheet-status warn";
        status.textContent = "这张图看不出表格线（可能是拍的），只能整张识别，结果可能不准，请仔细核对。";
      }
      rawRows = result.courses
        .filter((c) => {
          const name = String((c && c.name) || "").trim();
          if (name.length < 2) return false;
          if (/^[\d\s\-–,.、]+$/.test(name)) return false;
          if (/^[A-Z]{1,3}\d{1,3}(-\d{1,3})?$/i.test(name)) return false;
          return true;
        })
        .map((c) => ({
          name: String(c.name).trim(),
          teacher: c.teacher || "",
          location: c.location || "",
          weekday: Number(c.weekday) >= 1 && Number(c.weekday) <= 7 ? Number(c.weekday) : 1,
          startPeriod: Number(c.startPeriod) || 1,
          endPeriod: Number(c.endPeriod) || Number(c.startPeriod) || 1,
          weeksText: Array.isArray(c.weeks) ? weeksToText(c.weeks.map(Number).filter((w) => w > 0)) : "",
        }));
    } catch (aiErr) {
      console.warn("[课表] 识别失败：", aiErr);
      status.className = "sheet-status warn";
      status.textContent = ((aiErr && aiErr.message) || "识别失败") + "。也可以点下面「手动加一行」，对着照片填。";
      syllabusRows = [
        { name: "", weekday: 1, startPeriod: 1, endPeriod: 2, weeksText: "1-" + SEMESTER.totalWeeks, location: "" },
      ];
      renderSyllabusRows();
      return;
    }

    syllabusRows = rawRows;

    if (!syllabusRows.length) {
      status.className = "sheet-status warn";
      status.textContent = "这张图没读出能用的课程。换一张更清楚的，或者点下面「手动加一行」。";
      renderSyllabusRows();
      return;
    }

    status.textContent = "AI 读出 " + syllabusRows.length + " 条。核对一下周几、节次、周次，改完点导入。";
    renderSyllabusRows();
  } catch (e) {
    status.className = "sheet-status warn";
    const msg = (e && (e.message || e.msg)) || "识别失败";
    status.textContent = "识别失败：" + msg + "。可以先「手动加一行」，或者换张更清楚的图。";
  }
}

function confirmSyllabus() {
  const courses = cleanCourses(rowsToCourses(syllabusRows));
  if (!courses.length) {
    showToast("还没有可导入的课，先核对一下课程名和周次。");
    return;
  }
  const existing = new Map(state.courses.map((c) => [c.name, c]));
  for (const c of courses) {
    if (existing.has(c.name)) {
      const old = existing.get(c.name);
      old.sessions = old.sessions.concat(c.sessions);
    } else {
      state.courses.push(c);
    }
  }
  pushAll();
  closeSyllabusSheet();
  renderAll();

  // 本班第一个传课表的人：把课表发给同班同学，并勾出哪些是选修
  if (classInfo && classInfo.isFirst && !classInfo.ready) {
    askElectives();
    return;
  }
  showToast("已导入 " + courses.length + " 门课，课表现在是你的了。");
}

/** 让上传者勾选哪些是选修课 */
function askElectives() {
  const names = state.courses.map((c) => c.name);
  if (!names.length) return;
  const html = "<p>同学校、同专业、同班的同学注册时会直接用这份课表，所以还得请你确认一下：<b>哪几门是选修课</b>？<br>"
    + "选修课每人不一样，勾掉的不会放进共享课表。</p><div class=\"pick-list\" id=\"pickList\"></div>";
  showDialog("这批课里，哪些是选修课？", html, [
    { label: "没有选修", onClick: () => publishClass([]) },
    { label: "确认", primary: true, onClick: () => {
        const picked = [...document.querySelectorAll("#pickList input:checked")].map((i) => i.value);
        publishClass(picked);
      },
    },
  ], (body) => {
    const list = body.querySelector("#pickList");
    for (const n of names) {
      const label = el("label", "pick-item");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = n;
      label.appendChild(cb);
      label.appendChild(document.createTextNode(n));
      cb.addEventListener("change", () => label.classList.toggle("on", cb.checked));
      list.appendChild(label);
    }
  });
}

function renderShareButton() {
  const btn = $("btnShareClass");
  if (!btn) return;
  const needClass = !!(state.account && (!state.account.school || !state.account.major || !state.account.klass));
  const can = !!(classInfo && state.courses.length);
  if (needClass) {
    btn.hidden = false;
    btn.textContent = "补填学校班级";
    btn.dataset.mode = "class";
    return;
  }
  btn.hidden = !can;
  btn.textContent = "共享给同班";
  btn.dataset.mode = "share";
}

/** 老账号补填学校/专业/班级/年级 */
function askMajorClass() {
  const html = '<p>填上学校、专业和班级，同学校同专业同班的同学上传过课表之后，你就不用手动再传一遍了。</p>'
    + '<div style="margin-top:12px">'
    + '<label style="display:block">学校<input id="fixSchool" maxlength="24" placeholder="如：郑州西亚斯学院" /></label>'
    + "</div>"
    + '<div class="gate-row" style="margin-top:10px">'
    + '<label>专业<input id="fixMajor" maxlength="20" placeholder="如：计算机科学与技术" /></label>'
    + '<label>班级<input id="fixClass" maxlength="10" placeholder="如：6班" /></label>'
    + "</div>"
    + '<div style="margin-top:10px">'
    + '<label style="display:block">入学年级<input id="fixYear" maxlength="10" placeholder="如：2026 级（可空）" /></label>'
    + "</div>";
  showDialog("先补一下学校、专业和班级", html, [
    { label: "以后再说", close: true },
    {
      label: "保存",
      primary: true,
      close: false,
      onClick: async () => {
        const school = ($("fixSchool") && $("fixSchool").value.trim()) || "";
        const major = ($("fixMajor") && $("fixMajor").value.trim()) || "";
        const klass = ($("fixClass") && $("fixClass").value.trim()) || "";
        const year = ($("fixYear") && $("fixYear").value.trim()) || "";
        if (!school || !major || !klass) {
          showToast("学校、专业、班级都要填。");
          return;
        }
        try {
          await account.setClass(state.account.docId, { school, major, klass, enrollYear: year });
          state.account.school = school;
          state.account.major = major;
          state.account.klass = klass;
          state.account.enrollYear = year;
          const info = await joinClassroom(school, major, klass);
          $("dlg").hidden = true;
          renderAll();
          const tip = welcomeForClass(info, school, major, klass);
          if (tip) setTimeout(() => showDialog(tip.title, tip.body, tip.actions), 200);
        } catch (e) {
          showToast("保存失败：" + ((e && (e.message || e.msg)) || "网络问题"));
        }
      },
    },
  ]);
}

$("btnShareClass") && $("btnShareClass").addEventListener("click", () => {
  if (($("btnShareClass").dataset.mode || "") === "class") { askMajorClass(); return; }
  if (!classInfo) { showToast("先填专业和班级。"); return; }
  askElectives();
});

async function publishClass(electives) {
  try {
    if (!classInfo.docId && state.account && state.account.major && state.account.klass) {
      const made = await classroom.ensureDoc(state.account.school, state.account.major, state.account.klass);
      if (made) classInfo.docId = made.docId;
    }
    await classroom.publish(classInfo.docId, state.courses, electives);
    classInfo.ready = true;
    classInfo.electives = electives;
    renderShareButton();
    showToast(electives.length
      ? "已共享给同学校同专业同班的同学（" + (state.courses.length - electives.length) + " 门必修），" + electives.length + " 门记为选修。"
      : "已把 " + state.courses.length + " 门课共享给同学校同专业同班的同学。");
  } catch (e) {
    showToast("共享课表失败：" + ((e && (e.message || e.msg)) || "网络问题"));
  }
}

function loadSampleCourses() {
  state.courses = cleanCourses(SAMPLE_COURSES);
  pushAll();
  renderAll();
  if (classInfo && classInfo.isFirst && !classInfo.ready) {
    askElectives();
    return;
  }
  showToast("已载入示例课表 " + state.courses.length + " 门课。可以换周次看看单双周的区别。");
}

function setView(view) {
  state.view = view;
  renderAll();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

$("tabTasks").addEventListener("click", () => setView("tasks"));
$("tabCalendar").addEventListener("click", () => setView("calendar"));
$("aiGo").addEventListener("click", runParse);
$("aiText").addEventListener("keydown", (e) => { if (e.key === "Enter") runParse(); });
$("prevWeek").addEventListener("click", () => {
  if (state.week <= 1) return;
  state.week -= 1;
  renderAll();
});
$("nextWeek").addEventListener("click", () => {
  if (state.week >= state.semester.totalWeeks) return;
  state.week += 1;
  renderAll();
});
$("thisWeek").addEventListener("click", () => {
  state.week = Math.min(Math.max(weekOfDate(today(), state.semester), 1), state.semester.totalWeeks);
  renderAll();
});
$("firstWeek").addEventListener("change", (e) => {
  if (!e.target.value) return;
  state.semester.firstWeekMonday = e.target.value;
  writeStore();
  renderAll();
});

/* ================================================================== 登录门与体验模式 */

let toastTimer = null;

function hideToast() {
  $("toast").hidden = true;
  clearTimeout(toastTimer);
}

function showToast(text, actionLabel, onAction) {
  $("toastText").textContent = text;
  const btn = $("toastAction");
  if (actionLabel && onAction) {
    btn.hidden = false;
    btn.textContent = actionLabel;
    btn.onclick = () => { hideToast(); onAction(); };
  } else {
    btn.hidden = true;
    btn.onclick = null;
  }
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 6500);
}

let guestNoticeShown = false;

/**
 * 体验模式策略：允许操作，但不落库（writeStore 在游客态直接返回）。
 * 第一次写操作提示一次，之后不再打扰——比每次都拦住更像一个能用的产品。
 */
function requireLogin() {
  if (!state.guest) return true;
  if (!guestNoticeShown) {
    guestNoticeShown = true;
    showToast("体验模式：随便试，改动只在这一个页面里，关掉就没了。", "去登录", leaveGuest);
  }
  return true;
}

function enterGuest() {
  state.account = null;
  state.courses = SAMPLE_COURSES;
  state.guest = true;
  state.tasks = guestTasks();
  $("gate").hidden = true;
  $("guestBar").hidden = false;
  document.body.classList.remove("gate-open");
  window.scrollTo(0, 0);
  renderAll();
  showToast("已进入体验模式：课表是真的，任务是示例。点课表里那节「人工智能导论」，看两个页面怎么联动。");
}

function leaveGuest() {
  state.guest = false;
  state.tasks = [];
  pending = null;
  $("gate").hidden = false;
  $("guestBar").hidden = true;
  document.body.classList.add("gate-open");
  window.scrollTo(0, 0);
  hideToast();
  renderAll();
}

$("btnGuest").addEventListener("click", enterGuest);
$("btnLeaveGuest").addEventListener("click", leaveGuest);
/* ---------------------------------------------------------------- 登录 / 退出 */

function showUserChip(name) {
  $("userChip").hidden = false;
  $("userName").textContent = name;
}

function hideUserChip() {
  $("userChip").hidden = true;
}

function pushAll() {
  if (!state.account) return;
  account
    .save(state.account, { tasks: state.tasks, courses: state.courses })
    .catch(() => showToast("同步到云端失败，改动已存在本地，检查一下网络。"));
}

function enterApp(acc, tasks, greet, courses) {
  state.account = acc;
  state.guest = false;
  state.tasks = tasks;
  const rawCourseCount = (courses || []).reduce((n, c) => n + ((c && c.sessions) || []).length, 0);
  state.courses = cleanCourses(courses || []);
  const cleanCount = state.courses.reduce((n, c) => n + (c.sessions || []).length, 0);
  const cleaned = cleanCount < rawCourseCount;
  writeStore();
  $("gate").hidden = true;
  $("guestBar").hidden = true;
  document.body.classList.remove("gate-open");
  showUserChip(acc.nick || acc.username);
  window.scrollTo(0, 0);
  renderAll();
  renderNotifyButton();
  startReminderLoop();
  // 之前重复导入过的数据，登录时清理一次并写回，省得每次都要手动删
  if (cleaned) {
    setTimeout(() => pushAll(), 1200);
  }
  if (greet) showToast(greet);
}

async function doLogin(username, password) {
  const btn = $("btnDoLogin");
  const old = btn.textContent;
  btn.textContent = "登录中…";
  btn.disabled = true;
  try {
    const acc = await account.login({ username, password });
    const courseHint = acc.courses.length ? "课表 " + acc.courses.length + " 门" : "课表还是空的，去「课表」页上传照片";
    enterApp(acc, acc.tasks, "已登录「" + (acc.nick || username) + "」，云端有 " + acc.tasks.length + " 条任务，" + courseHint + "。", acc.courses);

    // 同班同学：如果本班已有课表而自己还没导入过，提示一句（不重复计数）
    if (acc.major && acc.klass) {
      const cls = await classroom.find(acc.school, acc.major, acc.klass).catch(() => null);
      if (!cls) {
        classInfo = { docId: null, count: 1, isFirst: true, ready: false, courses: [], electives: [] };
        renderShareButton();
      }
      if (cls) {
        classInfo = { docId: cls._id, count: cls.count || 1, isFirst: false, ready: !!cls.ready, courses: cls.courses || [], electives: cls.electives || [] };
        if (cls.ready && !state.courses.length) {
          setTimeout(() => showDialog(
            [acc.school, acc.major, acc.klass].filter(Boolean).join(" ") + " 已经有课表了",
            "同学校同专业同班的同学上传过课表（" + (cls.courses || []).length + " 门必修）。要直接用它吗？<br>用完之后，你只需要加自己的选修课。",
            [
              { label: "不用，我自己传", close: true },
              { label: "用班级课表", primary: true, close: false, onClick: () => {
                  state.courses = cleanCourses(cls.courses);
                  pushAll();
                  renderAll();
                  $("dlg").hidden = true;
                  showToast("已套用本班课表 " + state.courses.length + " 门，去「课表 → 上传课表」加你自己的选修课。");
                } },
            ],
          ), 400);
        }
      }
    }
  } catch (e) {
    showToast("登录失败：" + ((e && (e.message || e.msg)) || "账号或密码不正确"));
  } finally {
    btn.textContent = old;
    btn.disabled = false;
  }
}

/* ---------------------------------------------------------------- 弹窗 */

function showDialog(title, bodyHtml, actions, onMount) {
  $("dlgTitle").textContent = title;
  const body = $("dlgBody");
  body.innerHTML = bodyHtml || "";
  const foot = $("dlgFoot");
  foot.innerHTML = "";
  for (const a of actions || []) {
    const btn = el("button", a.primary ? "primary" : "ghost", a.label);
    btn.addEventListener("click", () => {
      if (a.close !== false) $("dlg").hidden = true;
      if (a.onClick) a.onClick();
    });
    foot.appendChild(btn);
  }
  $("dlg").hidden = false;
  if (onMount) onMount(body);
}

/* ---------------------------------------------------------------- 班级共享课表 */

let classInfo = null;   // { docId, count, isFirst, ready, electives }

function cleanCourses(list) {
  // 1) 同名的课合并成一门（周次不同的时段都保留）
  const byName = new Map();
  const out = [];
  for (const c of list || []) {
    const name = String((c && c.name) || "").trim();
    if (!name) continue;
    const key = name;
    if (!byName.has(key)) {
      const fresh = {
        id: c.id || "u" + Math.random().toString(36).slice(2, 8),
        name,
        teacher: c.teacher || "",
        location: c.location || "",
        sessions: [],
      };
      byName.set(key, fresh);
      out.push(fresh);
    }
    const target = byName.get(key);
    if (!target.teacher && c.teacher) target.teacher = c.teacher;
    if (!target.location && c.location) target.location = c.location;
    for (const s of c.sessions || []) target.sessions.push({ ...s });
  }

  // 2) 同一门课里，完全一样的时段（同星期、同起止、同周次）只留一条
  for (const c of out) {
    const seen = new Set();
    c.sessions = c.sessions.filter((s) => {
      if (!s || !s.weekday) return false;
      const key = s.weekday + "|" + s.startPeriod + "|" + s.endPeriod + "|" + (Array.isArray(s.weeks) ? s.weeks.join(",") : "");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return out.filter((c) => c.sessions.length > 0);
}

/** 注册/登录后：跟同班同学共用课表，并告诉他"你是第几个" */
async function joinClassroom(school, major, klass) {
  if (!major || !klass) return null;
  try {
    const info = await classroom.join(school, major, klass);
    classInfo = info;
    return info;
  } catch (e) {
    console.warn("[班级] 读取失败：", e);
    return null;
  }
}

function welcomeForClass(info, school, major, klass) {
  const who = [school, major, klass].filter(Boolean).join(" ");
  if (!info) return null;

  if (info.isFirst) {
    return {
      title: "你是" + who + "第一个注册的同学",
      body: "同学校同专业同班的同学还没有课表。你传上来之后，他们注册时就能直接用，不用再传一遍。<br><br>传完会请你顺便勾一下：<b>哪几门是选修课</b>（选修每人不同，不放进共享课表）。",
      actions: [
        { label: "稍后再说", close: true },
        { label: "现在上传课表", primary: true, onClick: () => openSyllabusSheet() },
      ],
    };
  }

  if (info.ready) {
    return {
      title: "你是" + who + "第 " + info.count + " 个注册的同学",
      body: "本班已经有同学上传过课表了，所以<b>课表已经自动帮你填好</b>（" + (info.courses || []).length + " 门必修课）。<br><br>"
          + "你只需要加上自己的<b>选修课</b>就行。",
      actions: [
        { label: "去加选修课", primary: true, onClick: () => openSyllabusSheet() },
        { label: "知道了", close: true },
      ],
    };
  }

  return {
    title: "你是" + who + "第 " + info.count + " 个注册的同学",
    body: "本班还没人传过课表。你可以先传一张，同班同学之后就能直接用。",
    actions: [
      { label: "稍后再说", close: true },
      { label: "现在上传课表", primary: true, onClick: () => openSyllabusSheet() },
    ],
  };
}

async function doRegister(nick, username, password, school, major, klass, enrollYear) {
  const btn = $("btnDoRegister");
  const old = btn.textContent;
  btn.textContent = "注册中…";
  btn.disabled = true;
  try {
    const acc = await account.register({ username, nick, password, school, major, klass, enrollYear });

    const info = await joinClassroom(school, major, klass);
    const shared = info && info.ready ? cleanCourses(info.courses) : [];
    enterApp(acc, [], "注册成功，欢迎「" + nick + "」。", shared);

    const tip = welcomeForClass(info, school, major, klass);
    if (tip) setTimeout(() => showDialog(tip.title, tip.body, tip.actions), 400);
  } catch (e) {
    showToast("注册失败：" + ((e && (e.message || e.msg)) || "稍后再试"));
  } finally {
    btn.textContent = old;
    btn.disabled = false;
  }
}

/** 把已注册过的学校/专业/班级/年级填进下拉候选 */
async function fillRegisterOptions() {
  try {
    const opt = await account.options();
    const fill = (id, list) => {
      const box = $(id);
      if (!box) return;
      box.innerHTML = "";
      for (const v of list || []) {
        const o = document.createElement("option");
        o.value = v;
        box.appendChild(o);
      }
    };
    fill("optSchools", opt.schools);
    fill("optMajors", opt.majors);
    fill("optClasses", opt.classes);
    fill("optYears", opt.years);
  } catch (e) {
    /* 拉不到就算了，手打也能注册 */
  }
}

function togglePanel(which) {
  $("loginForm").hidden = which !== "login";
  $("registerForm").hidden = which !== "register";
  if (which === "login") $("loginUser").focus();
  if (which === "register") { $("regNick").focus(); fillRegisterOptions(); }
}

$("btnLogin").addEventListener("click", () => togglePanel($("loginForm").hidden ? "login" : "none"));
$("btnRegister").addEventListener("click", () => togglePanel($("registerForm").hidden ? "register" : "none"));

$("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const u = $("loginUser").value.trim();
  const p = $("loginPass").value;
  if (!u || !p) { showToast("账号和密码都要填。"); return; }
  doLogin(u, p);
});

$("registerForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const nick = $("regNick").value.trim();
  const u = $("regUser").value.trim();
  const p = $("regPass").value;
  const school = $("regSchool").value.trim();
  const major = $("regMajor").value.trim();
  const klass = $("regClass").value.trim();
  const year = $("regYear").value.trim();
  if (!nick) { showToast("填一个昵称，别人看到的就是它。"); return; }
  if (!/^[A-Za-z0-9_]{3,20}$/.test(u)) { showToast("账号用 3–20 位字母、数字或下划线。"); return; }
  if (p.length < 6) { showToast("密码至少 6 位。"); return; }
  if (!school || !major || !klass) { showToast("学校、专业、班级都填一下，这样同班同学就不用重复传课表了。"); return; }
  doRegister(nick, u, p, school, major, klass, year);
});

/* ---- 到点提醒的开关 ---- */

function renderNotifyButton() {
  const btn = $("btnNotify");
  if (!btn) return;
  btn.hidden = !state.account;
  const supported = "Notification" in window;
  const granted = supported && Notification.permission === "granted";
  btn.textContent = !supported ? "本浏览器不支持通知" : granted ? "提醒已开" : "开启到点提醒";
  btn.disabled = granted || !supported;
}

$("btnNotify").addEventListener("click", async () => {
  if (!("Notification" in window)) { showToast("这个浏览器不支持通知。"); return; }
  const perm = await Notification.requestPermission();
  renderNotifyButton();
  if (perm === "granted") {
    startReminderLoop();
    const sent = await notifyTomorrow(true);
    showToast(sent
      ? "提醒已开。刚刚给你发了一条「明天要做的事」——看不到的话检查系统的通知权限。"
      : "提醒已开。明天暂时没有要做的事，有任务时会在 22:00 提醒你。",
    );
  } else {
    showToast("浏览器没给通知权限。可以在地址栏左边的图标里重新允许。");
  }
});

/* 双击可以立刻补发一条「明天要做的事」，演示时用 */
$("btnNotify").addEventListener("dblclick", async () => {
  const ok = await notifyTomorrow(true);
  showToast(ok ? "已补发一条明日提醒。" : "没有需要提醒的明日任务。");
});

$("btnLogout").addEventListener("click", () => {
  state.account = null;
  state.tasks = [];
  hideUserChip();
  $("gate").hidden = false;
  document.body.classList.add("gate-open");
  window.scrollTo(0, 0);
  renderAll();
  showToast("已退出登录。");
});

/* ================================================================== 启动 */

renderExamples();

const params = new URLSearchParams(window.location.search);
if (params.get("view") === "calendar") state.view = "calendar";

if (params.get("guest") === "1") {
  enterGuest();
  if (params.get("view") === "calendar") setView("calendar");
} else {
  document.body.classList.add("gate-open");
  renderAll();
}
setInterval(() => { if (state.view === "calendar") renderNextStrip(); }, 30000);

/* 课表总结 */
$("btnGridSummary") && $("btnGridSummary").addEventListener("click", openGridSheet);
$("btnCloseGrid") && $("btnCloseGrid").addEventListener("click", closeGridSheet);
$("btnClearSel") && $("btnClearSel").addEventListener("click", () => { gridSel.clear(); renderMiniGrid(); });
$("btnClearAll") &&
  $("btnClearAll").addEventListener("click", () => {
    if (!state.courses.length) {
      showToast("课表本来就是空的");
      return;
    }
    showDialog(
      "清空整张课表？",
      "<p>课表里的 " + state.courses.length + " 门课都会被删掉，<strong>任务清单不受影响</strong>。</p><p>清空后可以重新上传课表，或者用「课程设置」手动画格子。</p>",
      [
        { label: "取消", close: true },
        {
          label: "确认清空",
          primary: true,
          close: true,
          onClick: () => {
            state.courses = [];
            gridSel.clear();
            renderMiniGrid();
            renderGrid();
            renderNextStrip();
            renderShareButton();
            writeStore();
            pushAll();
            showToast("课表已清空，可以重新上传或手动设置");
          },
        },
      ],
    );
  });
$("gridSheet") && $("gridSheet").addEventListener("click", (e) => { if (e.target === $("gridSheet")) closeGridSheet(); });
$("btnCourseSettings") &&
  $("btnCourseSettings").addEventListener("click", () => {
    if (!gridSel.size) {
      showToast("先在格子里选几格，再点课程设置");
      return;
    }
    const days = new Set();
    const existing = new Set();
    for (const k of gridSel) {
      const parts = k.split("-");
      days.add(parts[0]);
      for (const h of miniCoursesAt(Number(parts[0]), Number(parts[1]))) existing.add(h.course.name);
    }
    let head = "给选中的 " + gridSel.size + " 个格子设置课程（涉及 " + days.size + " 天）";
    if (existing.size) {
      head += "\n这些格子已经有：" + [...existing].join("、") + "。新设的课会叠加，不会覆盖它们。";
    }
    $("cfHead").textContent = head;
    $("cfWeeks").value = "1-" + SEMESTER.totalWeeks;
    $("courseForm").hidden = false;
    $("cfName").focus();
  });
$("btnCfCancel") && $("btnCfCancel").addEventListener("click", () => { $("courseForm").hidden = true; });
$("btnCfApply") && $("btnCfApply").addEventListener("click", applyCourseSettings);

/* 重读周次：点一下进入"选课"模式，再点某节课就只重读那一节的周次 */
$("btnRereadWeeks") &&
  $("btnRereadWeeks").addEventListener("click", () => {
    if (!hasSyllabusImage()) {
      showToast("原图不在了，先「上传课表」一次");
      return;
    }
    state.pickWeeks = !state.pickWeeks;
    $("btnRereadWeeks").textContent = state.pickWeeks ? "取消重读" : "重新识别周次";
    $("btnRereadWeeks").classList.toggle("primary", state.pickWeeks);
    if (state.pickWeeks) {
      setView("calendar");
      showToast("点一门课，只重读它的周次");
    }
  });

/* ================================================================== PWA */

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {
      /* 注册失败不影响使用，比如某些内嵌浏览器不支持 */
    });
  });
}

let installPrompt = null;
const installBtn = $("btnInstall");

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  if (installBtn) {
    installBtn.hidden = false;
    installBtn.textContent = "一键安装到桌面";
  }
});

/** 不管浏览器支不支持一键安装，点了都要给出"怎么装"的说明 */
function showInstallHelp() {
  const url = location.origin + location.pathname;
  const ua = navigator.userAgent;
  const android = /Android/i.test(ua);
  const ios = /iPad|iPhone|iPod/.test(ua) && !window.MSStream;
  const body =
    '<p>装好之后，它会像普通 App 一样出现在<strong>手机主屏幕或电脑桌面</strong>，点图标直接进来，不用再输网址。</p>' +
    '<div class="install-steps">' +
    (ios
      ? '<p><b>你的 iPhone / iPad：</b>用 Safari 打开本页 → 点底部「分享」按钮 → 选「添加到主屏幕」。</p>'
      : android
        ? '<p><b>你的安卓手机：</b>点右上角「⋮」菜单 → 选「安装应用」或「添加到主屏幕」。</p>'
        : '<p><b>你的电脑：</b>点浏览器地址栏右侧的「安装」小图标；或者打开浏览器菜单（⋮）→「安装随身记」/「创建快捷方式」。</p>') +
    (android || ios
      ? ""
      : '<p style="color:#7a8a80">手机上装：用手机相机扫描下面的二维码打开本页，再按上面的方法添加到主屏幕。</p>') +
    "</div>" +
    '<div class="install-qr"><img src="./icons/qr.png" alt="扫码在手机上打开" /></div>' +
    '<p class="install-url">' + url + "</p>";
  showDialog("把这个应用装到手机上 / 电脑上", body, [
    { label: "知道了", primary: true, close: true },
    {
      label: "复制网址",
      close: false,
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(url);
          showToast("网址已复制，发给手机或同学都能打开");
        } catch (e) {
          showToast("复制失败，手动选中下面的网址复制吧");
        }
      },
    },
  ]);
}

if (installBtn) {
  installBtn.addEventListener("click", async () => {
    if (!installPrompt) {
      showInstallHelp();
      return;
    }
    installPrompt.prompt();
    const choice = await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    installBtn.hidden = true;
    if (choice && choice.outcome === "accepted") {
      showToast("已经添加到桌面，下次点图标直接进来，不用再输网址。");
    } else {
      showInstallHelp();
    }
  });
}

window.addEventListener("appinstalled", () => {
  installBtn && (installBtn.hidden = true);
  installPrompt = null;
  showToast("安装成功。关掉浏览器也能收到课表和任务提醒（iOS 需要系统允许通知）。");
});

// iOS 没有 beforeinstallprompt，只能给一句"怎么装"
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
if (isIOS && !isStandalone) {
  const tip = $("iosTip");
  if (tip) tip.hidden = false;
}

// 离线提示
function syncOnline() {
  const bar = $("offlineBar");
  if (!bar) return;
  bar.hidden = navigator.onLine;
}
window.addEventListener("online", () => { syncOnline(); showToast("已恢复联网。"); });
window.addEventListener("offline", syncOnline);
syncOnline();

/* ---------------------------------------------------------------- AI Key 设置 */

function renderAiKeyState() {
  const box = $("aiKeyState");
  if (!box) return;
  const saved = (() => {
    try { return localStorage.getItem("aiKeyOverride") || ""; } catch (e) { return ""; }
  })();
  box.textContent = saved ? "识别：AI（用我的 Key " + saved.slice(0, 6) + "…）" : "识别：普通文字识别（未填 Key）";
}

function askAiKey() {
  const saved = (() => {
    try { return localStorage.getItem("aiKeyOverride") || ""; } catch (e) { return ""; }
  })();
  showDialog(
    "设置识别用的 AI Key",
    '<p>课表识别要用一个 AI 服务。默认走我们的代理；如果代理连不上，你可以填自己的 Key（只存在你这台设备上，不会上传）。</p>'
      + '<p style="color:#7a8a80;font-size:12.5px">KEY 在 DeepSeek 开放平台 → API keys 里创建，形如 sk-…</p>'
      + '<input id="aiKeyInput" class="ai-key-input" placeholder="sk-..." value="' + (saved ? saved : "") + '" />',
    [
      { label: "清空", close: false, onClick: () => {
          try { localStorage.removeItem("aiKeyOverride"); } catch (e) {}
          renderAiKeyState();
          $("dlg").hidden = true;
          showToast("已改回默认识别服务");
        } },
      { label: "保存", primary: true, close: false, onClick: () => {
          const v = ($("aiKeyInput") && $("aiKeyInput").value.trim()) || "";
          if (v && !/^sk-[A-Za-z0-9]{16,}$/.test(v)) { showToast("Key 长得不太对，应该以 sk- 开头"); return; }
          try {
            if (v) localStorage.setItem("aiKeyOverride", v);
            else localStorage.removeItem("aiKeyOverride");
          } catch (e) {}
          renderAiKeyState();
          $("dlg").hidden = true;
          showToast(v ? "已保存，识别会优先用你自己的 Key" : "已改回默认识别服务");
        } },
    ],
  );
}

$("btnAiKey") && $("btnAiKey").addEventListener("click", askAiKey);

/* ---------------------------------------------------------------- 课表上传入口 */

$("btnSyllabus").addEventListener("click", openSyllabusSheet);
$("syllabusStart") &&
  $("syllabusStart").addEventListener("change", (e) => {
    const v = String(e.target.value || "").trim();
    if (!v) return;
    const picked = new Date(v + "T00:00:00");
    if (isNaN(picked.getTime())) return;
    state.semester.firstWeekMonday = startOfDay(picked);
    state.week = Math.min(Math.max(weekOfDate(today(), state.semester), 1), state.semester.totalWeeks);
    writeStore();
    renderSyllabusTerm();
    renderHeader();
    renderGrid();
    renderNextStrip();
    if (state.account) pushAll();
    showToast("开学时间已更新为 " + formatDate(state.semester.firstWeekMonday));
  });
$("btnSyllabusEmpty").addEventListener("click", openSyllabusSheet);
$("btnCloseSyllabus").addEventListener("click", closeSyllabusSheet);
$("btnPickSyllabus").addEventListener("click", () => $("syllabusFile").click());
$("syllabusFile").addEventListener("change", (e) => handleSyllabusFile(e.target.files && e.target.files[0]));
$("btnAddRow").addEventListener("click", () => {
  syllabusRows.push({ name: "", weekday: 1, startPeriod: 1, endPeriod: 2, weeksText: "1-" + SEMESTER.totalWeeks, location: "" });
  renderSyllabusRows();
});
$("btnConfirmSyllabus").addEventListener("click", confirmSyllabus);
$("btnSampleCourses").addEventListener("click", loadSampleCourses);

$("syllabusSheet").addEventListener("click", (e) => {
  if (e.target === $("syllabusSheet")) closeSyllabusSheet();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("syllabusSheet").hidden) closeSyllabusSheet();
});

/* ================================================================== 到点提醒 */

const NOTIFY_KEY = "notifyLog";

function notifyLog() {
  try { return JSON.parse(localStorage.getItem(NOTIFY_KEY) || "{}"); } catch { return {}; }
}

function markNotified(id) {
  const log = notifyLog();
  log[id] = Date.now();
  // 只留最近 7 天，别把 localStorage 撑爆
  const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
  for (const k of Object.keys(log)) if (log[k] < cutoff) delete log[k];
  localStorage.setItem(NOTIFY_KEY, JSON.stringify(log));
}

function alreadyNotified(id) {
  return !!notifyLog()[id];
}

async function showNotification(title, body, tag) {
  if (!("Notification" in window) || Notification.permission !== "granted") return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg && reg.showNotification) {
      await reg.showNotification(title, { body, tag, icon: "./icons/icon-192.png", badge: "./icons/icon-192.png" });
      return true;
    }
  } catch {}
  try {
    new Notification(title, { body, tag, icon: "./icons/icon-192.png" });
    return true;
  } catch {
    return false;
  }
}

/** 明天要做的事（按 dueAt 落在明天） */
function tomorrowTasks() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() + 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return state.tasks
    .filter((t) => !t.done)
    .filter((t) => {
      const d = new Date(t.dueAt);
      return d >= start && d < end;
    })
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
}

/** 22 点那条：明天要做什么 */
async function notifyTomorrow(force) {
  const key = "tomorrow:" + new Date().toISOString().slice(0, 10);
  if (!force && alreadyNotified(key)) return false;
  const list = tomorrowTasks();
  if (!list.length) return false;
  const lines = list.slice(0, 5).map((t) => "· " + minutesToTime(minutesOfDay(new Date(t.dueAt))) + " " + t.title + (t.place ? "（" + t.place + "）" : ""));
  if (list.length > 5) lines.push("…还有 " + (list.length - 5) + " 条");
  const ok = await showNotification("明天有 " + list.length + " 件事", lines.join("\n"), key);
  if (ok) markNotified(key);
  return ok;
}

/** 截止前 3 小时那条 */
async function notifyDueSoon() {
  const now = Date.now();
  let fired = 0;
  for (const t of state.tasks) {
    if (t.done) continue;
    const due = new Date(t.dueAt).getTime();
    const left = due - now;
    if (left <= 0 || left > 3 * 3600 * 1000) continue;
    const key = "due3h:" + t.id + ":" + t.dueAt;
    if (alreadyNotified(key)) continue;
    const ok = await showNotification(
      "3 小时内要交：" + t.title,
      minutesToTime(minutesOfDay(new Date(t.dueAt))) + " 截止" + (t.place ? " · " + t.place : ""),
      key,
    );
    if (ok) { markNotified(key); fired += 1; }
  }
  return fired;
}

/** 课前 20 分钟：这节课马上要开始了 */
async function notifyClassSoon() {
  const now = new Date();
  const week = weekOfDate(now, state.semester);
  const list = weekClassReminders(state.courses, week, state.semester, PERIODS, 20);
  let fired = 0;
  for (const item of list) {
    const passed = now.getTime() - item.remindAt.getTime();
    // 只提醒"刚到点"的那一次（循环每分钟跑一遍，允许 5 分钟容差）
    if (passed < 0 || passed > 5 * 60000) continue;
    const key = "class:" + item.key;
    if (alreadyNotified(key)) continue;
    // 已经开始上的课就不再提醒了
    const startAt = new Date(item.date + "T00:00:00");
    const hh = Number(item.startTime.slice(0, 2));
    const mm = Number(item.startTime.slice(3, 5));
    startAt.setHours(hh, mm, 0, 0);
    if (startAt.getTime() <= now.getTime()) continue;
    const ok = await showNotification(
      "20 分钟后上课：" + item.courseName,
      item.startTime + "–" + item.endTime + (item.location ? " · " + item.location : ""),
      key,
    );
    if (ok) { markNotified(key); fired += 1; }
  }
  return fired;
}

/** 每分钟来看一眼；页面开着就会准点弹，错过的话下次打开补发 */
function startReminderLoop() {
  const tick = async () => {
    if (!state.account) return;
    const now = new Date();
    if (now.getHours() === 22 && now.getMinutes() < 5) await notifyTomorrow(false);
    await notifyDueSoon();
    await notifyClassSoon();
  };
  tick();
  setInterval(tick, 60 * 1000);
}
