import test from 'node:test';
import assert from 'node:assert/strict';
import {rename,mkdtemp,mkdir,writeFile,readFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {copyVerified,verifyRecovery} from '../../scripts/verify-recovery.mjs';

async function fixture(){
  const parent=await mkdtemp(path.join(tmpdir(),'ierp-offline-'));
  const id='20261222T000000Z-daily';
  const dir=path.join(parent,'source',id),target=path.join(parent,'target'),uploads=path.join(parent,'uploads');
  for(const d of [dir,target,uploads])await mkdir(d,{recursive:true});
  const write=(name,data)=>writeFile(path.join(dir,name),data);
  await writeFile(path.join(uploads,'测试 附件.txt'),'模拟文件');
  const pack=()=>execFileSync('tar',['-czf',path.join(dir,'uploads.tar.gz'),'-C',uploads,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'}});
  pack();
  await write('database.sql.gz',gzipSync('CREATE TABLE `users` (id INT);\nINSERT INTO `users` VALUES (1);\nCREATE TABLE `projects` (id INT);\n'));
  await write('table-counts.tsv','projects\t0\nusers\t1\n');
  await write('metadata.json',JSON.stringify({id,kind:'daily',status:'complete',sizeBytes:1024,uploadFileCount:1,createdAt:new Date().toISOString()}));
  await write('complete','');
  const sign=async()=>{
    const entries=[];
    for(const file of ['database.sql.gz','uploads.tar.gz','complete','table-counts.tsv','metadata.json']){
      const hash=createHash('sha256').update(await readFile(path.join(dir,file))).digest('hex');
      entries.push(hash+'  ./'+file+'\n');
    }
    await write('manifest.sha256',entries.join(''));
  };
  await sign();
  return {dir,target,id,write,sign,pack,uploads};
}

test('独立目录复制后重新校验，拒绝覆盖、同目录和文件损坏',async()=>{
  const {dir,target,id,write}=await fixture();
  const copy=await copyVerified(dir,target);
  assert.equal(copy.tables,2);
  assert.equal(copy.files,1);
  await assert.rejects(copyVerified(dir,target),/已存在/);
  await assert.rejects(copyVerified(dir,path.dirname(dir)),/之外/);
  await write('database.sql.gz','broken');
  await assert.rejects(verifyRecovery(dir),/文件校验失败/);
  assert.deepEqual(await verifyRecovery(path.join(target,id)),copy);
});

test('即使校验值更新，表行数不符、无效压缩和链接仍不能通过',async()=>{
  const {dir,write,sign,pack,uploads}=await fixture();
  await symlink('测试 附件.txt',path.join(uploads,'link'));
  pack();
  await sign();
  await assert.rejects(verifyRecovery(dir),/附件包异常/);
  await write('table-counts.tsv','users\t2\n');
  await sign();
  await assert.rejects(verifyRecovery(dir),/表行数/);
  await write('database.sql.gz','broken');
  await sign();
  await assert.rejects(verifyRecovery(dir),{code:'Z_DATA_ERROR'});
  await write('manifest.sha256','a'.repeat(64)+'  ../outside\n');
  await assert.rejects(verifyRecovery(dir),/清单/);
});

test('临时目录发布前用相同规则校验，普通复制拒绝未发布目录',async()=>{
  const {dir,id}=await fixture();
  const stage=path.join(path.dirname(dir),'.incomplete-'+id);
  await rename(dir,stage);
  assert.equal((await verifyRecovery(stage,true)).id,id);
  await assert.rejects(verifyRecovery(stage),/编号/);
  const script=await readFile(new URL('../../scripts/backup.sh',import.meta.url),'utf8');
  assert.ok(script.indexOf('--before-publish')>0 && script.indexOf('--before-publish')<script.indexOf('mv "$incomplete_directory"'));
});

test('恢复与回退共用的清单预检会拒绝漏项、重复和目录外路径',async()=>{
  const {dir,write}=await fixture();
  const script=new URL('../../scripts/backup-manifest.sh',import.meta.url);
  const validate=()=>execFileSync('/bin/bash',['-c','source "$1" && validate_snapshot_manifest','bash',decodeURIComponent(script.pathname)],{cwd:dir});
  validate();
  const source=await readFile(path.join(dir,'manifest.sha256'),'utf8');
  for(const altered of [source.split('\n').slice(1).join('\n'),source+source,source.replace('./complete','../complete')]){
    await write('manifest.sha256',altered);
    assert.throws(validate);
  }
});
