const scopes = ['youtube.readonly','yt-analytics.readonly','youtube.force-ssl','youtube.upload'].map(x=>'https://www.googleapis.com/auth/'+x);
const encoder = new TextEncoder();
export function url64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function randomText(){return url64(crypto.getRandomValues(new Uint8Array(32)))}
export async function loginUrl(env,{clientId,clientSecret,redirectUri,manage=false}){
  if(!/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)||typeof clientSecret!=='string'||!clientSecret||clientSecret.length>1024)throw Error('Izaberi ispravan Google OAuth JSON sa Client ID i Client secret.');
  const uri=new URL(redirectUri);
  if(env.origin ? redirectUri!==env.origin+'/google/return'||uri.protocol!=='https:' : uri.hostname!=='127.0.0.1'||uri.protocol!=='http:')throw Error('Neispravna povratna adresa.');
  const verifier=randomText(), state=randomText();
  const challenge=url64(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(verifier))));
  const requested=scopes.slice(0,manage?4:2);
  await env.store.put('oauth',{clientId,clientSecret,redirectUri,requested,state,verifier,expires:Date.now()+600000});
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,scope:requested.join(' '),response_type:'code',prompt:'select_account consent',access_type:'offline',state,code_challenge:challenge,code_challenge_method:'S256'});
  return url.href;
}
async function tokens(s,fields){
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'manual',body:new URLSearchParams({client_id:s.clientId,client_secret:s.clientSecret,...fields})});
  const data=await r.json().catch(()=>({}));
  if(!r.ok||!data.access_token){
    const reason=['invalid_grant','invalid_client','redirect_uri_mismatch','unauthorized_client'].includes(data.error)?data.error:'HTTP '+r.status;
    throw Error('Google OAuth ('+reason+'). Provjeri OAuth klijent, povratnu adresu i ponovo poveži kanal.');
  }
  if(data.scope && !s.requested.every(x=>data.scope.split(' ').includes(x)))throw Error('Nisu odobrene sve tražene dozvole. Poveži ponovo ili izaberi samo čitanje.');
  return {access:data.access_token,refresh:data.refresh_token||s.refresh,expires:Date.now()+(Number(data.expires_in)||3600)*1000};
}
function youtubeError(r,j){
  const name=j?.error?.errors?.[0]?.reason||j?.error?.status||'';
  const code=/^[a-zA-Z0-9_-]{1,65}$/.test(name)?' · '+name:'';
  return Error('YouTube HTTP '+r.status+code+(r.status===403?'. Provjeri API, odobrene dozvole i kvotu.':r.status===401?'. Ponovo poveži kanal.':''));
}
function client(access){
  async function request(url,init={}){
    const headers=new Headers(init.headers);
    headers.set('Authorization','Bearer '+access);
    return fetch(url,{...init,headers,redirect:'manual'});
  }
  async function raw(url,options){
    const u=new URL(url);
    if(!['https://www.googleapis.com','https://youtube.googleapis.com','https://upload.youtube.googleapis.com'].includes(u.origin)||u.username||u.password||u.pathname!=='/upload/youtube/v3/videos')throw Error('Nedozvoljena adresa prenosa.');
    return request(u.href,options);
  }
  async function api(path,query={},options={}){
    if(!/^(upload\/)?[A-Za-z]+(?:\/[A-Za-z]+)?$/.test(path))throw Error('Neispravna API putanja.');
    const base=path==='reports'?'https://youtubeanalytics.googleapis.com/v2/reports':path.startsWith('upload/')?'https://www.googleapis.com/upload/youtube/v3/'+path.slice(7):'https://www.googleapis.com/youtube/v3/'+path;
    const u=new URL(base);
    for(const [k,v] of Object.entries(query))if(v!=null&&v!=='')u.searchParams.set(k,String(v));
    const opts={...options,headers:new Headers(options.headers)};
    if(opts.body && (opts.body.constructor===Object||Array.isArray(opts.body))){
      opts.headers.set('Content-Type','application/json; charset=utf-8');
      opts.body=JSON.stringify(opts.body);
    }
    const r=await request(u.href,opts);
    const t=await r.text();
    let j={};try{if(t)j=JSON.parse(t)}catch{throw youtubeError(r,null)}
    if(!r.ok)throw youtubeError(r,j);
    return j;
  }
  return {api,raw};
}
async function identify(api,manage){
  const data=await api('channels',{part:'id,snippet,contentDetails',mine:true,maxResults:50});
  if(data.items?.length!==1)throw Error('Izaberi tačno jedan YouTube kanal na Google ekranu za prijavu. Provjeri da li nalog ima svoj kanal.');
  const c=data.items[0];
  if(!/^UC[\w-]{22}$/.test(c.id)||!c.contentDetails?.relatedPlaylists?.uploads)throw Error('Google nije vratio valjan kanal.');
  return {id:c.id,title:c.snippet.title,handle:c.snippet.customUrl||'',uploads:c.contentDetails.relatedPlaylists.uploads,manage};
}
export async function finishLogin(env,{state,code}){
  const s=await env.store.get('oauth');
  if(!s||s.state!==state||!state||s.expires<Date.now()||!code)throw Error('Prijava je istekla ili nije pokrenuta u ovom profilu. Kreni ponovo.');
  await env.store.del('oauth');
  const t=await tokens(s,{code,grant_type:'authorization_code',redirect_uri:s.redirectUri,code_verifier:s.verifier});
  if(!t.refresh)throw Error('Google nije vratio trajnu dozvolu. Opozovi vezu na Google nalogu pa pokušaj ponovo.');
  const channel=await identify(client(t.access).api,s.requested.length===4);
  const old=await env.store.get('auth');
  if(old&&old.channel.id!==channel.id)throw Error('Odabran je drugi kanal. Prvo isključi postojeći kanal pa se ponovo prijavi.');
  const {clientId,clientSecret,requested}=s;
  await env.store.put('auth',{clientId,clientSecret,requested,channel,...t});
  return channel;
}
export async function connection(env){
  const s=await env.store.get('auth');
  if(!s)return null;
  if(s.expires<=Date.now()+90000){
    const t=await tokens(s,{refresh_token:s.refresh,grant_type:'refresh_token'});
    const c=await identify(client(t.access).api,s.channel.manage);
    if(c.id!==s.channel.id)throw Error('YouTube kanal se promijenio. Poveži se ponovo.');
    const current=await env.store.get('auth');
    if(current?.refresh!==s.refresh)throw Error('Veza je promijenjena. Ponovi zahtjev.');
    Object.assign(s,t,{channel:c});
    await env.store.put('auth',s);
  }
  return {...client(s.access),channel:s.channel};
}
export async function disconnect(env){
  const s=await env.store.get('auth');
  await env.store.del('oauth');await env.store.del('auth');
  if(!s)return {connected:false};
  let revoked=false;
  try{const r=await fetch('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token:s.refresh}),redirect:'manual'});revoked=r.ok}catch{}
  return {connected:false,revoked,...(revoked?{}:{notice:'Veza je uklonjena. Na https://myaccount.google.com/connections provjeri opoziv dozvole.'})};
}
