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

const ENV_ID = "kejian-d1g7ctypj5faae5f2";
const ACCESS_KEY = "eyJhbGciOiJSUzI1NiIsImtpZCI6IjA0YzM1MDZmLTRhYzktNGI1My1hZjQ5LTgzZDE5ZjEzZmQxNiJ9.eyJpc3MiOiJodHRwczovL2tlamlhbi1kMWc3Y3R5cGo1ZmFhZTVmMi5hcC1zaGFuZ2hhaS50Y2ItYXBpLnRlbmNlbnRjbG91ZGFwaS5jb20iLCJzdWIiOiJhbm9uIiwiYXVkIjoia2VqaWFuLWQxZzdjdHlwajVmYWFlNWYyIiwiZXhwIjo0MTAwNDEyNjE3LCJpYXQiOjE3OTY3Mjk0MTcsIm5vbmNlIjoiOThmUVF3Sm5RRWl3WEJ5TjhNMVBKUSIsImF0X2hhc2giOiI5OGZRUXdKblFFaXdYQnlOOE0xUEpRIiwibmFtZSI6IkFub255bW91cyIsInNjb3BlIjoiYW5vbnltb3VzIiwicHJvamVjdF9pZCI6Imtlamlhbi1kMWc3Y3R5cGo1ZmFhZTVmMiIsIm1ldGEiOnsicGxhdGZvcm0iOiJQdWJsaXNoYWJsZUtleSJ9LCJyb2xlIjoiYW5vbiIsImlzX2Fub255bW91cyI6dHJ1ZSwiYXBwX21ldGFkYXRhIjp7InByb3ZpZGVyIjoiYW5vbnltb3VzIiwicHJvdmlkZXJzIjpbImFub255bW91cyJdfSwidXNlcl9tZXRhZGF0YSI6eyJuYW1lIjoiQW5vbnltb3VzIn0sInVzZXJfdHlwZSI6IiIsImNsaWVudF90eXBlIjoiY2xpZW50X3VzZXIiLCJpc19zeXN0ZW1fYWRtaW4iOmZhbHNlfQ.enstEZARmcx6WvSa1O6AYwxo7gbEM4NyWrvuTsuhgLRgpHaNr3_PGUx6fgjMbg6q4Y-Q3sBvsDrohdGg5ObhUdWS7-zWZr2h5Zwlnc_YUO_a6Zp94z1Z4O7mg9p1DEelOgzg_Epq5nc_Ti4qf_rpnpTBdMZQz7WOxizn6dwCn3vTVQAM05HGL2-seSeqgTicGYP5-f1SzhYZhOOOdf5aI-korpD2iHpoQO7QsS5PB8AkM3uhLKcfWSsq4E8yDxnrhQnr_1U6HME1RvTX70ZPk0fE2wpoNOSQYPmATY07-OtKvXb1NwDISMDafkIohuGd315fsdVpy0vQI5j0_wWhYA";

const COLLECTION = "accounts";
const ITERATIONS = 120000;

let app = null;
let db = null;

