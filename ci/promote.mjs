// GẮN `main-` CHỈ KHI TEST XANH TRÊN ĐÚNG SHA (s7-be YC-1374, 18/12/2026 — chủ dự án chốt "Chờ test xanh").
//
// ⭐ Đo 18/12 (rà soát YC-1369): trong 9 commit main s7-be gần nhất được gắn `main-`, 4 commit ĐỎ `s7-builds/test` (7a36be0, db96902,
// 47a38e7, 777cda6) và 1 commit test chưa từng chạy xong (f01e712) — cả 5 vẫn "Đã đẩy main-…" ⇒ lên prod. Nguyên nhân: relay kích
// `build-image` (vài phút) và `test-be` (~24 phút) SONG SONG, ảnh gắn `main-` ngay khi dựng xong — test chưa chạy tới đâu.
//
// Luật mới cho ảnh `be` (status `s7-builds/test`) và `fe` (status `s7-builds/ci`) — `stt`/`storefront` chưa có bộ test, giữ luật cũ:
//   · `build-image` dựng + đẩy `sha-<run>-<sha7>` như trước, rồi hỏi `decide`:
//       test xanh ⇒ gắn ngay · đang chạy ⇒ ghi "chờ test" · chưa ai kích test ⇒ tự kích (key `main`) rồi chờ · đỏ ⇒ KHÔNG gắn.
//   · `test-be` / `ci-fe` (key `main`) xanh ⇒ kích `build-image` `promote=true`: KHÔNG dựng lại, lấy ảnh `sha-…` của đúng commit, hỏi lại
//     `decide`, gắn `main-<run của lượt promote>-<sha7>`.
//   · `reconcile` (10 phút) là lưới an toàn: đỉnh main đang "chờ test" mà test đã xanh ⇒ kích promote.
//   · `force=true` (vá gấp) ⇒ luật cũ `freshness.mjs`, không chờ test — ghi rõ "BỎ QUA chờ test" ở status.
//
// ⭐ "CHỈ TIẾN, KHÔNG LÙI" thay cho "chỉ commit mới nhất": main gộp ~30 lần/ngày, test ~24 phút ⇒ lúc test của X xanh thì main gần như
// luôn đã có commit mới hơn đổi ảnh. Giữ luật cũ (chỉ gắn đỉnh) thì lúc gộp dồn KHÔNG commit nào được gắn ⇒ prod đứng yên hàng giờ.
// Nay: X xanh được gắn nếu X MỚI HƠN commit đang chạy (commit của tag `main-` mới nhất là tổ tiên của X). Không bao giờ lùi (LOI-0018):
// X cũ hơn / rẽ nhánh so với bản đang chạy ⇒ không gắn. Tag dùng run_id của CHÍNH lượt gắn (tăng theo thời gian) ⇒ ImageUpdater
// (`alphabetical`) luôn chọn bản gắn sau cùng = bản mới nhất đã xanh.
//
// ⚠️ Repo PUBLIC: chỉ in kết luận + mã lý do + sha 7 ký tự.
import { SOURCE_REPO } from './image-paths.mjs';
import { listAllTags, latestTag } from './worker-window.mjs';

/** Context status test gác `main-` của từng ảnh; ảnh không có ở đây ⇒ không chờ test (luật cũ). */
export const TEST_CONTEXT = { be: 's7-builds/test', fe: 's7-builds/ci' };
/** Workflow test tự kích khi commit main chưa có status test (relay chỉ kích test-be theo đường dẫn; ci-fe vốn chỉ chạy PR). */
export const TEST_WORKFLOW = { be: 'test-be.yml', fe: 'ci-fe.yml' };

/**
 * Hàm thuần — quyết định cho commit X.
 * @param {object} s
 * @param {boolean} s.onMain        X nằm trên main (compare X...main = identical | ahead)
 * @param {string|null} s.testState state status test MỚI NHẤT trên X (success|failure|error|pending) — null: chưa ai kích
 * @param {string|null} s.deployed  quan hệ X so với commit của tag `main-` mới nhất: compare <đang chạy>...X =
 *                                  ahead (X mới hơn) | identical | behind | diverged — null: kho chưa có tag main- nào
 * @returns {{ action: 'tag'|'wait'|'dispatch_test'|'skip', reason: string }}
 */
