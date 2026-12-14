const fs=require('node:fs'), p=require('node:path'),{execFileSync:run}=require('node:child_process');
const upstream=process.argv[2]||'.temp/supabase-upstream';
const rev='6cf74b7e208c3682e80d6fc0046357675a48177d';
const root=fs.mkdtempSync('.temp/hub-cloud-');
const git=(...args)=>run('git',['-C',upstream,...args],{encoding:'utf8'}).trim();
if(git('rev-parse','HEAD')!==rev || git('status','--porcelain','--','LICENSE','docker')) throw Error('Need clean pinned checkout');
const selected=git('ls-files','--','LICENSE','docker/.env.example','docker/docker-compose.yml','docker/docker-compose.caddy.yml','docker/volumes','docker/utils/generate-keys.sh','docker/utils/add-new-auth-keys.sh','docker/README.md').split('\n');
for(const file of selected){
 const dest=p.join(root,file);
 fs.mkdirSync(p.dirname(dest),{recursive:true});
 const contents=fs.readFileSync(p.join(upstream,file));
 fs.writeFileSync(dest,contents.includes(0)?contents:contents.toString().replaceAll('\r\n','\n'));
}
for(const [src,dest] of Object.entries({'README.md':'README.md','hub.sh':'hub.sh','cloud.yml':'docker/cloud.yml','Caddyfile':'docker/volumes/proxy/caddy/Caddyfile'})){
 fs.writeFileSync(p.join(root,dest),fs.readFileSync('deploy/cloud/'+src,'utf8').replaceAll('\r\n','\n'));
}
const files=fs.readdirSync('supabase/migrations').filter(n=>/^\d{5}_.*\.sql$/.test(n)).sort();
if(files.length!==20 || files.some((name,i)=>!name.startsWith(String(i+1).padStart(5,'0')+'_')))throw Error('Review migrations');
const client=JSON.parse(fs.readFileSync('supabase/functions/deno.json','utf8')).imports['@supabase/supabase-js'];
for(const fn of ['_shared','dispatch-automation-digest','automation-recipients','watch-strava']) {
 const dest=p.join(root,'docker/volumes/functions',fn);
 fs.mkdirSync(dest,{recursive:true});
 for (const file of fs.readdirSync('supabase/functions/'+fn)) {
  if (!file.endsWith('.ts') || file.endsWith('_test.ts'))continue;
  const body=fs.readFileSync('supabase/functions/'+fn+'/'+file,'utf8');
  fs.writeFileSync(p.join(dest,file),body.replaceAll("'@supabase/supabase-js'", "'"+client+"'"));
 }
}
fs.writeFileSync(root+'/schema.sql',files.map(n=>'-- '+n+'\n'+fs.readFileSync('supabase/migrations/'+n,'utf8')).join('\n\n')+'\nGRANT SELECT(id) ON public.tasks TO anon;\n');
run('tar',['-czf','deploy/Personal-Hub-Cloud.tar.gz','-C',root,'.']);
console.log(root);
