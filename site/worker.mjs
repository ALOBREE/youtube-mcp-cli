import {loginUrl,finishLogin,disconnect,callTool,deleteMedia,safeMessage,rpc} from '../src/core.mjs';
import {url64} from '../src/google.mjs';
import {setup} from './page.mjs';

const utf8=new TextEncoder();
const text=new TextDecoder();
async function privateStorage(bindings,user,origin){
  const bucket=bindings.BUCKET;
  if(!bucket||!/^[a-f0-9]{64}$/i.test(bindings.YT_STORE_KEY||''))throw Error('Nedostaje BUCKET ili tajni YT_STORE_KEY. Dovrši postavljanje privatne stranice.');
  const uid=url64(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(user))));
  const prefix='v1/'+uid+'/',records=prefix+'records/',media=prefix+'media/';
  const secret=Uint8Array.from(bindings.YT_STORE_KEY.match(/../g),h=>parseInt(h,16));
  const key=await crypto.subtle.importKey('raw',secret,{name:'AES-GCM'},false,['encrypt','decrypt']);
  async function seal(path,bytes){
    const iv=crypto.getRandomValues(new Uint8Array(12)),algo={name:'AES-GCM',iv,additionalData:utf8.encode(path)};
    const encrypted=await crypto.subtle.encrypt(algo,key,bytes);
    const result=new Uint8Array(12+encrypted.byteLength);result.set(iv);result.set(new Uint8Array(encrypted),12);return result;
  }
  async function load(path){
    const obj=await bucket.get(path);if(!obj)return null;
    const data=new Uint8Array(await obj.arrayBuffer());
    try{return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData:utf8.encode(path)},key,data.subarray(12)))}
    catch{throw Error('Podatke nije moguće otvoriti. Provjeri prethodni YT_STORE_KEY.')}
  }
  async function save(path,v,once=false){
    const data=await seal(path,utf8.encode(JSON.stringify(v)));
    for(let n=0;n<3;n++){
      try{
        const result=await bucket.put(path,data,once?{onlyIf:new Headers({'If-None-Match':'*'})}:{});
        return !!result;
      }catch(err){
        if(n===2||!/429|rate.?limit|too many requests/i.test(err.message))throw err;
        await new Promise(resolve=>setTimeout(resolve,1100*(n+1)));
      }
    }
  }
  const store={
    async get(k){const data=await load(records+k);return data?JSON.parse(text.decode(data)):null},
    put:(k,v)=>save(records+k,v),del:k=>bucket.delete(records+k),claim:(k,v)=>save(records+k,v,true),
    async list(p){
      let cursor;const rows=[];
      do{
        const page=await bucket.list({prefix:records+p,cursor,limit:100});
        for(const obj of page.objects){
          const k=obj.key.slice(records.length),v=await store.get(k);
          if(v)rows.push({key:k,value:v});
        }
        cursor=page.truncated?page.cursor:undefined;
      }while(cursor);
      return rows;
    }
  };
  const blobs={async put(k,b){await bucket.put(media+k,await seal(media+k,b))},get:k=>load(media+k),del:k=>bucket.delete(media+k)};
  return {origin,store,blobs};
}
const common={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
const respond=(value,status=200)=>Response.json(value,{status,headers:common});
function back(q){return new Response(null,{status:303,headers:{...common,Location:'/?'+new URLSearchParams(q)}})}
async function handle(request,env){
  const url=new URL(request.url),route=url.pathname,origin=url.origin,user=request.headers.get('oai-authenticated-user-id'),method=request.method;
  if(method==='POST'&&request.headers.has('Origin')&&request.headers.get('Origin')!==origin)return respond({error:'Pogrešno porijeklo zahtjeva.'},403);
  if(method==='POST'&&!/^application\/json\b/i.test(request.headers.get('Content-Type')||''))return respond({error:'Potreban je JSON.'},415);
  if(Number(request.headers.get('content-length'))>1200000)return respond({error:'Zahtjev je prevelik.'},413);
  if(route==='/mcp'&&method==='POST'){
    let msg;try{msg=await request.json()}catch{return respond({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}},400)}
    const discover=['server/discover','initialize','tools/list','ping','notifications/initialized'].includes(msg?.method);
    if(!discover&&!user)return respond({error:'Prijavi se na privatni Site.'},401);
    const context=discover?{origin}:await privateStorage(env,user,origin);
    const answer=await rpc(context,msg);
    return answer===null?new Response(null,{status:202,headers:common}):respond(answer);
  }
  if(!user)return respond({error:'Prijavi se na svoj privatni Site.'},401);
  if(route==='/'&&method==='GET'){
    const nonce=url64(crypto.getRandomValues(new Uint8Array(18)));
    return new Response(setup.replaceAll('<script>','<script nonce="'+nonce+'">'),{headers:{...common,'Content-Type':'text/html; charset=UTF-8','Content-Security-Policy':"default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; script-src 'nonce-"+nonce+"'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'"}});
  }
  const ctx=await privateStorage(env,user,origin);
  if(route==='/google/return'&&method==='GET'){
    try{
      if(url.searchParams.has('error'))return back({error:'Google nije odobrio prijavu. Provjeri nalog i dozvole.'});
      await finishLogin(ctx,{state:url.searchParams.get('state'),code:url.searchParams.get('code')});
      return back({connected:'1'});
    }catch(e){return back({error:safeMessage(e)})}
  }
  if(method==='GET'&&route==='/api/status')return respond(await callTool(ctx,'yt_status'));
  if(method==='GET'&&route==='/api/files')return respond(await callTool(ctx,'yt_files'));
  if(method!=='POST'||!route.startsWith('/api/'))return respond({error:'Nepostojeća ruta.'},404);
  if(request.headers.get('Origin')!==origin)return respond({error:'Zahtjev mora doći sa privatne stranice.'},403);
  const a=await request.json();
  switch(route){
    case '/api/login':return respond({url:await loginUrl(ctx,{clientId:a.clientId,clientSecret:a.clientSecret,manage:a.manage===true,redirectUri:origin+'/google/return'})});
    case '/api/disconnect':return respond(await disconnect(ctx));
    case '/api/check':{
      const c=await callTool(ctx,'yt_channel'),s=await callTool(ctx,'yt_status');
      return respond({...s,channel:{...s.channel,title:c.title,handle:c.handle}});
    }
    case '/api/chunk':return respond(await callTool(ctx,'yt_import_chunk',a));
    case '/api/remove':return respond(await deleteMedia(ctx,a.fileId));
    default:return respond({error:'Nepostojeća ruta.'},404);
  }
}
export default {async fetch(request,env){
  try{return await handle(request,env)}catch(e){return respond({error:safeMessage(e)},400)}
}};
