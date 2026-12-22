import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const scriptUrl = new URL('../../scripts/backup.sh', import.meta.url);

test('backup script streams database output directly into gzip', async () => {
  const source = await readFile(scriptUrl, 'utf8');

  assert.match(source, /mariadb-dump[\s\S]*\|\s*gzip/);
  assert.doesNotMatch(source, /\$\(\s*mariadb-dump/);
});

test('backup script uses a single-job lock and incomplete generation directory', async () => {
  const source = await readFile(scriptUrl, 'utf8');

  assert.match(source, /\.backup\.lock/);
  assert.match(source, /\.incomplete-/);
  assert.match(source, /complete/);
});

test('backup script checks free bytes and free percentage before dumping', async () => {
  const source = await readFile(scriptUrl, 'utf8');

  assert.match(source, /MIN_FREE_BYTES/);
  assert.match(source, /MIN_FREE_PERCENT/);
  assert.match(source, /\bdf\b/);
});

test('backup script writes checksums and metadata before atomic promotion', async () => {
  const source = await readFile(scriptUrl, 'utf8');

  assert.match(source, /manifest\.sha256/);
  assert.match(source, /metadata\.json/);
  assert.match(source, /\bmv\b/);
});

test('backup script accepts manual and pre-restore kinds with strict backup ids', async () => {
  const source = await readFile(scriptUrl, 'utf8');

  assert.match(source, /daily\|upgrade\|manual\|pre-restore/);
  assert.match(source, /BACKUP_ID/);
  assert.match(source, /\^\[0-9\]\{8\}T\[0-9\]\{6\}Z-/);
});

test('pre-restore backups receive a lock marker before manifest generation', async () => {
  const source = await readFile(scriptUrl, 'utf8');
  const lockPosition = source.indexOf('touch "$incomplete_directory/locked"');
  const manifestPosition = source.indexOf('sha256sum ./* > manifest.sha256');

  assert.ok(lockPosition > 0);
  assert.ok(manifestPosition > lockPosition);
});

test('a backup that would exceed the global cap is removed before failure', async () => {
  const source = await readFile(scriptUrl, 'utf8');

  assert.match(
    source,
    /if ! BACKUP_CAPACITY_BYTES[\s\S]*apply-backup-retention\.js[\s\S]*rm -rf "\$final_directory"/
  );
});

test('backup counts the tables that actually exist in legacy or current schemas', async () => {
  const source = await readFile(scriptUrl, 'utf8');

  assert.match(source, /--skip-extended-insert/);
  assert.doesNotMatch(source, /resource_tables=\(/);
});

test('backup excludes resumable uploads and derived thumbnails from snapshots and counts', async () => {
  const source = await readFile(scriptUrl, 'utf8');

  assert.match(source, /--exclude='\.\/\.ierp-upload-chunks'/);
  assert.match(source, /--exclude='\.\/\.ierp-thumbnails'/);
  assert.match(source, /-path "\$UPLOADS_ROOT\/\.ierp-upload-chunks"/);
  assert.match(source, /-path "\$UPLOADS_ROOT\/\.ierp-thumbnails"/);
});

test('backup script is valid Bash syntax', () => {
  const result = spawnSync('/bin/bash', ['-n', scriptUrl.pathname], {
    encoding: 'utf8'
  });

  assert.equal(result.status, 0, result.stderr);
});

test('三小时调度保留 24 份，跳过无关文件夹、锁定和损坏的副本',async()=>{
  const root = await mkdtemp(path.join(tmpdir(),'ierp-retention-'));
  const id = i => '202612'+String(i).padStart(2,'0')+'T000000Z-daily';
  await mkdir(path.join(root,'资料'));
  await mkdir(path.join(root,id(27)));
  for (let i=1;i<=26;i++) {
    const dir = path.join(root,id(i));
    await mkdir(dir);
    await writeFile(path.join(dir,'complete'),'');
    if (i===1) await writeFile(path.join(dir,'locked'),'');
    await writeFile(path.join(dir,'metadata.json'), JSON.stringify({id:id(i),kind:'daily',sizeBytes:10,
      status:'complete',createdAt:new Date(Date.UTC(2026,11,i)).toISOString()}));
  }
  const run = cap => spawnSync(process.execPath,[fileURLToPath(new URL('../../scripts/apply-backup-retention.js',import.meta.url)),root],
    {env:{...process.env,BACKUP_CAPACITY_BYTES:String(cap),BACKUP_INTERVAL_HOURS:'3',BACKUP_ID:id(26)}});
  assert.equal(run(12).status,78);
  assert.equal((await readdir(root)).length,28);
  assert.equal(run(1000).status,0);
  const names = await readdir(root);
  assert.equal(names.length,27);
  assert.ok(!names.includes(id(2)) && names.includes('资料') && names.includes(id(27)) && names.includes(id(1)));
});
