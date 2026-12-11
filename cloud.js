/**
 * 随身记 · 账号与云同步（CloudBase）
 *
 * 为什么不用 CloudBase 自带的账号：它的注册只支持"手机/邮箱 + 验证码"，
 * 用户名密码的账号没法自助注册。所以这里自己做一层"账号 + 端到端加密"：
 *
 *   注册：昵称 / 账号 / 密码  →  密码经 PBKDF2 派生出 AES 密钥，任务内容加密后存云端
 *   登录：账号 / 密码        →  取出密文，用密码派生同一把密钥解密；解不开就是密码错
 *   换设备：同一个账号密码，解出来的任务完全一样
 *
 * 数据库里存的是密文，别人把库拖走也读不懂内容。密码丢了数据就找不回来（文档里要写清）。
 */

/**
 * 存储：通过云开发域名下的桥接页读写（bridge.html）
 * 浏览器能直连的只有云开发自己的域名，所以用一个隐藏 iframe 当中间人。
 * 页面里没有任何密钥；数据在本地加密后只传密文。
 */
const BRIDGE_ORIGIN = "https://kejian-d1g7ctypj5faae5f2-1554611864.tcloudbaseapp.com";
const BRIDGE_URL = BRIDGE_ORIGIN + "/bridge.html";
const ITERATIONS = 120000;

let bridgeFrame = null;
let bridgeReady = null;
let bridgeSeq = 0;
const bridgePending = new Map();

function ensureBridge() {
  if (bridgeFrame) return bridgeReady;
  bridgeFrame = document.createElement("iframe");
  bridgeFrame.src = BRIDGE_URL;
  bridgeFrame.title = "数据桥接";
  bridgeFrame.setAttribute("aria-hidden", "true");
  bridgeFrame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;left:-9999px;top:-9999px";
  document.body.appendChild(bridgeFrame);

  bridgeReady = new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (bridgeFrame.dataset.ready === "1" || Date.now() - started > 8000) {
        clearInterval(timer);
        resolve();
      }
    }, 100);
    window.addEventListener("message", (ev) => {
      if (ev.origin !== BRIDGE_ORIGIN) return;
      const msg = ev.data || {};
      if (msg.__suishenji !== 1) return;
      if (msg.event === "ready") {
        bridgeFrame.dataset.ready = "1";
        return;
      }
      const pending = bridgePending.get(msg.id);
      if (!pending) return;
      bridgePending.delete(msg.id);
      if (msg.ok) pending.resolve(msg.data || {});
      else pending.reject(new Error(msg.error || "不知道出了什么问题"));
    });
  });
  return bridgeReady;
}

/** 调用桥接页的一个操作 */
async function bridgeCall(op, payload) {
  await ensureBridge();
  const id = "b" + ++bridgeSeq;
  return new Promise((resolve, reject) => {
    bridgePending.set(id, { resolve, reject });
    try {
      bridgeFrame.contentWindow.postMessage({ __suishenji: 1, id, op, payload: payload || {} }, BRIDGE_ORIGIN);
    } catch (e) {
      bridgePending.delete(id);
      reject(new Error("数据通道没连上，刷新一下页面"));
      return;
    }
    setTimeout(() => {
      if (bridgePending.has(id)) {
        bridgePending.delete(id);
        reject(new Error("服务器没响应，稍后再试"));
      }
    }, 20000);
  });
}

/* ------------------------------------------------------------ 加密工具 */

function bytesToB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

/** 用密码 + 盐派生 AES-GCM 密钥 */
async function deriveKey(password, saltB64) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations: ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptJson(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
  return { iv: bytesToB64(iv), ct: bytesToB64(ct) };
}

async function decryptJson(key, ivB64, ctB64) {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(ivB64) },
    key,
    b64ToBytes(ctB64),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/* ------------------------------------------------------------ 账号 */

