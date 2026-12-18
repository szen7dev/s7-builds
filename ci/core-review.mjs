// CỔNG MỀM "LÕI TIỀN" (s7-be YC-1373, 18/12/2026 — chủ dự án chốt "Giữ GitHub Free, cổng mềm").
//
// Vì sao: agent gộp PR s7-be khi `s7-builds/test` xanh — kể cả PR sửa sổ cái, giá vốn, quỹ, công nợ, lương. Test xanh không bắt được sai
// nghiệp vụ kế toán mà test chưa mô tả. 30 ngày tới 18/12 có 55 commit main chạm các đường dưới đây (~1,8/ngày).
//
// Vì sao không dùng Approve / bảo vệ nhánh: (1) bảo vệ nhánh + review bắt buộc trên repo private cần GitHub Pro/Team; (2) mọi PR do
// `szen7dev` mở — cũng là tài khoản duy nhất của repo — mà GitHub KHÔNG cho tác giả tự Approve PR của mình. Nên duyệt = NHÃN.
//
// Luật (status `s7-builds/core-review` trên commit đầu PR, `reconcile.yml` 10 phút/lần):
//   · PR không chạm lõi tiền ⇒ success "Không chạm lõi tiền".
//   · PR chạm lõi tiền, chưa có nhãn `core-approved` ⇒ pending "Chạm lõi tiền (…) — chờ chủ dự án gắn nhãn core-approved".
//   · Có nhãn ⇒ success "Chủ dự án đã duyệt lõi tiền (nhãn core-approved)". Muốn duyệt lại sau khi PR đổi ⇒ gỡ nhãn.
//   · Không lấy được danh sách tệp (lỗi / quá 3.000 tệp) ⇒ coi như CHẠM (phía an toàn).
// Agent KHÔNG gộp khi status này khác success, và KHÔNG tự gắn nhãn (luật ở s7-be CLAUDE.md, mục YC-1303/YC-1373). "Mềm" vì GitHub
// không chặn nút Merge — cổng dựa vào luật agent + status đỏ/vàng để người thấy.
//
// ⚠️ Repo PUBLIC: log chỉ in số PR + kết luận. Tên phân hệ chỉ đi vào mô tả status (commit private).

/** Đường dẫn lõi tiền của s7-be: kết thúc bằng `/` = cả thư mục; còn lại = tiền tố tên tệp. */
export const CORE_PATHS = [
  'src/modules/acc/', // sổ cái, bút toán, báo cáo tài chính, khoá sổ
  'src/modules/cash/', // quỹ, tiền gửi
  'src/modules/party/', // đối tượng công nợ
  'src/modules/posting/', // máy hạch toán
  'src/modules/payroll/payroll-run', // chạy bảng lương
  'src/modules/payroll/payroll-posting-formula', // hạch toán lương
  'src/modules/store/stock-', // tồn kho, sổ kho, lô, giá vốn
  'src/modules/store/inventory-', // chứng từ kho, bỏ ghi sổ
  'src/modules/store/period-costing', // tính giá vốn kỳ
  'src/modules/store/opening-stock', // tồn đầu kỳ
  'src/modules/store/dealer-cost-', // giá vốn đại lý
];

export const APPROVAL_LABEL = 'core-approved';
export const CONTEXT = 's7-builds/core-review';
/** API `pulls/<n>/files` trả tối đa 3.000 tệp. */
export const MAX_FILES = 3000;

/** Tệp thuộc lõi tiền không. */
export function isCorePath(file) {
  return CORE_PATHS.some((p) => file.startsWith(p));
}

/** Tên phân hệ ngắn để ghi status: `src/modules/store/stock-x.js` ⇒ `store`. */
function moduleOf(file) {
  return file.split('/')[2] ?? file;
}

/**
 * Hàm thuần — status cho một PR.
 * @param {{ files: string[]|null, labels: string[] }} pr  files null = không lấy đủ danh sách tệp
 * @returns {{ state: 'success'|'pending', description: string }}
 */
export function coreReviewDecision({ files, labels }) {
  const approved = (labels ?? []).includes(APPROVAL_LABEL);
  let what;
  if (files === null) what = 'không lấy đủ danh sách tệp';
  else {
    const core = files.filter(isCorePath);
    if (core.length === 0) return { state: 'success', description: 'Không chạm lõi tiền' };
    what = `${core.length} tệp: ${[...new Set(core.map(moduleOf))].join(', ')}`;
  }
  if (approved) return { state: 'success', description: `Chủ dự án đã duyệt lõi tiền (nhãn ${APPROVAL_LABEL}) — ${what}`.slice(0, 140) };
  return { state: 'pending', description: `Chạm lõi tiền (${what}) — chờ chủ dự án gắn nhãn ${APPROVAL_LABEL}`.slice(0, 140) };
}

async function gh(token, path, init = {}) {
  const res = await fetch(`https://api.github.com/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
      'user-agent': 's7-builds', ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path.split('?')[0]} → HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

/** Mọi tệp của PR (đi hết trang). Chạm trần `MAX_FILES` ⇒ null (không chắc đủ). */
async function prFiles(token, repo, number) {
  const out = [];
  for (let page = 1; page <= MAX_FILES / 100; page += 1) {
    const batch = await gh(token, `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    out.push(...batch.map((f) => f.filename));
    if (batch.length < 100) return out;
  }
  return null;
}

/** Đặt status cho mọi PR mở của s7-be nhắm main. Chỉ gửi khi khác status đang có (khỏi spam lịch sử status). */
export async function reviewOpenPulls(token, repo = 'szen7dev/s7-be') {
  let pulls;
  try { pulls = await gh(token, `repos/${repo}/pulls?state=open&base=main&per_page=100`); } catch (e) {
    // 403 ⇒ PAT `SRC_TOKEN` thiếu quyền "Pull requests: Read" trên s7-be (README, bảng bí mật).
    throw new Error(`${e.message}${/403/.test(e.message) ? ' — SRC_TOKEN thiếu quyền Pull requests: Read trên s7-be' : ''}`);
  }
  let failed = 0;
  for (const pr of pulls) {
    try {
      let files;
      try { files = await prFiles(token, repo, pr.number); } catch { files = null; }
      const d = coreReviewDecision({ files, labels: pr.labels.map((l) => l.name) });
      const cur = ((await gh(token, `repos/${repo}/commits/${pr.head.sha}/status?per_page=100`)).statuses ?? [])
        .find((s) => s.context === CONTEXT);
      const same = cur && cur.state === d.state && cur.description === d.description;
      console.log(`#${pr.number} ${pr.head.sha.slice(0, 7)} ⇒ ${d.state}${same ? ' (không đổi)' : ''}`);
      if (!same && process.env.DRY_RUN !== '1') {
        await gh(token, `repos/${repo}/statuses/${pr.head.sha}`, { method: 'POST', body: JSON.stringify({
          state: d.state, context: CONTEXT, description: d.description,
          target_url: `https://github.com/${repo}/pull/${pr.number}` }) });
      }
    } catch (e) { failed += 1; console.log(`✖ #${pr.number}: ${e.message}`); }
  }
  return failed;
}

const argv1 = process.argv[1] ? process.argv[1].split('\\').join('/') : '';
if (argv1.endsWith('/core-review.mjs')) {
  try {
    if (await reviewOpenPulls(process.env.GH_TOKEN)) process.exit(1);
  } catch (e) { console.log(`✖ core-review: ${e.message}`); process.exit(1); }
}
