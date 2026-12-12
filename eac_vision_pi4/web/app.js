'use strict';

const $ = id => document.getElementById(id);
const base = location.pathname.endsWith('/') ? location.pathname : location.pathname + '/';
const apiUrl = path => base + path;
let state = null, page = 'live', players = [], visibleIds = '', selectedCam = null, toastTimer = 0, hideTimer = 0, storageDirty = false;
let reorderMode = false, moveSource = null, savingOrder = false;
let recordingSegments = [], recordingEvents = [], recordingIndex = -1, pendingSeek = 0, recordingLoad = 0, recordingPreload = null, recordingPreloadIndex = -1;
let previewIndex = -1, previewOffset = 0, previewLast = 0, previewDragging = false, previewSecond = 0, skipTimelineClick = false;
let detailCamId = null, detailPlayer = null, detailCams = [], detailAudioAvailable = false, detailAudioChecked = false, detailAudioOn = false, preferredRecordingCam = null;
let budget = Number(localStorage.getItem('eac-live-budget') || '4');
if (![4, 8, 16].includes(budget)) budget = 4;
$('live-budget').value = String(budget);

function toast(message) {
  const el = $('toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}
async function request(path, options = {}) {
  const response = await fetch(apiUrl(path), {cache:'no-store', ...options});
  if (!response.ok) { const body=(await response.text()).trim(); throw new Error(/^\s*</.test(body) ? `HTTP ${response.status}` : (body.slice(0, 250) || `HTTP ${response.status}`)); }
  return response.json();
}
function showControls() {
  document.body.classList.add('controls-visible');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (page === 'live' && !reorderMode && !document.body.classList.contains('menu-open')) document.body.classList.remove('controls-visible'); }, 3500);
}
function setPage(next) {
  if (next !== 'live' && reorderMode) setReorderMode(false);
  if (next !== 'live' && detailCamId) closeCameraDetail(false);
  page = next;
  document.body.classList.toggle('live-mode', page === 'live');
  document.body.classList.remove('menu-open');
  document.body.classList.remove('nav-hover');
  $('nav-backdrop').hidden = true;
  document.body.classList.add('controls-visible');
  for (const name of ['live','recordings','settings']) $(name+'-page').hidden = name !== page;
  for (const el of document.querySelectorAll('.nav')) el.classList.toggle('active', el.dataset.page === page);
  $('page-title').textContent = ({live:'Telecamere',recordings:'Registrazioni',settings:'Impostazioni'})[page];
  $('top-subtitle').textContent = page === 'live' ? 'Vista Principale' : 'EAC Vision Home Assistant';
  $('live-budget-label').hidden = page !== 'live';
  $('reorder-button').hidden = page !== 'live';
  if (page !== 'live') { stopPlayers(); visibleIds = ''; }
  if (page !== 'recordings') stopRecordingPlayback();
  if (page === 'live') renderLive(true);
  if (page === 'recordings') loadRecordings();
  if (page === 'settings') renderSettings();
  showControls();
}