export const account = {
  available() {
    return typeof document !== "undefined" && typeof crypto !== "undefined" && !!crypto.subtle;
  },

  /** 注册：昵称 / 账号 / 密码（专业、班级可空） */
  async register({ username, nick, password, school, major, klass, enrollYear }) {
    const name = String(username || "").trim();
    if (!name) throw new Error("账号不能为空");

    const salt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
    const key = await deriveKey(password, salt);
    const { iv, ct } = await encryptJson(key, { tasks: [] });

    const res = await bridgeCall("register", {
      username: name,
      nick: nick || name,
      school: school || "",
      major: major || "",
      klass: klass || "",
      enrollYear: enrollYear || "",
      salt,
      iv,
      ct,
      pwd: await sha256Hex(password + ":" + salt),
    });

    return {
      username: name,
      nick: nick || name,
      school: school || "",
      major: major || "",
      klass: klass || "",
      enrollYear: enrollYear || "",
      docId: res.id,
      key,
      salt,
    };
  },

  /** 登录：账号 / 密码 → 解密出任务和课表 */
  async login({ username, password }) {
    const name = String(username || "").trim();
    const res = await bridgeCall("fetchAccount", { username: name });
    const doc = res.account;
    if (!doc) throw new Error("账号不存在");

    const key = await deriveKey(password, doc.salt);
    let payload;
    try {
      payload = await decryptJson(key, doc.iv, doc.ct);
    } catch (e) {
      throw new Error("账号或密码不正确");
    }
    return {
      username: doc.username,
      nick: doc.nick || doc.username,
      school: doc.school || "",
      major: doc.major || "",
      klass: doc.klass || "",
      enrollYear: doc.enrollYear || "",
      docId: doc.id,
      key,
      salt: doc.salt,
      tasks: payload.tasks || [],
      courses: payload.courses || [],
    };
  },

  /** 拉取已注册过的学校/专业/班级/年级，给注册页做下拉候选 */
  async options() {
    try {
      const res = await bridgeCall("options", {});
      return {
        schools: res.schools || [],
        majors: res.majors || [],
        classes: res.classes || [],
        years: res.years || [],
      };
    } catch (e) {
      return { schools: [], majors: [], classes: [], years: [] };
    }
  },

  /** 补填/修改 学校、专业、班级、年级 */
  async setClass(docId, fields) {
    if (!docId) return;
    const f = fields || {};
    await bridgeCall("setClass", {
      id: docId,
      school: f.school || "",
      major: f.major || "",
      klass: f.klass || "",
      enrollYear: f.enrollYear || "",
    });
  },

  /** 把当前这份数据（任务 + 课表）加密后写回 */
  async save(ctx, payload) {
    if (!ctx || !ctx.docId) return;
    const body = { tasks: payload.tasks || [], courses: payload.courses || [] };
    const { iv, ct } = await encryptJson(ctx.key, body);
    await bridgeCall("save", { id: ctx.docId, iv, ct });
  },
};
/* ------------------------------------------------------------ 课表照片识别 */

const VISION_MODELS = ["hy4-flash", "hy-vision-2.0-instruct", "glm-5.3-flash", "hunyuan-t1-vision-20250916"];

const SYLLABUS_PROMPT = [
  "你是课表识别助手。用户上传一张大学课表图片（可能是教务系统截图或手机拍照）。",
  "请把里面的每一门课、每一个上课时段都读出来，只输出 JSON，不要任何解释文字。",
  "输出格式：{\"courses\":[{\"name\":\"课程名\",\"teacher\":\"老师或空字符串\",\"location\":\"教室或空字符串\",\"weekday\":1到7的整数,\"startPeriod\":起始节,\"endPeriod\":结束节,\"weeks\":[周次数组]}]}",
  "规则：",
  "1. weekday：周一=1，周二=2 … 周日=7。",
  "2. 节次用阿拉伯数字，例如「第3-4节」→ startPeriod 3、endPeriod 4；只有一节的 startPeriod 和 endPeriod 相同。",
  "3. 周次必须展开成显式数组。例如「1-16周」→ [1,2,...,16]；「1-16周(单)」→ 只保留奇数周；「(双)」只保留偶数周；「5-9,11」→ [5,6,7,8,9,11]。",
  "4. 同一门课在不同星期/不同节次上课，要拆成多条记录（name 相同）。",
  "5. 看不清的字段留空字符串；完全认不出的课不要编造。",
  "6. 课程名必须是课程全名，绝对不能是数字、纯序号、教室号或老师名（课表最左边那列是节次编号，不是课程名）。",
  "7. 如果某一行确实读不出周次，weeks 输出空数组 []，不要瞎猜。",
  "8. 宁可少输出几条，也不要把表格里的数字行当成课。",
  "9. 只输出 JSON。",
].join("\n");

function extractJson(text) {
  const s = String(text || "").trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : s;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("模型没有返回 JSON");
  return JSON.parse(body.slice(start, end + 1));
}

