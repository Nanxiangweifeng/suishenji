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
 * 存储：GitHub 数据仓库（只有密文，谁拿到也读不懂内容）
 * 每个账号一个 JSON 文件，路径用账号名的哈希，避免中文文件名。
 */
const GH_OWNER = "Nanxiangweifeng";
const GH_REPO = "suishenji-data";
const GH_BRANCH = "main";
const GH_TOKEN = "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";
const ITERATIONS = 120000;

const GH_CONTENTS = "https://api.github.com/repos/" + GH_OWNER + "/" + GH_REPO + "/contents";

function ghHeaders() {
  return {
    authorization: "Bearer " + GH_TOKEN,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
  };
}

function b64EncodeUnicode(str) {
  return btoa(unescape(encodeURIComponent(str)));
}

function b64DecodeUnicode(b64) {
  return decodeURIComponent(escape(atob(b64)));
}

/** 读一个 JSON；不存在返回 null */
async function ghGet(path) {
  let resp;
  try {
    resp = await fetch(GH_CONTENTS + "/" + path + "?ref=" + GH_BRANCH, { headers: ghHeaders(), cache: "no-store" });
  } catch (e) {
    throw new Error("连不上存储服务，检查一下网络");
  }
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error("读取失败（" + resp.status + "），稍后再试");
  const data = await resp.json();
  let json = null;
  try {
    json = JSON.parse(b64DecodeUnicode((data.content || "").replace(/\s/g, "")));
  } catch (e) {
    json = null;
  }
  return { json, sha: data.sha };
}

