const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream');

const root = __dirname;
const publicDir = path.join(root, 'public');
const downloads = path.join(root, 'downloads');
fs.mkdirSync(downloads, { recursive: true });
const localTool = path.join(root, 'tools', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const executable = process.env.YTDLP_PATH || (fs.existsSync(localTool) ? localTool : 'yt-dlp');
const jobs = new Map();
const domains = ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'tiktok.com', 'instagram.com', 'vimeo.com', 'twitch.tv', 'dailymotion.com', 'facebook.com', 'x.com', 'twitter.com', 'reddit.com', 'redd.it', 'soundcloud.com'];
function validUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const u = new URL(value.trim());
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase();
    if (!domains.some(d => host === d || host.endsWith('.' + d))) return null;
    return u.href;
  } catch { return null; }
}
function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
}
function body(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 8192) { reject(new Error('Слишком большой запрос')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(JSON.parse(data)); } catch { reject(new Error('Некорректный запрос')); } });
    req.on('error', reject);
  });
}
function classifyYtdlpError(stderr, timedOut) {
  if (timedOut) return ['timeout', 'Платформа отвечает слишком долго. Попробуйте позже.'];
  if (/not a bot|sign in|login required|log in|cookies/i.test(stderr)) {
    return ['login_required', 'Платформа ограничила доступ с сервера или требует входа. Попробуйте другое публичное видео.'];
  }
  if (/HTTP Error 403|Forbidden|IP address|too many requests|HTTP Error 429/i.test(stderr)) {
    return ['platform_blocked', 'Платформа ограничила запросы с сервера. Попробуйте позже.'];
  }
  if (/video unavailable|private video|not available|removed|does not exist/i.test(stderr)) {
    return ['unavailable', 'Видео недоступно или имеет ограничения доступа.'];
  }
  if (/javascript runtime|js runtime|challenge|yt-dlp-ejs/i.test(stderr)) {
    return ['runtime', 'Серверу не удалось обработать видео. Попробуйте позже.'];
  }
  return ['extractor_error', 'Не удалось обработать ссылку. Проверьте доступность видео и попробуйте позже.'];
}
function youtubeVideoId(target) {
  const u = new URL(target);
  const host = u.hostname.toLowerCase();
  let id;
  if (host === 'youtu.be') id = u.pathname.split('/')[1];
  else if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com')) {
    const parts = u.pathname.split('/');
    id = ['shorts', 'live', 'embed'].includes(parts[1]) ? parts[2] : u.searchParams.get('v');
  }
  return typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}