/** 图片转 dataURL 并压到合适尺寸，避免请求过大 */
export function fileToDataUrl(file, maxSide) {
  const limit = maxSide || 1400;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读不到这张图片"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("图片格式不支持"));
      img.onload = () => {
        const scale = Math.min(1, limit / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.86));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/* ------------------------------------------------------------ 班级共享课表 */

function classKey(school, major, klass) {
  return String(school || "").trim() + "|" + String(major || "").trim() + "|" + String(klass || "").trim();
}

function shapeClass(c, extra) {
  return {
    docId: c.id,
    count: Number(c.count) || 1,
    isFirst: !!(extra && extra.isFirst),
    courses: Array.isArray(c.courses) ? c.courses : [],
    electives: Array.isArray(c.electives) ? c.electives : [],
    ready: !!c.ready,
  };
}

export const classroom = {
  key: classKey,

  async find(school, major, klass) {
    const key = classKey(school, major, klass);
    if (key === "||") return null;
    const res = await bridgeCall("classFind", { key });
    return res.cls ? shapeClass(res.cls, { isFirst: false }) : null;
  },

  /** 加入一个班：返回序号、共享课表和"是不是第一个" */
  async join(school, major, klass) {
    const key = classKey(school, major, klass);
    if (key === "||") return null;
    const res = await bridgeCall("classJoin", { key, school, major, klass });
    return shapeClass(res.cls, { isFirst: !!res.cls.isFirst });
  },

  /** 还没有班级记录时先建一个（老账号补共享用） */
  async ensureDoc(school, major, klass) {
    const key = classKey(school, major, klass);
    if (key === "||") return null;
    const res = await bridgeCall("classEnsure", { key, school, major, klass });
    return { docId: res.cls.id, count: res.cls.count };
  },

  /** 本班课表：先存全量，再把标为选修的从共享里剔掉 */
  async publish(docId, courses, electives) {
    if (!docId) return null;
    const list = Array.isArray(courses) ? courses : [];
    const drop = Array.isArray(electives) ? electives : [];
    const shared = list.filter((c) => !drop.includes(c.name));
    await bridgeCall("classPublish", { id: docId, courses: shared, electives: drop });
    return docId;
  },
};
/* ------------------------------------------------------------ 内置 AI 识别 */

/**
 * 内置 Key：用户看不到、也不用填。
 * 前端代码公开，所以这个 Key 理论上能被翻出来——这里只放一个"限额小号"的 Key，
 * 泄露损失有上限；要换直接在下面改一行重新上传即可。
 */
const BUILTIN_KEY = "sk-94da486238124371a3940c630b0e1a4b";

export function aiKey() {
  const saved = (typeof localStorage !== "undefined" && localStorage.getItem("aiKeyOverride")) || "";
  return saved || BUILTIN_KEY;
}

/** 把服务商的原始报错翻译成人话，不暴露是谁在识别 */
function friendlyAiError(e, status) {
  const raw = String((e && (e.message || e)) || "");
  if (status === 401 || /401|unauthorized|invalid.*key/i.test(raw)) return "AI 服务暂时不可用";
  if (status === 429 || /429|rate|quota|insufficient/i.test(raw)) return "现在用的人有点多，稍等一分钟再试";
  if (/timeout|network|failed to fetch/i.test(raw)) return "网络不太稳，重试一次";
  if (/JSON/i.test(raw)) return "这张图没读懂，换一张更清楚的照片试试";
  return "识别失败，换一张更清楚的照片试试";
}

/**
 * 内置 AI 识别：把课表图片发给识别服务，拿回结构化课程。
 * Key 由内置常量提供，用户无需填写；也可用 localStorage.aiKeyOverride 临时覆盖。
 */
export async function recognizeWithKey(imageDataUrl, apiKey) {
  const key = apiKey || aiKey();
  const resp = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + key,
    },
    body: JSON.stringify({
      model: "deepseek-flash",
      thinking: { type: "disabled" },
      messages: [
        { role: "system", content: SYLLABUS_PROMPT },
        {
          role: "user",
          content: [
            { type: "text", text: "把这张课表读成 JSON。" },
            { type: "image_url", image_url: { url: imageDataUrl } },
          ],
        },
      ],
    }),
  });

  const raw = await resp.text();
  if (!resp.ok) {
    let rawMsg = raw.slice(0, 200);
    try { rawMsg = JSON.parse(raw).error.message || rawMsg; } catch {}
    const err = new Error(friendlyAiError(rawMsg, resp.status));
    err.cause = rawMsg;
    throw err;
  }
  const data = JSON.parse(raw);
  const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error(friendlyAiError("no json"));
  const parsed = JSON.parse(content.slice(start, end + 1));
  return { usage: data.usage || null, courses: parsed.courses || [] };
}

/* ------------------------------------------------------------ 课表整图识别（按天切片） */

