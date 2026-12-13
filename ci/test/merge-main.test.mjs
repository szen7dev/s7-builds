// YC-1303 (13/12/2026): CI PR phải kiểm bản ĐÃ GHÉP main mới nhất, không phải đầu nhánh đứng trên main cũ.
// s7-fe#2541 xanh trên main cũ; ghép với main (#2540) thì không build ⇒ main FE kẹt deploy ~25 phút.
// `merge_main` (ci/lib.sh) tạo commit ghép THẬT: cổng cóc cách đo cỡ PR từ merge-base — ghép mà không commit thì
// toàn bộ thay đổi của main bị tính vào PR (gate đỏ oan "PR quá cỡ").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LIB = path.resolve(import.meta.dirname, '../lib.sh');

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-main-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  const write = (f, s) => fs.writeFileSync(path.join(dir, f), s);
  git('init', '-q', '-b', 'main');
  write('a.txt', 'một\n'); write('b.txt', 'hai\n'); git('add', '.'); git('commit', '-qm', 'gốc');
  return { dir, git, write };
}
function run(dir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'));
  const r = spawnSync('bash', ['-c', `. "${LIB}" && merge_main`], { cwd: dir, encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: tmp } });
  const desc = fs.existsSync(path.join(tmp, 'status-desc')) ? fs.readFileSync(path.join(tmp, 'status-desc'), 'utf8') : '';
  const note = fs.existsSync(path.join(tmp, 'merged-main')) ? fs.readFileSync(path.join(tmp, 'merged-main'), 'utf8').trim() : '';
  return { code: r.status, out: r.stdout + r.stderr, desc, note };
}
// PR tách từ gốc, main chạy tiếp; CI checkout đầu PR (detached) + ref origin/main.
function diverge({ dir, git, write }, prFile, mainFile) {
  git('checkout', '-qb', 'pr'); write(prFile, 'pr\n'); git('commit', '-qam', 'pr');
  git('checkout', '-q', 'main'); write(mainFile, 'main\n'); git('commit', '-qam', 'main');
  git('update-ref', 'refs/remotes/origin/main', 'main');
  git('checkout', '-q', '--detach', 'pr');
  return { pr: git('rev-parse', 'pr'), main: git('rev-parse', 'main') };
}

test('ghép êm ⇒ HEAD là commit ghép, merge-base = main (cổng chỉ thấy tệp của PR), ghi sha main đã ghép', () => {
  const r = repo(); const { main } = diverge(r, 'a.txt', 'b.txt');
  const res = run(r.dir);
  assert.equal(res.code, 0, res.out);
  assert.equal(r.git('merge-base', 'origin/main', 'HEAD'), main);
  assert.deepEqual(r.git('diff', '--name-only', main, 'HEAD').split('\n'), ['a.txt']);
  assert.equal(res.note, main.slice(0, 7));
  assert.equal(r.git('status', '--porcelain'), '');
});

test('xung đột với main ⇒ mã thoát 1, status nói rõ phải ghép main, cây sạch', () => {
  const r = repo(); diverge(r, 'a.txt', 'a.txt');
  const res = run(r.dir);
  assert.equal(res.code, 1);
  assert.match(res.desc, /Xung đột với main/);
  assert.equal(r.git('status', '--porcelain'), '');
});

test('nhánh đã chứa main ⇒ không tạo commit, vẫn ghi sha main', () => {
  const r = repo(); const { pr } = diverge(r, 'a.txt', 'b.txt');
  r.git('checkout', '-q', 'pr'); r.git('merge', '-q', '--no-edit', 'main'); const head = r.git('rev-parse', 'HEAD');
  const res = run(r.dir);
  assert.equal(res.code, 0, res.out);
  assert.equal(r.git('rev-parse', 'HEAD'), head);
  assert.notEqual(head, pr);
  assert.ok(res.note);
});

test('log công khai không lộ tên tệp (repo public)', () => {
  const r = repo(); diverge(r, 'a.txt', 'a.txt');
  assert.doesNotMatch(run(r.dir).out, /a\.txt/);
});
