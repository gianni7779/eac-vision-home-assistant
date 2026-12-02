const $ = id => document.getElementById(id);
const audio = $('audio');
let tracks = [];
let queue = [];
let position = -1;
let current = null;
let uploading = false;

function clock(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  const n = Math.max(0, Math.floor(seconds));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}

function shuffle(items) {
  const output = [...items];
  for (let i = output.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [output[i], output[j]] = [output[j], output[i]];
  }
  return output;
}

function art(url, className = '') {
  const wrap = document.createElement('span');
  wrap.className = className;
  wrap.textContent = '♫';
  const img = document.createElement('img');
  img.src = url;
  img.alt = '';
  img.loading = 'lazy';
  img.onload = () => { wrap.textContent = ''; wrap.append(img); };
  return wrap;
}

function renderList() {
  const term = $('search').value.trim().toLocaleLowerCase();
  const list = $('songList');
  list.replaceChildren();
  const found = tracks.filter(t => `${t.title} ${t.artist} ${t.album}`.toLocaleLowerCase().includes(term));
  $('empty').hidden = tracks.length > 0;
  for (const track of found) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'song' + (current?.id === track.id ? ' active' : '');
    row.setAttribute('aria-label', `Riproduci ${track.title}${track.artist ? ' di ' + track.artist : ''}`);
    const info = document.createElement('span');
    info.className = 'song-info';
    const title = document.createElement('span');
    title.className = 'song-title';
    title.textContent = track.title;
    const artist = document.createElement('span');
    artist.className = 'song-artist';
    artist.textContent = track.artist || 'Artista sconosciuto';
    info.append(title, artist);
    const duration = document.createElement('span');
    duration.className = 'song-duration';
    duration.textContent = clock(track.duration);
    row.append(art(`cover/${track.id}`, 'song-art'), info, duration);
    row.onclick = () => select(track);
    list.append(row);
  }
  if (tracks.length && !found.length) {
    const noResults = document.createElement('div');
    noResults.className = 'empty';
    noResults.textContent = 'Nessun risultato';
    list.append(noResults);
  }
}

async function refresh() {
  try {
    const response = await fetch('api/tracks', {cache: 'no-store'});
    if (!response.ok) throw new Error('Impossibile leggere la raccolta');
    tracks = (await response.json()).tracks;
    $('count').textContent = tracks.length;
    renderList();
  } catch (error) {
    $('empty').hidden = false;
    $('empty').querySelector('p').textContent = error.message;
  }
}

async function playAt(index) {
  if (!queue.length) return;
  position = index;
  current = queue[position];
  $('title').textContent = current.title;
  $('artist').textContent = current.artist || 'Artista sconosciuto';
  $('album').textContent = current.album || 'Musica locale';
  $('duration').textContent = clock(current.duration);
  $('cover').replaceChildren(art(`cover/${current.id}`, 'cover-image'));
  const image = new Image();
  image.onload = () => { if (current?.id === image.dataset.id) $('ambient').style.backgroundImage = `url("${image.src}")`; };
  image.dataset.id = current.id;
  image.src = `cover/${current.id}`;
  image.onerror = () => { $('ambient').style.backgroundImage = ''; };
  audio.src = `audio/${current.id}`;
  renderList();
  try { await audio.play(); } catch { $('play').textContent = '▶'; }
}

function select(track) {
  queue = [track, ...shuffle(tracks.filter(t => t.id !== track.id))];
  playAt(0);
}

function randomStart() {
  if (!tracks.length) { $('add').click(); return; }
  queue = shuffle(tracks);
  playAt(0);
}

function next() {
  if (!queue.length) return randomStart();
  if (tracks.length === 1) return playAt(0);
  if (position + 1 >= queue.length) {
    queue = [current, ...shuffle(tracks.filter(t => t.id !== current.id))];
    position = 0;
  }
  playAt(position + 1);
}

function previous() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (position > 0) playAt(position - 1);
  else audio.currentTime = 0;
}