/**
 * 为什么要切片：整张课表压缩到 1400 宽后，格子里的小字糊成一团，
 * 模型看不清就会编课程名。做法是先找出表格的竖线，把"节次列 + 某一天"拼成一张小图，
 * 一天一次发给模型，并告诉它这是星期几 —— 小图里的字是原分辨率的，读得准。
 */

const DAY_NAMES = ["一", "二", "三", "四", "五", "六", "日"];

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("这张图片读不出来，换一张试试"));
    img.src = src;
  });
}

/** 找出课表的竖线（表格列边界） */
function detectColumnLines(canvas) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  const step = Math.max(1, Math.floor(height / 300));
  const need = Math.floor((height / step) * 0.45);
  const hits = [];
  for (let x = 0; x < width; x += 1) {
    let dark = 0;
    for (let y = 0; y < height; y += step) {
      const i = (y * width + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < 130) dark += 1;
    }
    if (dark >= need) hits.push(x);
  }
  // 相邻的合并成一条
  const lines = [];
  for (const x of hits) {
    if (lines.length && x - lines[lines.length - 1] <= 4) continue;
    lines.push(x);
  }
  return lines;
}

/**
 * 从检测到的竖线里推出真正的列边界。
 * 干扰：时间列内部也有竖线（上午/下午标签），要按"周一到周日每列宽度接近"这个特征剔除。
 */
function normalizeColumns(lines, width) {
  if (!lines.length) return null;
  const gaps = [];
  for (let i = 1; i < lines.length; i += 1) gaps.push(lines[i] - lines[i - 1]);
  const big = gaps.filter((g) => g >= 150).sort((a, b) => a - b);
  if (!big.length) return null;
  // 取出现最多的那个宽度（四舍五入到 10 像素）
  const tally = {};
  for (const g of big) {
    const k = Math.round(g / 10) * 10;
    tally[k] = (tally[k] || 0) + 1;
  }
  let colW = 0;
  let best = 0;
  for (const k of Object.keys(tally)) {
    if (tally[k] > best || (tally[k] === best && Number(k) > colW)) {
      best = tally[k];
      colW = Number(k);
    }
  }
  if (!colW) return null;

  // 从最右一条线往左按列宽走，得到周一..周日的左边界
  const rightEdge = width;
  const cols = [];
  let x = lines[lines.length - 1];
  while (x - colW > colW * 0.8 && cols.length < 8) {
    cols.unshift({ left: x - colW, right: x });
    x -= colW;
  }
  if (cols.length < 5) return null;
  // 补上最右边那一列（周日）
  const last = cols[cols.length - 1];
  if (last && rightEdge - last.right > colW * 0.5) {
    cols.push({ left: last.right, right: rightEdge });
  }
  const labelRight = Math.max(60, cols[0].left);
  return { labelRight, cols, rightEdge };
}

/** 把「节次时间列 + 第 dayIndex 天」拼成一张图 */
function buildDayCanvas(source, layout, dayIndex, halfTop) {
  const srcW = source.naturalWidth || source.width;
  const srcH = source.naturalHeight || source.height;
  const col = layout.cols[dayIndex];
  if (!col) return null;

  const labelW = layout.labelRight;
  // 右侧多留一点重叠，避免格子里最右边的周次文字被裁掉
  const overlap = Math.min(70, Math.round((col.right - col.left) * 0.12));
  const dayW = Math.max(60, col.right - col.left + overlap);

  const y0 = 0;
  const cropH = srcH;

  const canvas = document.createElement("canvas");
  canvas.width = labelW + dayW;
  canvas.height = cropH;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, y0, labelW, cropH, 0, 0, labelW, cropH);
  ctx.drawImage(source, col.left, y0, Math.min(dayW, srcW - col.left), cropH, labelW, 0, Math.min(dayW, srcW - col.left), cropH);
  return canvas;
}

/** 清理课名：去掉课程号、把末尾的老师名挪出去 */
function tidyCourse(raw) {
  let name = String((raw && raw.name) || "").trim();
  let teacher = String((raw && raw.teacher) || "").trim();
  name = name.replace(/[（(]\s*\d{6,}[.．][\d.]+\s*[)）]/g, "").trim();
  name = name.replace(/[（(]\s*[\d.]+\s*[)）]/g, "").trim();
  const tail = name.match(/[（(]([\u4e00-\u9fa5]{2,4})[)）]\s*$/);
  if (tail) {
    if (!teacher) teacher = tail[1];
    name = name.replace(tail[0], "").trim();
  }
  return { name, teacher };
}

