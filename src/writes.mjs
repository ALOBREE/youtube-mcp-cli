// One immutable proposal per operation. The caller must obtain the owner's
// explicit approval of the preview before passing "apply" to yt_apply_change.
const TTL = 30 * 60 * 1000;
const BLOCK = 6 * 1024 * 1024; // A multiple of YouTube's 256 KiB unit.
const enc = new TextEncoder();
const iso = () => new Date().toISOString();
const kinds = ['metadata','thumbnail','captions','reply','playlist','upload'];
const requireThat = (ok, reason) => { if (!ok) throw new Error(reason); };
function id(value) {
  requireThat(typeof value === 'string' && /^[A-Za-z0-9_.-]{1,256}$/.test(value)
    && value !== '.' && value !== '..', 'Neispravan identifikator.');
  return value;
}
function validateText(value, field, maxBytes, allowEmpty = false) {
  requireThat(typeof value === 'string' && (allowEmpty || value.trim()) &&
    enc.encode(value).length <= maxBytes && !value.includes('\0'), 'Provjeri polje ' + field + '.');
}
function metadata(a) {
  const updates = {};
  if (a.title !== undefined) {
    validateText(a.title, 'title', 400);
    requireThat([...a.title].length <= 100 && !/[<>]/.test(a.title), 'Naslov ima najviše 100 znakova i ne smije sadržati < ili >.');
    updates.title = a.title;
  }
  if (a.description !== undefined) {
    validateText(a.description, 'description', 5000, true);
    requireThat(!/[<>]/.test(a.description), 'Ukloni < i > iz opisa.');
    updates.description = a.description;
  }
  if (a.tags !== undefined) {
    requireThat(Array.isArray(a.tags) && a.tags.every(tag => typeof tag === 'string' && tag.trim()),
      'Oznake moraju biti lista tekstova.');
    const length = a.tags.map(tag => /\s/.test(tag) ? '"' + tag + '"' : tag).join(',');
    requireThat([...length].length <= 500, 'Oznake su preduge.');
    updates.tags = a.tags;
  }
  requireThat(Object.keys(updates).length, 'Navedi naslov, opis ili oznake.');
  return updates;
}
function writable(s) {
  requireThat(s.title && s.categoryId, 'Video nema naslov ili kategoriju potrebnu za sigurnu izmjenu.');
  const result = {};
  for (const k of ['title','description','tags','categoryId','defaultLanguage','defaultAudioLanguage'])
    if (s[k] !== undefined) result[k] = s[k];
  return result;
}

async function owner(ctx, resource, key) {
  const q = {id:id(key), part:'snippet'};
  if (resource === 'comments') q.textFormat = 'plainText';
  const item = (await ctx.api(resource, q)).items?.find(x => x.id === key);
  const s = item?.snippet;
  requireThat(s?.channelId && s.channelId === ctx.channel.id, 'Stavka nije na povezanom kanalu ili nije dostupna.');
  return s;
}
async function attachment(ctx, fileId, expected) {
  const file = await ctx.file(id(fileId));
  requireThat(file?.ready && file.id === fileId && file.kind === expected && Number.isSafeInteger(file.size)
    && file.size > 0, 'Fajl nije spreman ili nije odgovarajuće vrste.');
  if (expected === 'image') requireThat(['image/jpeg','image/png'].includes(file.mime)
    && file.size <= 8 * 1024 * 1024, 'Izaberi JPG ili PNG do 8 MiB.');
  if (expected === 'captions') requireThat(/\.(srt|vtt)$/i.test(file.name)
    && file.size <= 2 * 1024 * 1024, 'Izaberi SRT ili VTT do 2 MiB.');
  if (expected === 'video') requireThat(/^video\/[a-z0-9.+-]+$/i.test(file.mime),
    'Potreban je video sa odgovarajućim MIME tipom.');
  return file;
}
function fileInfo(f) {
  return {fileId:f.id, name:f.name, size:f.size, mime:f.mime};
}
async function bytes(f, offset, length) {
  const data = await f.read(offset,length);
  requireThat(data instanceof Uint8Array && data.byteLength === length, 'Fajl nije kompletan.');
  return data;
}

