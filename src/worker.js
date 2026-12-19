// positive stretch 社内アプリ サーバー側（お知らせ・予定・研修・受講記録を KV に保存）
const KINDS = {
  news:     ['日付', 'タイトル', '内容', '重要', '共有', '担当'],
  events:   ['日付', '時間', 'タイトル', '対象', '担当'],
  training: ['カテゴリ', 'タイトル', 'URL', '説明', '追加日'],
};
const NEED = { news: ['タイトル', '日付', '担当'], events: ['タイトル', '日付', '担当'], training: ['タイトル', 'カテゴリ', 'URL'] };
const MAX_ITEMS = 500, MAX_LOG = 5000;

const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const now = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '); // 日本時間
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);

async function load(env, k) { return (await env.DATA.get(k, 'json')) || []; }
async function all(env) {
  const [news, events, training, stores] = await Promise.all(['news', 'events', 'training', 'stores'].map(k => load(env, k)));
  return { news, events, training, stores };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      if (req.method === 'GET' && url.pathname === '/api/data') return json(await all(env));
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      // 他のサイトからの書き込みを防ぐ
      const origin = req.headers.get('origin');
      if (origin && origin !== url.origin) return json({ error: 'origin' }, 403);
      const body = await req.json().catch(() => ({}));
      const user = { name: clean(body.user && body.user.name, 40), store: clean(body.user && body.user.store, 40) };
      if (!user.name) return json({ error: 'ログインしてください' }, 401);

      if (url.pathname === '/api/add') {
        const kind = body.kind;
        if (!KINDS[kind]) return json({ error: 'kind' }, 400);
        const item = { id: crypto.randomUUID().slice(0, 8) };
        for (const c of KINDS[kind]) item[c] = clean(body.item && body.item[c], c === '内容' || c === '説明' ? 2000 : c === 'URL' ? 500 : 80);
        for (const c of NEED[kind]) if (!item[c]) return json({ error: c + 'を入れてください' }, 400);
        if (kind === 'training' && !/^https:\/\//i.test(item.URL)) return json({ error: 'URLは https:// から' }, 400);
        if (kind === 'training' && !item['追加日']) item['追加日'] = now().slice(0, 10);
        item['作成者'] = user.name; item['店舗'] = user.store; item['作成日時'] = now();
        const list = await load(env, kind);
        list.push(item);
        await env.DATA.put(kind, JSON.stringify(list.slice(-MAX_ITEMS)));
        if (user.store) {
          const stores = await load(env, 'stores');
          if (!stores.includes(user.store)) { stores.push(user.store); await env.DATA.put('stores', JSON.stringify(stores.slice(-100))); }
        }
        return json(await all(env));
      }
      if (url.pathname === '/api/update') {
        const kind = body.kind;
        if (!KINDS[kind]) return json({ error: 'kind' }, 400);
        const list = await load(env, kind);
        const it = list.find(x => x.id === String(body.id));
        if (!it) return json({ error: 'もう削除されています' }, 404);
        const next = {};
        for (const c of KINDS[kind]) next[c] = clean(body.item && body.item[c], c === '内容' || c === '説明' ? 2000 : c === 'URL' ? 500 : 80);
        for (const c of NEED[kind]) if (!next[c]) return json({ error: c + 'を入れてください' }, 400);
        if (kind === 'training' && !/^https:\/\//i.test(next.URL)) return json({ error: 'URLは https:// から' }, 400);
        Object.assign(it, next, { 更新者: user.name, 更新日時: now() });
        await env.DATA.put(kind, JSON.stringify(list));
        return json(await all(env));
      }
      if (url.pathname === '/api/delete') {
        const kind = body.kind;
        if (!KINDS[kind]) return json({ error: 'kind' }, 400);
        const list = await load(env, kind);
        await env.DATA.put(kind, JSON.stringify(list.filter(x => x.id !== String(body.id))));
        return json(await all(env));
      }
      if (url.pathname === '/api/login') {
        if (user.store) {
          const stores = await load(env, 'stores');
          if (!stores.includes(user.store)) { stores.push(user.store); await env.DATA.put('stores', JSON.stringify(stores.slice(-100))); }
        }
        return json({ ok: true });
      }
      if (url.pathname === '/api/log') {
        const log = await load(env, 'log');
        log.push({ 日時: now(), 名前: user.name, 店舗: user.store, 研修id: clean(body.id, 20), 研修タイトル: clean(body.title, 200) });
        await env.DATA.put('log', JSON.stringify(log.slice(-MAX_LOG)));
        return json({ ok: true });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'server' }, 500);
    }
  },
};
