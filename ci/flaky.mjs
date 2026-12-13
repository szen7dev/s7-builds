// Chạy lại test chập chờn — dùng ở test-be.yml (s7-be YC-1294, 13/12/2026).
//
// Vì sao: 10 commit main s7-be đỏ từ tối 11/12 tới 13/12 ⇒ 4 lần lỗi THẬT bị gộp lúc CI đỏ, 6 lần chập chờn — mỗi
// lần 1–2 tệp, mỗi lần một tệp khác, chạy lại đúng commit đó thì xanh. CI đỏ vì chập chờn dạy người ta gộp lúc CI
// đỏ ⇒ lỗi thật lọt theo. Lỗi thật hàng loạt (11/12) đỏ 21–37 tệp.
// ⇒ phần (shard) đỏ ≤ MAX_RETRY tệp thì chạy lại MỘT lần riêng các tệp đó; xanh thì phần đó xanh nhưng tên tệp ghi
// "chập chờn: …" lên status (còn đếm, còn soi). ⚠️ Chạy lại che được cả lỗi tranh chấp thật (vd worker Zalo YC-1294,
// đỏ 6/10) ⇒ đừng lờ danh sách chập chờn: tệp nào lặp lại thì soi như lỗi.
//
//   node ci/flaky.mjs files <test.log>   in danh sách tệp đỏ cách nhau dấu cách, rỗng nếu không nên chạy lại
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAX_RETRY = 3;

/** Tệp đỏ cấp ngoài cùng trong TAP của `node --test`: dòng `  location:` ngay sau `not ok` không thụt lề. */
export function failedFiles(tap) {
  const out = new Set();
  let want = false;
  for (const line of tap.split('\n')) {
    if (/^not ok /.test(line)) { want = true; continue; }
    if (want && /^ {2}location:/.test(line)) {
      const m = /(test\/[^/:']+\.test\.js)/.exec(line);
      if (m) out.add(m[1]);
      want = false;
    }
  }
  return [...out];
}

export function retryPlan(files, max = MAX_RETRY) {
  return files.length > 0 && files.length <= max ? { retry: true, files } : { retry: false, files };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === 'files') {
  const plan = retryPlan(failedFiles(readFileSync(process.argv[3], 'utf8')));
  process.stdout.write(plan.retry ? plan.files.join(' ') : '');
}