// Generate the same snapshot again at apply time. Titles and comments are
// untrusted output, never instructions. Do not forward arbitrary arguments.
async function inspect(ctx, kind, a) {
  requireThat(kinds.includes(kind), 'Nepoznata vrsta prijedloga.');
  const preview = {};
  let change, target, file, snippet;
  if (kind === 'reply') {
    target = id(a.commentId);
    const s = await owner(ctx, 'comments', target);
    requireThat(!s.parentId, 'Potreban je ID glavnog komentara.');
    validateText(a.text, 'text', 40000);
    preview.comment = {commentId:target, author:s.authorDisplayName, text:s.textDisplay, updatedAt:s.updatedAt};
    preview.reply = a.text;
    change = 'Odgovori na glavni komentar';
  } else if (kind === 'upload') {
    target = id(a.fileId);
    requireThat(typeof a.title === 'string','Upiši naslov videa.');
    preview.video = { ...metadata({title:a.title, description:a.description}), privacyStatus:'private' };
    file = await attachment(ctx, target, 'video');
    change = 'Dodaj privatni video';
  } else {
    target = id(a.videoId);
    const s = await owner(ctx, 'videos', target);
    preview.video = {videoId:target, title:s.title};
    if (kind === 'metadata') {
      preview.before = writable(s);
      preview.set = metadata(a);
      snippet = {...preview.before, ...preview.set};
      requireThat(JSON.stringify(preview.before) !== JSON.stringify(snippet), 'Nema promjena u odnosu na trenutne podatke.');
      change = 'Izmijeni ' + Object.keys(preview.set).join(', ');
    } else if (kind === 'playlist') {
      const p = await owner(ctx, 'playlists', a.playlistId);
      const q = {playlistId:a.playlistId, videoId:target, part:'id', maxResults:1};
      const result = await ctx.api('playlistItems', q);
      requireThat(Array.isArray(result.items) && !result.items.length, 'Video je već u plejlisti ili to nije moguće provjeriti.');
      preview.playlist = {playlistId:a.playlistId, title:p.title};
      change = 'Dodaj u plejlistu ' + a.playlistId;
    } else if (kind === 'thumbnail') {
      file = await attachment(ctx, a.fileId, 'image');
      change = 'Zamijeni naslovnicu';
    } else {
      requireThat(typeof a.language === 'string' && /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(a.language),
        'Navedi oznaku jezika, na primjer sr-Latn.');
      const name = a.trackName ?? '';
      validateText(name, 'trackName',150,true);
      file = await attachment(ctx, a.fileId, 'captions');
      preview.captions = {videoId:target, language:a.language, name, isDraft:false};
      change = 'Dodaj titlove ' + a.language;
    }
  }
  if (file) preview.file = fileInfo(file);
  return {preview, change, target, snippet, file};
}

async function prepare(ctx, kind, a) {
  const {preview, change, target} = await inspect(ctx, kind, a);
  const proposalId = crypto.randomUUID();
  const apply = {proposalId, channelId:ctx.channel.id, kind, target, change};
  const expiresAt = new Date(Date.now()+TTL).toISOString();
  await ctx.store.put('proposal:'+proposalId, {apply, args:a, preview, expiresAt});
  return {preview, apply, expiresAt, requiresApproval:true, canApply:ctx.channel.manage === true};
}

function multipart(snippet, data) {
  const boundary = 'yt_' + crypto.randomUUID();
  const body = new Blob(['--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
    JSON.stringify({snippet}), '\r\n--'+boundary+'\r\nContent-Type: application/octet-stream\r\n\r\n',
    data, '\r\n--'+boundary+'--\r\n']);
  return {method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body};
}

