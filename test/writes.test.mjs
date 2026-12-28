import assert from 'node:assert/strict';
import test from 'node:test';
import {writeTool} from '../src/writes.mjs';

const block=6*1024*1024;
const loc='https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=session-test';
function fixtures(size=97) {
  const records = new Map(), submitted=[], requests=[], chunks=[], responses=[];
  const snippets = {
    videos:{channelId:'owner',title:'Prvi',description:'Tekst',tags:['test'],categoryId:'22',
      defaultLanguage:'sr',defaultAudioLanguage:'sr',localized:{title:'Prvi'},publishedAt:'2026-01-01'},
    playlists:{channelId:'owner',title:'Video lekcije'},
    comments:{channelId:'owner',textDisplay:'Koji alat?',authorDisplayName:'Ana'}
  };
  const files={
    film:{kind:'video',mime:'video/mp4',name:'film.mp4',size},
    thumb:{kind:'image',mime:'image/jpeg',name:'slika.jpg',size:8},
    sub:{kind:'captions',mime:'application/octet-stream',name:'prevod.srt',size:20}
  };
  const ctx={
    channel:{id:'owner',manage:true},
    store:{
      async get(k){return structuredClone(records.get(k)??null)},
      async put(k,obj){records.set(k,structuredClone(obj))},
      async del(k){records.delete(k)},
      async claim(k,obj){if(records.has(k))return false; records.set(k,structuredClone(obj)); return true}
    },
    async api(path,query,opts={}) {
      if (opts.method) {
        submitted.push({path,query,...opts});
        return {id:'inserted'};
      }
      if(path==='playlistItems')return {items:ctx.present?[{id:'member'}]:[]};
      return {items:[{id:query.id,snippet:structuredClone(snippets[path])}]};
    },
    async file(id) {
      return files[id]?{id,ready:true,...files[id], async read(start,n) {
        chunks.push([start,n]);
        return new Uint8Array(n);
      }}:null;
    },
    async raw(url,opts){
      requests.push({url,...opts});
      if(opts.method==='POST')return new Response(null,{status:200,headers:{Location:ctx.loc||loc}});
      const response = responses.shift();
      if(!response)throw new Error('Network error '+url);
      return response;
    }
  };
  return {ctx,submitted,requests,chunks,responses,records,files,snippets,
    prepare:(kind,a)=>writeTool('yt_prepare_'+kind,a,ctx),
    apply:a=>writeTool('yt_apply_change',a,ctx),
    next:jobId=>writeTool('yt_continue_upload',{jobId},ctx)};
}
const metadata={videoId:'abc',title:'Drugi'};
const upload={fileId:'film',title:'Moj video'};
const reply={commentId:'top',text:'Hvala za pitanje!'};

test('requires preview, exact approval, correct channel, management and fresh proposal',async()=>{
  const {prepare,apply,ctx,submitted,records}=fixtures();
  const p=await prepare('metadata',metadata);
  assert.equal(p.preview.before.title,'Prvi');
  assert.deepEqual(p.preview.set,{title:'Drugi'});
  for(const key of Object.keys(p.apply))await assert.rejects(apply({...p.apply,[key]:'other'}));
  await assert.rejects(apply({...p.apply,other:1}));
  ctx.channel.id='other';
  await assert.rejects(apply(p.apply));
  ctx.channel.id='owner';
  ctx.channel.manage=false;
  await assert.rejects(apply(p.apply),/upravljanje/);
  ctx.channel.manage=true;
  const original=records.get('proposal:'+p.apply.proposalId);
  assert.ok(Math.abs(Date.parse(original.expiresAt) - Date.now() - 30*60000)<2000);
  original.expiresAt=new Date(0).toISOString();
  await assert.rejects(apply(p.apply),/istekao/);
  assert.equal(submitted.length,0);
});

test('metadata leaves writable fields intact, ignores output fields and rejects stale data',async()=>{
  const {snippets,submitted,prepare,apply}=fixtures();
  const old=await prepare('metadata',metadata);
  snippets.videos.description='Novi opis';
  await assert.rejects(apply(old.apply),/promijenilo/);
  const p=await prepare('metadata',metadata);
  await apply(p.apply);
  assert.deepEqual(submitted,[{path:'videos',query:{part:'snippet'},method:'PUT',body:{
    id:'abc',snippet:{title:'Drugi',tags:['test'],description:'Novi opis',categoryId:'22',defaultLanguage:'sr',defaultAudioLanguage:'sr'}}}]);
  await assert.rejects(apply(p.apply),/upotrijebljen/);
});

test('refuses wrong owner, duplicate playlist member, reply to reply, invalid files and inputs',async()=>{
  const {ctx,prepare,snippets}=fixtures();
  await assert.rejects(prepare('metadata',{videoId:'abc'}));
  await assert.rejects(prepare('metadata',{videoId:'abc',title:'<invalid>'}));
  await assert.rejects(prepare('thumbnail',{videoId:'abc',fileId:'film'}));
  await assert.rejects(prepare('upload',{title:'Video',fileId:'does-not-exist'}));
  await assert.rejects(prepare('captions',{fileId:'sub',videoId:'abc',language:'1234'}));
  snippets.videos.channelId='other';
  await assert.rejects(prepare('metadata',metadata),/kanalu/);
  snippets.videos.channelId='owner';
  const playlist={playlistId:'pl',videoId:'abc'};
  snippets.playlists.channelId='other';
  await assert.rejects(prepare('playlist',playlist),/kanalu/);
  snippets.playlists.channelId='owner';
  ctx.present=true;
  await assert.rejects(prepare('playlist',playlist),/plejlisti/);
  snippets.comments.parentId='top';
  await assert.rejects(prepare('reply',reply),/glavnog/);
});

