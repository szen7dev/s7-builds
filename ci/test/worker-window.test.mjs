// Khung cập nhật worker Chat (2026-12-05) — luật chọn tag + quyết định gắn tag worker. Chạy: `node --test ci/test/`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestTag, windowDecision, pushWorkerDecision } from '../worker-window.mjs';

test('latestTag chọn run lớn nhất của đúng tiền tố, bỏ tag lạ', () => {
  const tags = ['latest', 'buildcache', 'main-47470126265-5129ae9', 'main-47476833348-f7ea79c', 'sha-47480000000-aaaaaaa', 'main-4747-bad'];
  assert.deepEqual(latestTag(tags, 'main'), { run: 47476833348, sha: 'f7ea79c', tag: 'main-47476833348-f7ea79c' });
  assert.equal(latestTag(['latest'], 'worker'), null);
});

test('latestTag so theo SỐ, không theo chữ (run dài hơn vẫn thắng)', () => {
  assert.equal(latestTag(['worker-99999999999-aaaaaaa', 'worker-100000000000-bbbbbbb'], 'worker').sha, 'bbbbbbb');
});

test('khung giờ: worker đã chạy đúng commit của API ⇒ bỏ qua', () => {
  const d = windowDecision({ main: { sha: 'f7ea79c' }, worker: { sha: 'f7ea79c' }, affected: 'yes', runId: 1 });
  assert.equal(d.tag, null);
  assert.equal(d.reason, 'worker_da_moi');
});

test('khung giờ: mã worker không đổi kể từ bản worker đang chạy ⇒ không khởi động lại', () => {
  const d = windowDecision({ main: { sha: 'f7ea79c' }, worker: { sha: '5129ae9' }, affected: 'no', runId: 1 });
  assert.equal(d.tag, null);
  assert.equal(d.reason, 'worker_khong_doi');
});

test('khung giờ: mã worker đổi ⇒ gắn tag worker trỏ đúng commit API đang chạy', () => {
  const d = windowDecision({ main: { sha: 'f7ea79c' }, worker: { sha: '5129ae9' }, affected: 'yes', runId: 47500000000 });
  assert.equal(d.tag, 'worker-47500000000-f7ea79c');
});

test('khung giờ: không so được (affected rỗng/lạ) ⇒ phía an toàn: coi như đổi', () => {
  assert.equal(windowDecision({ main: { sha: 'f7ea79c' }, worker: null, affected: '', runId: 7 }).tag, 'worker-7-f7ea79c');
});

test('khung giờ: kho chưa có ảnh main ⇒ không làm gì', () => {
  assert.equal(windowDecision({ main: null, worker: null, affected: 'yes', runId: 7 }).reason, 'khong_co_main');
});

test('⭐ lượt gộp thường (push): mã worker đổi ⇒ KHÔNG gắn tag, chờ khung giờ', () => {
  const d = pushWorkerDecision({ affected: 'yes', workerNow: false });
  assert.equal(d.tagNow, false);
  assert.equal(d.reason, 'cho_khung_gio');
});

test('lượt gộp chạy tay worker_now=true (vá gấp) ⇒ gắn tag ngay', () => {
  assert.equal(pushWorkerDecision({ affected: 'yes', workerNow: true }).tagNow, true);
});

test('lượt gộp: worker không đổi ⇒ không gắn, kể cả worker_now', () => {
  assert.equal(pushWorkerDecision({ affected: 'no', workerNow: true }).tagNow, false);
});