/** 写/更新一个 JSON，返回新的 sha */
async function ghPut(path, obj, sha, message) {
  const body = {
    message: message || ("更新 " + path),
    content: b64EncodeUnicode(JSON.stringify(obj, null, 2)),
    branch: GH_BRANCH,
  };
  if (sha) body.sha = sha;
  const resp = await fetch(GH_CONTENTS + "/" + path, {
    method: "PUT",
    headers: ghHeaders(),
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const t = await resp.text();
    let msg = "";
    try { msg = JSON.parse(t).message || ""; } catch (e) {}
    throw new Error("保存失败（" + resp.status + (msg ? "：" + msg : "") + "）");
  }
  const data = await resp.json();
  return (data.content && data.content.sha) || "";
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

const acctPath = async (username) => "accounts/" + (await sha256Hex(String(username || "").trim().toLowerCase())) + ".json";

export const account = {
  available() {
    return typeof fetch === "function" && typeof crypto !== "undefined" && !!crypto.subtle;
  },

  /** 注册：昵称 / 账号 / 密码（专业、班级可空） */
  async register({ username, nick, password, major, klass }) {
    const name = String(username || "").trim();
    if (!name) throw new Error("账号不能为空");

    const path = await acctPath(name);
    const exist = await ghGet(path);
    if (exist && exist.json) throw new Error("这个账号已经被注册了，换一个");

    const salt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
    const key = await deriveKey(password, salt);
    const { iv, ct } = await encryptJson(key, { tasks: [] });

    const rec = {
      username: name,
      nick: nick || name,
      major: major || "",
      klass: klass || "",
      salt,
      iv,
      ct,
      pwd: await sha256Hex(password + ":" + salt),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await ghPut(path, rec, exist && exist.sha, "注册：" + name);
    return { username: name, nick: rec.nick, major: rec.major, klass: rec.klass, docId: path, key, salt };
  },

  /** 登录：账号 / 密码 → 解密出任务和课表 */
  async login({ username, password }) {
    const name = String(username || "").trim();
    const path = await acctPath(name);
    const got = await ghGet(path);
    const doc = got && got.json;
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
      major: doc.major || "",
      klass: doc.klass || "",
      docId: path,
      key,
      salt: doc.salt,
      tasks: payload.tasks || [],
      courses: payload.courses || [],
    };
  },

  /** 补填/修改 专业和班级 */
  async setClass(docId, major, klass) {
    const got = await ghGet(docId);
    if (!got || !got.json) return;
    const rec = got.json;
    rec.major = String(major || "").trim();
    rec.klass = String(klass || "").trim();
    rec.updatedAt = Date.now();
    await ghPut(docId, rec, got.sha, "更新专业班级：" + rec.username);
  },

  /** 把当前这份数据（任务 + 课表）加密后写回 */
  async save(ctx, payload) {
    if (!ctx || !ctx.docId) return;
    const got = await ghGet(ctx.docId);
    if (!got || !got.json) throw new Error("账号数据不见了，重新登录试试");
    const rec = got.json;
    const body = { tasks: payload.tasks || [], courses: payload.courses || [] };
    const { iv, ct } = await encryptJson(ctx.key, body);
    rec.iv = iv;
    rec.ct = ct;
    rec.updatedAt = Date.now();
    await ghPut(ctx.docId, rec, got.sha, "同步数据");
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

function classKey(major, klass) {
  return String(major || "").trim() + "|" + String(klass || "").trim();
}

const clsPath = async (key) => "classes/" + (await sha256Hex(key)) + ".json";

function shapeClass(c, extra) {
  return {
    docId: c.__path,
    count: Number(c.count) || 1,
    isFirst: !!(extra && extra.isFirst),
    courses: Array.isArray(c.courses) ? c.courses : [],
    electives: Array.isArray(c.electives) ? c.electives : [],
    ready: !!c.ready,
  };
}

export const classroom = {
  key: classKey,

  async find(major, klass) {
    const key = classKey(major, klass);
    if (key === "|") return null;
    const path = await clsPath(key);
    const got = await ghGet(path);
    if (!got || !got.json) return null;
    const c = { ...got.json, __path: path };
    return shapeClass(c, { isFirst: false });
  },

  /** 加入一个班：返回序号、共享课表和"是不是第一个" */
  async join(major, klass) {
    const key = classKey(major, klass);
    if (key === "|") return null;
    const path = await clsPath(key);
    const got = await ghGet(path);

    if (!got || !got.json) {
      const rec = {
        key,
        major: String(major || "").trim(),
        klass: String(klass || "").trim(),
        count: 1,
        courses: [],
        electives: [],
        ready: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await ghPut(path, rec, null, "新建班级：" + key);
      return shapeClass({ ...rec, __path: path }, { isFirst: true });
    }

    const rec = got.json;
    rec.count = (Number(rec.count) || 0) + 1;
    rec.updatedAt = Date.now();
    await ghPut(path, rec, got.sha, "加入班级：" + key);
    return shapeClass({ ...rec, __path: path }, { isFirst: false });
  },

  /** 还没有班级记录时先建一个（老账号补共享用） */
  async ensureDoc(major, klass) {
    const key = classKey(major, klass);
    if (key === "|") return null;
    const path = await clsPath(key);
    const got = await ghGet(path);
    if (got && got.json) return { docId: path, count: Number(got.json.count) || 1 };
    const rec = {
      key,
      major: String(major || "").trim(),
      klass: String(klass || "").trim(),
      count: 1,
      courses: [],
      electives: [],
      ready: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await ghPut(path, rec, null, "新建班级：" + key);
    return { docId: path, count: 1 };
  },

  /** 本班课表：先存全量，再把标为选修的从共享里剔掉 */
  async publish(docId, courses, electives) {
    if (!docId) return null;
    const got = await ghGet(docId);
    if (!got || !got.json) return null;
    const list = Array.isArray(courses) ? courses : [];
    const drop = Array.isArray(electives) ? electives : [];
    const shared = list.filter((c) => !drop.includes(c.name));
    const rec = got.json;
    rec.courses = shared;
    rec.electives = drop;
    rec.ready = shared.length > 0;
    rec.updatedAt = Date.now();
    await ghPut(docId, rec, got.sha, "发布班级课表");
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
