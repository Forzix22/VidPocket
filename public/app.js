const $ = id => document.getElementById(id);
let selectedUrl = '';
function notice(message, error = false) {
  $('notice').textContent = message;
  $('notice').className = error ? 'error' : '';
  $('notice').hidden = !message;
}
async function post(endpoint, data) {
  const res = await fetch('/api/' + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || 'Ошибка сервера');
  return result;
}
$('paste').onclick = async () => {
  try { $('url').value = await navigator.clipboard.readText(); $('url').focus(); }
  catch { $('url').focus(); notice('Вставьте ссылку с помощью Ctrl+V или Cmd+V.'); }
};
$('url').oninput = () => { selectedUrl = ''; $('result').hidden = true; notice(''); };
$('urlForm').onsubmit = async event => {
  event.preventDefault();
  $('result').hidden = true;
  $('analyze').disabled = true;
  notice('Получаем информацию о видео…');
  const url = $('url').value.trim();
  try {
    const data = await post('analyze', { url });
    selectedUrl = data.url;
    $('videoTitle').textContent = data.title || 'Видео';
    const duration = Number.isFinite(data.duration) ? Math.floor(data.duration / 60) + ':' + String(Math.floor(data.duration % 60)).padStart(2, '0') : '';
    $('videoMeta').textContent = [data.platform, duration].filter(Boolean).join(' · ');
    const thumb = $('thumb');
    thumb.hidden = true;
    if (data.thumbnail && /^https:\/\//i.test(data.thumbnail)) {
      thumb.onload = () => { thumb.hidden = false; };
      thumb.onerror = () => { thumb.hidden = true; };
      thumb.src = data.thumbnail;
    }
    $('result').hidden = false;
    notice('');
  } catch (e) { notice(e.message, true); }
  finally { $('analyze').disabled = false; }
};
function historyItems() {
  try { return JSON.parse(localStorage.getItem('clipflow-history') || '[]'); } catch { return []; }
}
function saveHistory(item) {
  try { localStorage.setItem('clipflow-history', JSON.stringify([item, ...historyItems()].slice(0, 30))); } catch {}
}
$('downloadBtn').onclick = async () => {
  if (!selectedUrl) return;
  $('downloadBtn').disabled = true;
  const url = selectedUrl, title = $('videoTitle').textContent;
  try {
    const { id } = await post('download', { url, quality: $('quality').value });
    notice('Подготавливаем файл… 0%');
    let job;
    do {
      await new Promise(resolve => setTimeout(resolve, 1200));
      const res = await fetch('/api/jobs/' + id);
      job = await res.json();
      if (!res.ok || job.status === 'error') throw new Error(job.error || 'Ошибка загрузки');
      notice('Подготавливаем файл… ' + Math.round(job.progress) + '%');
    } while (job.status === 'running');
    if (job.status !== 'done') throw new Error('Неизвестный статус загрузки');
    saveHistory({ title, url, date: new Date().toISOString() });
    notice('Файл готов. Начинаем скачивание.');
    const a = document.createElement('a');
    a.href = '/api/jobs/' + id + '/file';
    a.download = '';
    document.body.append(a); a.click(); a.remove();
  } catch (e) { notice(e.message, true); }
  finally { $('downloadBtn').disabled = false; }
};
$('historyBtn').onclick = () => {
  const list = $('historyList');
  list.replaceChildren();
  const items = historyItems();
  if (!items.length) list.textContent = 'Здесь появятся ваши загрузки.';
  for (const item of items) {
    const button = document.createElement('button');
    button.textContent = item.title;
    button.onclick = () => {
      $('url').value = item.url;
      $('history').close();
      $('url').dispatchEvent(new Event('input'));
      $('url').scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('url').focus();
    };
    list.append(button);
  }
  $('history').showModal();
};
$('closeHistory').onclick = () => $('history').close();
$('clearHistory').onclick = () => { localStorage.removeItem('clipflow-history'); $('historyList').textContent = 'История очищена.'; };