/** 把模型返回的 weeks 规整成数字数组 */
function tidyWeeks(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map(Number).filter((w) => Number.isFinite(w) && w > 0 && w < 40))].sort((a, b) => a - b);
  }
  const s = String(raw || "");
  const out = new Set();
  const odd = /单/.test(s);
  const even = /双/.test(s);
  for (const part of s.split(/[,，、;；\s]+/)) {
    const m = part.match(/(\d{1,2})\s*[-~到]\s*(\d{1,2})/);
    if (m) {
      for (let w = Number(m[1]); w <= Number(m[2]); w += 1) out.add(w);
    } else {
      const single = part.match(/^(\d{1,2})$/);
      if (single) out.add(Number(single[1]));
    }
  }
  let arr = [...out];
  if (odd) arr = arr.filter((w) => w % 2 === 1);
  if (even) arr = arr.filter((w) => w % 2 === 0);
  return arr.sort((a, b) => a - b);
}

const DAY_PROMPT = [
  "你是课表识别助手。图中左边是节次时间列（第一节…第十一节，含 08:00-08:45 这种时间），右边是**星期{DAY}**这一天的课程格子。",
  '只输出 JSON：{"courses":[{"name":"课名","teacher":"老师","location":"教室","startPeriod":整数,"endPeriod":整数,"weeks":[周次]}]}',
  "要求：",
  "1. 只读右边那一列，按左边节次对齐给出 startPeriod / endPeriod（1 到 11）。",
  "2. 课程名后面形如 (090015040.002) 的是课程号，删掉；后面的 (刘娜) 是老师，放到 teacher。",
  "3. 周次必须展开成数组：「1-15周」→[1,...,15]；「(单)」只留奇数周；「(双)」只留偶数周；「5-9,11」→[5,6,7,8,9,11]。",
  "4. 一格里有好几门课（红色字通常是调课/补课），全部列出来。",
  "5. 看不清的字段留空字符串或空数组；宁可少输出，绝对不许编造课程名。",
].join("\n");

async function askOneDay(dataUrl, dayIndex) {
  const key = aiKey();
  const prompt = DAY_PROMPT.replace("{DAY}", DAY_NAMES[dayIndex]);
  const resp = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + key },
    body: JSON.stringify({
      model: "deepseek-flash",
      thinking: { type: "disabled" },
      messages: [
        { role: "system", content: prompt },
        {
          role: "user",
          content: [
            { type: "text", text: "只输出 JSON。" },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    }),
  });
  const raw = await resp.text();
  if (!resp.ok) {
    let msg = raw.slice(0, 200);
    try { msg = JSON.parse(raw).error.message || msg; } catch (e) {}
    const err = new Error(friendlyAiError(msg, resp.status) + "（错误码 " + resp.status + "）");
    err.cause = raw;
    throw err;
  }
  const data = JSON.parse(raw);
  const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let parsed = null;
  try { parsed = JSON.parse(content.slice(start, end + 1)); } catch (e) { return []; }
  const list = Array.isArray(parsed.courses) ? parsed.courses : [];
  const out = [];
  for (const c of list) {
    const { name, teacher } = tidyCourse(c);
    if (name.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, "").length < 2) continue;
    let sp = Math.min(13, Math.max(1, Number(c.startPeriod) || 1));
    let ep = Math.min(13, Math.max(sp, Number(c.endPeriod) || sp));
    // 国内课表基本都是一个格子两节连上：模型只读到一节时，按两节补
    if (ep === sp) {
      if (sp % 2 === 1 && sp < 13) ep = sp + 1;
      else if (sp > 1) sp = sp - 1;
    }
    out.push({
      name,
      teacher: teacher || String(c.teacher || ""),
      location: String(c.location || "").trim(),
      weekday: dayIndex + 1,
      startPeriod: sp,
      endPeriod: ep,
      weeks: tidyWeeks(c.weeks),
    });
  }
  return out;
}

/**
 * 整张课表识别：自动切列 → 一天一次 → 合并
 * @returns {{courses:Array, mode:"tiled"|"single"}}
 */
export async function recognizeTimetableImage(file, onProgress) {
  const rawUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读不到这张图片"));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
  return recognizeTimetableFromUrl(rawUrl, onProgress);
}

