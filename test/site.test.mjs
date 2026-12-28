import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build,bundle} from '../site/build.mjs';

const src=await bundle();
const worker=(await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'))).default;
const origin='https://test.example.org';
const channelId='UC'+ 'z'.repeat(22);
function fixture(){
  const disk=new Map();
  const BUCKET={
    async get(key){const bytes=disk.get(key);return bytes?{arrayBuffer:async()=>bytes.slice().buffer}:null},
    async put(key,bytes,opt){if(disk.has(key)&&opt?.onlyIf?.get('if-none-match')==='*')return null;disk.set(key,bytes);return {key}},
    async list({prefix}){return {objects:[...disk.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key}))}},
    async delete(key){disk.delete(key)}
  };
  const env={BUCKET,YT_STORE_KEY:'de'.repeat(32)};
  function go(path,data,user='test-user',from=origin){
    const init={headers:{...(user?{'oai-authenticated-user-id':user}:{}),origin:from}};
    if(data){init.method='POST';init.headers['content-type']='application/json';init.body=JSON.stringify(data)}
    return worker.fetch(new Request(origin+path,init),env);
  }
  const send=async (...a)=>(await go(...a)).json();
  const tool=(name,args={},who)=>send('/mcp',{jsonrpc:'2.0',id:7,method:'tools/call',params:{name,arguments:args}},who);
  return {disk,env,go,send,tool};
}
test('Worker build and manifest, no live Site configured',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'yt-site-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await build('appgprj_fixture',dir);
  const file=async p=>readFile(join(dir,p),'utf8');
  assert.equal(await file('dist/server/index.js'),src);
  assert.deepEqual(JSON.parse(await file('dist/.openai/hosting.json')),{project_id:'appgprj_fixture',capabilities:['mcp'],r2:'BUCKET',d1:null});
  await assert.rejects(build('appgprj_other',dir));
  assert.doesNotMatch(src,/node:fs|node:child_process|process\.env/);
});
test('one private page, native fileParams, 22 tools and identity boundaries',async()=>{
  const {go,send,tool}=fixture();
  assert.equal((await go('/',null,'')).status,401);
  assert.equal((await go('/api/login',{},'u','https://unrelated.invalid')).status,403);
  const home=await go('/'),html=await home.text();
  assert.equal(home.status,200);
  const nonce=html.match(/<script nonce="([^"]+)">/)[1];
  assert.ok(home.headers.get('content-security-policy').includes(nonce));
  const query=method=>send('/mcp',{jsonrpc:'2.0',method,id:5},'');
  assert.ok((await query('server/discover')).result.supportedVersions.includes('2026-07-28'));
  const {tools}=(await query('tools/list')).result;
  assert.equal(new Set(tools.map(t=>t.name)).size,22);
  assert.deepEqual(tools.find(t=>t.name==='yt_import_file')._meta['openai/fileParams'],['file']);
  assert.equal((await tool('yt_channel')).result.isError,true);
  assert.equal((await tool('yt_status',{},'')).error!==undefined,true);
  assert.equal((await send('/api/status')).connected,false);
});
function google(t){
  const before=globalThis.fetch,requests=[];
  globalThis.fetch=async(url,init)=>{
    const u=new URL(url);requests.push([u,init]);assert.equal(init.redirect,'manual');
    if(u.pathname==='/token')return Response.json({access_token:'fake-access-test',refresh_token:'fake-refresh-test',expires_in:3600});
    if(u.pathname==='/revoke')return new Response('');
    assert.equal(init.headers.get('authorization'),'Bearer fake-access-test');
    if(u.pathname.endsWith('/channels'))return Response.json({items:[{id:channelId,snippet:{title:'Privatni test kanal',customUrl:'@primjer'},contentDetails:{relatedPlaylists:{uploads:'UUTEST'}}}]});
    if(u.pathname.endsWith('/videos')&&!init.method)return Response.json({items:[{id:'abcdefghijk',snippet:{channelId,title:'Naslov',description:'opis',categoryId:'27'}}]});
    if(u.pathname.endsWith('/videos')&&init.method==='PUT')return Response.json({id:'abcdefghijk'});
    throw Error('Neočekivan zahtjev');
  };
  t.after(()=>{globalThis.fetch=before});
  return requests;
}
async function signIn({send,go},manage=false){
  const {url}=await send('/api/login',{clientId:'test.apps.googleusercontent.com',clientSecret:'made-up-local-secret',manage});
  const u=new URL(url);assert.equal(u.searchParams.get('redirect_uri'),origin+'/google/return');
  assert.equal(u.searchParams.get('code_challenge_method'),'S256');
  assert.equal(u.searchParams.get('scope').split(' ').length,manage?4:2);
  assert.ok(!url.includes('made-up-local-secret'));
  const path='/google/return?code=test&state='+u.searchParams.get('state');
  assert.match((await go(path,null,'another-user')).headers.get('location'),/error=/);
  assert.equal((await go(path)).headers.get('location'),'/?connected=1');
  assert.match((await go(path)).headers.get('location'),/error=/);
}
test('OAuth, read only, encrypted storage, separate user, chunk upload and logout',async t=>{
  const requests=google(t),f=fixture();
  await signIn(f);
  const {send,tool,disk}=f;
  assert.equal((await send('/api/check',{})).channel.id,channelId);
  assert.equal((await send('/api/status',null,'another-user')).connected,false);
  assert.ok((await tool('yt_videos',{limit:90})).result.isError);
  const prepare=await tool('yt_prepare_metadata',{videoId:'abcdefghijk',title:'Test 2'});
  const proposal=JSON.parse(prepare.result.content[0].text);
  assert.equal(proposal.canApply,false);
  assert.ok((await tool('yt_apply_change',proposal.apply)).result.isError);
  assert.equal(requests.filter(x=>x[1].method==='PUT').length,0);
  const data=Buffer.alloc(799999,25);data.write('ftyp',4);
  const first=await send('/api/chunk',{name:'test.mp4',size:data.length,part:0,dataBase64:data.subarray(0,786432).toString('base64')});
  assert.equal(first.ready,false);
  const last={fileId:first.fileId,part:1,dataBase64:data.subarray(786432).toString('base64')};
  assert.equal((await send('/api/chunk',last)).ready,true);
  assert.ok((await send('/api/chunk',last)).error);
  assert.equal((await send('/api/files')).files.length,1);
  assert.ok((await send('/api/remove',{fileId:first.fileId})).ok);
  assert.equal((await send('/api/files')).files.length,0);
  const serialized=[...disk.values()].map(x=>Buffer.from(x).toString()).join(' ');
  assert.doesNotMatch(serialized,/fake-access-test|fake-refresh-test|made-up-local-secret|Privatni test kanal/);
  assert.equal((await send('/api/disconnect',{})).revoked,true);
  assert.equal((await send('/api/status')).connected,false);
});
test('exact confirmation consumed once, fake YouTube write only',async t=>{
  const requests=google(t),f=fixture();
  await signIn(f,true);
  const p=await f.tool('yt_prepare_metadata',{videoId:'abcdefghijk',title:'Test 2'});
  const {apply}=JSON.parse(p.result.content[0].text);
  assert.equal((await f.tool('yt_apply_change',{...apply,target:'wrong'})).result.isError,true);
  const r=await f.tool('yt_apply_change',apply);
  assert.equal(JSON.parse(r.result.content[0].text).done,true);
  assert.equal((await f.tool('yt_apply_change',apply)).result.isError,true);
  assert.equal(requests.filter(x=>x[1].method==='PUT').length,1);
});
test('expired access renews with offline grant and cannot switch channels',async t=>{
  const {connection}=await import('../src/google.mjs');
  const memory={auth:{expires:0,access:'expired',refresh:'simulated-refresh',requested:['read'],channel:{id:channelId,manage:false},clientId:'client',clientSecret:'simulated'}};
  const env={store:{get:async key=>structuredClone(memory[key]),put:async (k,v)=>{memory[k]=structuredClone(v)}}};
  const previous=globalThis.fetch;
  t.after(()=>{globalThis.fetch=previous});
  let returnedId=channelId;
  globalThis.fetch=async (url,init)=>{
    assert.equal(init.redirect,'manual');
    if(String(url).endsWith('/token')){
      assert.equal(init.body.get('grant_type'),'refresh_token');
      assert.equal(init.body.get('refresh_token'),'simulated-refresh');
      return Response.json({access_token:'renewed',expires_in:3600});
    }
    assert.equal(init.headers.get('Authorization'),'Bearer renewed');
    return Response.json({items:[{id:returnedId,snippet:{title:'Test'},contentDetails:{relatedPlaylists:{uploads:'UUTEST'}}}]});
  };
  const current=await connection(env);
  assert.equal(current.channel.id,channelId);
  assert.equal(memory.auth.access,'renewed');
  assert.equal(memory.auth.refresh,'simulated-refresh');
  returnedId='UC'+'a'.repeat(22);
  memory.auth.expires=0;
  await assert.rejects(connection(env),/promijenio/);
  assert.equal(memory.auth.channel.id,channelId);
});

test('hosted import accepts an attachment and refuses unrelated download hosts',async t=>{
  const f=fixture();google(t);
  await signIn(f);
  const other={file_id:'example',download_url:'https://example.org/dummy',file_name:'example.srt'};
  const bad=await f.tool('yt_import_file',{file:other});
  assert.equal(bad.result.isError,true);
  const data='1\n00:00:00,100 --> 00:00:03,000\nPrimjer\n';
  globalThis.fetch=async (url,opts)=>{
    assert.equal(new URL(url).hostname,'files.oaiusercontent.com');
    assert.equal(opts.redirect,'manual');
    assert.equal(opts.headers,undefined);
    return new Response(data,{headers:{'Content-Length':String(Buffer.byteLength(data))}});
  };
  const good=await f.tool('yt_import_file',{file:{...other,download_url:'https://files.oaiusercontent.com/dummy'}});
  const m=JSON.parse(good.result.content[0].text);
  assert.equal(m.ready,true);
  assert.equal(m.kind,'captions');
  assert.equal((await f.send('/api/files')).files[0].fileId,m.fileId);
});
