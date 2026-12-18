// YC-1373 — cổng mềm lõi tiền. Chạy: `node --test ci/test/*.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coreReviewDecision, isCorePath, APPROVAL_LABEL } from '../core-review.mjs';

test('PR không chạm lõi tiền ⇒ success', () => {
  assert.deepEqual(coreReviewDecision({ files: ['src/modules/chat/x.js', 'docs/a.md', 'test/acc-x.test.js'], labels: [] }),
    { state: 'success', description: 'Không chạm lõi tiền' });
});

test('PR chạm sổ cái / giá vốn, chưa có nhãn ⇒ pending, mô tả nêu phân hệ', () => {
  const d = coreReviewDecision({ files: ['src/modules/acc/journal.js', 'src/modules/store/stock-costing.js', 'src/app.js'], labels: [] });
  assert.equal(d.state, 'pending');
  assert.match(d.description, /2 tệp: acc, store/);
  assert.match(d.description, new RegExp(APPROVAL_LABEL));
});

test('có nhãn core-approved ⇒ success', () => {
  const d = coreReviewDecision({ files: ['src/modules/posting/engine.js'], labels: ['bug', APPROVAL_LABEL] });
  assert.equal(d.state, 'success');
  assert.match(d.description, /đã duyệt/);
});

test('không lấy đủ danh sách tệp ⇒ coi như chạm (phía an toàn)', () => {
  assert.equal(coreReviewDecision({ files: null, labels: [] }).state, 'pending');
  assert.equal(coreReviewDecision({ files: null, labels: [APPROVAL_LABEL] }).state, 'success');
});

test('ranh giới đường dẫn: store chỉ phần kho/giá vốn, payroll chỉ chạy lương + hạch toán', () => {
  assert.equal(isCorePath('src/modules/store/inventory-unpost.js'), true);
  assert.equal(isCorePath('src/modules/store/period-costing.js'), true);
  assert.equal(isCorePath('src/modules/store/pos-menu.js'), false);
  assert.equal(isCorePath('src/modules/payroll/payroll-run.js'), true);
  assert.equal(isCorePath('src/modules/payroll/payslip-notify.js'), false);
  assert.equal(isCorePath('src/modules/accounting-extra/x.js'), false, 'acc/ phải khớp nguyên thư mục, không khớp tiền tố "acc"');
});

test('mô tả status không quá 140 ký tự (giới hạn GitHub)', () => {
  const files = Array.from({ length: 50 }, (_, i) => `src/modules/${['acc', 'cash', 'party', 'posting'][i % 4]}/f${i}.js`);
  assert.ok(coreReviewDecision({ files, labels: [] }).description.length <= 140);
});