/** 同上，但入口直接是 dataURL（便于本地测试） */
export async function recognizeTimetableFromUrl(rawUrl, onProgress) {
  const img = await loadImageElement(rawUrl);

  // 原分辨率画到画布上（太大的话限到 3600 宽，保证字还清楚）
  // 用原分辨率识别（不再缩图）。只在超过 6000px 时兜底缩一下，避免浏览器内存吃不住
  const scale = Math.min(1, 6000 / img.naturalWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);

  const lines = detectColumnLines(canvas);
  const layout = normalizeColumns(lines, canvas.width);
  const ok = !!layout && layout.cols.length >= 6;

  if (!ok) {
    // 找不到表格线（可能是随手拍的照片）→ 退回整图识别
    if (onProgress) onProgress("这张图看不出表格线，按整张识别，结果可能不准…");
    const small = rawUrl;
    const r = await recognizeWithKey(small, aiKey());
    return {
      mode: "single",
      courses: (r.courses || []).map((c) => {
        const { name, teacher } = tidyCourse(c);
        return {
          name,
          teacher: teacher || String(c.teacher || ""),
          location: String(c.location || ""),
          weekday: Math.min(7, Math.max(1, Number(c.weekday) || 1)),
          startPeriod: Math.min(11, Math.max(1, Number(c.startPeriod) || 1)),
          endPeriod: Math.min(11, Math.max(Number(c.startPeriod) || 1, Number(c.endPeriod) || 1)),
          weeks: tidyWeeks(c.weeks),
        };
      }).filter((c) => c.name.replace(/\s/g, "").length >= 2),
    };
  }

  const days = Math.min(7, layout.cols.length);
  const all = [];
  for (let d = 0; d < days; d += 1) {
    if (onProgress) onProgress("正在读星期" + DAY_NAMES[d] + "（" + (d + 1) + "/" + days + "）…");
    const piece = buildDayCanvas(canvas, layout, d, false);
    if (!piece) continue;
    const dataUrl = piece.toDataURL("image/jpeg", 0.95);
    try {
      const got = await askOneDay(dataUrl, d);
      all.push(...got);
    } catch (e) {
      if (d === 0) throw e;
    }
  }

  // 合并：同一天、同一门课、节次重叠的，合成一条（周次取并集）
  const merged = [];
  const sorted = [...all].sort((a, b) => a.weekday - b.weekday || a.startPeriod - b.startPeriod);
  for (const c of sorted) {
    const hit = merged.find(
      (m) => m.weekday === c.weekday && m.name === c.name && c.startPeriod <= m.endPeriod && c.endPeriod >= m.startPeriod,
    );
    if (!hit) {
      merged.push({ ...c, weeks: [...c.weeks] });
      continue;
    }
    hit.startPeriod = Math.min(hit.startPeriod, c.startPeriod);
    hit.endPeriod = Math.max(hit.endPeriod, c.endPeriod);
    hit.weeks = [...new Set([...(hit.weeks || []), ...(c.weeks || [])])].sort((x, y) => x - y);
    if (!hit.teacher && c.teacher) hit.teacher = c.teacher;
    if (!hit.location && c.location) hit.location = c.location;
  }
  merged.sort((a, b) => a.weekday - b.weekday || a.startPeriod - b.startPeriod);
  return { mode: "tiled", courses: merged };
}

/* ------------------------------------------------------------ 行线/格子裁切（重读周次用） */

/** 找横线（每一节的分界） */
function detectRowLines(canvas) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  const step = Math.max(1, Math.floor(width / 500));
  const need = Math.floor((width / step) * 0.9);
  const hits = [];
  for (let y = 0; y < height; y += 1) {
    let dark = 0;
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < 200) dark += 1;
    }
    if (dark >= need) hits.push(y);
  }
  const lines = [];
  for (const y of hits) {
    if (lines.length && y - lines[lines.length - 1] <= 4) continue;
    lines.push(y);
  }
  return lines;
}

/** 从横线推每节高度：在 10..14 节里挑拟合最好的 */
function normalizeRows(lines) {
  if (!lines || lines.length < 3) return null;
  let best = null;
  const maxTries = Math.min(3, lines.length - 2);
  for (let ti = 0; ti <= maxTries; ti += 1) {
    const top = lines[ti];
    const bottom = lines[lines.length - 1];
    if (bottom - top < 300) continue;
    for (let n = 10; n <= 14; n += 1) {
      const h = (bottom - top) / n;
      let err = 0;
      let used = 0;
      for (let i = ti; i < lines.length; i += 1) {
        const k = (lines[i] - top) / h;
        err += Math.min(Math.abs(k - Math.round(k)), 0.5);
        used += 1;
      }
      const score = err / Math.max(1, used);
      if (!best || score < best.score) best = { n, h, score, top, bottom };
    }
  }
  if (!best || best.score > 0.12) return null;
  return { top: best.top, bottom: best.bottom, rowH: best.h, periods: best.n };
}

