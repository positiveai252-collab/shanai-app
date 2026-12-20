import { STAFF, checkStaff } from './staff.js';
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

// データ共有（D1 を5つ使う。カード不要の無料枠：1つ500MB・合計5GB）
// 1.9MBずつ送ってもらい、そのまま1行として保存（無料プランのCPU時間に収めるため）。5日で自動削除（毎時の掃除＋一覧を開いたとき）
const FILE_DAYS = 5, ROW = 500000, ROWS_PER_CHUNK = 1, CHUNK = ROW * ROWS_PER_CHUNK;
const DBS = ['F1', 'F2', 'F3', 'F4', 'F5'], DB_CAP = 420 * 1024 * 1024;
const FILE_MAX = 1024 ** 3, FILE_TOTAL = 2 * 1024 ** 3, FILE_ID = /^[a-f0-9]{16}$/;
const chunkCount = size => Math.max(1, Math.ceil(size / CHUNK));
const chunkSize = (size, n) => n < chunkCount(size) ? CHUNK : size - CHUNK * (n - 1);
// 1つのデータを10MB弱ずつ、空きのある保存場所に振り分ける（plan[n-1] = 保存場所の名前）
const planOf = f => Array.isArray(f.plan) ? f.plan : f.db ? Array(chunkCount(f.size)).fill(f.db) : [];
function dbUse(items) {
  const use = Object.fromEntries(DBS.map(n => [n, 0]));
  for (const f of items) planOf(f).forEach((d, i) => { if (d in use) use[d] += chunkSize(f.size, i + 1); });
  return use;
}
const ready = new Set();
async function db(env, name) {
  const d = env[name];
  if (!ready.has(name)) { await d.prepare('CREATE TABLE IF NOT EXISTS c (file TEXT NOT NULL, n INTEGER NOT NULL, i INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file, n, i))').run(); ready.add(name); }
  return d;
}
async function dropFile(env, f) { if (!f) return; for (const name of new Set(planOf(f))) if (DBS.includes(name)) await (await db(env, name)).prepare('DELETE FROM c WHERE file = ?').bind(f.id).run().catch(() => {}); }
async function pendingList(env) {
  const ks = await env.DATA.list({ prefix: 'fp:' });
  return (await Promise.all(ks.keys.map(k => env.DATA.get(k.name, 'json')))).filter(Boolean);
}
async function sweepFiles(env) {
  const list = await load(env, 'files');
  const t = Date.now();
  const keep = list.filter(f => f.exp > t), gone = list.filter(f => f.exp <= t);
  if (gone.length) { await Promise.all(gone.map(f => dropFile(env, f))); await env.DATA.put('files', JSON.stringify(keep)); }
  return keep;
}
// 途中で止まった送信の残りも消す（毎時）
async function sweepOrphans(env) {
  const files = await sweepFiles(env), pend = await pendingList(env);
  const live = new Set([...files.map(f => f.id), ...pend.map(p => p.id)]);
  for (const name of DBS) {
    const d = await db(env, name);
    const r = await d.prepare('SELECT DISTINCT file FROM c').all();
    for (const row of r.results || []) if (!live.has(row.file)) await d.prepare('DELETE FROM c WHERE file = ?').bind(row.file).run();
  }
}
const asciiName = n => n.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
async function load(env, k) { return (await env.DATA.get(k, 'json')) || []; }
async function all(env) {
  const [news, events, training, stores] = await Promise.all(['news', 'events', 'training', 'stores'].map(k => load(env, k)));
  return { news, events, training, stores };
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      if (req.method === 'GET' && url.pathname === '/api/data') return json(await all(env));
      if (req.method === 'GET' && url.pathname === '/api/stores') return json(Object.keys(STAFF));
      if (req.method === 'GET' && url.pathname === '/api/files') return json(await sweepFiles(env));
      // データを受け取る（10MB弱ずつ。アプリ側でつなげて保存）
      if (req.method === 'GET' && url.pathname === '/api/file/part') {
        const id = url.searchParams.get('id') || '', n = Number(url.searchParams.get('n'));
        const meta = FILE_ID.test(id) && (await load(env, 'files')).find(f => f.id === id);
        if (!meta || meta.exp <= Date.now()) return json({ error: 'このデータは期限切れか削除済みです' }, 404);
        if (!(n >= 1 && n <= chunkCount(meta.size))) return json({ error: 'bad' }, 400);
        const r = await (await db(env, planOf(meta)[n - 1])).prepare('SELECT data FROM c WHERE file = ? AND n = ? ORDER BY i').bind(id, n).all();
        const row = (r.results || [])[0];
        if (!row) return json({ error: 'missing' }, 404);
        const out = row.data instanceof ArrayBuffer || ArrayBuffer.isView(row.data) ? row.data : new Uint8Array(row.data);
        return new Response(out, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'private, max-age=3600' } });
      }
      // データを送る（10MB弱ずつ）
      if (req.method === 'PUT' && url.pathname === '/api/file/part') {
        const origin = req.headers.get('origin');
        if (origin && origin !== url.origin) return json({ error: 'origin' }, 403);
        const id = url.searchParams.get('id'), n = Number(url.searchParams.get('n'));
        if (!FILE_ID.test(id || '')) return json({ error: 'bad' }, 400);
        const pend = await env.DATA.get('fp:' + id, 'json');
        if (!pend || !(n >= 1 && n <= chunkCount(pend.size))) return json({ error: '送信の準備ができていません' }, 400);
        const want = chunkSize(pend.size, n);
        const ab = await req.arrayBuffer();
        if (ab.byteLength !== want) return json({ error: '送ったデータの大きさが違います' }, 400);
        const d = await db(env, planOf(pend)[n - 1]);
        // 無料プランはCPU時間が短いので、1回の送信＝1行（コピーせずそのまま保存）
        await d.prepare('INSERT OR REPLACE INTO c (file, n, i, data) VALUES (?, ?, 0, ?)').bind(id, n, ab).run();
        return json({ n });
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
      // 名字と店舗の組み合わせが登録どおりの人だけ（シフト表の名前に直して記録）
      const staff = checkStaff(user.name, user.store);
      if (!staff) return json({ error: '名字と店舗の組み合わせが見つかりません', relogin: true }, 401);
      user.name = staff;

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
        if (size > FILE_MAX) return json({ error: '1回の送信は1GBまでです' }, 400);
        const files = await sweepFiles(env), pend = await pendingList(env);
        const all2 = [...files, ...pend];
        const used = all2.reduce((a, f) => a + f.size, 0);
        if (used + size > FILE_TOTAL) return json({ error: '保存容量（2GB）がいっぱいです。古いデータが消えるまでお待ちください（5日で自動削除）' }, 400);
        const use = dbUse(all2), plan = [];
        for (let n = 1; n <= chunkCount(size); n++) {
          const pick = DBS.map(d => ({ d, free: DB_CAP - use[d] })).sort((a, b) => b.free - a.free)[0];
          if (pick.free < chunkSize(size, n)) return json({ error: '保存容量がいっぱいです。古いデータが消えるまでお待ちください' }, 400);
          plan.push(pick.d); use[pick.d] += chunkSize(size, n);
        }
        const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        const type = /^[\w.+-]+\/[\w.+-]+$/.test(String(body.type || '')) ? body.type : 'application/octet-stream';
        await env.DATA.put('fp:' + id, JSON.stringify({ id, size, type, name, plan }), { expirationTtl: 86400 });
        return json({ id, up: 'd1', chunk: CHUNK });
      }
      if (url.pathname === '/api/file/done') {
        const id = String(body.id || '');
        if (!FILE_ID.test(id)) return json({ error: 'bad' }, 400);
        const pend = await env.DATA.get('fp:' + id, 'json');
        if (!pend) return json({ error: '送信の準備ができていません' }, 400);
        let k = 0, b = 0;
        for (const name of new Set(planOf(pend))) { const r = await (await db(env, name)).prepare('SELECT COUNT(DISTINCT n) AS k, SUM(LENGTH(data)) AS b FROM c WHERE file = ?').bind(id).first(); k += (r && r.k) || 0; b += (r && r.b) || 0; }
        if (k !== chunkCount(pend.size) || b !== pend.size) return json({ error: '途中で切れました。もう一度送ってください' }, 400);
        const files = await sweepFiles(env);
        files.unshift({ id, plan: pend.plan, name: clean(body.name, 120) || pend.name, size: pend.size, type: pend.type, 投稿者: clean(body.poster, 40) || user.name, 店舗: user.store, 日時: now(), exp: Date.now() + FILE_DAYS * 864e5, メモ: clean(body.memo, 300), 受取: [] });
        await env.DATA.put('files', JSON.stringify(files));
        await env.DATA.delete('fp:' + id);
        return json(files);
      }
      if (url.pathname === '/api/file/abort') {
        const id = String(body.id || '');
        const pend = FILE_ID.test(id) && await env.DATA.get('fp:' + id, 'json');
        if (pend) { await dropFile(env, pend); await env.DATA.delete('fp:' + id); }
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
        await dropFile(env, files.find(f => f.id === id));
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
        if (kind === 'training' && !next['追加日']) next['追加日'] = it['追加日'] || '';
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
        return json({ ok: true, name: user.name, store: user.store });
      }
      if (url.pathname === '/api/log') {
        const log = await load(env, 'log');
        log.push({ 日時: now(), 名前: user.name, 店舗: user.store, 研修id: clean(body.id, 20), 研修タイトル: clean(body.title, 200) });
        await env.DATA.put('log', JSON.stringify(log.slice(-MAX_LOG)));
        return json({ ok: true });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'server', detail: String(e && e.message || e).slice(0, 200) }, 500);
    }
  },
  // 1時間ごとに期限切れのファイルを消す
  async scheduled(event, env, ctx) { ctx.waitUntil(sweepOrphans(env)); },
};