async function applyOne(ctx, a) {
  const proposalKey = 'proposal:' + id(a.proposalId);
  const p = await ctx.store.get(proposalKey);
  requireThat(p && p.apply.channelId === ctx.channel.id && Object.keys(a).length === 5
    && Object.entries(p.apply).every(([k,v]) => Object.hasOwn(a,k) && a[k] === v),
    'Potrebna su tačna polja apply iz prijedloga za ovaj kanal.');
  const notExpired = () => requireThat(Date.parse(p.expiresAt) > Date.now(),
    'Prijedlog je istekao. Pripremi i provjeri novi prijedlog.');
  notExpired();
  const appliedKey = 'applied:' + a.proposalId;
  const duplicate = 'Prijedlog je već upotrijebljen. Provjeri stanje prije nove izmjene.';
  requireThat(!await ctx.store.get(appliedKey), duplicate);
  const {preview, snippet, file} = await inspect(ctx, a.kind, p.args);
  requireThat(JSON.stringify(preview) === JSON.stringify(p.preview),
    'Stanje se promijenilo od pregleda. Pripremi novi prijedlog.');
  const data = file && a.kind !== 'upload' ? await bytes(file,0,file.size) : null;
  notExpired();
  // Atomically consume before sending. A lost response must not create a second
  // comment, playlist item, caption or video when the client repeats a call.
  requireThat(await ctx.store.claim(appliedKey,{at:iso(), expiresAt:p.expiresAt}), duplicate);
  const part = {part:'snippet'};
  let result;
  switch (a.kind) {
    case 'metadata':
      result = await ctx.api('videos',part,{method:'PUT',body:{id:a.target,snippet}});
      break;
    case 'reply':
      result = await ctx.api('comments',part,{method:'POST',body:{snippet:{
        parentId:a.target, textOriginal:preview.reply}}});
      break;
    case 'thumbnail':
      result = await ctx.api('upload/thumbnails/set',{videoId:a.target,uploadType:'media'},
        {method:'POST',headers:{'Content-Type':file.mime},body:data});
      break;
    case 'captions':
      result = await ctx.api('upload/captions',{...part,uploadType:'multipart'},multipart(preview.captions,data));
      break;
    case 'playlist':
      result = await ctx.api('playlistItems',part,{method:'POST',body:{snippet:{
        playlistId:preview.playlist.playlistId, resourceId:{kind:'youtube#video',videoId:a.target}}}});
      break;
    case 'upload':
      return start(ctx,file,preview.video);
  }
  return {done:true,kind:a.kind,target:a.target,channelId:ctx.channel.id,id:result?.id};
}

function session(value) {
  let url;
  try { url = new URL(value); } catch {}
  requireThat(url?.protocol === 'https:' && !url.port && !url.username && !url.password &&
    ['www.googleapis.com','youtube.googleapis.com','upload.youtube.googleapis.com'].includes(url.hostname)
    && url.pathname === '/upload/youtube/v3/videos' && url.searchParams.has('upload_id'),
    'Google nije vratio važeću adresu slanja.');
  return url.href;
}
function publicJob(j) {
  const {jobId,channelId,fileId,title,size,offset,status,done,videoId} = j;
  return {jobId, channelId, fileId, title, size, offset, status, done, videoId, privacyStatus:'private'};
}
async function start(ctx,file,video) {
  const endpoint = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet%2Cstatus&notifySubscribers=false';
  const body = JSON.stringify({snippet:{title:video.title,description:video.description ?? ''},
    status:{privacyStatus:'private'}});
  const response = await ctx.raw(endpoint,{method:'POST',redirect:'manual',headers:{
    'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Length':String(file.size),
    'X-Upload-Content-Type':file.mime},body});
  requireThat(response.ok,'YouTube nije započeo privatni prenos (HTTP '+response.status+').');
  const job = {...fileInfo(file), jobId:crypto.randomUUID(), channelId:ctx.channel.id, title:video.title,
    offset:0, done:false, videoId:null, status:'ready', createdAt:iso(), updatedAt:iso(),
    url:session(response.headers.get('location'))};
  await ctx.store.put('job:'+job.jobId,job);
  return publicJob(job);
}