export function promoteDecision({ onMain, testState, deployed }) {
  if (!onMain) return { action: 'skip', reason: 'khong_tren_main' };
  if (testState === null || testState === undefined) return { action: 'dispatch_test', reason: 'chua_co_test' };
  if (testState === 'pending') return { action: 'wait', reason: 'cho_test' };
  if (testState !== 'success') return { action: 'skip', reason: 'test_do' };
  if (deployed === 'identical') return { action: 'skip', reason: 'da_la_ban_dang_chay' };
  if (deployed === 'behind' || deployed === 'diverged') return { action: 'skip', reason: 'cu_hon_ban_dang_chay' };
  if (deployed === 'ahead' || deployed === null) return { action: 'tag', reason: deployed ? 'moi_hon_ban_dang_chay' : 'kho_chua_co_main' };
  return { action: 'skip', reason: 'khong_ro_quan_he' };
}

/** Tag `sha-<run>-<sha7>` mới nhất của đúng commit (lượt dựng gần nhất) — null nếu chưa dựng. */
export function shaTagOf(tags, sha7) {
  return latestTag((tags ?? []).filter((t) => t.endsWith(`-${sha7}`)), 'sha');
}

async function gh(token, path) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(`https://api.github.com/${path}`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 's7-builds' },
      });
      if (res.ok) return await res.json();
      if (res.status === 404 || res.status === 422) return null;
      throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (i >= 3) throw new Error(`${path.split('?')[0]}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
    }
  }
}

async function ghcrTags(imageRepo, pat) {
  const auth = Buffer.from(`x:${pat ?? ''}`).toString('base64');
  const tr = await fetch(`https://ghcr.io/token?scope=repository:${imageRepo}:pull`, { headers: { Authorization: `Basic ${auth}` } });
  if (!tr.ok) throw new Error(`ghcr token lỗi ${tr.status}`);
  return listAllTags(imageRepo, (await tr.json()).token);
}

/** Gom dữ kiện từ GitHub + ghcr rồi quyết định. Lỗi API ⇒ ném (bước gọi báo ❌ — không đoán: gắn bừa có thể lùi prod). */
export async function gatherAndDecide({ app, sha, token, pat }) {
  const repo = SOURCE_REPO[app];
  const ctx = TEST_CONTEXT[app];
  const onMainCmp = await gh(token, `repos/${repo}/compare/${sha}...main?per_page=1`);
  const onMain = ['identical', 'ahead'].includes(onMainCmp?.status);
  const st = await gh(token, `repos/${repo}/commits/${sha}/status?per_page=100`);
  const testState = (st?.statuses ?? []).find((x) => x.context === ctx)?.state ?? null; // API trả status mới nhất trước
  const tags = await ghcrTags(`szen7dev/s7-${app}`, pat);
  const current = latestTag(tags, 'main');
  let deployed = null;
  if (current) {
    const cmp = await gh(token, `repos/${repo}/compare/${current.sha}...${sha}?per_page=1`);
    if (!cmp) throw new Error(`không so được với bản đang chạy ${current.sha}`);
    deployed = cmp.status;
  }
  const shaTag = shaTagOf(tags, sha.slice(0, 7));
  return { ...promoteDecision({ onMain, testState, deployed }), testState, current: current?.sha ?? null, shaTag: shaTag?.tag ?? null };
}

// CLI: `node promote.mjs decide` — env APP, SRC_SHA, GH_TOKEN (đọc repo nguồn), REG_PAT (đọc ghcr) ⇒ ghi action/reason/sha_tag/current
// vào $GITHUB_OUTPUT. Lỗi ⇒ thoát 1.
const argv1 = process.argv[1] ? process.argv[1].split('\\').join('/') : '';
if (argv1.endsWith('/promote.mjs') && process.argv[2] === 'decide') {
  const { APP, SRC_SHA, GH_TOKEN, REG_PAT, GITHUB_OUTPUT } = process.env;
  try {
    const d = await gatherAndDecide({ app: APP, sha: SRC_SHA, token: GH_TOKEN, pat: REG_PAT });
    const out = `action=${d.action}\nreason=${d.reason}\nsha_tag=${d.shaTag ?? ''}\ncurrent=${d.current ?? ''}\n`;
    if (GITHUB_OUTPUT) (await import('node:fs')).appendFileSync(GITHUB_OUTPUT, out); else process.stdout.write(out);
    console.log(`promote ${APP} ${SRC_SHA.slice(0, 7)}: test=${d.testState ?? '-'} · đang chạy ${d.current ?? '-'} ⇒ ${d.action} (${d.reason})`);
  } catch (e) {
    console.log(`✖ không quyết được: ${e.message}`);
    process.exit(1);
  }
}