function stopPlayers() {
  players.forEach(p => p.stop()); players = [];
  for (const video of document.querySelectorAll('#camera-grid video')) { video.pause(); video.removeAttribute('src'); video.load(); video.style.display='none'; }
}
function cameraRows(n) {
  const w = $('camera-grid').clientWidth || innerWidth, h = $('camera-grid').clientHeight || innerHeight;
  let best = 1, score = Infinity;
  for (let rows=1; rows<=n; rows++) {
    const avg = n/rows, ratio = (w/avg)/(h/rows);
    const cost = Math.abs(Math.log(ratio/(16/9))) + (rows * Math.ceil(avg)-n)*.06;
    if (cost < score) { score=cost; best=rows; }
  }
  const result=[], quotient=Math.floor(n/best), extra=n%best;
  for (let i=0;i<best;i++) result.push(quotient+(i<extra?1:0));
  return result;
}
function orderedLiveCameras() {
  const selected = state.cameras.filter(cam => cam.selected && cam.has_source);
  const order = Array.isArray(state.selected_order) ? state.selected_order : [];
  const byId = new Map(selected.map(cam => [cam.id, cam]));
  return [...order.map(id => byId.get(id)).filter(Boolean), ...selected.filter(cam => !order.includes(cam.id))].slice(0, 16);
}
function setReorderMode(enabled) {
  reorderMode = enabled; moveSource = null;
  document.body.classList.toggle('reorder-mode', enabled);
  $('reorder-button').textContent = enabled ? 'Fine' : 'Sposta';
  $('reorder-button').setAttribute('aria-pressed', String(enabled));
  $('reorder-help').hidden = !enabled;
  for (const tile of document.querySelectorAll('#camera-grid .tile')) {
    tile.draggable = enabled;
    tile.classList.remove('move-source', 'move-target');
    tile.setAttribute('aria-label', (enabled ? 'Sposta ' : 'Apri ') + (state?.cameras.find(cam => cam.id === tile.dataset.id)?.name || 'telecamera'));
  }
  showControls();
}
async function moveSelectedCamera(from, to) {
  if (savingOrder || !state || from === to) return;
  const visible = orderedLiveCameras().map(cam => cam.id);
  const source = visible.indexOf(from), target = visible.indexOf(to);
  if (source < 0 || target < 0) return;
  visible.splice(target, 0, visible.splice(source, 1)[0]);
  const visibleSet = new Set(visible), current = state.selected_order;
  let index = 0;
  const order = current.map(id => visibleSet.has(id) ? visible[index++] : id);
  savingOrder = true;
  try {
    const saved = await request('api/view/order', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({order})});
    state.selected_order = saved.selected_order;
    moveSource = null;
    renderLive(true);
    toast('Ordine salvato nella vista Principale');
  } catch (error) { toast('Ordine non salvato: ' + error.message); }
  finally { savingOrder = false; }
}
function chooseLiveTile(id) {
  if (!reorderMode) { openCameraDetail(id); return; }
  if (savingOrder) return;
  if (!moveSource) {
    moveSource = id;
    for (const tile of document.querySelectorAll('#camera-grid .tile')) tile.classList.toggle('move-source', tile.dataset.id === id);
    toast('Ora tocca la posizione in cui vuoi spostare la telecamera');
  } else if (moveSource === id) {
    moveSource = null;
    for (const tile of document.querySelectorAll('#camera-grid .tile')) tile.classList.remove('move-source');
  } else moveSelectedCamera(moveSource, id);
}
// Viste condivise con le app (stessi layout di EAC Vision PC/TV): [x, y, larghezza, altezza]
const VIEW_LAYOUTS={
  L6:{cols:3,rows:3,cells:[[0,0,2,2],[2,0,1,1],[2,1,1,1],[0,2,1,1],[1,2,1,1],[2,2,1,1]]},
  L7:{cols:4,rows:4,cells:[[1,1,2,2],[1,0,2,1],[3,0,1,2],[3,2,1,2],[1,3,2,1],[0,2,1,2],[0,0,1,2]]},
  L8:{cols:4,rows:4,cells:[[0,0,3,3],[3,0,1,1],[3,1,1,1],[3,2,1,1],[0,3,1,1],[1,3,1,1],[2,3,1,1],[3,3,1,1]]},
  L13:{cols:4,rows:4,cells:[[1,1,2,2],[0,0,1,1],[1,0,1,1],[2,0,1,1],[3,0,1,1],[0,1,1,1],[3,1,1,1],[0,2,1,1],[3,2,1,1],[0,3,1,1],[1,3,1,1],[2,3,1,1],[3,3,1,1]]}
};
function currentView(){const v=(state&&state.views||[])[0];return v&&VIEW_LAYOUTS[v.layout]&&!reorderMode?v:null}
function renderViewGrid(grid, view){
  const def=VIEW_LAYOUTS[view.layout],box=document.createElement('div');box.className='view-grid';
  box.style.gridTemplateColumns=`repeat(${def.cols},1fr)`;box.style.gridTemplateRows=`repeat(${def.rows},1fr)`;
  def.cells.forEach((c,i)=>{
    const cam=state.cameras.find(x=>x.id===view.slots[i]);
    const tile=cam?makeTile(cam,i<budget):Object.assign(document.createElement('div'),{className:'tile'});
    tile.style.gridColumn=(c[0]+1)+' / span '+c[2];tile.style.gridRow=(c[1]+1)+' / span '+c[3];box.append(tile);
  });
  grid.append(box);
}
function makeTile(cam, live) {
  const tile = document.createElement('div'); tile.className='tile'; tile.dataset.id=cam.id;
  const image = document.createElement('img'); image.alt=''; image.loading='lazy'; image.draggable=false; image.src=apiUrl('api/snapshot/'+encodeURIComponent(cam.id)+'?t='+Date.now()); tile.append(image);
  if (live) {
    const video=document.createElement('video'); video.autoplay=true; video.muted=true; video.playsInline=true; video.style.opacity='0';
    video.addEventListener('playing',()=>{video.style.opacity='1'});
    tile.append(video);
    const error=document.createElement('div'); error.className='tile-error'; error.hidden=true; tile.append(error);
    const player=new MsePlayer(video, cam.id, message => { error.textContent=message; error.hidden=false; video.style.display='none'; });
    players.push(player); player.start();
  }
  const shade=document.createElement('div'); shade.className='tile-shade';
  const name=document.createElement('span'); name.textContent=cam.name; shade.append(name);
  const badge=document.createElement('span'); badge.className='badge'; badge.textContent=live?'LIVE':'ANTEPRIMA'; shade.append(badge);
  tile.append(shade);
  if (cam.recording) { const rec=document.createElement('span'); rec.className='badge rec'; rec.textContent='● REC'; rec.style.cssText='position:absolute;top:12px;right:12px'; tile.append(rec); }
  tile.tabIndex=0;tile.setAttribute('role','button');tile.setAttribute('aria-label',(reorderMode?'Sposta ':'Apri ')+cam.name);
  tile.draggable = reorderMode;
  if (moveSource === cam.id) tile.classList.add('move-source');
  tile.addEventListener('click', () => chooseLiveTile(cam.id));
  tile.addEventListener('keydown', event => {if(event.key==='Enter'||event.key===' '){event.preventDefault();chooseLiveTile(cam.id)}});
  tile.addEventListener('dragstart', event => {if(!reorderMode||savingOrder){event.preventDefault();return}moveSource=cam.id;event.dataTransfer.setData('text/plain',cam.id);event.dataTransfer.effectAllowed='move';tile.classList.add('move-source')});
  tile.addEventListener('dragover', event => {if(reorderMode){event.preventDefault();tile.classList.add('move-target')}});
  tile.addEventListener('dragleave', () => tile.classList.remove('move-target'));
  tile.addEventListener('drop', event => {if(!reorderMode)return;event.preventDefault();tile.classList.remove('move-target');const from=event.dataTransfer.getData('text/plain');if(from&&from!==cam.id)moveSelectedCamera(from,cam.id)});
  tile.addEventListener('dragend', () => {for(const item of document.querySelectorAll('#camera-grid .tile'))item.classList.remove('move-target')});
  return tile;
}
function renderLive(force=false) {
  if (!state || page !== 'live') return;
  if (detailCamId) return;
  const cams=orderedLiveCameras();
  $('reorder-button').disabled=cams.length<2&&!reorderMode;
  const signature=cams.map(c=>c.id+':'+c.name+':'+c.recording).join('|')+':'+budget+':'+JSON.stringify(currentView());
  if (!force && signature===visibleIds) return;
  visibleIds=signature; stopPlayers();
  const grid=$('camera-grid'); grid.replaceChildren();
  $('empty-live').hidden=cams.length>0; grid.hidden=cams.length===0;
  if (!cams.length) return;
  const view=currentView();
  if (view) { renderViewGrid(grid, view); return; }
  let offset=0;
  const counts=cameraRows(cams.length),columns=Math.max(...counts);
  for (const count of counts) {
    const row=document.createElement('div'); row.className='grid-row';
    for (let i=0;i<count;i++) { const cam=cams[offset];const tile=makeTile(cam,offset<budget);tile.style.flexBasis=`calc((100% - ${(columns-1)*5}px) / ${columns})`;row.append(tile);offset++; }
    grid.append(row);
  }
}

