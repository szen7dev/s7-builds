// 28/12/2026 — GitHub trả 503 một lần ở bước "Nạp ci/lib.sh" (không thử lại) làm hỏng
// một run test-be và một run build-image: deploy kẹt qua đêm, status trên commit vẫn "pending". Mọi lệnh curl tải tệp trong workflow phải tự thử lại.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const DIR = new URL('../../.github/workflows/', import.meta.url);
const downloads = fs.readdirSync(DIR).filter((f) => f.endsWith('.yml')).flatMap((f) => fs.readFileSync(new URL(f, DIR), 'utf8').split('\n')
  .map((line, i) => ({ at: `${f}:${i + 1}`, line })).filter(({ line }) => /^\s*(run:\s*)?curl\s/.test(line)));

test('mọi lệnh curl trong workflow đều thử lại khi GitHub lỗi', () => {
  assert.ok(downloads.length >= 15, `chỉ thấy ${downloads.length} lệnh curl — bộ quét hỏng?`);
  const bad = downloads.filter(({ line }) => !/--retry [3-9]\b/.test(line) || !line.includes('--retry-all-errors') || !/--max-time \d+/.test(line));
  assert.deepEqual(bad.map((b) => b.at), [], 'Sửa: thêm "--retry 5 --retry-all-errors --retry-delay 3 --max-time 30". Vì sao: một lần 503 làm kẹt deploy (28/12/2026).');
});

async function runAgainst(failures) {
  let hits = 0;
  const srv = http.createServer((_, res) => { hits += 1; res.statusCode = hits <= failures ? 503 : 200; res.end(hits <= failures ? '' : 'ok-lib'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-dl-')), 'lib.sh');
  // Lấy đúng cờ đang dùng trong workflow, chỉ rút thời gian chờ để test nhanh.
  const flags = downloads[0].line.trim().replace(/^run:\s*/, '').split(/\s+-o\s/)[0].replace(/--retry-delay \d+/, '--retry-delay 1').split(/\s+/).slice(1);
  const code = await new Promise((r) => execFile('curl', [...flags, '-o', out, `http://127.0.0.1:${srv.address().port}/lib.sh`], (e) => r(e ? e.code : 0)));
  srv.close();
  return { code, hits, body: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '' };
}

test('503 hai lần rồi khỏi ⇒ tải được đúng nội dung', async () => {
  assert.deepEqual(await runAgainst(2), { code: 0, hits: 3, body: 'ok-lib' });
});

test('503 mãi ⇒ vẫn đỏ, không coi là thành công', async () => {
  const r = await runAgainst(99);
  assert.notEqual(r.code, 0);
  assert.ok(r.hits > 1);
});