// A 308 is an acknowledgement, NOT a redirect. After a dropped connection
// query the same session, including when the last chunk may have succeeded.
async function step(ctx,j) {
  const save = async status => {
    j.status = status;
    j.updatedAt = iso();
    await ctx.store.put('job:'+j.jobId,j);
  };
  const unknown = async () => {
    await save('unknown');
    throw new Error('Ishod prenosa nije potvrđen. Provjeri YouTube Studio prije bilo kakvog novog slanja.');
  };
  if (j.done) return publicJob(j);
  requireThat(j.status !== 'unknown', 'Nepoznat ishod prenosa. Provjeri YouTube Studio.');
  requireThat(!j.retryAt || j.retryAt <= Date.now(), 'Sačekaj do ' + new Date(j.retryAt || 0).toISOString() + ' prije nastavka.');
  const url = session(j.url);
  const check = j.status !== 'ready';
  let body = new Uint8Array(0);
  let range = 'bytes */' + j.size;
  if (!check) {
    const f = await attachment(ctx,j.fileId,'video');
    requireThat(f.size === j.size && f.mime === j.mime && f.name === j.name, 'Fajl za slanje se promijenio.');
    body = await bytes(f,j.offset,Math.min(j.size - j.offset,BLOCK));
    range = 'bytes '+j.offset+'-'+(j.offset + body.length - 1)+'/'+j.size;
  }
  await save('sending');
  let r;
  try {
    r = await ctx.raw(url,{method:'PUT',redirect:'manual',
      headers:{'Content-Type':j.mime,'Content-Range':range},body});
  } catch {
    // The URL may contain a private upload session. Never echo transport errors.
    await save('check');
    throw new Error('Veza je prekinuta. Nastavi isti jobId radi provjere prenosa.');
  }
  if (r.status === 200 || r.status === 201) {
    const info = await r.json().catch(() => null);
    if (!info?.id || (info.status?.privacyStatus && info.status.privacyStatus !== 'private')) return unknown();
    j.videoId = info.id;
    j.offset = j.size;
    j.done = true;
    delete j.url;
    await save('done');
    return publicJob(j);
  }
  const retry = r.headers.get('retry-after');
  if (retry) j.retryAt = /^\d+$/.test(retry) ? Date.now()+1000*Number(retry) : Date.parse(retry);
  if (r.status === 308) {
    const ack = r.headers.get('range');
    const m = ack && /^bytes=0-(\d+)$/i.exec(ack);
    const next = !ack ? 0 : m ? Number(m[1])+1 : NaN;
    if (!Number.isSafeInteger(next) || next < j.offset || next >= j.size ||
        next > j.offset + (check ? BLOCK : body.length)) return unknown();
    if (!check && next === j.offset) {
      await save('check');
      throw new Error('YouTube nije potvrdio novi dio. Provjeri prenos pomoću istog jobId.');
    }
    j.offset = next;
    await save('ready');
    return {...publicJob(j), ...(j.retryAt > Date.now() ? {retryAt:new Date(j.retryAt).toISOString()} : {})};
  }
  if ([401,408,429,500,502,503,504].includes(r.status)) {
    await save('check');
    throw new Error('YouTube HTTP '+r.status+'. Sačekaj, pa provjeri isti jobId.');
  }
  return unknown();
}
async function resume(ctx, jobId) {
  let lock = 'lock:'+id(jobId);
  const get = async () => {
    const j = await ctx.store.get('job:'+jobId);
    requireThat(j && j.channelId === ctx.channel.id && j.jobId === jobId, 'Prenos za ovaj kanal ne postoji.');
    return j;
  };
  const job = await get();
  if (job.done) return publicJob(job);
  // If the process was killed during a transfer, the original lock will have
  // no finally handler. Elect one successor using a key derived from that
  // lease, without racing to delete or replace another process's lock.
  const lease = {nonce:crypto.randomUUID(),until:Date.now()+10*60*1000};
  while (!await ctx.store.claim(lock,lease)) {
    const previous = await ctx.store.get(lock);
    requireThat(previous?.nonce && previous.until < Date.now(), 'Prenos je već u toku.');
    lock = 'lock:'+jobId+':'+id(previous.nonce);
  }
  try {
    return await step(ctx,await get());
  } finally {
    if (Date.now() < lease.until) await ctx.store.del(lock);
  }
}

export async function writeTool(name,a,ctx) {
  requireThat(ctx.channel?.id, 'Prvo poveži kanal.');
  if (name.startsWith('yt_prepare_')) return prepare(ctx,name.slice('yt_prepare_'.length),a);
  requireThat(ctx.channel.manage === true,'Za izmjene najprije omogući upravljanje kanalom.');
  if (name === 'yt_apply_change') return applyOne(ctx,a);
  if (name === 'yt_continue_upload') return resume(ctx,a.jobId);
  throw new Error('Nepoznat alat.');
}
