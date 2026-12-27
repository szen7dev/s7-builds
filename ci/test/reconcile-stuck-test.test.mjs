// Sự cố 27/12/2026: commit code X đang chờ test thì commit chỉ sửa docs Y gộp ngay sau. Lượt test của X mất, không trả kết quả.
// Reconcile chỉ nhìn đỉnh (Y, không đổi ảnh) nên bỏ qua suốt ~12 giờ, prod đứng ở bản cũ. Chạy: `node --test ci/test/`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as reconcile from '../reconcile.mjs';

const { reconcileDecision, STALE_TEST_MIN, MIN_AGE_MIN, WAITING_MARK } = reconcile;
const docsTip = (s) => reconcileDecision('be', {
  tipAgeMin: 700, tipHasStatus: false, baseFound: true, filesSinceBase: ['docs/a.md'],
  baseAgeMin: 703, baseWaitingTest: true, baseTestState: 'pending', baseTestAgeMin: STALE_TEST_MIN + 1, ...s,
});

test('⭐ đỉnh chỉ đổi docs, commit có ảnh gần nhất bị treo test ⇒ kích lại test cho CHÍNH commit đó', () => {
  assert.deepEqual(docsTip({}), { action: 'dispatch_test', reason: 'test_treo', target: 'base' });
});

test('đỉnh chỉ đổi docs, commit nền đã xanh mà mất lượt promote ⇒ promote commit nền; chưa có test ⇒ kích test', () => {
  assert.deepEqual(docsTip({ baseTestState: 'success' }), { action: 'promote', reason: 'test_xanh_chua_gan', target: 'base' });
  assert.equal(docsTip({ baseTestState: null }).action, 'dispatch_test');
});

test('commit nền đang test bình thường / test đỏ / đã gắn xong ⇒ không kích gì', () => {
  assert.equal(docsTip({ baseTestAgeMin: 20 }).action, 'skip');
  assert.equal(docsTip({ baseTestState: 'failure' }).action, 'skip');
  assert.deepEqual(docsTip({ baseWaitingTest: false }), { action: 'skip', reason: 'khong_doi_anh_tu_lan_dung_truoc' });
});

test('đỉnh có đổi ảnh ⇒ vẫn dựng đỉnh như cũ (đỉnh đã gồm commit nền)', () => {
  assert.equal(docsTip({ filesSinceBase: ['src/a.js'] }).action, 'dispatch');
  assert.equal(docsTip({ tipAgeMin: MIN_AGE_MIN - 1 }).reason, 'cho_webhook');
});

test('⭐ chạy trọn reconcileApp với GitHub giả: lệnh kích mang sha của commit nền, không phải của đỉnh', async (t) => {
  const now = Date.parse('2026-12-27T23:50:00Z');
  const X = 'a'.repeat(40);
  const Y = 'b'.repeat(40);
  const commit = (sha, date) => ({ sha, commit: { committer: { date } } });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const reply = (body, status = 200) => ({ ok: true, status, json: async () => body });
    if (init.method === 'POST') { sent.push({ url, body: JSON.parse(init.body) }); return reply(null, 204); }
    if (url.includes('/commits?')) return reply([commit(Y, '2026-12-27T12:05:23Z'), commit(X, '2026-12-27T12:02:43Z')]);
    if (url.includes(`/commits/${Y}/status`)) return reply({ statuses: [] });
    if (url.includes(`/commits/${X}/status`)) return reply({ statuses: [
      { context: 's7-builds/image', state: 'success', description: `Đã đẩy sha-1-aaaaaaa — chờ s7-builds/test ${WAITING_MARK}`, updated_at: '2026-12-27T12:03:48Z' },
      { context: 's7-builds/test', state: 'pending', description: '', updated_at: '2026-12-27T12:02:54Z' },
    ] });
    if (url.includes('/compare/')) return reply({ files: [{ filename: 'docs/a.md' }] });
    throw new Error(`gọi ngoài dự kiến: ${url}`);
  });
  await reconcile.reconcileApp('x', 'be', now);
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /test-be\.yml\/dispatches$/);
  assert.deepEqual(sent[0].body.inputs, { sha: X, key: 'main' });
});
