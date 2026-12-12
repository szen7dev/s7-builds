import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { plan, compareFiles } from '../src/index.js';
import { createHmac } from 'node:crypto';

const push = (repo, files, extra = {}) => ({
  ref: 'refs/heads/main', after: 'a'.repeat(40), repository: { name: repo, full_name: `szen7dev/${repo}` },
  commits: [{ added: [], modified: files, removed: [] }], ...extra,
});
const names = (jobs) => jobs.map((j) => `${j.workflow}:${j.inputs.app ?? ''}`).sort();

test('BE push đổi src → build + test', () => {
  assert.deepEqual(names(plan('push', push('s7-be', ['src/server.js']))), ['build-image.yml:be', 'test-be.yml:']);
});
test('BE push chỉ đổi test → chỉ test, không build', () => {
  assert.deepEqual(names(plan('push', push('s7-be', ['test/a.test.js']))), ['test-be.yml:']);
});
test('BE push chỉ đổi templates → build, không test', () => {
  assert.deepEqual(names(plan('push', push('s7-be', ['templates/cdc_grow.xlsx']))), ['build-image.yml:be']);
});
test('BE push chỉ đổi workers/stt → chỉ dựng ảnh stt, status riêng', () => {
  const jobs = plan('push', push('s7-be', ['workers/stt/worker.py']));
  assert.deepEqual(names(jobs), ['build-image.yml:stt']);
  assert.equal(jobs[0].context, 's7-builds/image-stt');
});
test('BE push đổi src → không dựng ảnh stt', () => {
  assert.ok(!names(plan('push', push('s7-be', ['src/a.js']))).includes('build-image.yml:stt'));
});
test('BE push chỉ đổi docs → không gì', () => {
  assert.deepEqual(plan('push', push('s7-be', ['docs/x.md'])), []);
});
test('BE push đổi mảnh docs/checklist/ → sinh lại bảng tổng (chỉ việc đó)', () => {
  const jobs = plan('push', push('s7-be', ['docs/checklist/CLI-20261101-6d2aa4a6.md']));
  assert.deepEqual(names(jobs), ['checklist-index.yml:']);
  assert.equal(jobs[0].context, 's7-builds/checklist-index');
});
test('BE push sửa thẳng bảng tổng (PR kiểu cũ) → vẫn sinh lại để nhận nuôi dòng', () => {
  assert.deepEqual(names(plan('push', push('s7-be', ['docs/CHECKLIST-TONG-QUAN.md']))), ['checklist-index.yml:']);
});
test('commit của chính bot sinh bảng → KHÔNG tự kích lại', () => {
  const p = push('s7-be', ['docs/CHECKLIST-TONG-QUAN.md'], { head_commit: { message: 'docs(checklist): sinh lại bảng tổng [checklist-bot]' } });
  assert.deepEqual(plan('push', p), []);
});
test('BE push đổi src + mảnh → build + test + sinh bảng', () => {
  assert.deepEqual(names(plan('push', push('s7-be', ['src/a.js', 'docs/checklist/CLI-20261101-6d2aa4a6.md']))), ['build-image.yml:be', 'checklist-index.yml:', 'test-be.yml:']);
});
test('FE push đổi docs/checklist/ (không có ở FE) → không sinh bảng', () => {
  assert.deepEqual(plan('push', push('s7-fe', ['docs/checklist/x.md'])), []);
});
test('FE push đổi src → build fe', () => {
  assert.deepEqual(names(plan('push', push('s7-fe', ['src/App.tsx']))), ['build-image.yml:fe']);
});
test('push nhánh khác main → bỏ qua', () => {
  assert.deepEqual(plan('push', push('s7-be', ['src/a.js'], { ref: 'refs/heads/sale' })), []);
});
test('push xoá nhánh → bỏ qua', () => {
  assert.deepEqual(plan('push', push('s7-be', ['src/a.js'], { deleted: true, after: '0'.repeat(40) })), []);
});
test('force push / không có commits → coi như đổi hết', () => {
  assert.deepEqual(names(plan('push', push('s7-fe', [], { commits: [] }))), ['build-image.yml:fe']);
  assert.deepEqual(names(plan('push', push('s7-be', ['docs/x.md'], { forced: true }))), ['build-image.yml:be', 'build-image.yml:stt', 'checklist-index.yml:', 'test-be.yml:']);
});
test('app push → ci', () => {
  assert.deepEqual(names(plan('push', push('s7-app', ['README.md']))), ['ci-app.yml:']);
});