function detailStatus(message) {
  $('detail-status').textContent=message;
  $('detail-status').hidden=!message;
}
function updateDetailAudioButton() {
  const button=$('detail-audio');
  button.disabled=!detailAudioAvailable;
  button.textContent=!detailAudioChecked?'🔇 Audio in attesa':detailAudioAvailable?(detailAudioOn?'🔊 Audio attivo':'🔇 Attiva audio'):'🔇 Audio non disponibile';
  button.setAttribute('aria-pressed',String(detailAudioOn));
}
function startDetailStream(id, withAudio) {
  if(detailCamId!==id)return;
  if(detailPlayer){detailPlayer.stop();detailPlayer=null}
  const video=$('detail-video');
  video.pause();video.removeAttribute('src');video.load();video.style.opacity='0';video.muted=true;
  const player=new MsePlayer(video,id,message=>{
    if(detailCamId!==id||detailPlayer!==player)return;
    if(withAudio){
      detailAudioOn=false;detailAudioAvailable=false;detailAudioChecked=true;updateDetailAudioButton();
      detailStatus('Audio non compatibile; avvio il video…');
      startDetailStream(id,false);
      return;
    }
    video.style.opacity='0';detailStatus(message);
  },{audio:withAudio,onMime:mime=>{
    if(detailCamId!==id||detailPlayer!==player)return;
    detailAudioChecked=true;
    detailAudioAvailable=withAudio&&/(?:mp4a\.40\.|flac|opus)/i.test(mime);
    updateDetailAudioButton();
  },onAutoplayBlocked:()=>{if(detailCamId===id&&detailPlayer===player)detailStatus('Tocca il video per avviare la riproduzione')}});
  detailPlayer=player;
  player.start();
}
function loadDetailCamera(id) {
  const cam=detailCams.find(item=>item.id===id);
  if(!cam)return;
  detailCamId=id;detailAudioOn=false;detailAudioAvailable=false;detailAudioChecked=false;updateDetailAudioButton();
  $('detail-name').textContent=cam.name;
  $('camera-detail').setAttribute('aria-label','Telecamera '+cam.name);
  $('detail-counter').textContent=(detailCams.indexOf(cam)+1)+' / '+detailCams.length;
  $('detail-rec').hidden=!cam.recording;
  $('detail-prev').disabled=detailCams.length<2;$('detail-next').disabled=detailCams.length<2;
  $('detail-snapshot').src=apiUrl('api/snapshot/'+encodeURIComponent(id)+'?t='+Date.now());
  detailStatus('Collegamento al video…');
  startDetailStream(id,true);
  $('detail-ptz').hidden=true;$('detail-ptz-toggle').setAttribute('aria-pressed','false');
  loadDetailQuick(id);
}
let detailQuick=null,ptzActive='';
function camApi(path,cid,params=''){return 'api/cam/'+path+'?cam='+encodeURIComponent(cid)+(params?'&'+params:'')}
function renderDetailQuick(){
  const q=detailQuick||{};
  $('detail-ptz-toggle').hidden=!q.ptz;$('detail-light').hidden=!q.light;$('detail-siren').hidden=!q.siren;$('detail-settings').hidden=!detailQuick;
  $('detail-light').textContent=q.lightOn?'💡 Faretto acceso':'💡 Faretto';$('detail-light').setAttribute('aria-pressed',String(!!q.lightOn));
  $('detail-siren').textContent=q.sirenOn?'🚨 Sirena attiva':'🚨 Sirena';
  if(!q.ptz){$('detail-ptz').hidden=true;$('detail-ptz-toggle').setAttribute('aria-pressed','false')}
}
async function loadDetailQuick(id){
  detailQuick=null;renderDetailQuick();
  try{const q=await request(camApi('controls',id));if(detailCamId===id){detailQuick=q;renderDetailQuick()}}catch{}
}
async function ptzMove(dir,action){
  if(!detailCamId)return;
  try{await request(camApi('ptz',detailCamId,'dir='+dir+'&action='+action),{method:'POST'})}catch(error){toast(error.message)}
}
async function toggleDetailLight(){
  if(!detailCamId)return;const id=detailCamId,on=!(detailQuick&&detailQuick.lightOn);
  $('detail-light').disabled=true;
  try{await request(camApi('light',id,'on='+(on?1:0)),{method:'POST'});toast(on?'Faretto acceso':'Faretto spento');if(detailQuick)detailQuick.lightOn=on;renderDetailQuick();loadDetailQuick(id)}catch(error){toast(error.message)}
  $('detail-light').disabled=false;
}
async function detailSiren(){
  if(!detailCamId)return;const id=detailCamId,on=!(detailQuick&&detailQuick.sirenOn);
  if(on&&!confirm('Far suonare la sirena della telecamera? Suona davvero.'))return;
  try{await request(camApi('siren',id,'on='+(on?1:0)),{method:'POST'});toast(on?'Sirena attivata':'Sirena spenta');if(detailQuick)detailQuick.sirenOn=on;renderDetailQuick()}catch(error){toast(error.message)}
}
let camsetBusy='';
function camsetTitle(o){o=String(o||'').replace(/_/g,' ');return o.charAt(0).toUpperCase()+o.slice(1)}
function renderCamSettings(cid,data){
  const list=$('camset-list');list.textContent='';
  const items=data.items||[];
  $('camset-hint').textContent=items.length?'Le impostazioni cambiano subito sulla telecamera.':'Home Assistant non offre impostazioni per questa telecamera. Per sirena, faretto e opzioni EZVIZ aggiungi l’integrazione EZVIZ e, se serve, scegli il dispositivo nella scheda della telecamera (Impostazioni).';
  let group='';
  for(const s of items){
    const g=s.category==='diagnostic'?'DIAGNOSTICA':s.group;
    if(g!==group){group=g;const h=document.createElement('h3');h.textContent=g;list.appendChild(h)}
    const row=document.createElement('div');row.className='camset-row';
    const label=document.createElement('span');label.textContent=s.name+(s.available?'':' (non disponibile)');row.appendChild(label);
    const wait=camsetBusy===s.entity;
    if(['switch','siren','light'].includes(s.kind)){
      const sw=document.createElement('input');sw.type='checkbox';sw.checked=s.state==='on';sw.disabled=wait||!s.available;
      sw.addEventListener('change',()=>applyCamSetting(cid,s,sw.checked?'1':'0'));row.appendChild(sw);
    }else if(s.kind==='select'){
      const sel=document.createElement('select');sel.disabled=wait||!s.available;
      for(const o of s.options||[]){const op=document.createElement('option');op.value=o;op.textContent=camsetTitle(o);sel.appendChild(op)}
      sel.value=s.state;sel.addEventListener('change',()=>applyCamSetting(cid,s,sel.value));row.appendChild(sel);
    }else if(s.kind==='number'){
      const n=document.createElement('input');n.type='range';n.min=s.min??0;n.max=s.max??100;n.step=s.step||1;n.value=s.state;n.disabled=wait||!s.available;
      const v=document.createElement('b');v.textContent=s.state+(s.unit?' '+s.unit:'');
      n.addEventListener('input',()=>{v.textContent=n.value+(s.unit?' '+s.unit:'')});
      n.addEventListener('change',()=>applyCamSetting(cid,s,n.value));row.appendChild(n);row.appendChild(v);
    }else if(s.kind==='button'){
      const b=document.createElement('button');b.type='button';b.textContent=wait?'Invio…':'Esegui';b.disabled=wait;
      b.addEventListener('click',()=>{if(confirm(s.name+': inviare il comando alla telecamera?'))applyCamSetting(cid,s,'1')});row.appendChild(b);
    }
    list.appendChild(row);
  }
}
async function applyCamSetting(cid,s,value){
  camsetBusy=s.entity;
  try{const data=await request(camApi('camsettings',cid,'entity='+encodeURIComponent(s.entity)+'&value='+encodeURIComponent(value)),{method:'POST'});camsetBusy='';renderCamSettings(cid,data);if(data.quick&&detailCamId===cid){detailQuick=data.quick;renderDetailQuick()}}
  catch(error){camsetBusy='';toast(error.message);openCamSettings(cid,true)}
}
async function openCamSettings(cid,keep=false){
  const cam=(state&&state.cameras||[]).find(c=>c.id===cid);
  $('camset-title').textContent='Impostazioni · '+(cam?cam.name:'telecamera');
  if(!keep){$('camset-list').textContent='';$('camset-hint').textContent='Carico le impostazioni da Home Assistant…'}
  if(!$('camset-dialog').open)$('camset-dialog').showModal();
  try{renderCamSettings(cid,await request(camApi('camsettings',cid)))}catch(error){$('camset-hint').textContent=error.message}
}
function openCameraDetail(id) {
  if(!state||page!=='live')return;
  detailCams=state.cameras.filter(cam=>cam.selected&&cam.has_source).slice(0,16);
  if(!detailCams.some(cam=>cam.id===id))return;
  stopPlayers();
  $('camera-detail').hidden=false;
  for(const area of ['live-page','topbar','sidebar','mobile-nav'])$(area).inert=true;
  loadDetailCamera(id);
  $('detail-close').focus();
}
function closeCameraDetail(resume=true) {
  if(!detailCamId)return;
  const oldId=detailCamId;
  if(document.fullscreenElement=== $('camera-detail'))document.exitFullscreen().catch(()=>{});
  if(detailPlayer){detailPlayer.stop();detailPlayer=null}
  const video=$('detail-video');video.pause();video.removeAttribute('src');video.load();
  $('camera-detail').hidden=true;
  for(const area of ['live-page','topbar','sidebar','mobile-nav'])$(area).inert=false;
  detailCamId=null;detailCams=[];detailAudioAvailable=false;detailAudioChecked=false;detailAudioOn=false;
  if(resume&&page==='live'){
    renderLive(true);
    const tile=[...document.querySelectorAll('#camera-grid .tile')].find(el=>el.dataset.id===oldId);
    if(tile)tile.focus();
  }
}
function changeDetailCamera(step) {
  if(!detailCamId||detailCams.length<2)return;
  const index=detailCams.findIndex(cam=>cam.id===detailCamId);
  loadDetailCamera(detailCams[(index+step+detailCams.length)%detailCams.length].id);
}

