// juris. — appli de révision qui tourne sur l'ordinateur, avec le Claude de l'utilisatrice.
// Lance une petite page sur http://localhost:4321 ; les demandes passent par Claude Code
// (« claude -p »), connecté à son propre abonnement Claude. Ses données restent dans le dossier data/.
import http from 'node:http';
import { readFile, writeFile, mkdir, rename, copyFile, access, rm, readdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { spawn, exec, execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
// Dans l'appli Mac, les données vont dans Documents/juris (facile à sauvegarder).
const work = process.env.JURIS_WORK || path.join(dir, '.claude-work'); // dossier vide : rien d'autre ne s'en mêle
const data = process.env.JURIS_DATA || path.join(dir, 'data');

// ---------- mises à jour automatiques ----------
// L'app (ce dossier) se met à jour depuis l'adresse « source » de version.json. Les données (JURIS_DATA) ne sont jamais touchées.
const readJSON = async f => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } };
const META = (await readJSON(path.join(dir, 'version.json'))) || { version: 0 };
const APPDIR = process.env.JURIS_APPDIR; // défini seulement dans l'app Mac
let pending = 0, lastPing = 0;
const pendingSort = [];
async function checkUpdate() {
  if (!APPDIR || !META.source) return;
  try {
    const remote = await fetch(META.source + 'version.json?t=' + Date.now(), { cache: 'no-store' }).then(r => r.ok ? r.json() : null);
    if (!remote || !(remote.version > META.version) || remote.version <= pending) return;
    const broken = await readJSON(path.join(APPDIR + '.broken', 'version.json'));
    if (broken && broken.version === remote.version) return; // cette version n'a pas démarré : on ne la réinstalle pas
    const tmp = APPDIR + '.new'; await rm(tmp, { recursive: true, force: true });
    for (const f of remote.files || []) {
      if (!/^[\w.\-]+(\/[\w.\-]+)*$/.test(f) || f.includes('..')) throw new Error('fichier refusé : ' + f);
      const r = await fetch((remote.source || META.source) + f + '?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error(f + ' : ' + r.status);
      const out = path.join(tmp, ...f.split('/')); await mkdir(path.dirname(out), { recursive: true });
      await writeFile(out, Buffer.from(await r.arrayBuffer()));
    }
    await writeFile(path.join(tmp, 'version.json'), JSON.stringify({ ...remote, source: remote.source || META.source }, null, 1));
    await run(process.execPath, ['--check', path.join(tmp, 'server.mjs')]);
    if (!(await readFile(path.join(tmp, 'index.html'), 'utf8')).includes('</html>')) throw new Error('index.html incomplet');
    await rm(APPDIR + '.prev', { recursive: true, force: true });
    try { await rename(APPDIR, APPDIR + '.prev'); } catch {}
    await rename(tmp, APPDIR);
    pending = remote.version;
    console.log('Mise à jour ' + remote.version + ' prête : active au prochain lancement.');
  } catch (e) { console.warn('Mise à jour impossible :', e.message); }
}
// planning de départ livré avec l'installation (jamais dans le code publié)
async function seedIfEmpty() {
  const seed = process.env.JURIS_SEED && await readJSON(process.env.JURIS_SEED);
  if (seed && seed.etat && !(await readJSON(path.join(data, 'etat.json')))) await writeKey('etat', seed.etat);
}
await mkdir(work, { recursive: true });
await mkdir(data, { recursive: true });
const PORT = +process.env.JURIS_PORT || 4321, URL = 'http://localhost:' + PORT;
const win = process.platform === 'win32';

// Photos de notes : enregistrées le temps de la demande, converties en JPEG (HEIC d'iPhone compris), puis effacées.
async function savePhotos(images) {
  const up = path.join(work, 'photos-' + Date.now());
  await mkdir(up, { recursive: true });
  const files = [];
  for (const [i, d] of images.entries()) {
    const m = /^data:([^;]+);base64,(.*)$/s.exec(d); if (!m) continue;
    const ext = (m[1].split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'jpg';
    const src = path.join(up, 'page' + (i + 1) + '.' + ext);
    await writeFile(src, Buffer.from(m[2], 'base64'));
    let out = src;
    if (process.platform === 'darwin' && ext !== 'pdf') {
      const jpg = path.join(up, 'page' + (i + 1) + '-ok.jpg');
      const ok = await new Promise(r => exec(`sips -s format jpeg -Z 2200 "${src}" --out "${jpg}"`, e => r(!e)));
      if (ok) out = jpg;
    }
    files.push(out);
  }
  return { up, files };
}

// Le « drive » : un dossier par matière dans data/fichiers.
const FILES = path.join(data, 'fichiers');
const clean = s => String(s || '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+/, '').trim().slice(0, 120);
// un dossier peut contenir des sous-dossiers : « Droit constitutionnel/TD/Séance 3 »
const cleanDir = d => String(d || '').split('/').map(clean).filter(Boolean).join('/');
const dpath = d => { const c = cleanDir(d); if (!c) throw new Error('Nom de dossier invalide'); return path.join(FILES, ...c.split('/')); };
const fpath = (mat, name) => { const n = clean(name); if (!n) throw new Error('Nom de fichier invalide'); return path.join(dpath(mat), n); };
async function freeName(dirp, name) { // ne remplace jamais un fichier existant
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) { const n = i === 1 ? name : `${base} (${i})${ext}`; try { await access(path.join(dirp, n)); } catch { return n; } }
}
async function listFiles() {
  await mkdir(FILES, { recursive: true });
  const out = [];
  async function walk(rel) {
    for (const e of await readdir(rel ? path.join(FILES, ...rel.split('/')) : FILES, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { out.push({ dir: true, mat: r }); await walk(r); }
      else if (e.isFile() && rel) { const st = await stat(path.join(FILES, ...r.split('/'))); out.push({ mat: rel, name: e.name, size: st.size, mtime: st.mtimeMs }); }
    }
  }
  await walk('');
  return out;
}
const TYPES = { m4a: 'audio/mp4', mp4: 'audio/mp4', webm: 'audio/webm', mp3: 'audio/mpeg', wav: 'audio/wav', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };

// ---------- podcasts : voix françaises du Mac (say) + conversion en .m4a (afconvert) ----------
const run = (cmd, args) => new Promise((ok, ko) => execFile(cmd, args, { maxBuffer: 1 << 24 }, (e, out) => e ? ko(e) : ok(out)));
async function pickVoices() {
  const list = (await run('say', ['-v', '?'])).split('\n').map(l => { const m = /^(.+?)\s{2,}([a-z]{2}_[A-Z]{2})/.exec(l); return m && { name: m[1].trim(), loc: m[2] }; }).filter(Boolean);
  const fr = list.filter(v => v.loc === 'fr_FR'), any = list.filter(v => v.loc.startsWith('fr'));
  const find = prefs => { for (const p of prefs) { const v = fr.find(v => v.name.startsWith(p)) || any.find(v => v.name.startsWith(p)); if (v) return v.name; } return null; };
  const A = find(['Audrey (Premium)', 'Audrey (Enhanced)', 'Aurélie (Premium)', 'Aurélie (Enhanced)', 'Audrey', 'Aurélie', 'Marie', 'Amélie', 'Flo (Français (France))']) || (any[0] || {}).name;
  const B = find(['Thomas (Premium)', 'Thomas (Enhanced)', 'Thomas', 'Jacques', 'Eddy (Français (France))']) || (any[1] || any[0] || {}).name;
  if (!A || !B) throw new Error('Aucune voix française sur ce Mac (Réglages > Accessibilité > Contenu énoncé > Voix).');
  return { A, B };
}
function pcm(buf) { // extrait les données audio d'un WAV
  let o = 12;
  while (o + 8 <= buf.length) { const id = buf.toString('ascii', o, o + 4), sz = buf.readUInt32LE(o + 4); if (id === 'data') return buf.subarray(o + 8, o + 8 + sz); o += 8 + sz + (sz % 2); }
  return Buffer.alloc(0);
}
function wav(data, rate = 22050) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
async function makePodcast({ titre, mat, lignes }) {
  if (process.platform !== 'darwin') throw new Error('Les podcasts audio demandent un Mac.');
  const v = await pickVoices(), tmp = path.join(work, 'podcast-' + Date.now());
  await mkdir(tmp, { recursive: true });
  try {
    const parts = new Array(lignes.length);
    let next = 0;
    const worker = async () => { while (next < lignes.length) { const i = next++; const l = lignes[i];
      const txt = path.join(tmp, i + '.txt'), out = path.join(tmp, i + '.wav');
      await writeFile(txt, String(l.t || ''));
      await run('say', ['-v', l.v === 'B' ? v.B : v.A, '-r', '205', '-f', txt, '-o', out, '--data-format=LEI16@22050']);
      parts[i] = pcm(await readFile(out)); } };
    await Promise.all([1, 2, 3, 4].map(worker));
    const gap = Buffer.alloc(Math.round(22050 * 0.35) * 2);
    const all = path.join(tmp, 'all.wav');
    await writeFile(all, wav(Buffer.concat(parts.flatMap(p => [p, gap]))));
    const dirp = dpath(mat); await mkdir(dirp, { recursive: true });
    const name = await freeName(dirp, clean('Podcast – ' + (titre || 'révision')) + '.m4a');
    await run('afconvert', ['-f', 'm4af', '-d', 'aac', all, path.join(dirp, name)]);
    return { mat: cleanDir(mat), name, voix: v };
  } finally { rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}

async function askClaude(prompt, images = [], docs = [], model = 'sonnet') {
  let up = null, tools = '';
  const dirs = [];
  if (docs.length) {
    const paths = docs.map(d => fpath(d.mat, d.name));
    tools = 'Read'; dirs.push(FILES);
    prompt = 'Le document de cours est dans ce fichier ; ouvre-le avec l\'outil Read avant de répondre :\n' + paths.join('\n') + '\n\n' + prompt;
  }
  if (images.length) {
    const s = await savePhotos(images); up = s.up;
    tools = 'Read'; // lecture seule, pour regarder les photos
    prompt = 'Les photos ou PDF de son cours sont dans ces fichiers, dans l\'ordre ; ouvre chacun avec l\'outil Read avant de répondre :\n' + s.files.join('\n') + '\n\n' + prompt;
  }
  try { return await runClaude(prompt, tools, dirs, model); } finally { if (up) rm(up, { recursive: true, force: true }).catch(() => {}); }
}

// Mode allégé : sans le contexte habituel de Claude Code (outils, réglages, extensions), une demande coûte ~40 fois moins sur l'abonnement.
const LEAN = ['--system-prompt', "Tu es l'assistant de révision intégré à juris, une app pour une étudiante en droit. Suis exactement les consignes du message. Réponds en français.", '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'];
function runClaude(prompt, tools, dirs = [], model = 'sonnet') {
  return new Promise((resolve, reject) => {
    // Pas d'outil (ou seulement la lecture des photos) : Claude lit ce qu'on lui envoie et répond.
    const p = spawn('claude', ['-p', '--output-format', 'text', '--model', model === 'haiku' ? 'haiku' : 'sonnet', ...(win ? [] : LEAN), '--tools', tools, ...dirs.flatMap(d => ['--add-dir', d])], { cwd: work, shell: win });
    let out = '', err = '';
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (err += d));
    p.on('error', () => reject(new Error("Claude Code est introuvable. Installe-le puis connecte-toi (voir INSTALLATION.txt).")));
    p.on('close', code => {
      if (code === 0) return resolve(out);
      const msg = /log ?in|auth|credential/i.test(err + out) ? "Claude Code n'est pas connecté : ouvre un terminal, tape « claude » et connecte-toi avec ton compte." : (err || out || 'claude a échoué (' + code + ')');
      reject(new Error(msg.trim()));
    });
    p.stdin.end(prompt);
  });
}

const KEYS = ['etat', 'fiches', 'cartes', 'annots', 'chats'];
async function readKey(k) { try { return JSON.parse(await readFile(path.join(data, k + '.json'), 'utf8')); } catch { return null; } }
async function writeKey(k, v) {
  await mkdir(data, { recursive: true });
  const f = path.join(data, k + '.json');
  try { await access(f); await copyFile(f, f + '.bak'); } catch {}
  await writeFile(f + '.tmp', JSON.stringify(v));
  await rename(f + '.tmp', f);
}

const openBrowser = () => exec(win ? `start "" "${URL}"` : process.platform === 'darwin' ? `open "${URL}"` : `xdg-open "${URL}"`);

const server = http.createServer(async (req, res) => {
  const json = (code, v) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
  try {
    const u = req.url.split('?')[0];
    // protection : seule la fenêtre juris (ou un outil local sans navigateur) peut modifier quelque chose
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin && origin !== 'http://localhost:' + PORT && origin !== 'http://127.0.0.1:' + PORT) return json(403, { error: 'refusé' });
    // « Ranger avec juris » (clic droit dans le Finder) : copie les fichiers dans « À ranger », la fenêtre juris les range
    if (req.method === 'POST' && u === '/api/inbox') {
      let body = ''; for await (const c of req) body += c;
      const inbox = dpath('À ranger'); await mkdir(inbox, { recursive: true });
      const names = [];
      for (const p of (JSON.parse(body).paths || []).slice(0, 30)) {
        try {
          const st = await stat(p); if (!st.isFile() || st.size > 300e6 || path.resolve(p).startsWith(data)) continue;
          const n = await freeName(inbox, clean(path.basename(p))); await copyFile(p, path.join(inbox, n)); names.push(n);
        } catch {}
      }
      pendingSort.push(...names); await writeFile(path.join(data, 'a-ranger.json'), JSON.stringify(pendingSort));
      return json(200, { ok: true, names, window: Date.now() - lastPing < 8000 });
    }
    if (u === '/api/inbox/pending') {
      lastPing = Date.now();
      if (!pendingSort.length) { const saved = await readJSON(path.join(data, 'a-ranger.json')); if (Array.isArray(saved)) pendingSort.push(...saved); }
      const names = pendingSort.splice(0); if (names.length) await writeFile(path.join(data, 'a-ranger.json'), '[]');
      return json(200, { names });
    }
    if (req.method === 'POST' && u === '/api/claude') {
      let body = ''; for await (const c of req) body += c;
      const b = JSON.parse(body);
      return json(200, { text: await askClaude(b.prompt, Array.isArray(b.images) ? b.images.slice(0, 12) : [], Array.isArray(b.docs) ? b.docs.slice(0, 3) : [], b.model) });
    }
    if (u === '/api/podcast' && req.method === 'POST') {
      let body = ''; for await (const c of req) body += c;
      return json(200, await makePodcast(JSON.parse(body)));
    }
    if (u === '/api/files' && req.method === 'GET') return json(200, await listFiles());
    if (u === '/api/files' && req.method === 'POST') {
      const q = new URLSearchParams(req.url.split('?')[1] || '');
      const dirp = dpath(q.get('mat'));
      await mkdir(dirp, { recursive: true });
      const name = await freeName(dirp, clean(q.get('name')));
      const chunks = []; for await (const c of req) chunks.push(c);
      await writeFile(path.join(dirp, name), Buffer.concat(chunks));
      return json(200, { ok: true, name });
    }
    if (u === '/api/files/action' && req.method === 'POST') {
      let body = ''; for await (const c of req) body += c;
      const b = JSON.parse(body);
      // dossiers
      if (b.action === 'mkdir') { const d = dpath(b.dir); await mkdir(d, { recursive: true }); return json(200, { ok: true, dir: cleanDir(b.dir) }); }
      if (b.action === 'rmdir') { const d = dpath(b.dir); if (d === FILES) throw new Error('Dossier invalide'); await rm(d, { recursive: true, force: true }); return json(200, { ok: true }); }
      if (b.action === 'mvdir') { // renommer et/ou déplacer un dossier, sans jamais écraser
        const from = dpath(b.dir), to = cleanDir(b.to);
        if (to === cleanDir(b.dir) || (to + '/').startsWith(cleanDir(b.dir) + '/')) throw new Error('Impossible de mettre un dossier dans lui-même');
        const parent = path.dirname(path.join(FILES, ...to.split('/'))); await mkdir(parent, { recursive: true });
        const n = await freeName(parent, path.basename(to)); await rename(from, path.join(parent, n));
        return json(200, { ok: true, dir: path.relative(FILES, path.join(parent, n)).split(path.sep).join('/') });
      }
      const f = fpath(b.mat, b.name);
      if (b.action === 'rename') { const n = await freeName(path.dirname(f), clean(b.to)); await rename(f, path.join(path.dirname(f), n)); return json(200, { ok: true, name: n }); }
      if (b.action === 'delete') { await rm(f); return json(200, { ok: true }); }
      if (b.action === 'move') { const dirp = dpath(b.to); await mkdir(dirp, { recursive: true }); const n = await freeName(dirp, clean(b.name)); await rename(f, path.join(dirp, n)); return json(200, { ok: true, name: n }); }
      if (b.action === 'open' || b.action === 'reveal') {
        const cmd = win ? (b.action === 'open' ? `start "" "${f}"` : `explorer /select,"${f}"`) : process.platform === 'darwin' ? `open ${b.action === 'reveal' ? '-R ' : ''}"${f}"` : `xdg-open "${path.dirname(f)}"`;
        exec(cmd); return json(200, { ok: true });
      }
      return json(400, { error: 'action inconnue' });
    }
    if (u.startsWith('/api/files/') && req.method === 'GET') {
      const [mat, name] = u.slice(11).split('/').map(decodeURIComponent);
      const f = fpath(mat, name), ext = path.extname(f).slice(1).toLowerCase();
      await access(f);
      res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream' });
      return createReadStream(f).pipe(res);
    }
    if (u === '/api/version') return json(200, { version: META.version, pending });
    if (req.method === 'GET' && u === '/api/data') {
      await seedIfEmpty();
      return json(200, { etat: await readKey('etat'), fiches: await readKey('fiches'), cartes: await readKey('cartes'), annots: await readKey('annots'), chats: await readKey('chats') });
    }
    const m = u.match(/^\/api\/data\/(\w+)$/);
    if (req.method === 'PUT' && m && KEYS.includes(m[1])) {
      let body = ''; for await (const c of req) body += c;
      await writeKey(m[1], JSON.parse(body));
      return json(200, { ok: true });
    }
    if (/^\/vendor\/pdf(\.worker)?\.min\.js$/.test(u)) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'max-age=86400' });
      return res.end(await readFile(path.join(dir, u.slice(1))));
    }
    // Word / texte -> HTML pour le mode Réviser (macOS textutil), et export d'une version annotée en .docx (l'original n'est jamais modifié)
    if (u === '/api/html' && req.method === 'POST') {
      let body = ''; for await (const c of req) body += c;
      const { mat, name } = JSON.parse(body), src = fpath(mat, name);
      const html = await run('textutil', ['-convert', 'html', '-stdout', src]);
      const m = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html), st = /<style[^>]*>([\s\S]*?)<\/style>/i.exec(html);
      return json(200, { html: m ? m[1] : html, style: st ? st[1] : '' });
    }
    if (u === '/api/export' && req.method === 'POST') {
      let body = ''; for await (const c of req) body += c;
      const { mat, name, html } = JSON.parse(body);
      const dirp = dpath(mat); await mkdir(dirp, { recursive: true });
      const tmp = path.join(work, 'export-' + Date.now() + '.html');
      await writeFile(tmp, '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' + html + '</body></html>');
      try {
        const out = await freeName(dirp, clean(String(name).replace(/\.[^.]+$/, '') + ' – annoté') + '.docx');
        await run('textutil', ['-convert', 'docx', tmp, '-output', path.join(dirp, out)]);
        return json(200, { mat: cleanDir(mat), name: out });
      } finally { rm(tmp, { force: true }).catch(() => {}); }
    }
    if (u === '/icon.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(await readFile(path.join(dir, 'icon.png')));
    }
    if (u === '/' || u === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(await readFile(path.join(dir, 'index.html')));
    }
    res.writeHead(404); res.end();
  } catch (e) { json(500, { error: String(e.message || e) }); }
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.log('juris tourne déjà : ouverture du navigateur.'); openBrowser(); setTimeout(() => process.exit(0), 500); }
  else { console.error(e); process.exit(1); }
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('juris est lancé : ' + URL + '\nLaisse cette fenêtre ouverte pendant que tu travailles. Ferme-la pour arrêter.');
  if (!process.env.JURIS_NO_OPEN) openBrowser();
  setTimeout(checkUpdate, 4000); setInterval(checkUpdate, 6 * 3600e3);
});
