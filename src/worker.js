// positive stretch 社内アプリ サーバー側（お知らせ・予定・研修・受講記録を KV に保存）
const KINDS = {
  news:     ['日付', 'タイトル', '内容', '重要', '共有', '担当', '写真'],
  events:   ['日付', '時間', 'タイトル', '対象', '担当'],
  training: ['カテゴリ', 'タイトル', 'URL', '説明', '追加日'],
};
const NEED = { news: ['タイトル', '日付', '担当'], events: ['タイトル', '日付', '担当'], training: ['タイトル', 'カテゴリ', 'URL'] };
const MAX_ITEMS = 500, MAX_LOG = 5000;

const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const now = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '); // 日本時間
const IMG_ID = /^[a-f0-9]{12}$/, MAX_IMG_BYTES = 2.5 * 1024 * 1024, MAX_PHOTOS = 6;
const cleanPhotos = v => String(v || '').split(',').map(x => x.trim()).filter(x => IMG_ID.test(x)).slice(0, MAX_PHOTOS).join(',');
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
      if (req.method === 'GET' && url.pathname.startsWith('/api/img/')) {
        const id = url.pathname.slice(9);
        if (!IMG_ID.test(id)) return new Response('not found', { status: 404 });
        const buf = await env.DATA.get('img:' + id, 'arrayBuffer');
        if (!buf) return new Response('not found', { status: 404 });
        return new Response(buf, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } });
      }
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
        for (const c of KINDS[kind]) item[c] = c === '写真' ? cleanPhotos(body.item && body.item[c]) : clean(body.item && body.item[c], c === '内容' || c === '説明' ? 2000 : c === 'URL' ? 500 : 80);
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
      if (url.pathname === '/api/img') {
        const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data || ''));
        if (!m) return json({ error: '写真の形式が違います' }, 400);
        const bin = Uint8Array.from(atob(m[1]), ch => ch.charCodeAt(0));
        if (bin.length > MAX_IMG_BYTES) return json({ error: '写真が大きすぎます' }, 400);
        const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
        await env.DATA.put('img:' + id, bin);
        return json({ id });
      }
      if (url.pathname === '/api/update') {
        const kind = body.kind;
        if (!KINDS[kind]) return json({ error: 'kind' }, 400);
        const list = await load(env, kind);
        const it = list.find(x => x.id === String(body.id));
        if (!it) return json({ error: 'もう削除されています' }, 404);
        const next = {};
        for (const c of KINDS[kind]) next[c] = c === '写真' ? cleanPhotos(body.item && body.item[c]) : clean(body.item && body.item[c], c === '内容' || c === '説明' ? 2000 : c === 'URL' ? 500 : 80);
        for (const c of NEED[kind]) if (!next[c]) return json({ error: c + 'を入れてください' }, 400);
        if (kind === 'training' && !/^https:\/\//i.test(next.URL)) return json({ error: 'URLは https:// から' }, 400);
        if (kind === 'news') { const keep = new Set(next['写真'].split(',')); await Promise.all(String(it['写真'] || '').split(',').filter(x => IMG_ID.test(x) && !keep.has(x)).map(x => env.DATA.delete('img:' + x))); }
        Object.assign(it, next, { 更新者: user.name, 更新日時: now() });
        await env.DATA.put(kind, JSON.stringify(list));
        return json(await all(env));
      }
      if (url.pathname === '/api/delete') {
        const kind = body.kind;
        if (!KINDS[kind]) return json({ error: 'kind' }, 400);
        const list = await load(env, kind);
        const gone = list.find(x => x.id === String(body.id));
        if (gone && gone['写真']) await Promise.all(String(gone['写真']).split(',').filter(x => IMG_ID.test(x)).map(x => env.DATA.delete('img:' + x)));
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
