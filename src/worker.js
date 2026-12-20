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

// データ共有（R2）：5日で自動削除、合計8GB・1本2GBまで（無料枠10GBに収める）
const FILE_DAYS = 5, FILE_MAX = 2 * 1024 ** 3, FILE_TOTAL = 8 * 1024 ** 3, FILE_ID = /^[a-f0-9]{16}$/;
async function sweepFiles(env) {
  const list = await load(env, 'files');
  const t = Date.now();
  const keep = list.filter(f => f.exp > t), gone = list.filter(f => f.exp <= t);
  if (gone.length) {
    await Promise.all(gone.map(f => env.FILES.delete(f.id).catch(() => {})));
    await env.DATA.put('files', JSON.stringify(keep));
  }
  return keep;
}
const asciiName = n => n.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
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
      if (req.method === 'GET' && url.pathname === '/api/files') return json(await sweepFiles(env));
      if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/api/file/')) {
        const id = url.pathname.split('/')[3];
        if (!FILE_ID.test(id)) return new Response('not found', { status: 404 });
        const meta = (await load(env, 'files')).find(f => f.id === id);
        if (!meta || meta.exp <= Date.now()) return new Response('このファイルは期限切れか削除済みです', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        const obj = await env.FILES.get(id, { range: req.headers, onlyIf: req.headers });
        if (!obj) return new Response('not found', { status: 404 });
        const h = new Headers();
        obj.writeHttpMetadata(h);
        h.set('etag', obj.httpEtag);
        h.set('accept-ranges', 'bytes');
        h.set('cache-control', 'private, max-age=3600');
        const dl = url.searchParams.has('dl');
        h.set('content-disposition', (dl ? 'attachment' : 'inline') + '; filename="' + asciiName(meta.name) + '"; filename*=UTF-8\'\'' + encodeURIComponent(meta.name));
        if (!('body' in obj)) return new Response(null, { status: 304, headers: h });
        let status = 200;
        if (obj.range && req.headers.has('range')) {
          const r = obj.range, off = r.offset ?? (r.suffix != null ? obj.size - r.suffix : 0), len = r.length ?? (obj.size - off);
          h.set('content-range', `bytes ${off}-${off + len - 1}/${obj.size}`); h.set('content-length', String(len)); status = 206;
        } else h.set('content-length', String(obj.size));
        return new Response(req.method === 'HEAD' ? null : obj.body, { status, headers: h });
      }
      // 動画の一部を送る（50MBずつ）
      if (req.method === 'PUT' && url.pathname === '/api/file/part') {
        const origin = req.headers.get('origin');
        if (origin && origin !== url.origin) return json({ error: 'origin' }, 403);
        const id = url.searchParams.get('id'), up = url.searchParams.get('up'), n = Number(url.searchParams.get('n'));
        if (!FILE_ID.test(id || '') || !up || !(n >= 1 && n <= 10000)) return json({ error: 'bad' }, 400);
        const mp = env.FILES.resumeMultipartUpload(id, up);
        const part = await mp.uploadPart(n, req.body);
        return json({ n: part.partNumber, etag: part.etag });
      }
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
      if (url.pathname === '/api/file/start') {
        const size = Number(body.size), name = clean(body.name, 120) || 'file';
        if (!(size > 0)) return json({ error: 'ファイルが空です' }, 400);
        if (size > FILE_MAX) return json({ error: '1つ2GBまでです' }, 400);
        const files = await sweepFiles(env);
        const used = files.reduce((a, f) => a + f.size, 0);
        if (used + size > FILE_TOTAL) return json({ error: '保存容量がいっぱいです。古いファイルが消えるまでお待ちください（5日で自動削除）' }, 400);
        const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        const type = /^[\w.+-]+\/[\w.+-]+$/.test(String(body.type || '')) ? body.type : 'application/octet-stream';
        const mp = await env.FILES.createMultipartUpload(id, { httpMetadata: { contentType: type }, customMetadata: { name: encodeURIComponent(name) } });
        return json({ id, up: mp.uploadId });
      }
      if (url.pathname === '/api/file/done') {
        const id = String(body.id || ''), up = String(body.up || '');
        if (!FILE_ID.test(id) || !up || !Array.isArray(body.parts)) return json({ error: 'bad' }, 400);
        const mp = env.FILES.resumeMultipartUpload(id, up);
        const obj = await mp.complete(body.parts.map(p => ({ partNumber: Number(p.n), etag: String(p.etag) })));
        const files = await sweepFiles(env);
        files.unshift({ id, name: clean(body.name, 120) || 'file', size: obj.size, type: obj.httpMetadata && obj.httpMetadata.contentType || '', 投稿者: clean(body.poster, 40) || user.name, 店舗: user.store, 日時: now(), exp: Date.now() + FILE_DAYS * 864e5, メモ: clean(body.memo, 300), 受取: [] });
        await env.DATA.put('files', JSON.stringify(files));
        return json(files);
      }
      if (url.pathname === '/api/file/abort') {
        const id = String(body.id || ''), up = String(body.up || '');
        if (FILE_ID.test(id) && up) await env.FILES.resumeMultipartUpload(id, up).abort().catch(() => {});
        return json({ ok: true });
      }
      if (url.pathname === '/api/file/got') {
        const files = await load(env, 'files');
        const f = files.find(x => x.id === String(body.id || ''));
        if (f) { f.受取 = f.受取 || []; if (!f.受取.includes(user.name)) { f.受取.push(user.name); f.受取 = f.受取.slice(-200); await env.DATA.put('files', JSON.stringify(files)); } }
        return json(files);
      }
      if (url.pathname === '/api/file/delete') {
        const id = String(body.id || '');
        const files = await load(env, 'files');
        if (FILE_ID.test(id)) await env.FILES.delete(id).catch(() => {});
        const rest = files.filter(f => f.id !== id);
        await env.DATA.put('files', JSON.stringify(rest));
        return json(rest);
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
  // 1時間ごとに期限切れのファイルを消す
  async scheduled(event, env, ctx) { ctx.waitUntil(sweepFiles(env)); },
};