async function youtubeMetadata(target) {
  const id = youtubeVideoId(target);
  if (!id) return null;
  const canonical = 'https://www.youtube.com/watch?v=' + id;
  const endpoint = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(canonical);
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!response.ok) return null;
    const data = await response.json();
    if (typeof data.title !== 'string') return null;
    return { title: data.title, thumbnail: data.thumbnail_url, platform: 'Youtube', url: canonical };
  } catch { return null; }
}
function run(args, onData, timeout = 0) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--ignore-config', '--no-playlist', '--no-warnings', '--js-runtimes', 'node', '--socket-timeout', '12', '--retries', '1', '--extractor-retries', '1', ...args], { windowsHide: true });
    let out = '', err = '', timer, timedOut = false;
    if (timeout) timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
    child.stdout.on('data', b => {
      const s = b.toString();
      if (onData) onData(s);
      else if (out.length < 20_000_000) out += s;
    });
    child.stderr.on('data', b => { err = (err + b.toString()).slice(-8000); });
    child.on('error', e => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? 'yt-dlp не найден. Запустите setup.ps1 в папке приложения.' : e.message)); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else {
        const [reason, message] = classifyYtdlpError(err, timedOut);
        console.warn('yt-dlp failed:', reason, 'exit:', code);
        reject(new Error(message));
      }
    });
  });
}
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
let publicOrigin = '';
const configuredUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
if (configuredUrl) {
  const u = new URL(configuredUrl);
  if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error('PUBLIC_URL must be an HTTPS origin, e.g. https://vidpocket.example');
  publicOrigin = u.origin;
}
function escapeHtml(s) { return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
let analyses = 0, requestsInMinute = 0;
const publicMode = Boolean(publicOrigin);
setInterval(() => { requestsInMinute = 0; }, 60000).unref();
if (publicMode) {
  setInterval(() => {
    for (const [id, job] of jobs) {
      if (job.status !== 'running' && Date.now() - job.created > 15 * 60000) {
        jobs.delete(id);
        fs.rm(job.dir, { recursive: true, force: true }, () => {});
      }
    }
  }, 60000).unref();
}
const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || '';
    if (req.method === 'GET' && req.url === '/healthz') return json(res, 200, { ok: true });
    const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    const isPublic = publicOrigin && host.toLowerCase() === new URL(publicOrigin).host.toLowerCase();
    if (!isLocal && !isPublic) return json(res, 403, { error: 'Недопустимый адрес' });
    if (req.headers.origin && req.headers.origin !== (isPublic ? publicOrigin : 'http://' + host)) return json(res, 403, { error: 'Недопустимый источник' });
    const url = new URL(req.url, 'http://' + host);
    if (req.method === 'GET' && url.pathname === '/sitemap.xml') {
      if (!publicOrigin) return json(res, 404, { error: 'Укажите PUBLIC_URL для создания карты сайта.' });
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      return res.end('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + escapeHtml(publicOrigin + '/') + '</loc></url></urlset>');
    }
    if (req.method === 'GET' && url.pathname === '/robots.txt' && publicOrigin) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ' + publicOrigin + '/sitemap.xml\n');
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      if (publicMode && ++requestsInMinute > 30) return json(res, 429, { error: 'Слишком много запросов. Повторите через минуту.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Ожидается JSON' });
      const data = await body(req);
      const target = validUrl(data.url);
      if (!target) return json(res, 400, { error: 'Введите ссылку на поддерживаемую платформу.' });
      if (url.pathname === '/api/analyze') {
        const youtube = await youtubeMetadata(target);
        if (youtube) return json(res, 200, youtube);
        if (analyses >= 3) return json(res, 429, { error: 'Сервер занят. Попробуйте позже.' });
        analyses++;
        let raw;
        try { raw = await run(['--dump-single-json', '--skip-download', '--', target], null, 90000); }
        finally { analyses--; }
        const v = JSON.parse(raw);
        if (v._type === 'playlist') return json(res, 400, { error: 'Укажите ссылку на отдельное видео.' });
        return json(res, 200, { title: v.title, duration: v.duration, thumbnail: v.thumbnail, platform: v.extractor_key || v.extractor, url: target });
      }
      if (url.pathname === '/api/download') {
        if ([...jobs.values()].filter(j => j.status === 'running').length >= 2) return json(res, 429, { error: 'Дождитесь завершения текущих загрузок.' });
        if (publicMode && jobs.size >= 5) return json(res, 429, { error: 'Хранилище временно заполнено. Попробуйте позже.' });
        const formats = { '1080': 'bv*[height<=1080]+ba/b[height<=1080]', '720': 'bv*[height<=720]+ba/b[height<=720]', '480': 'bv*[height<=480]+ba/b[height<=480]', audio: 'ba/b' };
        const quality = String(data.quality);
        if (!Object.hasOwn(formats, quality)) return json(res, 400, { error: 'Выберите формат.' });
        const id = randomUUID();
        const dir = path.join(downloads, id);
        fs.mkdirSync(dir);
        const job = { id, status: 'running', progress: 0, dir, created: Date.now() };
        jobs.set(id, job);
        const args = ['--newline', '--progress', '--progress-template', 'download:PROGRESS:%(progress._percent_str)s', '--no-part', '-f', formats[quality], '-o', path.join(dir, 'video.%(ext)s')];
        if (quality === 'audio') args.push('-x', '--audio-format', 'mp3');
        else args.push('--merge-output-format', 'mp4');
        if (publicMode) args.push('--max-filesize', '500M');
        args.push('--', target);
        let pending = '';
        run(args, s => {
          pending += s;
          const matches = [...pending.matchAll(/PROGRESS:\s*([\d.]+)%/g)];
          if (matches.length) job.progress = Math.min(99, Number(matches.at(-1)[1]));
          pending = pending.slice(-150);
        }, publicMode ? 15 * 60000 : 0).then(() => {
          const file = fs.readdirSync(dir).find(f => /^video\.(mp4|mkv|webm|m4a|mp3|mov|ogg|opus)$/i.test(f));
          if (!file) throw new Error('Готовый файл не найден.');
          job.file = file; job.progress = 100; job.status = 'done';
        }).catch(e => { job.status = 'error'; job.error = e.message; });
        return json(res, 202, { id });
      }
      return json(res, 404, { error: 'Не найдено' });
    }
    const match = url.pathname.match(/^\/api\/jobs\/([a-f0-9-]+)(\/file)?$/);
    if (req.method === 'GET' && match) {
      const job = jobs.get(match[1]);
      if (!job) return json(res, 404, { error: 'Загрузка не найдена' });
      if (match[2]) {
        if (job.status !== 'done') return json(res, 409, { error: 'Файл ещё не готов' });
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="vidpocket.' + path.extname(job.file).slice(1) + '"' });
        return pipeline(fs.createReadStream(path.join(job.dir, job.file)), res, () => {});
      }
      return json(res, 200, { status: job.status, progress: job.progress, error: job.error });
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'Метод не поддерживается' });
    const filename = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return json(res, 404, { error: 'Не найдено' });
    const file = path.join(publicDir, filename);
    if (!fs.existsSync(file)) return json(res, 404, { error: 'Не найдено' });
    if (filename === 'index.html' && publicOrigin) {
      const schema = JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebSite', name: 'VidPocket', url: publicOrigin + '/' }).replace(/</g, '\\u003c');
      const tags = '<link rel="canonical" href="' + escapeHtml(publicOrigin + '/') + '"><meta property="og:url" content="' + escapeHtml(publicOrigin + '/') + '"><script type="application/ld+json">' + schema + '</script>';
      const html = fs.readFileSync(file, 'utf8').replace('</head>', tags + '</head>');
      res.writeHead(200, { 'Content-Type': mime['.html'], 'X-Content-Type-Options': 'nosniff' });
      return res.end(html);
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    pipeline(fs.createReadStream(file), res, () => {});
  } catch (e) { if (!res.headersSent) json(res, 400, { error: e.message }); }
});
server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => console.log('VidPocket: http://localhost:' + server.address().port));