async function uploadFile(file, path, number, total) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `api/upload?path=${encodeURIComponent(path)}&type=${encodeURIComponent(file.type || '')}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-EAC-Upload', '1');
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) $('progress').value = Math.round(((number + event.loaded / event.total) / total) * 100);
    };
    xhr.onload = () => {
      if (xhr.status === 201) return resolve();
      let message = String(xhr.status);
      try { message = JSON.parse(xhr.responseText).error || message; } catch { message = xhr.responseText || message; }
      reject(new Error(message));
    };
    xhr.onerror = () => reject(new Error(`Connessione interrotta durante ${path}`));
    xhr.send(file);
  });
}

async function upload(files) {
  if (uploading) return;
  // Audio, ZIP, or names without extension (some phones): the server checks the real content.
  const skip = /\.(jpe?g|png|gif|webp|bmp|txt|nfo|pdf|lrc|cue|m3u8?|pls|ini|db|ds_store|url|log|sfv)$/i;
  const accepted = [...files].filter(file => !skip.test(file.name) && !file.name.startsWith('.') && file.size > 0);
  if (!accepted.length) { $('uploadError').textContent = 'Seleziona file audio, uno ZIP o una cartella con canzoni.'; $('uploadError').hidden = false; return; }
  uploading = true;
  $('uploadError').hidden = true;
  $('uploadProgress').hidden = false;
  $('chooseFiles').disabled = $('chooseFolder').disabled = true;
  const failed = [];
  try {
    for (let i = 0; i < accepted.length; i++) {
      const file = accepted[i];
      const path = file.webkitRelativePath || file.name;
      $('uploadStatus').textContent = `Caricamento ${i + 1} di ${accepted.length}: ${file.name}`;
      try { await uploadFile(file, path, i, accepted.length); }
      catch (error) { failed.push(error.message); }
      $('progress').value = Math.round((i + 1) / accepted.length * 100);
    }
    const ok = accepted.length - failed.length;
    $('uploadStatus').textContent = `${ok} di ${accepted.length} file caricati`;
    if (failed.length) {
      $('uploadError').textContent = `Non caricati (${failed.length}): ` + failed.slice(0, 5).join(' · ') + (failed.length > 5 ? ' …' : '');
      $('uploadError').hidden = false;
    }
    await refresh();
  } finally {
    uploading = false;
    $('chooseFiles').disabled = $('chooseFolder').disabled = false;
    $('filesInput').value = $('folderInput').value = '';
  }
}

$('random').onclick = randomStart;
$('refresh').onclick = refresh;
$('search').oninput = renderList;
$('previous').onclick = previous;
$('next').onclick = next;
$('play').onclick = () => {
  if (!current) return randomStart();
  if (audio.paused) audio.play(); else audio.pause();
};
$('shuffle').onclick = () => { if (tracks.length) randomStart(); };
$('seek').oninput = () => { if (Number.isFinite(audio.duration)) audio.currentTime = audio.duration * Number($('seek').value) / 1000; };
$('volume').oninput = () => { audio.volume = Number($('volume').value) / 100; localStorage.setItem('eac-volume', String(audio.volume)); };
audio.onplay = () => { $('play').textContent = 'Ⅱ'; $('play').setAttribute('aria-label', 'Pausa'); };
audio.onpause = () => { $('play').textContent = '▶'; $('play').setAttribute('aria-label', 'Riproduci'); };
audio.ontimeupdate = () => { $('currentTime').textContent = clock(audio.currentTime); $('seek').value = Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.currentTime / audio.duration * 1000) : 0; };
audio.onloadedmetadata = () => { $('duration').textContent = clock(audio.duration); };
audio.onended = next;
audio.onerror = () => { $('album').textContent = 'Il browser non riesce a riprodurre questo formato'; };
const savedVolume = localStorage.getItem('eac-volume');
const storedVolume = savedVolume === null ? NaN : Number(savedVolume);
audio.volume = Number.isFinite(storedVolume) && storedVolume >= 0 && storedVolume <= 1 ? storedVolume : .8;
$('volume').value = Math.round(audio.volume * 100);

const dialog = $('uploadDialog');
$('add').onclick = () => dialog.showModal();
$('closeDialog').onclick = () => dialog.close();
$('chooseFiles').onclick = () => $('filesInput').click();
$('chooseFolder').onclick = () => $('folderInput').click();
$('filesInput').onchange = event => upload(event.target.files);
$('folderInput').onchange = event => upload(event.target.files);
refresh();
