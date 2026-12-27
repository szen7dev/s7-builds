// LƯỚI AN TOÀN KHI WEBHOOK TRỄ / MẤT (LOI-0018, 2026-11-09) — chạy theo lịch (`reconcile.yml`, 10 phút một lần).
//
// GitHub từng gửi webhook push trễ 1–2 giờ ⇒ commit gộp main nằm im, prod chạy bản cũ cho tới khi có người kích tay. Ở đây:
// đỉnh `main` của mỗi ảnh mà QUÁ `MIN_AGE_MIN` phút vẫn chưa có status dựng ảnh nào, VÀ từ commit gần nhất ĐÃ có status tới
// đỉnh có tệp thuộc ảnh đổi ⇒ tự kích `build-image.yml` cho đỉnh (dựng đỉnh = có đủ mọi thay đổi trước nó).
// Webhook trễ tới sau đó vẫn kích thêm một lượt cùng commit — `build-image.yml` bỏ qua lượt trùng (đã gắn `main-` cho
// commit này rồi) nên không khởi động lại pod lần hai.
//
// Không tự dựng lại khi status là failure/error — dựng hỏng thì sửa mã, kích lại vòng vòng chỉ tốn phút.
//
// ⭐ YC-1374 (2026-12-18) — ảnh be/fe chờ test xanh mới gắn `main-` (`ci/promote.mjs`). Lưới thêm cho đỉnh main ĐANG CHỜ TEST (status ảnh
// ghi "chờ … xanh"): test đã xanh mà lượt kích promote bị mất ⇒ kích `build-image` `promote=true`; quá `MIN_AGE_MIN` mà vẫn chưa có
// status test nào ⇒ kích lại workflow test; status test `pending` mà `STALE_TEST_MIN` phút không đổi (lượt xếp hàng bị lượt sau thay,
// bị huỷ giữa chừng) ⇒ kích lại test. Test đỏ ⇒ để yên (sửa mã, không kích vòng vòng).
// ⭐ 27/12/2026 — đỉnh KHÔNG đổi ảnh (docs) che mất commit có ảnh ngay trước nó: lượt test của commit đó mất mà lưới chỉ nhìn đỉnh ⇒ prod
// đứng ~12 giờ. Nay đỉnh không đổi ảnh thì xét tiếp commit gần nhất đã có status ảnh (`base`) theo đúng luật "đang chờ test" ở trên.
// ⚠️ Repo PUBLIC: log chỉ in tên ảnh, sha 7 ký tự, kết luận — không in tên tệp.
import { SOURCE_REPO, STATUS_CONTEXT, touchesImage } from './image-paths.mjs';
import { TEST_CONTEXT, TEST_WORKFLOW } from './promote.mjs';

/** Dấu trong mô tả status ảnh khi đang chờ test (build-image.yml, bước "Gắn main- / chờ test / tự kích test"). */
export const WAITING_MARK = 'xanh mới gắn main-';
/** Status test `pending` không đổi quá chừng này phút ⇒ coi như treo. Lượt test main ~25 phút + chờ lượt trước ≤ 35 phút. */
export const STALE_TEST_MIN = 60;

/** Chờ webhook đường chính bấy nhiêu phút trước khi tự kích — webhook bình thường tới trong vài giây, dựng ảnh ~5–8 phút. */
export const MIN_AGE_MIN = 10;
/** Số commit gần nhất của main lục tìm commit đã có status — quá xa thì để người xem (không tự dựng mù). */
export const LOOKBACK = 30;

/** Commit đã dựng ảnh, đang chờ test xanh: promote, kích lại test hay để yên. */
function waitingDecision({ testState, ageMin, testAgeMin }) {
  if (testState === 'success') return { action: 'promote', reason: 'test_xanh_chua_gan' };
  if (!testState && ageMin >= MIN_AGE_MIN) return { action: 'dispatch_test', reason: 'cho_test_ma_chua_co_test' };
  if (testState === 'pending' && testAgeMin >= STALE_TEST_MIN) return { action: 'dispatch_test', reason: 'test_treo' };
  return { action: 'skip', reason: testState === 'pending' || !testState ? 'dang_cho_test' : 'test_do' };
}

/**
 * Quyết định cho MỘT ảnh — hàm thuần để test.
 * @param {{ tipAgeMin: number, tipHasStatus: boolean, baseFound: boolean, filesSinceBase: string[]|null }} s
 * `target: 'base'` ⇒ làm trên commit gần nhất đã có status ảnh, không phải đỉnh.
 * @returns {{ action: 'dispatch'|'dispatch_test'|'promote'|'skip', reason: string, target?: 'base' }}
 */
export function reconcileDecision(app, s) {
  if (s.tipHasStatus && s.tipWaitingTest) {
    return waitingDecision({ testState: s.tipTestState, ageMin: s.tipAgeMin, testAgeMin: s.tipTestAgeMin });
  }
  if (s.tipHasStatus) return { action: 'skip', reason: 'dinh_da_co_status' };
  if (s.tipAgeMin < MIN_AGE_MIN) return { action: 'skip', reason: 'cho_webhook' };
  if (!s.baseFound) return { action: 'skip', reason: `khong_thay_commit_co_status_trong_${LOOKBACK}` };
  if (!touchesImage(app, s.filesSinceBase) && s.baseWaitingTest) {
    return { ...waitingDecision({ testState: s.baseTestState, ageMin: s.baseAgeMin, testAgeMin: s.baseTestAgeMin }), target: 'base' };
  }
  if (!touchesImage(app, s.filesSinceBase)) return { action: 'skip', reason: 'khong_doi_anh_tu_lan_dung_truoc' };
  return { action: 'dispatch', reason: 'webhook_tre_hoac_mat' };
}

