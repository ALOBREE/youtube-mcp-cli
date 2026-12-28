#!/usr/bin/env node
// Node.js 22+ · local OAuth, private file storage and newline-delimited MCP.
import {spawn} from 'node:child_process';
import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import {constants} from 'node:fs';
import {link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {basename, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {loginUrl, finishLogin, disconnect, callTool, rpc, tools, safeMessage} from './core.mjs';

const script = fileURLToPath(import.meta.url);
const home = resolve(process.env.YT_MCP_HOME || join(homedir(), '.youtube-mcp-cli'));
const digest = key => createHash('sha256').update(key).digest('hex');
const print = data => console.log(JSON.stringify(data, null, 2));

async function privateDir(path) {
  await mkdir(path, {recursive:true, mode:0o700});
  const stat = await lstat(path);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('Odaberite vlastitu lokalnu fasciklu za YT_MCP_HOME, bez simboličkih veza.');
  }
  return path;
}

// A completed temporary file becomes visible atomically. link() must fail if
// another MCP or CLI process already claimed this key.
async function save(path, data, exclusive = false) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, data, {flag:'wx', mode:0o600});
    if (exclusive) await link(temp, path);
    else await rename(temp, path);
    return true;
  } catch (error) {
    if (exclusive && error.code === 'EEXIST') return false;
    throw error;
  } finally {
    await rm(temp, {force:true});
  }
}

