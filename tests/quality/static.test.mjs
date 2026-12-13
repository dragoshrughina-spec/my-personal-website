import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('report both invalid syntax and missing assets, accept URL forms', t => {
  const cwd = mkdtempSync(join(tmpdir(),'static-check-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const run = () => spawnSync(process.execPath,[resolve('scripts/quality/check.mjs')],{cwd,encoding:'utf8'});
  const write = (name,text) => writeFileSync(join(cwd,name),text);
  write('index.html','<!doctype html><html lang="ru"><head><title>QA</title>' +
    '<meta name="viewport" content="width=device-width"></head><body>' +
    '<a href="#a">a</a><a href="mailto:a@example.invalid">mail</a><a href="tel:123">tel</a>' +
    '<a href="//example.invalid">external</a><script src="/file.js?v=1#x"></script></body></html>');
  write('broken.mjs','const = ;');
  const bad = run();
  assert.equal(bad.status,1);
  assert.match(bad.stderr,/broken\.mjs/);
  assert.match(bad.stderr,/index\.html: missing file\.js/);
  write('broken.mjs','export default 1');
  write('file.js','export const value = 1');
  assert.equal(run().status,0);
});
