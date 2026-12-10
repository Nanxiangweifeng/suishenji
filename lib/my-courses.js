/**
 * 你的课表数据
 *
 * 来源与规则（答辩会被问到）：
 * - 周次 / 星期 / 节次：以教务系统为准（学生课表 App 与它有出入时，以教务为准）
 * - 教室：教务系统
 * - 同一门课不同节次可以在不同教室，所以 location 允许写在 session 上
 */

export const PERIODS = [
  { index: 1, start: "08:00", end: "08:45" },
  { index: 2, start: "08:55", end: "09:40" },
  { index: 3, start: "10:00", end: "10:45" },
  { index: 4, start: "10:55", end: "11:40" },
  { index: 5, start: "13:00", end: "13:45" },
  { index: 6, start: "13:55", end: "14:40" },
  { index: 7, start: "15:00", end: "15:45" },
  { index: 8, start: "15:55", end: "16:40" },
  { index: 9, start: "16:55", end: "17:40" },
  { index: 10, start: "17:50", end: "18:35" },
  { index: 11, start: "19:10", end: "19:55" },
  { index: 12, start: "20:00", end: "20:45" },
  { index: 13, start: "20:50", end: "21:35" },
];

export const SEMESTER = {
  name: "2026 秋",
  firstWeekMonday: "2026-08-31",
  totalWeeks: 16,
};

const every = (from, to) => {
  const out = [];
  for (let w = from; w <= to; w += 1) out.push(w);
  return out;
};
const odd = (from, to) => every(from, to).filter((w) => w % 2 === 1);
const even = (from, to) => every(from, to).filter((w) => w % 2 === 0);

/**
 * sessions:
 *   weekday(1=周一) / startPeriod / endPeriod / weeks(实际上课的周号) / location(可选，覆盖课程默认教室)
 */
export const COURSES = [
  {
    id: "c01", name: "大学英语C（I）", teacher: "赵迪", credits: 4,
    location: "",
    note: "周一 1-2 在 T19-610；周四 5-6 在语音实验室 T19-423。周四按单双周拆成两段（5-15 单周 + 6-16 双周），合起来就是每周都有",
    sessions: [
      { weekday: 1, startPeriod: 1, endPeriod: 2, weeks: every(5, 16), location: "T19-610" },
      { weekday: 4, startPeriod: 5, endPeriod: 6, weeks: odd(5, 15), location: "T19-423（语音实验室19）" },
      { weekday: 4, startPeriod: 5, endPeriod: 6, weeks: even(6, 16), location: "T19-423（语音实验室19）" },
    ],
  },
  {
    id: "c02", name: "高等数学B（I）", teacher: "", credits: 0,
    location: "",
    note: "教务系统里这门课的教室被截掉了，补上后冲突提示会说出具体教室",
    sessions: [
      { weekday: 1, startPeriod: 3, endPeriod: 4, weeks: every(5, 16) },
      { weekday: 3, startPeriod: 1, endPeriod: 2, weeks: odd(5, 16) },
      { weekday: 4, startPeriod: 1, endPeriod: 2, weeks: every(5, 16) },
    ],
  },
  {
    id: "c03", name: "英语口语（一）", teacher: "JACQUES FRANCOIS ROUX", credits: 1,
    location: "T19-519",
    note: "",
    sessions: [{ weekday: 2, startPeriod: 1, endPeriod: 2, weeks: every(5, 16) }],
  },
  {
    id: "c04", name: "思想道德与法治", teacher: "", credits: 0,
    location: "",
    note: "",
    sessions: [
      { weekday: 2, startPeriod: 3, endPeriod: 4, weeks: every(5, 16) },
      { weekday: 5, startPeriod: 5, endPeriod: 6, weeks: every(5, 16) },
    ],
  },
  {
    id: "c05", name: "计算机科学导论", teacher: "", credits: 0,
    location: "",
    note: "",
    sessions: [{ weekday: 2, startPeriod: 5, endPeriod: 6, weeks: every(5, 16) }],
  },
  {
    id: "c06", name: "心理健康教育", teacher: "", credits: 0,
    location: "",
    note: "",
    sessions: [{ weekday: 2, startPeriod: 7, endPeriod: 8, weeks: even(6, 16) }],
  },
  {
    id: "c07", name: "人工智能导论", teacher: "吴菲菲", credits: 2,
    location: "T17-001",
    note: "",
    sessions: [{ weekday: 3, startPeriod: 3, endPeriod: 4, weeks: every(5, 16) }],
  },
  {
    id: "c08", name: "线性代数", teacher: "", credits: 0,
    location: "",
    note: "",
    sessions: [
      { weekday: 4, startPeriod: 3, endPeriod: 4, weeks: even(6, 16) },
      { weekday: 5, startPeriod: 1, endPeriod: 2, weeks: every(5, 16) },
    ],
  },
  {
    id: "c09", name: "大学体育（一）", teacher: "冯硕", credits: 1,
    location: "CUBA南侧-运动公园-篮球场1",
    note: "",
    sessions: [{ weekday: 5, startPeriod: 3, endPeriod: 4, weeks: every(5, 16) }],
  },
  {
    id: "c10", name: "形势与政策", teacher: "", credits: 0,
    location: "",
    note: "教务系统里高亮显示，可能是线上课，教室待确认",
    sessions: [{ weekday: 3, startPeriod: 9, endPeriod: 10, weeks: every(9, 12) }],
  },
  {
    id: "c11", name: "外教带你听热单：流行音乐英语与欧美文化（面授）", teacher: "LIAM JAMES O'BRIEN", credits: 1,
    location: "T06-101",
    note: "",
    sessions: [{ weekday: 4, startPeriod: 9, endPeriod: 10, weeks: every(5, 12) }],
  },
  {
    id: "c12", name: "大学生国家安全教育", teacher: "", credits: 0,
    location: "",
    note: "",
    sessions: [{ weekday: 3, startPeriod: 11, endPeriod: 12, weeks: every(13, 16) }],
  },
];
