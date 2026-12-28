import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readdir, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {localEnv} from '../src/local.mjs';

const entry = fileURLToPath(new URL('../src/local.mjs', import.meta.url));
// No real network requests or current-user credentials, even if invoked with a
// nonstandard YT_MCP_HOME, Node environment or working directory.
const offline = 'data:text/javascript,' + encodeURIComponent(
  'globalThis.fetch = async () => { throw new Error("Network disabled in local tests"); };'
);
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'yt-local-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const root = join(dir,'private data');
  const env = {HOME:dir, USERPROFILE:dir, YT_MCP_HOME:root, SystemRoot:process.env.SystemRoot};
  function invoke(args,input='',success=true) {
    const p = spawnSync(process.execPath, ['--import',offline,entry,...args], {
      cwd:dir, env, input, encoding:'utf8', timeout:10_000
    });
    if (p.error) throw p.error;
    assert.equal(p.status, success ? 0 : 1, p.stderr);
    return success ? p.stdout : p.stderr;
  }
  return {root, dir, invoke};
}

test('local CLI · disconnected, simulated login state, config and command errors', async t => {
  const {root, dir, invoke} = await fixture(t);
  assert.equal(JSON.parse(invoke(['status'])).connected, false);
  const tools = JSON.parse(invoke(['tools']));
  for (const name of ['yt_status', 'yt_channel', 'yt_prepare_upload']) assert.ok(tools.some(t => t.name === name));
  const config = invoke(['config']);
  assert.ok(config.includes('[mcp_servers.youtube]'));
  assert.ok(config.includes(JSON.stringify(entry)));
  assert.ok(config.includes(JSON.stringify(root)));
  assert.ok(invoke(['call','yt_channel','[1]'],'',false).includes('JSON'));
  const fake = join(dir,'web.json');
  await writeFile(fake, JSON.stringify({web:{client_secret:'do-not-print'}}));
  const error = invoke(['login',fake],'',false);
  assert.match(error,/Desktop app/);
  assert.doesNotMatch(error,/do-not-print/);
  const {store} = await localEnv(root);
  const channel = {id:'UC'+'a'.repeat(22),title:'Test kanal',manage:false};
  await store.put('auth',{access:'do-not-print',refresh:'do-not-print',channel,expires:Date.now()+3_600_000});
  const result = invoke(['call','yt_status','{}']);
  assert.doesNotMatch(result,/do-not-print/);
  assert.equal(JSON.parse(result).connected,true);
  assert.equal(JSON.parse(result).channel.id,channel.id);
  await writeFile(join(root,'inbox','video.srt'),'1\n00:00:00,000 --> 00:00:01,000\nTest\n');
  const imported = JSON.parse(invoke(['call','yt_import_file',JSON.stringify({file:'video.srt'})]));
  assert.equal(imported.ready,true);
  const inventory = JSON.parse(invoke(['call','yt_files']));
  assert.equal(inventory.files[0].fileId,imported.fileId);
  assert.match(invoke(['call','yt_import_file',JSON.stringify({file:'../../web.json'})],'',false),/inbox/);
  assert.equal(JSON.parse(invoke(['logout'])).connected,false);
  assert.equal(await store.get('auth'),null);
});

test('MCP stdio · handshake, tools discovery, status and invalid input', async t => {
  const {invoke} = await fixture(t);
  const records = [
    {id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}},
    {method:'notifications/initialized'},
    {id:2,method:'tools/list',params:{}},
    {id:3,method:'tools/call',params:{name:'yt_status',arguments:{}}}
  ].map(x => JSON.stringify({jsonrpc:'2.0',...x})).join('\n');
  const lines = invoke(['mcp'], '{broken\n'+records+'\n').trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(lines.map(r=>r.id),[null,1,2,3]);
  assert.equal(lines[0].error.code,-32700);
  assert.ok(lines[1].result.capabilities.tools);
  assert.ok(lines[2].result.tools.some(x=>x.name === 'yt_channel'));
  assert.equal(JSON.parse(lines[3].result.content[0].text).connected,false);
});

test('Local files · exclusive claims, permissions, blobs and inbox containment', async t => {
  const {root,dir} = await fixture(t);
  const {store,blobs,localFile} = await localEnv(root);
  const key = 'jobs/../change';
  const claims = await Promise.all(Array.from({length:8},()=>store.claim(key,{n:1})));
  assert.equal(claims.filter(Boolean).length,1);
  assert.deepEqual(await store.list('jobs/'), [{key,value:{n:1}}]);
  assert.deepEqual(await store.list('auth'), []);
  await store.put(key,{n:2});
  assert.deepEqual(await store.get(key),{n:2});
  await blobs.put(key,new Uint8Array([1,2,3]));
  assert.deepEqual([...await blobs.get(key)],[1,2,3]);
  for (const sub of ['data','blobs']) {
    const files = await readdir(join(root,sub));
    assert.equal(files.length,1);
    if (process.platform !== 'win32') assert.equal((await stat(join(root,sub,files[0]))).mode & 0o777,0o600);
  }
  await store.del(key);
  await blobs.del(key);
  assert.equal(await store.get(key),null);
  assert.equal(await blobs.get(key),null);
  const path = join(root,'inbox','sample.srt');
  await writeFile(path,'abcdef');
  const file = await localFile('sample.srt');
  assert.equal(file.size,6);
  assert.equal(new TextDecoder().decode(await file.read(2,3)),'cde');
  assert.equal((await localFile(path)).name,'sample.srt');
  const outside = join(dir,'outside.srt');
  await writeFile(outside,'private');
  await assert.rejects(localFile(outside));
  await assert.rejects(localFile('../../outside.srt'));
  if (process.platform !== 'win32') {
    await rm(path);
    await symlink(outside,path);
    await assert.rejects(localFile('sample.srt'));
    await assert.rejects(file.read(0,2));
  }
});