test('concurrent apply calls send only one reply, even if both saw the same proposal',async()=>{
  const {prepare,apply,submitted}=fixtures();
  const p=await prepare('reply',reply);
  const results=await Promise.allSettled([apply(p.apply),apply(p.apply)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(submitted.length,1);
  assert.deepEqual(submitted[0].body.snippet,{parentId:'top',textOriginal:reply.text});
});

test('checks membership then inserts playlist item, uploads thumbnail bytes and multipart captions',async()=>{
  const {prepare,apply,submitted}=fixtures();
  for(const [kind,a] of [['playlist',{playlistId:'pl'}],['thumbnail',{fileId:'thumb'}],
    ['captions',{language:'sr-Latn',trackName:'Primjer',fileId:'sub'}]]){
    const p=await prepare(kind,{videoId:'abc',...a});
    await apply(p.apply);
  }
  const [pl,thumb,sub]=submitted;
  assert.deepEqual(pl.body.snippet,{playlistId:'pl',resourceId:{kind:'youtube#video',videoId:'abc'}});
  assert.equal(thumb.path,'upload/thumbnails/set');
  assert.equal(thumb.body.byteLength,8);
  assert.equal(thumb.headers['Content-Type'],'image/jpeg');
  assert.equal(sub.path,'upload/captions');
  const payload=await sub.body.text();
  assert.match(payload,/"language":"sr-Latn"/);
  assert.ok(payload.endsWith('--'+sub.headers['Content-Type'].split('boundary=')[1]+'--\r\n'));
});

test('video is private, two chunks, 308 without redirects, no URL exposure or duplicate finalization', async()=>{
  const {prepare,apply,next,requests,responses,chunks,ctx}=fixtures(block+4);
  const p=await prepare('upload',upload);
  assert.equal(requests.length,0);
  const job=await apply(p.apply);
  const start=requests[0];
  assert.equal(start.method,'POST');
  assert.deepEqual(JSON.parse(start.body).status,{privacyStatus:'private'});
  assert.ok(!JSON.stringify(job).includes('session-test'));
  assert.equal(job.done,false);
  ctx.channel.id='other';
  await assert.rejects(next(job.jobId));
  ctx.channel.id='owner';
  responses.push(new Response(null,{status:308,headers:{Range:'bytes=0-'+(block-1)}}),
    Response.json({id:'new-video',status:{privacyStatus:'private'}},{status:201}));
  assert.equal((await next(job.jobId)).offset,block);
  const last=await next(job.jobId);
  assert.equal(last.done,true);
  assert.equal(last.videoId,'new-video');
  assert.deepEqual(await next(job.jobId),last);
  assert.equal(requests.length,3);
  assert.equal(requests[1].redirect,'manual');
  assert.deepEqual(chunks,[[0,block],[block,4]]);
  assert.equal(requests[2].headers['Content-Range'],'bytes '+block+'-'+(block+3)+'/'+(block+4));
});

test('a lost upload response triggers an empty status PUT before any resend', async()=>{
  const {prepare,apply,next,requests,responses}=fixtures();
  const {jobId}=await apply((await prepare('upload',upload)).apply);
  await assert.rejects(next(jobId),e=>e.message.includes('jobId')&&!e.message.includes('session-test'));
  responses.push(Response.json({id:'saved'},{status:201}));
  const result=await next(jobId);
  assert.equal(result.videoId,'saved');
  assert.equal(requests[2].headers['Content-Range'],'bytes */97');
  assert.equal(requests[2].body.byteLength,0);
});

test('invalid session URL never receives a file and expired session is not retried', async()=>{
  const {prepare,apply,next,requests,responses,ctx}=fixtures();
  ctx.loc='https://example.org/upload/youtube/v3/videos?upload_id=x';
  await assert.rejects(apply((await prepare('upload',upload)).apply),/adresu/);
  ctx.loc=loc;
  const {jobId}=await apply((await prepare('upload',upload)).apply);
  responses.push(new Response(null,{status:404}));
  await assert.rejects(next(jobId),/Studio/);
  await assert.rejects(next(jobId),/Studio/);
  assert.equal(requests.length,3);
});

test('abrupt termination recovers the same session after the lease expires', async()=>{
  const {prepare,apply,next,requests,responses,records}=fixtures();
  const {jobId}=await apply((await prepare('upload',upload)).apply);
  records.get('job:'+jobId).status='sending';
  records.set('lock:'+jobId,{nonce:'previous',until:Date.now()+20000});
  await assert.rejects(next(jobId),/toku/);
  records.get('lock:'+jobId).until=Date.now()-1;
  responses.push(new Response(null,{status:308,headers:{Range:'bytes=0-10'}}),
    Response.json({id:'video'},{status:201}));
  assert.equal((await next(jobId)).offset,11);
  assert.equal((await next(jobId)).done,true);
  assert.deepEqual(requests.slice(1).map(r=>r.headers['Content-Range']),['bytes */97','bytes 11-96/97']);
});