async function load(path) {
  try {
    return await readFile(path, {flag:constants.O_RDONLY | (constants.O_NOFOLLOW || 0)});
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function inside(dir, path) {
  const rel = relative(dir, path);
  return rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

async function inboxFile(inbox, name) {
  const denied = () => new Error('Odaberite običan fajl iz fascikle inbox bez simboličkih veza.');
  if (!name || typeof name !== 'string' || name.includes('\0')) throw denied();
  const path = resolve(inbox, name);
  const base = await realpath(inbox);
  if (!inside(inbox, path)) throw denied();
  const rel = relative(inbox, path);
  if (process.platform === 'win32' && rel.includes(':')) throw denied();
  const actual = resolve(base, rel);
  const check = async () => {
    try {
      if (await realpath(path) !== actual || !inside(base, actual)) throw denied();
      const stat = await lstat(actual);
      if (!stat.isFile() || stat.nlink !== 1) throw denied();
      return stat;
    } catch {
      throw denied();
    }
  };
  const initial = await check();
  return {
    name:basename(path), size:initial.size,
    async read(offset = 0, length = initial.size - offset) {
      if (![offset,length].every(x => Number.isSafeInteger(x) && x >= 0) || offset > initial.size) throw denied();
      await check();
      const handle = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      try {
        const current = await handle.stat();
        if (!current.isFile() || current.dev !== initial.dev || current.ino !== initial.ino ||
            current.size !== initial.size || current.mtimeMs !== initial.mtimeMs) {
          throw new Error('Fajl se promijenio tokom uvoza. Pokrenite uvoz ponovo.');
        }
        const bytes = new Uint8Array(Math.min(length, initial.size - offset));
        for (let i = 0; i < bytes.length;) {
          const {bytesRead} = await handle.read(bytes, i, bytes.length - i, offset + i);
          if (!bytesRead) throw new Error('Nepotpun fajl u fascikli inbox.');
          i += bytesRead;
        }
        return bytes;
      } finally {
        await handle.close();
      }
    }
  };
}

export async function localEnv(root = home) {
  await privateDir(root);
  const inbox = await privateDir(join(root,'inbox'));
  const data = await privateDir(join(root,'data'));
  const media = await privateDir(join(root,'blobs'));
  const record = key => join(data, digest(key) + '.json');
  const blob = key => join(media, digest(key));
  const store = {
    async get(key) {
      const bytes = await load(record(key));
      return bytes ? JSON.parse(bytes).value : null;
    },
    put: (key, value) => save(record(key), JSON.stringify({key,value})),
    del: key => rm(record(key), {force:true}),
    claim: (key, value) => save(record(key), JSON.stringify({key,value}), true),
    async list(prefix = '') {
      const items = [];
      for (const file of await readdir(data)) {
        if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
        const bytes = await load(join(data,file));
        if (!bytes) continue;
        const {key,value} = JSON.parse(bytes);
        if (key.startsWith(prefix)) items.push({key,value});
      }
      return items;
    }
  };
  const blobs = {
    put: (key, bytes) => save(blob(key), bytes),
    get: key => load(blob(key)),
    del: key => rm(blob(key), {force:true})
  };
  return {store, blobs, localFile: path => inboxFile(inbox, path)};
}

function openBrowser(url, manual) {
  let shown = false;
  const show = () => {
    if (shown) return;
    shown = true;
    console.error('Otvorite ovaj jednokratni link na istom računaru. Ne dijelite ga.\n' + url);
  };
  if (manual) return show();
  const [command,...args] = process.platform === 'darwin' ? ['/usr/bin/open',url] :
    process.platform === 'win32' ? ['rundll32.exe','url.dll,FileProtocolHandler',url] : ['xdg-open',url];
  const child = spawn(command, args, {stdio:'ignore', shell:false, windowsHide:true});
  child.on('error', show);
  child.on('exit', code => { if (code !== 0) show(); });
  child.unref();
}

async function login(env, args) {
  const paths = args.filter(a => !['--manage','--manual'].includes(a));
  if (paths.length !== 1 || paths[0].startsWith('--')) {
    throw new Error('Upotreba: node src/local.mjs login "/putanja/desktop.json" [--manage] [--manual]');
  }
  let client;
  try {
    client = JSON.parse(await readFile(resolve(paths[0]), 'utf8')).installed;
  } catch {
    throw new Error('Ne mogu pročitati Google OAuth JSON. Provjerite putanju i format fajla.');
  }
  if (!client?.client_id?.endsWith('.apps.googleusercontent.com') || !client.client_secret) {
    throw new Error('Potreban je Google OAuth JSON tipa Desktop app sa Client ID i Client secret.');
  }
  const server = createServer();
  let timer, state;
  try {
    await new Promise((ok, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', ok);
    });
    const host = '127.0.0.1:' + server.address().port;
    const redirectUri = 'http://' + host + '/oauth/callback';
    const url = new URL(await loginUrl(env, {
      clientId:client.client_id, clientSecret:client.client_secret, redirectUri, manage:args.includes('--manage')
    }));
    state = url.searchParams.get('state');
    if (url.origin !== 'https://accounts.google.com' || url.username || url.password || !state ||
        url.searchParams.get('redirect_uri') !== redirectUri || url.searchParams.get('client_secret') ||
        url.searchParams.get('code_challenge_method') !== 'S256' || !url.searchParams.get('code_challenge')) {
      throw new Error('Neispravna adresa za OAuth prijavu.');
    }
    const code = await new Promise((ok,fail) => {
      timer = setTimeout(() => fail(new Error('Prijava je istekla. Pokrenite login ponovo.')), 300_000);
      server.on('request', (req,res) => {
        const answer = (status, msg) => {
          res.writeHead(status, {'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store',
            'Content-Security-Policy':"default-src 'none'", 'Referrer-Policy':'no-referrer', Connection:'close'});
          res.end(msg);
        };
        if (req.method !== 'GET' || req.headers.host !== host || !req.url.startsWith('/oauth/callback?')) {
          return answer(404, 'Nepoznata adresa.');
        }
        const query = new URLSearchParams(req.url.split('?')[1]);
        const candidate = Buffer.from(query.get('state') || '');
        if (candidate.length !== Buffer.byteLength(state) || !timingSafeEqual(candidate, Buffer.from(state))) {
          return answer(403, 'Nevažeća sesija. Vratite se u terminal.');
        }
        if (query.has('error') || !query.get('code')) {
          answer(400, 'Prijava nije odobrena. Možete zatvoriti karticu.');
          return fail(new Error('Google prijava nije odobrena. Provjerite izabrani nalog i dozvole.'));
        }
        answer(200, 'Odgovor je primljen. Zatvorite karticu i provjerite rezultat u terminalu.');
        ok(query.get('code'));
      });
      console.error('Izaberite svoj Google nalog i kanal. Ako se preglednik ne otvori, ponovite login s opcijom --manual.');
      openBrowser(url.href, args.includes('--manual'));
    });
    clearTimeout(timer);
    server.close();
    const channel = await finishLogin(env, {state,code});
    print({connected:true, title:channel.title, id:channel.id});
  } finally {
    clearTimeout(timer);
    if (server.listening) server.close();
    if (state && (await env.store.get('oauth'))?.state === state) await env.store.del('oauth');
  }
}

async function stdio(env) {
  const input = createInterface({input:process.stdin, terminal:false, crlfDelay:Infinity});
  for await (const line of input) {
    if (!line.trim()) continue;
    let request, response;
    try {
      request = JSON.parse(line);
      response = await rpc(env, request);
    } catch {
      const malformed = request === undefined;
      response = {jsonrpc:'2.0', id:request?.id ?? null, error:malformed
        ? {code:-32700, message:'Parse error'} : {code:-32603, message:'Internal error'}};
    }
    if (response != null) console.log(JSON.stringify(response));
  }
}

function showConfig() {
  const command = process.execPath;
  const args = [script, 'mcp'];
  const env = process.env.YT_MCP_HOME ? {YT_MCP_HOME:home} : undefined;
  console.log('Codex · config.toml\n\n[mcp_servers.youtube]\ncommand = ' + JSON.stringify(command) +
    '\nargs = ' + JSON.stringify(args) + (env ? '\nenv = { YT_MCP_HOME = ' + JSON.stringify(home) + ' }' : ''));
  console.log('\nMCP · JSON\n');
  print({mcpServers:{youtube:{command,args,env}}});
  console.log('\nFascikla za uvoz fajlova\n' + join(home,'inbox'));
}

async function main([cmd, ...args]) {
  if (!cmd || ['help','-h','--help'].includes(cmd)) {
    console.log(`node src/local.mjs login "/putanja/desktop.json" [--manage] [--manual]
node src/local.mjs status
node src/local.mjs tools
node src/local.mjs call yt_channel '{}'
node src/local.mjs config
node src/local.mjs mcp
node src/local.mjs logout

Prijava je samo za čitanje. --manage dodaje mogućnost izmjena.
--manual prikazuje jednokratni link za otvaranje u pregledniku na ovom računaru.
Za uvoz fajlova koristite fasciklu ${join(home,'inbox')}.`);
    return;
  }
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Instalirajte Node.js 22 ili noviji.');
  if (cmd === 'tools') return print(tools);
  if (cmd === 'config') return showConfig();
  const env = await localEnv();
  switch (cmd) {
    case 'login': return login(env, args);
    case 'status': return print(await callTool(env, 'yt_status', {}));
    case 'call': {
      if (!args[0] || args.length > 2) throw new Error("Primjer: node src/local.mjs call yt_channel '{}'");
      let input;
      try { input = JSON.parse(args[1] ?? '{}'); } catch { throw new Error('Argumenti alata moraju biti ispravan JSON.'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Očekujem JSON objekat.');
      return print(await callTool(env, args[0], input));
    }
    case 'logout': return print(await disconnect(env) ?? {connected:false});
    case 'mcp': return stdio(env);
    default: throw new Error('Nepoznata komanda. Pokrenite node src/local.mjs help.');
  }
}

if (process.argv[1] && await realpath(process.argv[1]).catch(() => '') === script) {
  main(process.argv.slice(2)).catch(error => {
    console.error(safeMessage(error));
    process.exitCode = 1;
  });
}
