// Bundle only the portable modules. The local launcher and all user data stay outside the Worker.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
export const root=fileURLToPath(new URL('../',import.meta.url));
export async function bundle(){
  const page=await readFile(join(root,'site/setup.html'),'utf8');
  const scope=['const modules={page:{setup:'+JSON.stringify(page)+'}};'];
  for(const file of ['specs','google','reads','writes','media','core','worker']){
    const dir=file==='worker'?'site':'src';
    const code=await readFile(join(root,dir,file+'.mjs'),'utf8');
    const names=[];
    const body=code.replace(/^import \{(.*)\} from ['"](?:\.\.\/src\/|\.\/)(\w+)\.mjs['"];/gm,'const {$1}=modules.$2;')
      .replace(/^export \{(.*)\};/gm,(_,list)=>{names.push(...list.split(','));return ''})
      .replace(/^export ((?:async )?(?:const|function|let|class) (\w+))/gm,(_,def,key)=>{names.push(key);return def})
      .replace(/^export default /m,'return ');
    if(/^(?:export|import) /m.test(body))throw Error('Neprepoznat modul '+file);
    scope.push('modules.'+file+'=(()=>{\n'+body+(file==='worker'?'':'\nreturn {'+names.join(',')+'};')+'\n})();');
  }
  return scope.join('\n')+'\nexport default modules.worker;\n';
}
export async function build(project,where=root){
  if(!/^appgprj_[A-Za-z0-9_-]+$/.test(project))throw Error('Potreban je novi Sites project_id.');
  const manifest=JSON.stringify({project_id:project,capabilities:['mcp'],r2:'BUCKET',d1:null},null,2)+'\n';
  const hosting=join(where,'.openai','hosting.json');
  let current;
  try{current=JSON.parse(await readFile(hosting,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
  if(current?.project_id && current.project_id!==project)throw Error('Ovaj folder već pripada drugom Site projektu. Raspakuj čistu kopiju.');
  if(current?.static||current?.d1||current?.r2&&current.r2!=='BUCKET')throw Error('Koristi novi prazni Worker Site.');
  for(const dir of ['.openai','dist/.openai','dist/server'])await mkdir(join(where,dir),{recursive:true});
  const config=JSON.stringify({...current,...JSON.parse(manifest)},null,2)+'\n';
  await writeFile(hosting,config);
  await writeFile(join(where,'dist/.openai/hosting.json'),config);
  await writeFile(join(where,'dist/server/index.js'),await bundle());
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const id=process.argv[2]||JSON.parse(await readFile(join(root,'.openai/hosting.json'),'utf8').catch(()=>'{}')).project_id;
  await build(id);
  console.log('Spreman je privatni Worker u dist/server/index.js. Za rad su potrebni R2 BUCKET i tajna YT_STORE_KEY.');
}
