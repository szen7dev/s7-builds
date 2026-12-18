// YC-1374 — luật gắn `main-` khi chờ test xanh. Chạy: `node --test ci/test/`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promoteDecision, shaTagOf, TEST_CONTEXT } from '../promote.mjs';

const d = (s) => promoteDecision({ onMain: true, testState: 'success', deployed: 'ahead', ...s });

test('test xanh + mới hơn bản đang chạy ⇒ gắn', () => {
  assert.deepEqual(d({}), { action: 'tag', reason: 'moi_hon_ban_dang_chay' });
});

test('⭐ sự cố 18/12: test ĐỎ ⇒ KHÔNG gắn (trước đây vẫn "Đã đẩy main-")', () => {
  assert.equal(d({ testState: 'failure' }).action, 'skip');
  assert.equal(d({ testState: 'error' }).reason, 'test_do');
});

test('test đang chạy ⇒ chờ; chưa ai kích test ⇒ tự kích', () => {
  assert.deepEqual(d({ testState: 'pending' }), { action: 'wait', reason: 'cho_test' });
  assert.deepEqual(d({ testState: null }), { action: 'dispatch_test', reason: 'chua_co_test' });
});

test('⭐ gộp dồn: main đã có commit mới hơn nhưng X vẫn MỚI HƠN bản đang chạy ⇒ VẪN gắn (prod không đứng yên)', () => {
  // promoteDecision không nhìn "đỉnh main" — chỉ nhìn quan hệ với bản đang chạy.
  assert.equal(d({ deployed: 'ahead' }).action, 'tag');
});

test('⭐ LOI-0018: X cũ hơn / rẽ nhánh so với bản đang chạy ⇒ KHÔNG gắn (không lùi prod)', () => {
  assert.deepEqual(d({ deployed: 'behind' }), { action: 'skip', reason: 'cu_hon_ban_dang_chay' });
  assert.equal(d({ deployed: 'diverged' }).action, 'skip');
  assert.deepEqual(d({ deployed: 'identical' }), { action: 'skip', reason: 'da_la_ban_dang_chay' });
});

test('kho chưa có tag main- nào ⇒ gắn; commit không trên main ⇒ bỏ (dù test xanh)', () => {
  assert.equal(d({ deployed: null }).reason, 'kho_chua_co_main');
  assert.deepEqual(d({ onMain: false }), { action: 'skip', reason: 'khong_tren_main' });
});

test('test đỏ thì kể cả mới hơn bản đang chạy cũng không gắn; quan hệ lạ ⇒ không đoán', () => {
  assert.equal(d({ testState: 'failure', deployed: null }).action, 'skip');
  assert.equal(d({ deployed: 'something' }).reason, 'khong_ro_quan_he');
});

test('shaTagOf: lấy lượt dựng MỚI NHẤT của đúng commit, bỏ commit khác', () => {
  const tags = ['sha-100-abc1234', 'sha-120-abc1234', 'sha-130-def5678', 'main-120-abc1234', 'latest'];
  assert.equal(shaTagOf(tags, 'abc1234').tag, 'sha-120-abc1234');
  assert.equal(shaTagOf(tags, '9999999'), null);
});

test('chỉ be/fe chờ test — stt/storefront chưa có bộ test, giữ luật cũ', () => {
  assert.deepEqual(Object.keys(TEST_CONTEXT).sort(), ['be', 'fe']);
});

// Lưới an toàn reconcile cho đỉnh main ĐANG CHỜ TEST (YC-1374).
import { reconcileDecision, WAITING_MARK } from '../reconcile.mjs';
const waiting = (s) => reconcileDecision('be', { tipAgeMin: 30, tipHasStatus: true, tipWaitingTest: true, tipTestState: 'pending', baseFound: true, filesSinceBase: [], ...s });

test('reconcile: đỉnh chờ test mà test đã xanh (lượt promote bị mất) ⇒ kích promote', () => {
  assert.deepEqual(waiting({ tipTestState: 'success' }), { action: 'promote', reason: 'test_xanh_chua_gan' });
});

test('reconcile: đỉnh chờ test, quá hạn mà chưa có status test ⇒ kích lại test; chưa quá hạn ⇒ chờ', () => {
  assert.equal(waiting({ tipTestState: null }).action, 'dispatch_test');
  assert.equal(waiting({ tipTestState: null, tipAgeMin: 2 }).action, 'skip');
});

test('reconcile: test đang chạy ⇒ chờ; test đỏ ⇒ để yên (không kích vòng vòng)', () => {
  assert.deepEqual(waiting({}), { action: 'skip', reason: 'dang_cho_test' });
  assert.deepEqual(waiting({ tipTestState: 'failure' }), { action: 'skip', reason: 'test_do' });
});

test('reconcile: đỉnh đã gắn xong (không chờ test) ⇒ như cũ', () => {
  assert.equal(waiting({ tipWaitingTest: false }).reason, 'dinh_da_co_status');
});

test('dấu "chờ test" trong reconcile khớp đúng câu build-image.yml ghi', async () => {
  const yml = (await import('node:fs')).readFileSync(new URL('../../.github/workflows/build-image.yml', import.meta.url), 'utf8');
  // Câu "đang chờ test" = set_desc có "chờ", trừ câu force ("BỎ QUA chờ test") và câu worker ("chờ khung").
  const lines = yml.split('\n').filter((l) => l.includes('set_desc') && l.includes('chờ') && !l.includes('BỎ QUA') && !l.includes('chờ khung'));
  assert.ok(lines.length >= 2, 'build-image.yml phải có câu "chờ … xanh mới gắn main-"');
  for (const l of lines) assert.ok(l.includes(WAITING_MARK), `câu chờ test lệch dấu reconcile: ${l.trim()}`);
});

test('reconcile: test treo pending quá STALE_TEST_MIN phút không đổi ⇒ kích lại test; đang chạy bình thường ⇒ chờ', async () => {
  const { STALE_TEST_MIN } = await import('../reconcile.mjs');
  assert.equal(waiting({ tipTestAgeMin: STALE_TEST_MIN + 1 }).reason, 'test_treo');
  assert.equal(waiting({ tipTestAgeMin: 20 }).reason, 'dang_cho_test');
});