async function gh(token, path, init = {}) {
  const res = await fetch(`https://api.github.com/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
      'user-agent': 's7-builds', ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
  if (!res.ok && res.status !== 204) throw new Error(`${init.method ?? 'GET'} ${path.split('?')[0]} → HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

const statusesOf = async (token, repo, sha) => (await gh(token, `repos/${repo}/commits/${sha}/status?per_page=100`)).statuses ?? [];

/** Tình trạng dựng ảnh + test của một commit, đọc từ danh sách status của nó. */
function commitState(app, commit, statuses, now) {
  const minutesSince = (at) => (now - new Date(at).getTime()) / 60000;
  const image = statuses.find((x) => x.context === STATUS_CONTEXT[app]);
  const testStatus = TEST_CONTEXT[app] ? statuses.find((x) => x.context === TEST_CONTEXT[app]) : null;
  return {
    ageMin: minutesSince(commit.commit.committer.date),
    hasStatus: !!image,
    waitingTest: !!TEST_CONTEXT[app] && image?.state === 'success' && (image.description ?? '').includes(WAITING_MARK),
    testState: testStatus?.state ?? null,
    testAgeMin: testStatus ? minutesSince(testStatus.updated_at) : 0,
  };
}

export async function reconcileApp(token, app, now = Date.now()) {
  const repo = SOURCE_REPO[app];
  const ctx = STATUS_CONTEXT[app];
  const commits = await gh(token, `repos/${repo}/commits?sha=main&per_page=${LOOKBACK}`);
  const tip = commits[0];
  const tipState = commitState(app, tip, await statusesOf(token, repo, tip.sha), now);
  let base = null;
  let baseState = null;
  let filesSinceBase = [];
  if (!tipState.hasStatus && tipState.ageMin >= MIN_AGE_MIN) {
    for (const c of commits.slice(1)) {
      const state = commitState(app, c, await statusesOf(token, repo, c.sha), now);
      if (state.hasStatus) { base = c; baseState = state; break; }
    }
    if (base) {
      const cmp = await gh(token, `repos/${repo}/compare/${base.sha}...${tip.sha}?per_page=300`);
      const files = (cmp.files ?? []).map((f) => f.filename);
      filesSinceBase = files.length >= 300 ? null : files;
    }
  }
  const d = reconcileDecision(app, {
    tipAgeMin: tipState.ageMin, tipHasStatus: tipState.hasStatus, tipWaitingTest: tipState.waitingTest,
    tipTestState: tipState.testState, tipTestAgeMin: tipState.testAgeMin, baseFound: !!base, filesSinceBase,
    baseAgeMin: baseState?.ageMin, baseWaitingTest: baseState?.waitingTest, baseTestState: baseState?.testState, baseTestAgeMin: baseState?.testAgeMin,
  });
  const target = d.target === 'base' ? base : tip;
  console.log(`${app}: đỉnh ${tip.sha.slice(0, 7)} (${Math.round(tipState.ageMin)} phút)${target === tip ? '' : `, xét ${target.sha.slice(0, 7)}`} ⇒ ${d.action} (${d.reason})`);
  // DRY_RUN=1: chỉ in kết luận, không kích dựng / không đặt status — để chạy thử trên máy dev với token thật.
  if (d.action === 'dispatch' && process.env.DRY_RUN !== '1') {
    await gh(token, 'repos/szen7dev/s7-builds/actions/workflows/build-image.yml/dispatches',
      { method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { app, sha: tip.sha, ref_name: 'main' } }) });
    await gh(token, `repos/${repo}/statuses/${tip.sha}`, { method: 'POST', body: JSON.stringify({
      state: 'pending', context: ctx, description: 'Webhook trễ/mất — reconcile tự xếp hàng dựng ảnh',
      target_url: 'https://github.com/szen7dev/s7-builds/actions/workflows/build-image.yml' }) });
  }
  if (d.action === 'promote' && process.env.DRY_RUN !== '1') {
    await gh(token, 'repos/szen7dev/s7-builds/actions/workflows/build-image.yml/dispatches',
      { method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { app, sha: target.sha, ref_name: 'main', promote: 'true' } }) });
  }
  if (d.action === 'dispatch_test' && process.env.DRY_RUN !== '1') {
    await gh(token, `repos/szen7dev/s7-builds/actions/workflows/${TEST_WORKFLOW[app]}/dispatches`,
      { method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { sha: target.sha, key: 'main' } }) });
  }
  return d;
}

if (process.argv[1]?.endsWith('reconcile.mjs')) {
  const token = process.env.GH_TOKEN;
  let failed = false;
  for (const app of ['be', 'fe', 'stt', 'storefront']) {
    try { await reconcileApp(token, app); } catch (e) { failed = true; console.log(`✖ ${app}: ${e.message}`); }
  }
  if (failed) process.exit(1);
}
