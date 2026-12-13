// YC-1303 (13/12/2026): main đổi ⇒ chạy lại CI các PR đang mở, để status xanh CŨ (chạy trên main cũ) không còn đứng.
// Sự cố: s7-fe#2541 xanh lúc 14:39 trên main cũ; #2540 gộp trước nó; gộp #2541 lúc 17:53 ⇒ main FE không build
// (trùng biến `chatMinutes`), kẹt deploy 4 commit ~25 phút. Git ghép êm, không xung đột chữ — chỉ chạy lại mới bắt được.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rerunPlan, MAX_RERUN } from '../src/index.js';

const pr = (number, files, extra = {}) => ({
  number, draft: false, base: { ref: 'main' },
  head: { sha: String(number).padStart(40, 'f'), repo: { full_name: 'szen7dev/s7-x' } },
  files, ...extra,
});
const repoOf = (name) => ({ name, full_name: `szen7dev/${name}` });
const nums = (jobs) => jobs.map((j) => j.inputs.key);

test('FE: main đổi src ⇒ chạy lại MỌI PR đang mở (lỗi kiểu có thể ở tệp khác), job giống hệt sự kiện PR', () => {
  const prs = [pr(1, ['src/a.tsx']), pr(2, ['src/b.tsx'])].map((p) => ({ ...p, head: { ...p.head, repo: { full_name: 'szen7dev/s7-fe' } } }));
  const jobs = rerunPlan(repoOf('s7-fe'), ['src/z.tsx'], prs, 'c'.repeat(40));
  assert.deepEqual(nums(jobs), ['pr-1', 'pr-2']);
  assert.equal(jobs[0].workflow, 'ci-fe.yml');
  assert.equal(jobs[0].context, 's7-builds/ci');
  assert.equal(jobs[0].sha, prs[0].head.sha);
  assert.match(jobs[0].description, /main vừa đổi \(ccccccc\)/);
});

test('FE: main chỉ đổi docs ⇒ không chạy lại', () => {
  const prs = [pr(1, ['src/a.tsx'], { head: { sha: 'a'.repeat(40), repo: { full_name: 'szen7dev/s7-fe' } } })];
  assert.deepEqual(rerunPlan(repoOf('s7-fe'), ['docs/x.md'], prs, 'c'.repeat(40)), []);
});

test('BE: chỉ chạy lại PR có tệp TRÙNG tệp main vừa đổi (một lượt BE ≈ 10 phút × 5 máy)', () => {
  const be = (n, f) => pr(n, f, { head: { sha: String(n).padStart(40, 'e'), repo: { full_name: 'szen7dev/s7-be' } } });
  const jobs = rerunPlan(repoOf('s7-be'), ['src/m/a.js', 'docs/y.md'], [be(1, ['src/m/a.js', 'test/a.test.js']), be(2, ['src/m/b.js'])], 'd'.repeat(40));
  assert.deepEqual(nums(jobs), ['pr-1']);
  assert.equal(jobs[0].workflow, 'test-be.yml');
  assert.equal(jobs[0].inputs.base, 'main');
});

test('BE: không biết tệp (null: API lỗi / quá nhiều tệp) ⇒ coi như trùng, thà chạy thừa', () => {
  const be = (n, f) => pr(n, f, { head: { sha: 'e'.repeat(40), repo: { full_name: 'szen7dev/s7-be' } } });
  assert.deepEqual(nums(rerunPlan(repoOf('s7-be'), null, [be(1, ['src/a.js'])], 'd'.repeat(40))), ['pr-1']);
  assert.deepEqual(nums(rerunPlan(repoOf('s7-be'), ['src/a.js'], [be(2, null)], 'd'.repeat(40))), ['pr-2']);
});

test('bỏ PR nháp, PR không nhắm main, PR từ fork; s7-app không chạy lại', () => {
  const fe = (n, extra) => pr(n, ['src/a.tsx'], { head: { sha: 'a'.repeat(40), repo: { full_name: 'szen7dev/s7-fe' } }, ...extra });
  const prs = [fe(1, { draft: true }), fe(2, { base: { ref: 'dev' } }), fe(3, { head: { sha: 'a'.repeat(40), repo: { full_name: 'ai/fork' } } })];
  assert.deepEqual(rerunPlan(repoOf('s7-fe'), ['src/z.tsx'], prs, 'c'.repeat(40)), []);
  assert.deepEqual(rerunPlan(repoOf('s7-app'), ['src/z.tsx'], [pr(4, ['src/a.tsx'])], 'c'.repeat(40)), []);
});

test(`trần ${MAX_RERUN} PR mỗi lần push (Worker giới hạn 50 lời gọi con/yêu cầu)`, () => {
  const prs = Array.from({ length: 30 }, (_, i) => pr(i + 1, ['src/a.tsx'], { head: { sha: 'a'.repeat(40), repo: { full_name: 'szen7dev/s7-fe' } } }));
  assert.equal(rerunPlan(repoOf('s7-fe'), ['src/z.tsx'], prs, 'c'.repeat(40)).length, MAX_RERUN);
});

test('openPrs: BE lấy tệp từng PR; ≥ 100 tệp hoặc lỗi ⇒ files null; danh sách PR lỗi ⇒ []', async () => {
  const { openPrs } = await import('../src/index.js');
  const urls = [];
  const fake = async (url) => {
    urls.push(url);
    const ok = (body) => ({ ok: true, json: async () => body });
    if (url.includes('/pulls?')) return ok([{ number: 7 }, { number: 8 }, { number: 9 }]);
    if (url.includes('/pulls/7/files')) return ok([{ filename: 'src/a.js' }]);
    if (url.includes('/pulls/8/files')) return ok(Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}` })));
    return { ok: false };
  };
  const prs = await openPrs({ GH_TOKEN: 't' }, 'szen7dev/s7-be', true, fake);
  assert.deepEqual(prs.map((p) => p.files), [['src/a.js'], null, null]);
  assert.match(urls[0], /state=open&base=main/);
  const fe = await openPrs({ GH_TOKEN: 't' }, 'szen7dev/s7-fe', false, fake);
  assert.equal(fe[0].files, undefined, 'FE không cần tệp — đỡ lời gọi con');
  // Lỗi KHÔNG được im lặng (13/12: token thiếu quyền Pull requests ⇒ trả [] ⇒ không PR nào được chạy lại, không ai biết).
  const bad = await openPrs({}, 'x/y', false, async () => ({ ok: false, status: 403 }));
  assert.deepEqual([...bad], []);
  assert.equal(bad.error, 'HTTP 403');
});