const pr = (repo, action, headRepo = `szen7dev/${repo}`) => ({
  action, repository: { name: repo, full_name: `szen7dev/${repo}` },
  pull_request: { number: 7, state: 'open', head: { sha: 'b'.repeat(40), repo: { full_name: headRepo } }, base: { ref: 'main' } },
});
test('PR BE → test kèm base + key', () => {
  const [j] = plan('pull_request', pr('s7-be', 'synchronize'));
  assert.deepEqual(j.inputs, { sha: 'b'.repeat(40), base: 'main', key: 'pr-7' });
});
test('PR closed / PR từ fork → bỏ qua', () => {
  assert.deepEqual(plan('pull_request', pr('s7-be', 'closed')), []);
  assert.deepEqual(plan('pull_request', pr('s7-fe', 'closed')), []);
  assert.deepEqual(plan('pull_request', pr('s7-be', 'opened', 'evil/s7-be')), []);
  assert.deepEqual(plan('pull_request', pr('s7-fe', 'opened', 'evil/s7-fe')), []);
});
// YC-1289: trước đây PR s7-fe không chạy gì — gate (cả cổng cóc cách YC-1286) chỉ chạy khi phiên tự nhớ chạy.
test('PR FE → ci-fe kèm key, status s7-builds/ci', () => {
  const jobs = plan('pull_request', pr('s7-fe', 'synchronize'));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].workflow, 'ci-fe.yml');
  assert.equal(jobs[0].context, 's7-builds/ci');
  assert.deepEqual(jobs[0].inputs, { sha: 'b'.repeat(40), key: 'pr-7' });
});

test('chữ ký sai → 401, đúng (ping) → 200', async () => {
  const env = { WEBHOOK_SECRET: 'sec' };
  const body = JSON.stringify({ zen: 'hi' });
  const sig = 'sha256=' + createHmac('sha256', 'sec').update(body).digest('hex');
  const mk = (s) => new Request('https://x/', { method: 'POST', body, headers: { 'x-github-event': 'ping', 'x-hub-signature-256': s } });
  assert.equal((await worker.fetch(mk('sha256=' + '0'.repeat(64)), env)).status, 401);
  assert.equal((await worker.fetch(mk(sig), env)).status, 200);
});

test('gộp main vào nhánh: payload có workers/stt nhưng compare chỉ src ⇒ không dựng stt', () => {
  const p = push('s7-be', ['workers/stt/worker.py', 'src/a.js']);
  assert.ok(names(plan('push', p)).includes('build-image.yml:stt'));
  assert.deepEqual(names(plan('push', p, ['src/a.js'])), ['build-image.yml:be', 'test-be.yml:']);
});
test('compareFiles: lấy tên tệp; ≥300 tệp ⇒ null; lỗi ⇒ undefined', async () => {
  const p = { ref: 'refs/heads/main', before: 'b'.repeat(40), after: 'a'.repeat(40), repository: { full_name: 'szen7dev/s7-be' } };
  const ok = (files) => async () => ({ ok: true, json: async () => ({ files }) });
  assert.deepEqual(await compareFiles({}, p, ok([{ filename: 'src/a.js' }])), ['src/a.js']);
  assert.equal(await compareFiles({}, p, ok(Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` })))), null);
  assert.equal(await compareFiles({}, p, async () => ({ ok: false })), undefined);
  assert.equal(await compareFiles({}, p, async () => { throw new Error('x'); }), undefined);
  assert.equal(await compareFiles({}, { ...p, before: '0'.repeat(40) }, ok([])), undefined);
});

// s7-storefront (YC-1202) — máy chủ website đa khách thuê, ảnh ghcr.io/szen7dev/s7-storefront; repo không có test DB nên chỉ dựng ảnh.
test('storefront push đổi src/themes → dựng ảnh storefront', () => {
  assert.deepEqual(names(plan('push', push('s7-storefront', ['src/app.js']))), ['build-image.yml:storefront']);
  assert.deepEqual(names(plan('push', push('s7-storefront', ['themes/s7-basic/assets/base.css']))), ['build-image.yml:storefront']);
});
test('storefront push chỉ đổi test/README → không dựng', () => {
  assert.deepEqual(plan('push', push('s7-storefront', ['test/a.test.js', 'README.md'])), []);
});
