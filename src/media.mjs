const block=786432;
const formats={
  jpg:['image','image/jpeg',8],jpeg:['image','image/jpeg',8],png:['image','image/png',8],
  mp4:['video','video/mp4',512],mov:['video','video/quicktime',512],webm:['video','video/webm',512],m4v:['video','video/mp4',512],
  srt:['captions','application/x-subrip',2],vtt:['captions','text/vtt',2]
};
function details(name,size){
  const ext=String(name).split('.').pop().toLowerCase();
  if(typeof name!=='string'||name.length>180||!name.includes('.')||/[\\/\x00-\x1f]/.test(name)||!Object.hasOwn(formats,ext))throw Error('Izaberi JPG, PNG, MP4, M4V, MOV, WebM, SRT ili VTT. Unesi samo naziv sa ekstenzijom.');
  const [kind,mime,mib]=formats[ext];
  if(!Number.isSafeInteger(size)||size<4||size>mib*1048576)throw Error('Pogrešna veličina fajla. Ograničenje je '+mib+' MiB.');
  return {id:crypto.randomUUID(),name,kind,mime,size,ready:false,nextPart:0};
}
function checkStart(meta,data){
  const begins=(...bytes)=>bytes.every((n,i)=>data[i]===n);
  if(meta.mime==='image/jpeg'&&!begins(255,216,255)||meta.mime==='image/png'&&!begins(137,80,78,71,13,10,26,10)||meta.mime==='video/webm'&&!begins(26,69,223,163)||
    meta.kind==='video'&&meta.mime!=='video/webm'&&!['ftyp','wide','mdat','moov','free'].includes(new TextDecoder().decode(data.slice(4,8)))||
    meta.kind==='captions'&&!new TextDecoder().decode(data.slice(0,8192)).includes('-->'))throw Error('Sadržaj ne odgovara formatu fajla.');
}
const publicMeta=m=>({fileId:m.id,name:m.name,size:m.size,kind:m.kind,mime:m.mime,ready:m.ready,nextPart:m.nextPart});
const key=(id,i)=>id+'-'+i;
function checked(id){
  if(typeof id!=='string'||!/^[0-9a-f-]{36}$/.test(id))throw Error('Neispravan fileId.');
  return 'file:'+id;
}
export async function chunk(ctx,a){
  if(!Number.isInteger(a.part)||a.part<0||a.part>682||typeof a.dataBase64!=='string'||a.dataBase64.length>1048576||!/^[a-zA-Z0-9+/]+={0,2}$/.test(a.dataBase64)) throw Error('Neispravan dio fajla.');
  const m=a.part===0&&!a.fileId?details(a.name,a.size):await ctx.store.get(checked(a.fileId));
  if(!m||m.ready||m.importing||m.nextPart!==a.part)throw Error('Provjeri redoslijed dijelova pomoću yt_files.');
  let data;try{data=Uint8Array.from(atob(a.dataBase64),c=>c.charCodeAt(0))}catch{throw Error('Potreban je čisti Base64.')}
  if(data.length!==Math.min(block,m.size-a.part*block))throw Error('Netačna dužina dijela fajla.');
  if(a.part===0)checkStart(m,data);
  const lock='part:'+m.id+'-'+a.part;
  if(!await ctx.store.claim(lock,{created:Date.now()}))throw Error('Dio je u obradi ili je preuzet. Osvježi yt_files.');
  try{
    const latest=await ctx.store.get(checked(m.id));
    if(a.part>0&&(!latest||latest.nextPart!==a.part||latest.ready))throw Error('Osvježi yt_files.');
    await ctx.blobs.put(key(m.id,a.part),data);
    m.nextPart++;m.ready=m.nextPart*block>=m.size;
    await ctx.store.put(checked(m.id),m);
    return publicMeta(m);
  }finally{await ctx.store.del(lock)}
}
export async function getFile(ctx,id){
  const m=await ctx.store.get(checked(id));
  if(!m?.ready)throw Error('Fajl još nije spreman ili je uklonjen.');
  return {...m,async read(offset,length){
    if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<0||length>16*1048576||offset+length>m.size)throw Error('Neispravan opseg čitanja.');
    const out=new Uint8Array(length);
    for(let i=0;i<length;){
      const pos=offset+i,p=await ctx.blobs.get(key(id,Math.floor(pos/block)));
      if(!p||p.length<=pos%block)throw Error('Nedostaje dio fajla.');
      const slice=p.subarray(pos%block,pos%block+length-i);out.set(slice,i);i+=slice.length;
    }
    return out;
  }};
}
export async function removeFile(ctx,id){
  const m=await ctx.store.get(checked(id));
  if(!m)return {ok:true};
  const jobs=await ctx.store.list('job:');
  if(jobs.some(({value:j})=>j.fileId===id&&!j.done&&j.status!=='unknown'))throw Error('Fajl je dio aktivnog slanja.');
  for(let i=0;i<m.nextPart;i+=8)await Promise.all(Array.from({length:Math.min(8,m.nextPart-i)},(_,j)=>ctx.blobs.del(key(id,i+j))));
  await ctx.store.del(checked(id));
  return {ok:true};
}
export async function files(ctx){
  const f=await ctx.store.list('file:'),jobs=await ctx.store.list('job:');
  return {files:f.map(({value})=>publicMeta(value)),jobs:jobs.filter(({value:j})=>j.channelId===ctx.channel.id&&!j.done).map(({value:{jobId,fileId,name,title,size,offset,done,videoId,status,createdAt,updatedAt}})=>({jobId,fileId,name,title,size,offset,done,videoId,status,createdAt,updatedAt}))};
}
async function fromChat(f,name){
  if(!f?.file_id||!f.download_url)throw Error('Odaberi prilog iz razgovora.');
  const u=new URL(f.download_url);
  if(u.protocol!=='https:'||u.port||u.username||u.password||!/(^|\.)oaiusercontent\.com$/.test(u.hostname))throw Error('Za ovaj prilog koristi unos fajla na privatnoj stranici ili yt_import_chunk.');
  const r=await fetch(u,{redirect:'manual'});
  if(!r.ok||!r.body)throw Error('Prilog je istekao ili je nedostupan. Ponovo priloži fajl ili koristi privatnu stranicu.');
  const size=Number(r.headers.get('content-length'));
  if(!size)throw Error('Veličina priloga nije dostupna. Uvezi kroz privatnu stranicu.');
  const reader=r.body.getReader();let buf=new Uint8Array();
  return {size,name:name||f.file_name,async read(pos,n){
    const d=new Uint8Array(n);let i=0;
    while(i<n){
      if(!buf.length){const x=await reader.read();if(x.done)throw Error('Prilog nije kompletan.');buf=x.value}
      const take=Math.min(buf.length,n-i);d.set(buf.subarray(0,take),i);i+=take;buf=buf.subarray(take);
    }
    return d;
  },close:()=>reader.cancel()};
}
export async function importFile(ctx,a){
  const f=ctx.localFile?await ctx.localFile(a.file):await fromChat(a.file,a.name);
  let m;
  try{
    m=details(a.name||f.name,f.size);
    for(let pos=0;pos<m.size;pos+=block){
      const n=Math.min(block,m.size-pos),d=await f.read(pos,n);
      if(d.length!==n)throw Error('Prenos je prekinut.');
      if(!pos)checkStart(m,d);
      await ctx.blobs.put(key(m.id,m.nextPart),d);m.nextPart++;
      if(!pos&&n<m.size)await ctx.store.put(checked(m.id),{...m,importing:true});
    }
    m.ready=true;await ctx.store.put(checked(m.id),m);
    return publicMeta(m);
  }catch(error){
    if(m?.nextPart)await ctx.store.put(checked(m.id),{...m,ready:false,importing:false});
    throw error;
  }finally{await f.close?.()}
}
