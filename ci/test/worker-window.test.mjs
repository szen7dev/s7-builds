// Khung cập nhật worker Chat (2026-12-05) — luật chọn tag + quyết định gắn tag worker. Chạy: `node --test ci/test/`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestTag, windowDecision, pushWorkerDecision, listAllTags } from '../worker-window.mjs';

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

test('⭐ khung giờ: không so được (affected rỗng/lạ) ⇒ KHÔNG gắn, báo lỗi (sự cố 05/12: "coi như đổi" đưa worker về bản cũ)', () => {
  const d = windowDecision({ main: { run: 9, sha: 'f7ea79c' }, worker: null, affected: '', runId: 7 });
  assert.equal(d.tag, null);
  assert.equal(d.reason, 'khong_so_duoc');
  assert.equal(d.fail, true);
});

test('⭐ sự cố 05/12 13:03: danh sách tag ghcr bị cắt ⇒ "main mới nhất" là bản CŨ hơn worker ⇒ KHÔNG gắn, báo lỗi', () => {
  const d = windowDecision({ main: { run: 39964884297, sha: 'c129e27' }, worker: { run: 47482816863, sha: 'e385a93' }, affected: 'yes', runId: 47486767128 });
  assert.equal(d.tag, null);
  assert.equal(d.reason, 'main_cu_hon_worker');
  assert.equal(d.fail, true);
});

test('listAllTags đi hết các trang theo Link rel="next" (ghcr cắt danh sách theo trang)', async () => {
  const pages = {
    'https://ghcr.io/v2/o/r/tags/list?n=1000': { tags: ['main-1-aaaaaaa', 'main-2-bbbbbbb'], next: '</v2/o/r/tags/list?last=main-2-bbbbbbb&n=1000>; rel="next"' },
    'https://ghcr.io/v2/o/r/tags/list?last=main-2-bbbbbbb&n=1000': { tags: ['main-47482816863-e385a93'], next: null },
  };
  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push([url, opts.headers.Authorization]);
    const p = pages[url];
    return { ok: true, json: async () => ({ tags: p.tags }), headers: { get: (h) => (h.toLowerCase() === 'link' ? p.next : null) } };
  };
  const tags = await listAllTags('o/r', 'tok', fakeFetch);
  assert.deepEqual(tags, ['main-1-aaaaaaa', 'main-2-bbbbbbb', 'main-47482816863-e385a93']);
  assert.equal(latestTag(tags, 'main').sha, 'e385a93');
  assert.equal(seen.length, 2);
  assert.equal(seen[0][1], 'Bearer tok');
});

test('listAllTags: trang lỗi ⇒ ném lỗi (không trả danh sách thiếu)', async () => {
  const fakeFetch = async () => ({ ok: false, status: 500, json: async () => ({}), headers: { get: () => null } });
  await assert.rejects(() => listAllTags('o/r', 'tok', fakeFetch));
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