function ensure() {
  if (app) return true;
  if (typeof cloudbase === "undefined") return false;
  app = cloudbase.init({ env: ENV_ID, accessKey: ACCESS_KEY });
  db = app.database();
  return true;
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

async function findByUsername(username) {
  if (!ensure()) throw new Error("云服务未加载，请刷新页面重试");
  const res = await db.collection(COLLECTION).where({ username }).limit(1).get();
  return (res.data || [])[0] || null;
}

export const account = {
  available() {
    return typeof cloudbase !== "undefined" && typeof crypto !== "undefined" && !!crypto.subtle;
  },

  /** 注册：昵称 / 账号 / 密码 */
  async register({ username, nick, password, major, klass }) {
    if (!ensure()) throw new Error("云服务未加载，请刷新页面重试");
    const exist = await findByUsername(username);
    if (exist) throw new Error("这个账号已经被注册了，换一个");

    const salt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
    const key = await deriveKey(password, salt);
    const { iv, ct } = await encryptJson(key, { tasks: [] });

    const res = await db.collection(COLLECTION).add({
      username,
      nick,
      major: major || "",
      klass: klass || "",
      salt,
      iv,
      ct,
      pwd: await sha256Hex(password + ":" + salt), // 仅用于"同名账号是否同一密码"的辅助校验，可缺省
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    return { username, nick, major: major || "", klass: klass || "", docId: res.id, key, salt };
  },

  /** 登录：账号 / 密码 → 解密出任务 */
  async login({ username, password }) {
    if (!ensure()) throw new Error("云服务未加载，请刷新页面重试");
    const doc = await findByUsername(username);
    if (!doc) throw new Error("账号不存在");

    const key = await deriveKey(password, doc.salt);
    let payload;
    try {
      payload = await decryptJson(key, doc.iv, doc.ct);
    } catch {
      throw new Error("账号或密码不正确");
    }
    return {
      username: doc.username,
      nick: doc.nick || doc.username,
      major: doc.major || "",
      klass: doc.klass || "",
      docId: doc._id,
      key,
      salt: doc.salt,
      tasks: payload.tasks || [],
      courses: payload.courses || [],
    };
  },

  /** 补填/修改 专业和班级（明文元数据，不影响加密内容） */
  async setClass(docId, major, klass) {
    if (!ensure() || !docId) return;
    await db.collection(COLLECTION).doc(docId).update({
      major: String(major || "").trim(),
      klass: String(klass || "").trim(),
      updatedAt: Date.now(),
    });
  },

  /** 把当前这份数据（任务 + 课表）加密后写回云端 */
  async save(ctx, payload) {
    if (!ensure() || !ctx) return;
    const body = { tasks: payload.tasks || [], courses: payload.courses || [] };
    const { iv, ct } = await encryptJson(ctx.key, body);
    await db.collection(COLLECTION).doc(ctx.docId).update({ iv, ct, updatedAt: Date.now() });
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

const CLASS_COL = "classes";

function classKey(major, klass) {
  return String(major || "").trim() + "|" + String(klass || "").trim();
}

export const classroom = {
  key: classKey,

  async find(major, klass) {
    if (!ensure()) return null;
    const key = classKey(major, klass);
    if (key === "|") return null;
    const res = await db.collection(CLASS_COL).where({ key }).limit(1).get();
    return (res.data || [])[0] || null;
  },

  /** 加入一个班：返回序号、共享课表和"是不是第一个" */
  async join(major, klass) {
    if (!ensure()) return null;
    const key = classKey(major, klass);
    if (key === "|") return null;

    const doc = await this.find(major, klass);
    if (!doc) {
      const res = await db.collection(CLASS_COL).add({
        key,
        major: String(major).trim(),
        klass: String(klass).trim(),
        count: 1,
        courses: [],
        electives: [],
        ready: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      return { docId: res.id, count: 1, isFirst: true, courses: [], electives: [], ready: false };
    }

    const nextCount = (Number(doc.count) || 0) + 1;
    await db.collection(CLASS_COL).doc(doc._id).update({ count: nextCount, updatedAt: Date.now() });
    return {
      docId: doc._id,
      count: nextCount,
      isFirst: false,
      courses: Array.isArray(doc.courses) ? doc.courses : [],
      electives: Array.isArray(doc.electives) ? doc.electives : [],
      ready: !!doc.ready,
    };
  },

  /** 还没有班级文档时先建一个（老账号补共享用） */
  async ensureDoc(major, klass) {
    if (!ensure()) return null;
    const doc = await this.find(major, klass);
    if (doc) return { docId: doc._id, count: Number(doc.count) || 1 };
    const res = await db.collection(CLASS_COL).add({
      key: classKey(major, klass),
      major: String(major).trim(),
      klass: String(klass).trim(),
      count: 1,
      courses: [],
      electives: [],
      ready: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    return { docId: res.id, count: 1 };
  },

  /** 本班课表：先存全量，再把标为选修的从共享里剔掉 */
  async publish(docId, courses, electives) {
    if (!ensure()) return null;
    let id = docId;
    if (!id) return null;
    const list = Array.isArray(courses) ? courses : [];
    const drop = Array.isArray(electives) ? electives : [];
    const shared = list.filter((c) => !drop.includes(c.name));
    await db.collection(CLASS_COL).doc(id).update({
      courses: shared,
      electives: drop,
      ready: shared.length > 0,
      updatedAt: Date.now(),
    });
    return id;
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

/** 把课表图片交给云开发上的多模态大模型识别 */
export async function recognizeTimetable(dataUrl) {
  if (!ensure()) throw new Error("云服务没加载起来，刷新一下页面再试");
  if (typeof app.ai !== "function") throw new Error("当前页面没有加载 AI 能力，刷新后重试");
  const ai = app.ai();
  const model = ai.createModel("cloudbase");

  let lastErr = null;
  for (const name of VISION_MODELS) {
    try {
      const res = await model.generateText({
        model: name,
        messages: [
          { role: "system", content: SYLLABUS_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: "把这张课表读成 JSON。" },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
      });
      const data = extractJson(res.text);
      if (!data || !Array.isArray(data.courses)) throw new Error("模型返回的结构不对");
      return { model: name, courses: data.courses };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("识别失败，换一张更清楚的图试试");
}
