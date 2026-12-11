// @ts-nocheck
/**
 * 随身记 · 后端（Deno Deploy）
 * 只存密文：注册 / 取密文 / 存密文 / 班级课表共享。服务器看不到任务内容。
 */

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...CORS,
    },
  });
}

const kv = await Deno.openKv();

const acctKey = (u) => ["acct", String(u || "").trim().toLowerCase()];
const acctIdKey = (id) => ["acctid", id];
const classKeyOf = (k) => ["class", k];
const classIdKey = (id) => ["classid", id];

async function findAccount(username) {
  const r = await kv.get(acctKey(username));
  return r.value || null;
}

async function findAccountById(id) {
  const idx = await kv.get(acctIdKey(id));
  if (!idx.value) return null;
  return await findAccount(idx.value);
}

async function findClass(key) {
  const r = await kv.get(classKeyOf(key));
  return r.value || null;
}

function normAccount(a) {
  if (!a) return null;
  return {
    id: a.id,
    username: a.username,
    nick: a.nick || a.username,
    major: a.major || "",
    klass: a.klass || "",
    salt: a.salt,
    iv: a.iv,
    ct: a.ct,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");

  try {
    if (path === "/api/health") return json({ ok: true, ts: Date.now() });
    if (req.method !== "POST") return json({ error: "只接受 POST" }, 405);

    let body = {};
    try {
      body = await req.json();
    } catch (e) {
      body = {};
    }
    const S = (k) => String(body[k] === undefined || body[k] === null ? "" : body[k]);

    if (path === "/api/register") {
      const username = S("username").trim();
      if (!username) return json({ error: "账号不能为空" }, 400);
      if (await findAccount(username)) return json({ error: "exists" }, 409);
      const id = crypto.randomUUID();
      const rec = {
        id,
        username,
        nick: S("nick") || username,
        major: S("major"),
        klass: S("klass"),
        salt: S("salt"),
        iv: S("iv"),
        ct: S("ct"),
        pwd: S("pwd"),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const res = await kv
        .atomic()
        .check({ key: acctKey(username), versionstamp: null })
        .set(acctKey(username), rec)
        .set(acctIdKey(id), username.toLowerCase())
        .commit();
      if (!res.ok) return json({ error: "exists" }, 409);
      return json({ id });
    }

    if (path === "/api/account") {
      const username = S("username").trim();
      if (!username) return json({ error: "账号不能为空" }, 400);
      return json({ account: normAccount(await findAccount(username)) });
    }

    if (path === "/api/save") {
      const acct = await findAccountById(S("id"));
      if (!acct) return json({ error: "账号不存在" }, 404);
      acct.iv = S("iv");
      acct.ct = S("ct");
      acct.updatedAt = Date.now();
      await kv.set(acctKey(acct.username), acct);
      return json({ ok: true });
    }

    if (path === "/api/profile") {
      const acct = await findAccountById(S("id"));
      if (!acct) return json({ error: "账号不存在" }, 404);
      acct.major = S("major").trim();
      acct.klass = S("klass").trim();
      acct.updatedAt = Date.now();
      await kv.set(acctKey(acct.username), acct);
      return json({ ok: true });
    }

    if (path === "/api/class/find") {
      const key = S("key");
      if (!key) return json({ cls: null });
      return json({ cls: await findClass(key) });
    }

    if (path === "/api/class/join") {
      const key = S("key");
      if (!key) return json({ error: "缺少 key" }, 400);
      const found = await findClass(key);
      if (!found) {
        const rec = {
          id: crypto.randomUUID(),
          key,
          major: S("major").trim(),
          klass: S("klass").trim(),
          count: 1,
          courses: [],
          electives: [],
          ready: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        const res = await kv
          .atomic()
          .check({ key: classKeyOf(key), versionstamp: null })
          .set(classKeyOf(key), rec)
          .set(classIdKey(rec.id), key)
          .commit();
        if (res.ok) return json({ cls: { ...rec, isFirst: true } });
        const again = await findClass(key);
        return json({ cls: again ? { ...again, isFirst: false } : null });
      }
      const next = { ...found, count: (Number(found.count) || 0) + 1, updatedAt: Date.now() };
      await kv.set(classKeyOf(key), next);
      return json({ cls: { ...next, isFirst: false } });
    }

    if (path === "/api/class/ensure") {
      const key = S("key");
      if (!key) return json({ error: "缺少 key" }, 400);
      const found = await findClass(key);
      if (found) return json({ cls: { id: found.id, count: found.count } });
      const rec = {
        id: crypto.randomUUID(),
        key,
        major: S("major").trim(),
        klass: S("klass").trim(),
        count: 1,
        courses: [],
        electives: [],
        ready: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await kv.set(classKeyOf(key), rec);
      await kv.set(classIdKey(rec.id), key);
      return json({ cls: { id: rec.id, count: 1 } });
    }

    if (path === "/api/class/publish") {
      const id = S("id");
      const idx = await kv.get(classIdKey(id));
      if (!idx.value) return json({ error: "班级不存在" }, 404);
      const found = await findClass(idx.value);
      if (!found) return json({ error: "班级不存在" }, 404);
      const courses = Array.isArray(body.courses) ? body.courses : [];
      const electives = Array.isArray(body.electives) ? body.electives : [];
      const next = { ...found, courses, electives, ready: courses.length > 0, updatedAt: Date.now() };
      await kv.set(classKeyOf(found.key), next);
      return json({ ok: true });
    }

    return json({ error: "未知接口 " + path }, 404);
  } catch (e) {
    return json({ error: String((e && e.message) || e) }, 500);
  }
});