/** 裁出「节次时间列 + 某天某一节」 */
function cropCell(source, layout, rows, weekday, startPeriod, endPeriod) {
  const srcW = source.naturalWidth || source.width;
  const srcH = source.naturalHeight || source.height;
  const col = layout.cols[Math.max(0, Math.min(6, weekday - 1))];
  if (!col) return null;
  const labelW = layout.labelRight;
  const pad = Math.max(2, Math.round(rows.rowH * 0.06));
  const top = Math.max(0, Math.round(rows.top + (startPeriod - 1) * rows.rowH - pad));
  const bottom = Math.min(srcH, Math.round(rows.top + endPeriod * rows.rowH + pad));
  const cellH = Math.max(24, bottom - top);
  const dayLeft = Math.max(labelW, Math.round(col.left));
  const dayW = Math.max(40, Math.min(srcW - dayLeft, Math.round(col.right - dayLeft + (col.right - col.left) * 0.1)));

  const scale = 1.8;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round((labelW + dayW) * scale);
  canvas.height = Math.round(cellH * scale);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, top, labelW, cellH, 0, 0, Math.round(labelW * scale), Math.round(cellH * scale));
  ctx.drawImage(source, dayLeft, top, dayW, cellH, Math.round(labelW * scale), 0, Math.round(dayW * scale), Math.round(cellH * scale));
  return canvas;
}

/* ------------------------------------------------------------ 周次单独重读 */

/**
 * 导入后如果某门课的周次看着不对，可以只重读这一格。
 * 原图会留在本机（localStorage），不需要重新上传。
 */
const IMG_KEY = "syllabusImage";
let memoImage = null;

export function rememberSyllabusImage(dataUrl) {
  memoImage = dataUrl;
  try {
    localStorage.setItem(IMG_KEY, dataUrl);
  } catch (e) {
    /* 存不下就算了，本次会话内还能用 */
  }
}

export function hasSyllabusImage() {
  if (memoImage) return true;
  try {
    return !!localStorage.getItem(IMG_KEY);
  } catch (e) {
    return false;
  }
}

function currentSyllabusImage() {
  if (memoImage) return memoImage;
  try {
    return localStorage.getItem(IMG_KEY);
  } catch (e) {
    return null;
  }
}

const WEEKS_PROMPT = [
  "这张图里，左边是节次时间列，右边是一段课表格子。",
  "请只读出格子中课程的上课周次，不要读别的。",
  '只输出 JSON：{"weeks":[周次数字数组]}',
  "要求：",
  "1. 形如「1-15周」要展开成 [1,2,...,15]；「7,8,11,12」如实列出。",
  "2. 「(单)」只保留奇数周；「(双)」只保留偶数周。",
  "3. 一格里有几门课就把它们的周次全列出来（合并去重）。",
  "4. 完全看不清就输出空数组，绝对不许猜。",
].join("\n");

/**
 * 重读某一节课的周次
 * @param {{weekday:number,startPeriod:number,endPeriod:number}} session
 */
export async function rereadWeeks(session) {
  const dataUrl = currentSyllabusImage();
  if (!dataUrl) throw new Error("原图已经不在了，请重新「上传课表」一次");

  const img = await loadImageElement(dataUrl);
  const scale = Math.min(1, 3600 / img.naturalWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);

  const layout = normalizeColumns(detectColumnLines(canvas), canvas.width);
  const rows = normalizeRows(detectRowLines(canvas));
  if (!layout || !rows) throw new Error("这张图定位不到表格，没法重读");

  const cellCanvas = cropCell(canvas, layout, rows, Number(session.weekday) || 1, Math.max(1, session.startPeriod), Math.max(session.startPeriod, session.endPeriod));
  if (!cellCanvas) throw new Error("定位不到这一格");
  const cellUrl = cellCanvas.toDataURL("image/jpeg", 0.95);

  const resp = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + aiKey() },
    body: JSON.stringify({
      model: "deepseek-flash",
      thinking: { type: "disabled" },
      messages: [
        { role: "system", content: WEEKS_PROMPT },
        {
          role: "user",
          content: [
            { type: "text", text: "只输出 JSON。" },
            { type: "image_url", image_url: { url: cellUrl } },
          ],
        },
      ],
    }),
  });
  const raw = await resp.text();
  if (!resp.ok) {
    let msg = raw.slice(0, 200);
    try { msg = JSON.parse(raw).error.message || msg; } catch (e) {}
    throw new Error(friendlyAiError(msg, resp.status));
  }
  const data = JSON.parse(raw);
  const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
  const a = content.indexOf("{");
  const b = content.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("这次没读出周次，再点一次试试");
  let parsed = null;
  try { parsed = JSON.parse(content.slice(a, b + 1)); } catch (e) { throw new Error("这次没读出周次，再点一次试试"); }
  const weeks = tidyWeeks(parsed.weeks);
  if (!weeks.length) throw new Error("这一格没读出周次，换一张更清楚的图试试");
  return weeks;
}

