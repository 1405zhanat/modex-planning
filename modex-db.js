/* ОБД Модекс · Планирование — слой работы с Supabase.
   Даёт сайту те же функции, что раньше давал Claude: claude.use('db' | 'user' | 'downloads'),
   плюс вход по почте и паролю и загрузку файлов данных из хранилища Supabase. */
(function () {
  "use strict";
  const CFG = window.MODEX_CFG || {};
  const configured = CFG.url && CFG.key && !/ВСТАВЬТЕ/.test(CFG.url + CFG.key);
  const sb = configured ? window.supabase.createClient(CFG.url, CFG.key) : null;
  const BUCKET = CFG.bucket || 'files';

  /* ---------- вход ---------- */
  let session = null, me = null, readyResolve;
  const ready = new Promise(r => (readyResolve = r));

  function css() {
    const s = document.createElement('style');
    s.textContent = `
#mxLogin{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:var(--bg,#f4f5f7);font-family:inherit}
#mxLogin form{width:min(360px,92vw);background:var(--panel,#fff);border:1px solid var(--line,#dde1e6);border-radius:14px;padding:26px;display:flex;flex-direction:column;gap:12px;box-shadow:0 8px 30px rgba(0,0,0,.08)}
#mxLogin h1{margin:0 0 4px;font-size:20px}#mxLogin p{margin:0;color:var(--fg2,#667);font-size:13px}
#mxLogin input{padding:10px 12px;border:1px solid var(--line,#ccd);border-radius:8px;font:inherit;background:transparent;color:inherit}
#mxLogin button{padding:10px;border:0;border-radius:8px;background:var(--acc,#1f6feb);color:#fff;font:inherit;font-weight:600;cursor:pointer}
#mxLogin .err{color:#c62828;font-size:13px;min-height:18px}
#mxOut,#mxBackup{margin-left:8px;padding:4px 10px;border:1px solid var(--line,#ccd);border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer}`;
    document.head.appendChild(s);
  }

  function showLogin(msg) {
    let box = document.getElementById('mxLogin');
    if (!box) {
      box = document.createElement('div');
      box.id = 'mxLogin';
      box.innerHTML = `<form>
        <h1>ОБД Модекс · Планирование</h1>
        <p>Вход нужен только для ввода данных. Доступ выдаёт отдел планирования и контроля.</p>
        <input id="mxEmail" type="email" placeholder="Почта" autocomplete="username" required>
        <input id="mxPass" type="password" placeholder="Пароль" autocomplete="current-password" required>
        <div class="err" id="mxErr"></div>
        <button type="submit">Войти</button>
        <button type="button" id="mxCancel" style="background:transparent;color:inherit;border:1px solid var(--line,#ccd)">Отмена — только просмотр</button></form>`;
      document.body.appendChild(box);
      document.getElementById('mxCancel').onclick = () => { box.style.display = 'none'; };
      box.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const err = document.getElementById('mxErr'), btn = box.querySelector('button');
        err.textContent = ''; btn.disabled = true; btn.textContent = 'Вхожу…';
        const { error } = await sb.auth.signInWithPassword({
          email: document.getElementById('mxEmail').value.trim(),
          password: document.getElementById('mxPass').value
        });
        btn.disabled = false; btn.textContent = 'Войти';
        if (error) err.textContent = /invalid/i.test(error.message) ? 'Неверная почта или пароль' : error.message;
      };
    }
    box.style.display = 'flex';
    if (msg) document.getElementById('mxErr').textContent = msg;
  }

  function addAuthButton() {
    if (document.getElementById('mxOut')) return;
    const st = document.getElementById('dbState');
    if (!st || !st.parentNode) return;
    const b = document.createElement('button');
    b.id = 'mxOut'; b.type = 'button';
    if (session) {
      b.textContent = 'Выйти' + (me && me.name ? ' (' + me.name + ')' : '');
      b.onclick = async () => { await sb.auth.signOut(); location.reload(); };
    } else {
      b.textContent = 'Войти для ввода';
      b.onclick = () => showLogin();
    }
    st.parentNode.appendChild(b);
    if (session && me && me.role === 'admin') {
      const k = document.createElement('button');
      k.id = 'mxBackup'; k.type = 'button'; k.textContent = 'Копия базы';
      k.title = 'Скачать все данные сайта одним файлом';
      k.onclick = () => backup(k);
      st.parentNode.appendChild(k);
    }
  }

  /* ---------- резервная копия (только admin) ---------- */
  async function readAll(table, cols, order) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from(table).select(cols).order(order).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) break;
    }
    return out;
  }

  async function backup(btn) {
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Собираю копию…';
    try {
      const docs = await readAll('docs', 'path,col,id,data,updated_by,updated_at', 'path');
      const files = {};
      for (const name of ['data.json', 'journal.json', 'houses.json']) {
        const { data, error } = await sb.storage.from(BUCKET).download(name);
        if (error) { files[name] = null; continue; }
        const text = await data.text();
        try { files[name] = JSON.parse(text); } catch (e) { files[name] = text; }
      }
      const dump = { app: 'modex-planning', made_at: new Date().toISOString(), made_by: me && me.name, docs, files };
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      await downloadsApi.save({ filename: 'modex-backup-' + stamp + '.json', data: new Blob([JSON.stringify(dump)], { type: 'application/json' }) });
      btn.textContent = 'Копия скачана';
    } catch (e) {
      console.error(e);
      btn.textContent = 'Ошибка копии';
      alert('Не удалось собрать копию базы: ' + (e.message || e));
    }
    setTimeout(() => { btn.disabled = false; btn.textContent = label; }, 3000);
  }

  async function loadMe() {
    const { data } = await sb.from('app_users').select('id,name,role').eq('id', session.user.id).maybeSingle();
    me = data || { id: session.user.id, name: session.user.email, role: 'viewer' };
  }

  async function start() {
    css();
    if (!configured) { readyResolve(false); return; }
    const { data } = await sb.auth.getSession();
    session = data.session;
    sb.auth.onAuthStateChange((ev, s) => {
      if (ev === 'SIGNED_IN' && !session) { session = s; location.reload(); }
      if (ev === 'SIGNED_OUT') location.reload();
      session = s;
    });
    if (session) await loadMe();          // без входа — просмотр для всех
    readyResolve(true);
    const t = setInterval(() => { if (document.getElementById('dbState')) { addAuthButton(); clearInterval(t); } }, 300);
  }

  /* ---------- файлы данных (data.json, houses.json, journal.json) ---------- */
  async function file(name) {
    const ok = await ready;
    if (!ok) return fetch(name);   // без настроенной базы — как обычный сайт
    const { data, error } = await sb.storage.from(BUCKET).download(name);
    if (error) return new Response('', { status: 404, statusText: error.message });
    return new Response(data, { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  /* ---------- база документов (как в Claude: коллекции и документы) ---------- */
  const split = p => { const i = p.indexOf('/'); return [p.slice(0, i), p.slice(i + 1)]; };
  const snapDoc = (id, data) => ({ id, exists: data != null, data: () => data, metadata: { fromCache: false } });
  const subs = { col: {}, doc: {} };   // col: name -> Set(fn), doc: path -> Set(fn)
  const cache = {};                    // col -> Map(id -> data)
  let channel = null;

  function emitCol(col) {
    const m = cache[col]; if (!m) return;
    const docs = [...m.entries()].map(([id, d]) => snapDoc(id, d));
    (subs.col[col] || []).forEach(fn => { try { fn({ docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } }) } catch (e) { console.error(e) } });
    Object.keys(subs.doc).forEach(p => {
      const [c, id] = split(p);
      if (c === col) subs.doc[p].forEach(fn => { try { fn(snapDoc(id, m.has(id) ? m.get(id) : null)) } catch (e) { console.error(e) } });
    });
  }

  async function loadCol(col) {
    const m = new Map();
    let from = 0;
    for (;;) {
      const { data, error } = await sb.from('docs').select('id,data').eq('col', col).range(from, from + 999);
      if (error) throw error;
      data.forEach(r => m.set(r.id, r.data));
      if (data.length < 1000) break;
      from += 1000;
    }
    cache[col] = m;
    emitCol(col);
  }

  function ensureChannel() {
    if (channel) return;
    channel = sb.channel('docs-all')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, async ev => {
        const row = ev.new && ev.new.col ? ev.new : ev.old;
        const col = row && row.col; if (!col || !cache[col]) return;
        if (ev.eventType === 'DELETE') { cache[col].delete(row.id); emitCol(col); return; }
        // большие документы realtime может прислать без data — дочитываем строку
        let data = ev.new.data;
        if (data === undefined) {
          const r = await sb.from('docs').select('data').eq('path', ev.new.path).maybeSingle();
          data = r.data ? r.data.data : null;
        }
        cache[col].set(row.id, data); emitCol(col);
      })
      .subscribe();
  }

  function subscribe(kind, key, col, fn, onErr) {
    (subs[kind][key] = subs[kind][key] || new Set()).add(fn);
    ensureChannel();
    if (cache[col]) emitCol(col);
    else loadCol(col).catch(e => { console.error(e); onErr && onErr(e); });
    return () => subs[kind][key].delete(fn);
  }

  function dbErr(error) {
    const e = new Error(error.message || String(error));
    e.code = /row-level security|permission/i.test(e.message) ? 'invalid_argument' : (error.code || 'db_error');
    return e;
  }

  function needLogin() {
    showLogin('Войдите, чтобы сохранять изменения');
    const e = new Error('Нужен вход'); e.code = 'invalid_argument'; return e;
  }

  async function put(path, data) {
    if (!session) throw needLogin();
    const [col, id] = split(path);
    const { error } = await sb.from('docs').upsert({ path, col, id, data, updated_by: session.user.id, updated_at: new Date().toISOString() });
    if (error) throw dbErr(error);
    if (cache[col]) { cache[col].set(id, data); emitCol(col); }
  }

  function doc(path) {
    const [col, id] = split(path);
    return {
      id,
      set: data => put(path, JSON.parse(JSON.stringify(data))),
      update: async patch => {
        if (!session) throw needLogin();
        const { data, error } = await sb.from('docs').select('data').eq('path', path).maybeSingle();
        if (error) throw dbErr(error);
        if (!data) { const e = new Error('Документ не найден'); e.code = 'not_found'; throw e; }
        return put(path, Object.assign({}, data.data, JSON.parse(JSON.stringify(patch))));
      },
      delete: async () => {
        if (!session) throw needLogin();
        const { error } = await sb.from('docs').delete().eq('path', path);
        if (error) throw dbErr(error);
        if (cache[col]) { cache[col].delete(id); emitCol(col); }
      },
      get: async () => {
        const { data, error } = await sb.from('docs').select('data').eq('path', path).maybeSingle();
        if (error) throw dbErr(error);
        return snapDoc(id, data ? data.data : null);
      },
      onSnapshot: (fn, onErr) => subscribe('doc', path, col, fn, onErr)
    };
  }

  function collection(col) {
    return {
      doc: id => doc(col + '/' + id),
      add: async data => {
        const id = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, '').slice(0, 20);
        await put(col + '/' + id, JSON.parse(JSON.stringify(data)));
        return doc(col + '/' + id);
      },
      onSnapshot: (fn, onErr) => subscribe('col', col, col, fn, onErr)
    };
  }

  const dbApi = { doc, collection };

  const userApi = {
    id: async () => session ? session.user.id : null,
    can: async what => what === 'data.write' ? !!session && ['editor', 'admin'].includes(me && me.role) : true,
    profiles: async ids => {
      const out = {};
      if (!ids || !ids.length) return out;
      const { data } = await sb.from('app_users').select('id,name').in('id', ids);
      (data || []).forEach(u => out[u.id] = { name: u.name || 'Сотрудник' });
      return out;
    }
  };

  const downloadsApi = {
    save: async ({ filename, data }) => {
      const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
      const a = document.createElement('a');
      a.href = url; a.download = filename || 'file';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  };

  window.MODEX = { ready, file, sb };
  if (configured) {
    window.claude = {
      use: async name => {
        const ok = await ready;
        if (!ok) return null;
        return name === 'db' ? dbApi : name === 'user' ? userApi : name === 'downloads' ? downloadsApi : null;
      }
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
