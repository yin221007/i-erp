import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {lstat,readFile,realpath,mkdir,mkdtemp,rename,rmdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {createInterface} from 'node:readline';
import {createGunzip} from 'node:zlib';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseManifest} from '../server/services/backup-catalog.js';
import {normalizePolicy} from '../server/services/backup-policy.js';

function check(ok,message){if(!ok)throw new Error(message);}
async function regular(dir,name){
  const file=path.join(dir,name);
  check((await lstat(file)).isFile(),'备份项必须是普通文件');
  return file;
}

// 逐行核对 --skip-extended-insert 生成的转储，不执行 SQL，不加载整个数据库。
async function checkTables(dir){
  const counts=new Map();
  for(const line of (await readFile(path.join(dir,'table-counts.tsv'),'utf8')).trimEnd().split('\n')){
    const pair=/^([a-zA-Z0-9_]+)\t(\d+)$/.exec(line);
    check(pair && !counts.has(pair[1]) && Number.isSafeInteger(+pair[2]),'表行数清单异常');
    counts.set(pair[1],+pair[2]);
  }
  const created=new Set();
  const input=createGunzip();
  const lines=createInterface({input,crlfDelay:Infinity});
  let mismatch=false;
  lines.on('line',line=>{
    const row=/^(CREATE TABLE|INSERT INTO) `([^`]+)`/.exec(line);
    if(!row)return;
    const name=row[2];
    if(row[1]==='CREATE TABLE'){
      if(!counts.has(name) || created.has(name))mismatch=true;
      created.add(name);
    }else{
      if(!created.has(name))mismatch=true;
      counts.set(name,counts.get(name)-1);
    }
  });
  // 错误由 pipeline 统一返回给调用方。
  lines.on('error',()=>{mismatch=true;});
  await pipeline(createReadStream(path.join(dir,'database.sql.gz')),input);
  check(!mismatch && created.size===counts.size && [...counts.values()].every(n=>n===0),'数据库转储与表行数清单不符');
  return created.size;
}

async function checkTar(file,verbose){
  const child=spawn('tar',[verbose?'-tvzf':'-tzf',file],{stdio:['ignore','pipe','ignore'],env:{...process.env,LC_ALL:'C'}});
  const done=new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',code=>resolve(code));
  });
  let valid=true,count=0;
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  lines.on('line',name=>{
    if(verbose){
      if(!/^[-d]/.test(name))valid=false;
      if(name.startsWith('-'))count++;
    }else if(name.startsWith('/') || name.split('/').includes('..'))valid=false;
  });
  check(await done===0 && valid,'附件包异常，存在非法路径、链接或损坏');
  return count;
}

export async function verifyRecovery(directory,staged=false){
  const root=path.resolve(directory);
  check((await lstat(root)).isDirectory(),'备份目录无效');
  const name=path.basename(root);
  if(staged)check(name.startsWith('.incomplete-'),'仅允许校验暂存目录');
  const id=staged?name.slice('.incomplete-'.length):name;
  const match=/^\d{8}T\d{6}Z-(daily|upgrade|manual|pre-restore)$/.exec(id);
  check(match,'备份目录编号无效');
  const manifest=await readFile(await regular(root,'manifest.sha256'),'utf8');
  const entries=parseManifest(manifest);
  check(entries,'校验清单缺项、重名或格式错误');
  for(const [name,expected] of entries){
    const hash=createHash('sha256');
    await pipeline(createReadStream(await regular(root,name)),hash);
    check(hash.digest('hex')===expected,'文件校验失败 '+name);
  }
  const metadata=JSON.parse(await readFile(path.join(root,'metadata.json'),'utf8'));
  check(metadata.id===id && metadata.kind===match[1] && metadata.status==='complete' &&
    Number.isFinite(Date.parse(metadata.createdAt)) && Number.isSafeInteger(metadata.sizeBytes) && metadata.sizeBytes>=0,'备份元数据不符');
  if(entries.has('backup-policy.json')){
    normalizePolicy(JSON.parse(await readFile(path.join(root,'backup-policy.json'),'utf8')).policy);
  }
  const tables=await checkTables(root);
  const archive=path.join(root,'uploads.tar.gz');
  await checkTar(archive,false);
  const files=await checkTar(archive,true);
  check(files===metadata.uploadFileCount,'附件数量不符');
  return {id,tables,files,entries:[...entries.keys()],digest:createHash('sha256').update(manifest).digest('hex')};
}

// 只复制主动指定的已挂载目录，不自动联网。验证完成前副本留在隐藏的临时目录。
export async function copyVerified(directory,destination){
  const source=await verifyRecovery(directory);
  const target=await realpath(destination);
  const root=path.dirname(await realpath(directory));
  check(target!==root && !target.startsWith(root+path.sep),'副本目标必须位于原备份根目录之外');
  const final=path.join(target,source.id);
  const absent=async()=>check(!await lstat(final).catch(e=>{if(e.code!=='ENOENT')throw e;}),'目标副本已存在，拒绝覆盖');
  await absent();
  const staging=await mkdtemp(path.join(target,'.ierp-partial-'));
  const copy=path.join(staging,source.id);
  await mkdir(copy,{mode:0o700});
  for(const name of [...source.entries,'manifest.sha256']){
    await pipeline(createReadStream(await regular(directory,name)),createWriteStream(path.join(copy,name),{flags:'wx',mode:0o600}));
  }
  const verified=await verifyRecovery(copy);
  check(verified.digest===source.digest,'复制期间原清单发生变化');
  await absent();
  await rename(copy,final);
  await rmdir(staging);
  return verified;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [dir,flag,dest]=process.argv.slice(2);
  const staged=process.argv.length===4 && flag==='--before-publish';
  check(dir && (process.argv.length===3 || staged || (process.argv.length===5 && flag==='--copy-to' && dest)),
    '用法 node scripts/verify-recovery.mjs 备份目录 [--copy-to 已挂载的独立目录]');
  const {id,tables,files,digest}=dest?await copyVerified(dir,dest):await verifyRecovery(dir,staged);
  console.log(JSON.stringify({id,tables,files,digest,copied:!!dest,restoreDrill:false}));
}