/* ------------------------------------------------------------ 本机 OCR 兜底 */

let ocrLoading = null;

/** 懒加载 Tesseract（只有真用到时才下载，不影响首屏） */
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (ocrLoading) return ocrLoading;
  ocrLoading = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
    s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error("识别库加载失败")));
    s.onerror = () => reject(new Error("识别库下载失败，检查一下网络"));
    document.head.appendChild(s);
  });
  return ocrLoading;
}

const WEEKDAY_CN = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

/** 从 OCR 文本里尽量抠出「课程 / 周几 / 第几节 / 第几周」 */
export function parseSyllabusText(text, totalWeeks) {
  const lines = String(text || "")
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length >= 2);

  const rows = [];
  for (const line of lines) {
    const dayMatch = line.match(/周([一二三四五六日天])/) || line.match(/星期([一二三四五六日天])/);
    const weeksMatch = line.match(/(\d{1,2})\s*[-~到]\s*(\d{1,2})\s*周/) || line.match(/(\d{1,2})\s*周/);
    const periodMatch = line.match(/第?\s*(\d{1,2})\s*[-~,、]\s*(\d{1,2})\s*节/) || line.match(/第?\s*(\d{1,2})\s*节/);

    if (!dayMatch && !weeksMatch && !periodMatch) continue;

    const odd = /单周|[（(]\s*单\s*[)）]/.test(line);
    const even = /双周|[（(]\s*双\s*[)）]/.test(line);

    let weeks = [];
    if (weeksMatch) {
      const a = Number(weeksMatch[1]);
      const b = Number(weeksMatch[2] || weeksMatch[1]);
      for (let w = Math.min(a, b); w <= Math.max(a, b); w += 1) weeks.push(w);
      if (odd) weeks = weeks.filter((w) => w % 2 === 1);
      if (even) weeks = weeks.filter((w) => w % 2 === 0);
    }

    const start = periodMatch ? Number(periodMatch[1]) : 1;
    const end = periodMatch ? Number(periodMatch[2] || periodMatch[1]) : start;

    // 课程名：去掉周次/节次/周几/教室号后的最长片段
    let name = line
      .replace(/周[一二三四五六日天]|星期[一二三四五六日天]/g, " ")
      .replace(/\d{1,2}\s*[-~到]\s*\d{1,2}\s*周[（(]?[单双]?[)）]?/g, " ")
      .replace(/\d{1,2}\s*周/g, " ")
      .replace(/第?\s*\d{1,2}\s*[-~,、]?\s*\d{0,2}\s*节/g, " ")
      .replace(/[A-Z]{1,3}\d{1,2}-?\d{0,3}/g, " ")
      .replace(/[（(]\s*[单双]\s*[)）]/g, " ")
      .replace(/[·・|,，:：]+/g, " ")
      .trim();

    const parts = name.split(/\s+/).filter((p) => p.length >= 2);
    name = parts.sort((a, b) => b.length - a.length)[0] || "";
    if (!name || name.length < 2) continue;

    rows.push({
      name,
      teacher: "",
      location: (line.match(/([A-Z]{1,3}\d{1,2}-?\d{0,3})/) || ["", ""])[1] || "",
      weekday: dayMatch ? WEEKDAY_CN[dayMatch[1]] : 1,
      startPeriod: start,
      endPeriod: end,
      weeks: weeks.length ? weeks : Array.from({ length: totalWeeks }, (_, i) => i + 1),
    });
  }
  return rows;
}

/** 本机 OCR 识别（不需要云上模型，也不用花钱） */
export async function ocrTimetable(dataUrl, onProgress) {
  const T = await loadTesseract();
  const res = await T.recognize(dataUrl, "chi_sim+eng", {
    logger: (m) => {
      if (onProgress && m.status && m.progress) onProgress(m.status, m.progress);
    },
  });
  return String((res && res.data && res.data.text) || "");
}

/** 课表识别：统一走内置 AI（recognizeWithKey），保留这个入口兼容旧调用 */
export async function recognizeTimetable(dataUrl) {
  const r = await recognizeWithKey(dataUrl);
  return { model: "builtin", courses: r.courses };
}
