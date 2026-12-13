// s7-be YC-1294 (13/12/2026): 10 commit main đỏ từ tối 11/12 ⇒ 6 lần chập chờn (1–2 tệp, mỗi lần một tệp khác),
// lỗi thật thì đỏ 21–37 tệp. Chạy lại MỘT lần các tệp đỏ khi số tệp ≤ 3; ghi tên lên status để còn soi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failedFiles, retryPlan } from '../flaky.mjs';

const tap = `TAP version 13
# Subtest: test/a.test.js
not ok 1 - test/a.test.js
  ---
  location: '/w/s7-be/test/a.test.js:1:1'
  ...
ok 2 - test/b.test.js
not ok 3 - test/c.test.js
  ---
  location: '/w/s7-be/test/c.test.js:10:3'
  ...
    not ok 1 - bài con trong tệp
      location: '/w/s7-be/test/c.test.js:12:5'
not ok 4 - test/a.test.js
  ---
  location: '/w/s7-be/test/a.test.js:1:1'
  ...
`;

test('failedFiles lấy tệp đỏ cấp ngoài cùng, không trùng, giữ đường dẫn test/…', () => {
  assert.deepEqual(failedFiles(tap), ['test/a.test.js', 'test/c.test.js']);
  assert.deepEqual(failedFiles('ok 1 - x\n'), []);
});

test('retryPlan: 1–3 tệp ⇒ chạy lại; 0 hoặc > 3 tệp ⇒ không (hỏng thật / không rõ tệp)', () => {
  assert.deepEqual(retryPlan(['test/a.test.js']), { retry: true, files: ['test/a.test.js'] });
  assert.equal(retryPlan(['a', 'b', 'c']).retry, true);
  assert.equal(retryPlan(['a', 'b', 'c', 'd']).retry, false);
  assert.equal(retryPlan([]).retry, false);
  assert.equal(retryPlan(['a', 'b'], 1).retry, false);
});