class MsePlayer {
  constructor(video,id,onError,options={}) { this.video=video;this.id=id;this.onError=onError;this.options=options;this.queue=[];this.closed=false;this.started=false;this.lastData=Date.now(); }
  start() {
    if (!window.MediaSource) { this.onError('Anteprima disponibile'); return; }
    const videoCodecs=['avc1.640029','avc1.64002A','avc1.640033','avc1.42E01E','hvc1.1.6.L153.B0'];
    const audioCodecs=this.options.audio?['mp4a.40.2','mp4a.40.5','flac','opus']:[];
    const codecs=videoCodecs.concat(audioCodecs).filter(c=>{try{return MediaSource.isTypeSupported('video/mp4; codecs="'+c+'"')}catch{return false}}).join(',');
    const url=new URL(apiUrl('api/live/'+encodeURIComponent(this.id)),location.origin); url.protocol=location.protocol==='https:'?'wss:':'ws:';
    const ws=new WebSocket(url); this.ws=ws; ws.binaryType='arraybuffer';
    ws.onopen=()=>ws.send(JSON.stringify({type:'mse',value:codecs}));
    ws.onmessage=event=>{
      if (this.closed) return;
      this.lastData=Date.now();
      if (typeof event.data==='string') { let message;try{message=JSON.parse(event.data)}catch{return} if(message.type==='mse'){if(this.options.onMime)this.options.onMime(message.value);this.setup(message.value)}else if(message.type==='error')this.onError('Video non disponibile');return; }
      this.queue.push(new Uint8Array(event.data));this.flush();
    };
    ws.onclose=()=>{if(!this.closed)this.onError('Live interrotto')};
    this.watch=setInterval(()=>{if(!this.closed&&Date.now()-this.lastData>15000)this.onError('Il live non parte')},3000);
  }
  setup(mime) {
    try {
      this.ms=new MediaSource(); const objectURL=URL.createObjectURL(this.ms); this.objectURL=objectURL;this.video.src=objectURL;
      this.ms.addEventListener('sourceopen',()=>{if(this.closed)return;try{this.sb=this.ms.addSourceBuffer(mime);this.sb.addEventListener('updateend',()=>this.updated());this.flush()}catch{this.onError('Codec non supportato sul dispositivo')}});
    } catch { this.onError('Video non supportato'); }
  }
  flush() {
    if(!this.sb||this.sb.updating||!this.queue.length||this.closed)return;
    let total=0;for(const q of this.queue)total+=q.length;
    const data=new Uint8Array(total);let at=0;for(const q of this.queue){data.set(q,at);at+=q.length}this.queue=[];
    try{this.sb.appendBuffer(data)}catch{try{const b=this.sb.buffered;if(b.length)this.sb.remove(b.start(0),Math.max(b.start(0),b.end(b.length-1)-3))}catch{}this.queue.unshift(data)}
  }
  updated() {
    if(this.closed||!this.sb)return;
    try{const b=this.sb.buffered;if(b.length){const start=b.start(0),end=b.end(b.length-1);if(!this.started&&end>start){this.started=true;this.video.currentTime=Math.max(start,end-.6);this.video.play().catch(()=>{if(this.options.onAutoplayBlocked)this.options.onAutoplayBlocked()})}if(end-this.video.currentTime>4)this.video.currentTime=end-.5;if(end-start>30){this.sb.remove(start,end-15);return}}}catch{}
    this.flush();
  }
  stop() {this.closed=true;clearInterval(this.watch);if(this.ws)this.ws.close();if(this.video)this.video.pause();if(this.objectURL)URL.revokeObjectURL(this.objectURL)}
}

async function update() {
  try {
    const firstLoad=!state;
    state=await request('api/status');
    document.body.classList.toggle('hide-camera-name',state.show_names===false);
    $('ha-dot').classList.toggle('ok',!state.ha_error);
    $('ha-label').textContent=state.ha_error?'Home Assistant non disponibile':'Home Assistant collegato';
    checkMotionAlerts(state);
    if(page==='settings')renderSettings();
    if(page==='live')renderLive();
    if(page==='recordings'&&firstLoad)loadRecordings();
  } catch(error) { toast('Servizio non disponibile: '+error.message); }
}

/* Avviso a schermo dei movimenti rilevati: card in basso a destra con la foto della telecamera. */
let motionAlertStates={};
let motionAlertUntil={};
let motionToastEl=null;
let motionToastTimer=null;
function hideMotionToast(){if(motionToastEl){motionToastEl.remove();motionToastEl=null;clearTimeout(motionToastTimer)}}
function showMotionToast(cam){
  hideMotionToast();
  const card=document.createElement('div');card.id='detection-toast-card';
  const img=document.createElement('img');img.alt='';img.src=apiUrl('api/snapshot/'+encodeURIComponent(cam.id));
  img.addEventListener('error',()=>img.remove());
  const body=document.createElement('div');body.className='detection-toast-body';
  const strong=document.createElement('strong');strong.textContent='Movimento';
  const small=document.createElement('small');small.textContent=cam.name+' · '+new Date().toLocaleTimeString('it-IT')+' · tocca per il live';
  body.append(strong,small);card.append(img,body);
  card.addEventListener('click',()=>{hideMotionToast();setPage('live');openCameraDetail(cam.id)});
  document.body.append(card);motionToastEl=card;
  motionToastTimer=setTimeout(hideMotionToast,10000);
}
function checkMotionAlerts(next){
  if(localStorage.getItem('eac-detection-toast')==='0')return;
  const now=Date.now();
  for(const cam of next.cameras||[]){
    const was=!!motionAlertStates[cam.id];
    motionAlertStates[cam.id]=!!cam.motion;
    if(cam.motion&&!was&&!(motionAlertUntil[cam.id]>now)){
      motionAlertUntil[cam.id]=now+90000;
      showMotionToast(cam);
    }
  }
}
function renderSettings() {
  if(!state)return;
  $('ha-error').hidden=!state.ha_error;$('ha-error').textContent=state.ha_error||'';
  $('source-error').hidden=!state.source_error;$('source-error').textContent=state.source_error||'';
  $('video-error').hidden=state.relay&&state.ffmpeg&&!state.memory_paused;$('video-error').textContent=!state.relay?'Motore video go2rtc non avviato. Controlla il registro dell’app.':!state.ffmpeg?'FFmpeg non disponibile: il live funziona, la registrazione no.':state.memory_paused?'Memoria disponibile bassa: registrazione sospesa per proteggere Home Assistant.':'';
  $('cam-count').textContent=state.cameras.filter(c=>c.has_source).length+' / '+state.max_cameras;
  $('metric-cameras').textContent=state.cameras.filter(c=>c.has_source).length+' / '+state.max_cameras;
  $('metric-cameras-detail').textContent=state.cameras.filter(c=>c.selected&&c.has_source).length+' nella vista Principale';
  $('metric-recording').textContent=state.cameras.filter(c=>c.recording).length;
  $('metric-storage').textContent=state.storage.ready?'Pronto':'Non pronto';
  $('metric-storage-detail').textContent=state.storage.ready?`${state.storage.free_gb} GB liberi`:state.storage.message;
  $('metric-memory').textContent=state.memory_available_mb==null?'—':Math.round(state.memory_available_mb)+' MB';
  $('metric-memory-detail').textContent=state.memory_paused?'Registrazione sospesa per memoria bassa':'Memoria disponibile sul dispositivo';
  $('metric-app-disk').textContent=state.storage.used_gb==null?'—':state.storage.used_gb+' GB';
  $('metric-app-disk-detail').textContent=state.storage.total_gb==null?'Solo registrazioni':`Disco ${state.storage.total_gb} GB · riserva ${state.storage.reserve_gb} GB`;
  $('metric-app-ram').textContent=state.app_memory_mb==null?'—':state.app_memory_mb+' MB';
  $('metric-app-cpu').textContent=state.app_cpu_percent==null?'—':state.app_cpu_percent+'%';
  $('app-version').textContent=`${state.name} · versione ${state.version}`;
  const list=$('camera-list');list.replaceChildren();
  if(!state.cameras.length){const p=document.createElement('p');p.className='muted';p.style.gridColumn='1 / -1';p.textContent='Nessuna telecamera ONVIF trovata. Aggiungila prima in Impostazioni → Dispositivi e servizi di Home Assistant.';list.append(p)}
  for(const cam of state.cameras){
    const card=document.createElement('div');card.className='camera-item';
    const head=document.createElement('div');head.className='camera-item-head';
    const name=document.createElement('strong');name.textContent=cam.name;head.append(name);
    const mark=document.createElement('span');mark.className='state'+(cam.has_source?' ok':'');mark.textContent=cam.has_source?'● ONVIF pronto':'○ ONVIF non disponibile';head.append(mark);card.append(head);
    const info=document.createElement('small');info.textContent=cam.entity_id;card.append(info);
    const bottom=document.createElement('div');bottom.className='camera-item-bottom';
    const detail=document.createElement('span');detail.className='muted';detail.textContent=cam.mode==='continuous'?'Registrazione continua':cam.mode==='motion'?'Registrazione al movimento':'Solo visione';bottom.append(detail);
    const button=document.createElement('button');button.textContent='Configura';button.addEventListener('click',()=>openCamera(cam));bottom.append(button);card.append(bottom);list.append(card);
    if(cam.record_error){const warning=document.createElement('small');warning.className='state';warning.textContent=cam.record_error;card.append(warning)}
    if(cam.recorded_audio===false){const warning=document.createElement('small');warning.className='state';warning.textContent='Audio assente nel flusso ONVIF: attiva il microfono e il profilo ONVIF con audio.';card.append(warning)}
    if(cam.recorded_audio===true){const audio=document.createElement('small');audio.className='state ok';audio.textContent='Audio incluso nelle registrazioni';card.append(audio)}
  }
  if(!storageDirty){$('storage-path').value=state.storage.path||'';$('retention-days').value=state.retention_days;$('max-gb').value=state.max_gb}
  $('storage-pill').textContent=state.storage.ready?'● Disco pronto':'● Disco non pronto';$('storage-pill').classList.toggle('ok',state.storage.ready);
  $('storage-message').textContent=state.storage.ready?`Spazio libero: ${state.storage.free_gb} GB · usato dalle registrazioni: ${state.storage.used_gb} GB`:state.storage.message;
  $('client-key').textContent=state.client_key;
  $('settings-live-budget').value=String(budget);
  $('show-camera-names').checked=state.show_names!==false;
}
function openCamera(cam) {
  selectedCam=cam;$('dialog-title').textContent=cam.name;$('dialog-entity').textContent=cam.entity_id;
  $('cam-name').value=cam.name;$('cam-mode').value=cam.mode;
  $('cam-motion-events').checked=cam.motion_events_enabled===true;
  $('cam-motion-events').disabled=!cam.motion_entity;
  $('cam-motion-hint').textContent=cam.motion_entity?'Sensore ONVIF: '+cam.motion_entity:'Nessun sensore di movimento ONVIF associato a questa camera.';
  $('cam-selected').checked=cam.selected;
  loadEzvizChoice(cam);
  $('source-hint').textContent=cam.has_source?'Il profilo video arriva dall’integrazione ONVIF di Home Assistant.':'Flusso non disponibile: controlla la telecamera nell’integrazione ONVIF di Home Assistant.';
  $('camera-dialog').showModal();
}
async function loadEzvizChoice(cam){
  const sel=$('cam-ezviz'),hint=$('cam-ezviz-hint');
  sel.length=2;sel.value='';hint.textContent='Ricerca dei dispositivi EZVIZ di Home Assistant…';
  try{const d=await request('api/ezviz');
    for(const dev of d.devices){const o=document.createElement('option');o.value=dev.id;o.textContent=dev.name+(dev.model?' · '+dev.model:'')+(dev.serial?' · '+dev.serial:'');sel.appendChild(o)}
    const c=d.cameras[cam.id]||{};sel.value=c.choice||'';
    const dev=d.devices.find(x=>x.id===c.device);
    const parts=[c.siren&&'sirena',c.light&&'faretto',c.ptz&&'PTZ',c.talk&&'parla'].filter(Boolean);
    hint.textContent=!d.devices.length?'Nessun account EZVIZ in Home Assistant: aggiungi l’integrazione EZVIZ per sirena, faretto e PTZ nelle app.':
      (dev?'Collegata a '+dev.name+'. ':'Nessun dispositivo EZVIZ abbinato. ')+(parts.length?'Tasti nelle app: '+parts.join(', ')+'. ':'')+(c.settings?c.settings+' impostazioni disponibili nelle app.':'');
  }catch(error){hint.textContent=error.message}
}
async function saveCamera(event) {
  event.preventDefault();if(!selectedCam)return;
  const body={name:$('cam-name').value,mode:$('cam-mode').value,selected:$('cam-selected').checked,ezviz_device:$('cam-ezviz').value,motion_events_enabled:$('cam-motion-events').checked};
  try{await request('api/cameras/'+encodeURIComponent(selectedCam.id),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});$('camera-dialog').close();toast('Telecamera salvata');await update()}catch(error){toast(error.message)}
}
async function saveStorage(event) {
  event.preventDefault();
  const body={path:$('storage-path').value.trim(),retention_days:Number($('retention-days').value),max_gb:Number($('max-gb').value)};
  try{await request('api/storage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});storageDirty=false;toast('Archivio pronto');await update()}catch(error){toast(error.message)}
}
function clipClock(segment) {
  const match = /^\d{4}-\d{2}-\d{2}_(\d{2})-(\d{2})-(\d{2})\.mp4$/.exec(segment.name);
  return match ? Number(match[1])*3600+Number(match[2])*60+Number(match[3]) : 0;
}
function clockText(seconds, withSeconds=false) {
  const value=Math.max(0,Math.min(86399,Math.floor(seconds)));
  return String(Math.floor(value/3600)).padStart(2,'0')+':'+String(Math.floor(value%3600/60)).padStart(2,'0')+(withSeconds?':'+String(value%60).padStart(2,'0'):'');
}
function stopRecordingPlayback() {
  hideRecordingPreview();
  if(recordingPreload){recordingPreload.pause();recordingPreload.removeAttribute('src');recordingPreload.load();recordingPreload.remove();recordingPreload=null;recordingPreloadIndex=-1}
  const video=$('playback'); video.pause(); video.removeAttribute('src'); video.load(); video.hidden=true;
  $('player-empty').hidden=false;
  $('player-empty').querySelector('strong').textContent='Pronto per la riproduzione';
  $('player-empty').querySelector('small').textContent='Seleziona un orario sulla barra per iniziare.';
  $('playback-title').textContent='Scegli un orario';
  $('record-time').value='';
  recordingIndex=-1;pendingSeek=0;
  $('timeline-marker').hidden=true;$('timeline-clock').textContent='--:--:--';
  $('record-timeline').setAttribute('aria-valuenow','0');
  $('record-timeline').setAttribute('aria-valuetext','00:00');
  for(const button of $('record-hours').children)button.classList.remove('active');
}
function preloadNextRecording(index){
  if(recordingPreload){recordingPreload.pause();recordingPreload.removeAttribute('src');recordingPreload.load();recordingPreload.remove();recordingPreload=null;recordingPreloadIndex=-1}
  const next=recordingSegments[index+1];if(!next)return;
  const pre=document.createElement('video');pre.preload='auto';pre.muted=true;pre.playsInline=true;pre.src=apiUrl('api/recording/'+encodeURIComponent($('record-cam').value)+'/'+encodeURIComponent(next.name));
  pre.style.cssText='position:fixed;width:2px;height:2px;left:-10px;top:-10px;opacity:.01;pointer-events:none';pre.setAttribute('aria-hidden','true');document.body.append(pre);pre.load();recordingPreload=pre;recordingPreloadIndex=index+1;
}
function showRecordingState(message) {
  recordingSegments=[];recordingEvents=[];stopRecordingPlayback();
  $('record-events-list').replaceChildren();$('record-events-count').textContent='0';
  $('record-count').textContent='Nessun video';
  $('record-summary').textContent=message;
  $('timeline-coverage').replaceChildren();
  $('timeline-events').replaceChildren();
  $('record-hours').replaceChildren();
  $('record-day-label').textContent=$('record-day').value||'Nessuna data';
}
function updatePlaybackPosition(seconds) {
  const at=Math.max(0,Math.min(86399,seconds));
  $('timeline-marker').hidden=false;
  $('timeline-marker').style.left=(at/86400*100)+'%';
  $('timeline-clock').textContent=clockText(at,true);
  if(document.activeElement!==$('record-time'))$('record-time').value=clockText(at,true);
  $('record-timeline').setAttribute('aria-valuenow',String(Math.floor(at/60)));
  $('record-timeline').setAttribute('aria-valuetext',clockText(at));
  const hour=Math.floor(at/3600);
  for(const button of $('record-hours').children)button.classList.toggle('active',Number(button.dataset.hour)===hour);
}
function renderRecordingTimeline() {
  const coverage=$('timeline-coverage');coverage.replaceChildren();
  const hours=$('record-hours');hours.replaceChildren();
  const ticks=$('timeline-ticks');ticks.replaceChildren();
  for(let hour=0;hour<=24;hour+=3){const tick=document.createElement('span');tick.textContent=String(hour).padStart(2,'0')+':00';ticks.append(tick)}
  for(const segment of recordingSegments){
    const start=clipClock(segment),end=Math.min(86400,start+Number(segment.dur||0));
    if(end<=start)continue;
    const bar=document.createElement('span');bar.className='timeline-span';
    bar.style.left=(start/86400*100)+'%';bar.style.width=((end-start)/86400*100)+'%';coverage.append(bar);
  }
  const events=$('timeline-events');events.replaceChildren();
  for(const event of recordingEvents){
    const at=new Date(event.start),second=at.getHours()*3600+at.getMinutes()*60+at.getSeconds();
    const mark=document.createElement('button');mark.type='button';mark.className='timeline-event movimento';
    mark.style.left=(second/86400*100)+'%';mark.title='Movimento · '+clockText(second,true);mark.setAttribute('aria-label','Vai al movimento delle '+clockText(second,true));
    mark.addEventListener('click',click=>{click.stopPropagation();seekRecording(second)});events.append(mark);
  }
  for(let hour=0;hour<24;hour++){
    const button=document.createElement('button');button.type='button';button.className='hour-button';
    button.dataset.hour=String(hour);button.textContent=String(hour).padStart(2,'0')+':00';
    const available=recordingSegments.some(s=>clipClock(s)<(hour+1)*3600&&clipClock(s)+s.dur>hour*3600);
    button.disabled=!available;
    if(available){button.classList.add('available');button.setAttribute('aria-label','Riproduci dalle '+button.textContent);button.addEventListener('click',()=>seekRecording(hour*3600))}
    hours.append(button);
  }
  const total=recordingSegments.reduce((sum,s)=>sum+Math.max(0,Math.min(86400,clipClock(s)+s.dur)-clipClock(s)),0);
  const minutes=Math.round(total/60);
  $('record-count').textContent=`${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')} min`;
  $('record-summary').textContent=`Il blu indica le ore disponibili. ${recordingEvents.length} movimenti ONVIF in questo giorno. Durante la visione, il video prosegue automaticamente.`;
  $('record-day-label').textContent=$('record-day').value;
  renderRecordingEvents();
}
function renderRecordingEvents(){
  const list=$('record-events-list');list.replaceChildren();
  const events=[...recordingEvents].sort((a,b)=>a.start-b.start);
  $('record-events-count').textContent=String(events.length);
  if(!events.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='Nessun rilevamento in questo giorno.';list.append(empty);return}
  for(const event of events){
    const at=new Date(event.start),second=at.getHours()*3600+at.getMinutes()*60+at.getSeconds();
    const button=document.createElement('button');button.type='button';button.className='record-event-button';
    const icon=document.createElement('span');icon.className='record-event-icon movimento';icon.textContent='●';
    const title=document.createElement('strong');title.textContent='Movimento';
    const time=document.createElement('small');time.textContent=clockText(second,true);
    button.append(icon,title,time);button.setAttribute('aria-label','Riproduci movimento delle '+clockText(second,true));
    button.addEventListener('click',()=>seekRecording(Math.max(0,second-5)));list.append(button);
  }
}
function playRecording(index, offset=0) {
  if(index<0||index>=recordingSegments.length)return;
  const segment=recordingSegments[index],video=$('playback');
  const url=apiUrl('api/recording/'+encodeURIComponent($('record-cam').value)+'/'+encodeURIComponent(segment.name));
  recordingIndex=index;pendingSeek=Math.max(0,offset);
  $('playback-title').textContent=$('record-day').value+' · '+clockText(clipClock(segment));
  $('player-empty').hidden=true;video.hidden=false;
  updatePlaybackPosition(clipClock(segment)+pendingSeek);
  if(video.src===new URL(url,location.href).href&&video.readyState>=1){
    video.currentTime=Math.min(pendingSeek,Math.max(0,video.duration-.1));video.play().catch(()=>{});
  }else{video.src=url;video.load()}
  preloadNextRecording(index);
}
function seekRecording(seconds) {
  if(!recordingSegments.length){toast('Nessuna registrazione disponibile a quest’ora');return}
  const target=Math.max(0,Math.min(86399,seconds));
  let index=recordingSegments.findIndex(s=>clipClock(s)<=target&&target<clipClock(s)+s.dur);
  if(index<0)index=recordingSegments.findIndex(s=>clipClock(s)>target);
  if(index<0)index=recordingSegments.length-1;
  const start=clipClock(recordingSegments[index]);
  playRecording(index,target>=start&&target<start+recordingSegments[index].dur?target-start:0);
}
function hideRecordingPreview(){
  const preview=$('timeline-preview'),video=$('timeline-preview-video');
  preview.hidden=true;previewIndex=-1;video.pause();video.removeAttribute('src');video.load();
}
function previewRecording(seconds){
  if(!recordingSegments.length)return;
  previewSecond=Math.max(0,Math.min(86399,seconds));
  const preview=$('timeline-preview'),video=$('timeline-preview-video');
  preview.hidden=false;preview.style.left=Math.max(9,Math.min(91,previewSecond/86400*100))+'%';
  $('timeline-preview-clock').textContent=clockText(previewSecond,true);
  let index=recordingSegments.findIndex(s=>clipClock(s)<=previewSecond&&previewSecond<clipClock(s)+s.dur);
  if(index<0)index=recordingSegments.findIndex(s=>clipClock(s)>previewSecond);
  if(index<0)index=recordingSegments.length-1;
  const segment=recordingSegments[index];
  previewOffset=Math.max(0,Math.min(previewSecond-clipClock(segment),segment.dur-.1));
  if(previewIndex===index){
    if(Date.now()-previewLast>=140&&video.readyState>=1&&Math.abs(video.currentTime-previewOffset)>.3){
      previewLast=Date.now();try{video.currentTime=previewOffset}catch{}
    }
    return;
  }
  previewIndex=index;previewLast=Date.now();
  video.src=apiUrl('api/recording/'+encodeURIComponent($('record-cam').value)+'/'+encodeURIComponent(segment.name));
  video.load();
}
function timelineSecond(event){
  const rect=$('record-timeline').getBoundingClientRect();
  return Math.max(0,Math.min(86399,(event.clientX-rect.left)/rect.width*86400));
}
function exactRecordingSecond(){
  const value=$('record-time').value.trim(),match=/^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if(!match)return null;
  const hour=Number(match[1]),minute=Number(match[2]),second=Number(match[3]||0);
  return hour<24&&minute<60&&second<60?hour*3600+minute*60+second:null;
}
function seekExactRecordingTime(){
  const second=exactRecordingSecond();
  if(second==null){toast('Inserisci un orario valido nel formato HH:MM:SS');return}
  seekRecording(second);
}
async function loadRecordings() {
  if(!state)return;
  const select=$('record-cam'),old=preferredRecordingCam||select.value;select.replaceChildren();
  for(const cam of state.cameras.filter(c=>c.has_source)){const opt=document.createElement('option');opt.value=cam.id;opt.textContent=cam.name;select.append(opt)}
  if([...select.options].some(o=>o.value===old))select.value=old;
  preferredRecordingCam=null;
  const daySelect=$('record-day');
  if(!select.value){daySelect.replaceChildren();showRecordingState('Configura una telecamera ONVIF per vedere le registrazioni.');return}
  const token=++recordingLoad;
  try{
    const days=await request('api/days/'+encodeURIComponent(select.value));
    if(token!==recordingLoad)return;
    const previous=daySelect.value;daySelect.replaceChildren();
    for(const item of days){const opt=document.createElement('option');opt.value=item.day;opt.textContent=item.day;daySelect.append(opt)}
    if([...daySelect.options].some(o=>o.value===previous))daySelect.value=previous;
    await loadSegments();
  }catch(error){if(token===recordingLoad)showRecordingState('Impossibile caricare i giorni: '+error.message)}
}
async function loadSegments() {
  const cid=$('record-cam').value,day=$('record-day').value,token=++recordingLoad;
  stopRecordingPlayback();
  recordingEvents=[];$('timeline-events').replaceChildren();
  if(!cid||!day){showRecordingState('Nessuna registrazione disponibile. Controlla che la registrazione continua e il disco siano attivi.');return}
  try{
    const [segments,events]=await Promise.all([
      request('api/recordings/'+encodeURIComponent(cid)+'?day='+encodeURIComponent(day)),
      request('api/events?cam='+encodeURIComponent(cid)+'&day='+encodeURIComponent(day)).catch(()=>[])
    ]);
    if(token!==recordingLoad)return;
    recordingSegments=segments.filter(s=>!s.live&&Number(s.dur)>0).sort((a,b)=>clipClock(a)-clipClock(b));
    recordingEvents=events;
    if(!recordingSegments.length){showRecordingState('Nessuna registrazione completata in questo giorno. Aggiorna tra qualche minuto.');return}
    renderRecordingTimeline();
  }catch(error){if(token===recordingLoad)showRecordingState('Impossibile caricare le registrazioni: '+error.message)}
}

document.querySelectorAll('.nav').forEach(el=>el.addEventListener('click',()=>setPage(el.dataset.page)));
$('detail-close').addEventListener('click',()=>closeCameraDetail());
$('detail-prev').addEventListener('click',()=>changeDetailCamera(-1));
$('detail-next').addEventListener('click',()=>changeDetailCamera(1));
$('detail-reload').addEventListener('click',()=>{if(detailCamId)loadDetailCamera(detailCamId)});
$('detail-ptz-toggle').addEventListener('click',()=>{const p=$('detail-ptz');p.hidden=!p.hidden;$('detail-ptz-toggle').setAttribute('aria-pressed',String(!p.hidden))});
$('detail-light').addEventListener('click',toggleDetailLight);
$('detail-siren').addEventListener('click',detailSiren);
$('detail-settings').addEventListener('click',()=>{if(detailCamId)openCamSettings(detailCamId)});
$('camset-close').addEventListener('click',()=>$('camset-dialog').close());
for(const b of document.querySelectorAll('#detail-ptz button')){
  const dir=b.dataset.dir;
  const start=e=>{e.preventDefault();if(ptzActive)return;ptzActive=dir;b.classList.add('pressed');ptzMove(dir,'start')};
  const stop=()=>{if(ptzActive!==dir)return;ptzActive='';b.classList.remove('pressed');ptzMove(dir,'stop')};
  b.addEventListener('pointerdown',start);b.addEventListener('pointerup',stop);b.addEventListener('pointerleave',stop);b.addEventListener('pointercancel',stop);
  b.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&!e.repeat)start(e)});b.addEventListener('keyup',e=>{if(e.key==='Enter'||e.key===' ')stop()});
}
$('detail-audio').addEventListener('click',()=>{
  if(!detailCamId||!detailAudioAvailable)return;
  detailAudioOn=!detailAudioOn;
  const video=$('detail-video');video.muted=!detailAudioOn;
  updateDetailAudioButton();
  const id=detailCamId;
  if(detailAudioOn)video.play().catch(()=>{if(detailCamId===id)detailStatus('Tocca il video per attivare l’audio')});
});
$('detail-recordings').addEventListener('click',()=>{if(!detailCamId)return;preferredRecordingCam=detailCamId;closeCameraDetail(false);setPage('recordings')});
$('detail-fullscreen').addEventListener('click',async()=>{
  try{if(document.fullscreenElement)await document.exitFullscreen();else await $('camera-detail').requestFullscreen()}
  catch{toast('Schermo intero non disponibile in questo browser')}
});
document.addEventListener('fullscreenchange',()=>{$('detail-fullscreen').textContent=document.fullscreenElement?'⛶ Esci da schermo intero':'⛶ Schermo intero'});
$('detail-video').addEventListener('playing',()=>{if(detailCamId){$('detail-video').style.opacity='1';detailStatus('')}});
$('detail-stage').addEventListener('click',()=>{if(detailCamId)$('detail-video').play().catch(()=>detailStatus('Riproduzione non disponibile'))});
document.addEventListener('keydown',event=>{
  if(!detailCamId)return;
  if(event.key==='Escape'&&!document.fullscreenElement){event.preventDefault();closeCameraDetail()}
  if(event.key==='ArrowLeft'){event.preventDefault();changeDetailCamera(-1)}
  if(event.key==='ArrowRight'){event.preventDefault();changeDetailCamera(1)}
});
function toggleMenu(force) {
  const open=force===undefined?!document.body.classList.contains('menu-open'):force;
  document.body.classList.toggle('menu-open',open);$('nav-backdrop').hidden=!open;
  $('menu-button').setAttribute('aria-expanded',String(open));showControls();
}
$('menu-button').addEventListener('click',()=>toggleMenu());
$('nav-backdrop').addEventListener('click',()=>toggleMenu(false));
$('edge-hotspot').addEventListener('mouseenter',()=>{if(page==='live')document.body.classList.add('nav-hover')});
$('sidebar').addEventListener('mouseleave',()=>document.body.classList.remove('nav-hover'));
$('setup-button').addEventListener('click',()=>setPage('settings'));
function setBudget(value){budget=Number(value);if(![4,8,16].includes(budget))budget=4;localStorage.setItem('eac-live-budget',String(budget));$('live-budget').value=String(budget);$('settings-live-budget').value=String(budget);renderLive(true)}
$('live-budget').addEventListener('change',()=>setBudget($('live-budget').value));
$('reorder-button').addEventListener('click',()=>setReorderMode(!reorderMode));
$('settings-live-budget').addEventListener('change',()=>setBudget($('settings-live-budget').value));
$('refresh-button').addEventListener('click',async()=>{try{state=await request('api/refresh',{method:'POST'});renderSettings();renderLive(true);toast('Telecamere aggiornate')}catch(error){toast(error.message)}});
$('discover-button').addEventListener('click',()=>$('refresh-button').click());
$('camera-form').addEventListener('submit',saveCamera);
$('dialog-close').addEventListener('click',()=>$('camera-dialog').close());
$('storage-form').addEventListener('submit',saveStorage);
for(const id of ['storage-path','retention-days','max-gb'])$(id).addEventListener('input',()=>{storageDirty=true});
$('copy-key').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(state.client_key);toast('Codice copiato')}catch{toast('Seleziona e copia il codice mostrato')}});
$('key-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const key=$('new-client-key').value.trim();
  try{await request('api/client-key',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key})});$('new-client-key').value='';toast('Codice aggiornato: riconnetti le app già collegate');await update()}
  catch(error){toast(error.message)}
});
$('generate-client-key').addEventListener('click',()=>{
  const bytes=new Uint8Array(12);crypto.getRandomValues(bytes);
  $('new-client-key').value=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('').slice(0,16);
  $('new-client-key').focus();
});
$('show-camera-names').addEventListener('change',async event=>{
  try{await request('api/view',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({show_names:event.target.checked})});await update();toast('Vista aggiornata')}
  catch(error){event.target.checked=!event.target.checked;toast(error.message)}
});
$('detection-toast').checked=localStorage.getItem('eac-detection-toast')!=='0';
$('detection-toast').addEventListener('change',event=>{localStorage.setItem('eac-detection-toast',event.target.checked?'1':'0');if(!event.target.checked)hideMotionToast()});
$('record-cam').addEventListener('change',loadRecordings);$('record-day').addEventListener('change',loadSegments);$('record-refresh').addEventListener('click',loadRecordings);
$('record-go-time').addEventListener('click',seekExactRecordingTime);$('record-time').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();seekExactRecordingTime()}});
for(const [id,step] of [['record-prev',1],['record-next',-1]])$(id).addEventListener('click',()=>{
  const select=$('record-day'),next=select.selectedIndex+step;
  if(next>=0&&next<select.options.length){select.selectedIndex=next;loadSegments()}
});
$('timeline-preview-video').addEventListener('loadedmetadata',()=>{try{$('timeline-preview-video').currentTime=previewOffset}catch{}});
$('record-timeline').addEventListener('pointerdown',event=>{
  if(event.button!==0)return;
  previewDragging=true;previewRecording(timelineSecond(event));
  event.currentTarget.setPointerCapture(event.pointerId);event.preventDefault();
});
$('record-timeline').addEventListener('pointermove',event=>{
  if(previewDragging||event.pointerType==='mouse')previewRecording(timelineSecond(event));
});
$('record-timeline').addEventListener('pointerup',event=>{
  if(!previewDragging)return;
  previewDragging=false;previewRecording(timelineSecond(event));
  const target=previewSecond;hideRecordingPreview();seekRecording(target);skipTimelineClick=true;
});
$('record-timeline').addEventListener('pointercancel',()=>{previewDragging=false;hideRecordingPreview()});
$('record-timeline').addEventListener('pointerleave',()=>{if(!previewDragging)hideRecordingPreview()});
$('record-timeline').addEventListener('click',event=>{
  if(skipTimelineClick){skipTimelineClick=false;return}
  seekRecording(timelineSecond(event));
});
$('record-timeline').addEventListener('keydown',event=>{
  const current=recordingIndex<0?0:clipClock(recordingSegments[recordingIndex])+$('playback').currentTime;
  const delta=event.key==='ArrowRight'?60:event.key==='ArrowLeft'?-60:event.key==='PageUp'?3600:event.key==='PageDown'?-3600:0;
  if(delta){event.preventDefault();seekRecording(current+delta)}
  else if(event.key==='Home'){event.preventDefault();seekRecording(0)}
  else if(event.key==='End'){event.preventDefault();seekRecording(86399)}
});
$('playback').addEventListener('loadedmetadata',()=>{
  const video=$('playback');
  if(recordingIndex<0)return;
  if(Number.isFinite(video.duration))video.currentTime=Math.min(pendingSeek,Math.max(0,video.duration-.1));
  video.playbackRate=Number($('record-speed').value);
  video.play().catch(()=>{});
});
$('record-audio').addEventListener('click',()=>{
  const video=$('playback');video.muted=!video.muted;
  $('record-audio').textContent=video.muted?'🔇 Muto':'🔊 Audio';
  $('record-audio').setAttribute('aria-pressed',String(!video.muted));
});
$('record-speed').addEventListener('change',()=>{$('playback').playbackRate=Number($('record-speed').value)});
let recordingZoom=1;
function setRecordingZoom(value){recordingZoom=Math.max(1,Math.min(4,value));$('playback').style.transform='scale('+recordingZoom+')'}
$('record-zoom-in').addEventListener('click',()=>setRecordingZoom(recordingZoom+.5));
$('record-zoom-out').addEventListener('click',()=>setRecordingZoom(recordingZoom-.5));
$('record-zoom-reset').addEventListener('click',()=>setRecordingZoom(1));
$('playback').addEventListener('timeupdate',()=>{
  if(recordingIndex>=0)updatePlaybackPosition(clipClock(recordingSegments[recordingIndex])+$('playback').currentTime);
});
$('playback').addEventListener('ended',()=>{
  if(recordingIndex+1<recordingSegments.length)playRecording(recordingIndex+1);
  else toast('Fine delle registrazioni disponibili');
});
$('playback').addEventListener('error',()=>{
  if(recordingIndex<0)return;
  $('player-empty').hidden=false;$('player-empty').querySelector('strong').textContent='Video non riproducibile';
  $('player-empty').querySelector('small').textContent='Aggiorna le registrazioni o scegli un altro orario.';
  $('playback').hidden=true;
});
document.querySelectorAll('[data-jump]').forEach(el=>el.addEventListener('click',()=>$((el.dataset.jump)).scrollIntoView({behavior:'smooth',block:'start'})));
document.addEventListener('mousemove',showControls);document.addEventListener('touchstart',event=>{if(event.touches[0]&&event.touches[0].clientY<85)showControls()},{passive:true});
window.addEventListener('resize',()=>{if(page==='live')renderLive(true)});
setPage(['live','recordings','settings'].includes(new URLSearchParams(location.search).get('page'))?new URLSearchParams(location.search).get('page'):'live');update();setInterval(update,10000);setInterval(()=>{if(page==='live')for(const image of document.querySelectorAll('.tile img'))image.src=image.src.replace(/([?&])t=\d+/, '$1t='+Date.now())},30000);
