// s7-builds-relay — nhận webhook GitHub từ repo nguồn PRIVATE (s7-be / s7-fe / s7-app) rồi dispatch
// workflow tương ứng ở repo PUBLIC szen7dev/s7-builds (Actions miễn phí).
//
// Vì sao không dùng `trigger.yml` như trixgo-builds: một job trigger dù chỉ 10 giây vẫn bị GitHub làm tròn
// thành 1 phút tính phí trong repo private (~500 sự kiện/tuần ≈ 2.200 phút/tháng, vượt hạn mức miễn phí).
// Webhook thì không tốn phút nào.
//
// Secrets (wrangler secret put): WEBHOOK_SECRET — chuỗi ký webhook, khai giống hệt ở 3 repo nguồn;
// GH_TOKEN — fine-grained PAT (Actions RW trên s7-builds, Commit statuses RW + Contents R trên 3 repo nguồn).

const OWNER = 'szen7dev';
const BUILDS_REPO = `${OWNER}/s7-builds`;

// Bộ lọc paths chép từ `build.yml`/`test.yml` cũ của từng repo — đổi ở đây nếu Dockerfile COPY thêm thư mục.
const BE_IMAGE_PATHS = ['src/', 'scripts/', 'public/', 'templates/', 'integrations/', 'package.json', 'package-lock.json', 'Dockerfile'];
const BE_TEST_PATHS = ['src/', 'scripts/', 'test/', 'package.json', 'package-lock.json'];
// Worker Giọng nói → Văn bản (BR-07-155): ảnh RIÊNG ghcr.io/szen7dev/s7-stt dựng từ s7-be/workers/stt — ảnh API không COPY thư mục này.
const STT_IMAGE_PATHS = ['workers/stt/'];
// Checklist tổng quan dạng mảnh (s7-be CLI-20261101-6d2aa4a6): gộp main đổi mảnh `docs/checklist/` — hoặc đổi thẳng bảng tổng
// (PR kiểu cũ lọt vào, cần nhận nuôi dòng) ⇒ sinh lại `docs/CHECKLIST-TONG-QUAN.md` bằng `checklist-index.yml`.
const BE_CHECKLIST_PATHS = ['docs/checklist/', 'docs/CHECKLIST-TONG-QUAN.md'];
// Commit do chính bot sinh bảng tạo — bỏ qua để không tự kích lại mình (nó đổi đúng tệp nằm trong bộ lọc trên).
const CHECKLIST_BOT_MARK = '[checklist-bot]';
// YC-1377 (s7-fe) — header bảo mật tách ra hai tệp nginx riêng, Dockerfile COPY ⇒ thuộc ảnh.
const FE_IMAGE_PATHS = ['src/', 'public/', 'index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'nginx.conf', 'nginx-security-headers.conf', 'nginx-csp-report-only.conf', 'Dockerfile'];
// LOI-0018 — `ci/image-paths.mjs` (kiểm độ mới trước khi gắn tag `main-`, reconcile) giữ bản sao; `ci/test/freshness.test.mjs` so khớp.
// s7-storefront (YC-1202): Dockerfile COPY `src/` + `themes/` + package*.json + .npmrc.
const SF_IMAGE_PATHS = ['src/', 'themes/', 'package.json', 'package-lock.json', '.npmrc', 'Dockerfile'];
export const RELAY_IMAGE_PATHS = { be: BE_IMAGE_PATHS, fe: FE_IMAGE_PATHS, stt: STT_IMAGE_PATHS, storefront: SF_IMAGE_PATHS };

const PR_ACTIONS = new Set(['opened', 'synchronize', 'reopened', 'ready_for_review']);

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('s7-builds-relay', { status: 200 });

    const body = await request.text();
    if (!(await verifySignature(env.WEBHOOK_SECRET, body, request.headers.get('x-hub-signature-256')))) {
      return json({ error: 'bad signature' }, 401);
    }

    const event = request.headers.get('x-github-event');
    const payload = JSON.parse(body);
    if (event === 'ping') return json({ ok: true, zen: payload.zen });

    // Tệp đổi THẬT của lần push = so `before...after` (API compare). Danh sách tệp theo từng commit trong payload
    // tính cả commit "gộp main vào nhánh" ⇒ PR không đụng `workers/stt/` vẫn kích dựng lại ảnh stt (2026-10-27: dựng
    // thừa + rollout worker giết lượt chép lời đang chạy). Lỗi API ⇒ quay về danh sách theo commit như cũ.
    const files = event === 'push' ? await compareFiles(env, payload) : undefined;
    const jobs = plan(event, payload, files);
    let rerun;
    const repoName = payload.repository?.name;
    if (event === 'push' && payload.ref === 'refs/heads/main' && !payload.deleted && RERUN_PATHS[repoName]) {
      const prs = await openPrs(env, payload.repository.full_name, repoName === 's7-be');
      const reruns = rerunPlan(payload.repository, files === undefined ? changedFiles(payload) : files, prs, payload.after);
      rerun = { open: prs.length, jobs: reruns.length, ...(prs.error ? { error: prs.error } : {}) };
      jobs.push(...reruns);
    }
    const results = [];
    for (const job of jobs) results.push(await dispatch(env, job));
    // GitHub ghi lại thân trả lời ở mục "Recent Deliveries" của webhook — xem ở đó khi cần soi.
    const failed = results.some((r) => !r.ok);
    return json({ event, jobs: results, ...(rerun ? { rerun } : {}) }, failed ? 502 : 200);
  },
};

// Quyết định chạy gì cho một sự kiện. Trả về danh sách { workflow, inputs, repo, sha, context }.
export function plan(event, p, files = undefined) {
  const repoName = p.repository?.name;
  const jobs = [];

  if (event === 'push') {
    if (p.ref !== 'refs/heads/main' || p.deleted || /^0+$/.test(p.after || '')) return jobs;
    const sha = p.after;
    if (files === undefined) files = changedFiles(p);
    const touches = (paths) => files === null || files.some((f) => paths.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x)));

    if (repoName === 's7-be') {
      if (touches(BE_IMAGE_PATHS)) jobs.push({ workflow: 'build-image.yml', repo: repoName, sha, context: 's7-builds/image', inputs: { app: 'be', sha, ref_name: 'main' } });
      if (touches(STT_IMAGE_PATHS)) jobs.push({ workflow: 'build-image.yml', repo: repoName, sha, context: 's7-builds/image-stt', inputs: { app: 'stt', sha, ref_name: 'main' } });
      if (touches(BE_TEST_PATHS)) jobs.push({ workflow: 'test-be.yml', repo: repoName, sha, context: 's7-builds/test', inputs: { sha, key: 'main' } });
      if (touches(BE_CHECKLIST_PATHS) && !String(p.head_commit?.message ?? '').includes(CHECKLIST_BOT_MARK)) {
        jobs.push({ workflow: 'checklist-index.yml', repo: repoName, sha, context: 's7-builds/checklist-index', inputs: { sha } });
      }
    } else if (repoName === 's7-fe') {
      if (touches(FE_IMAGE_PATHS)) jobs.push({ workflow: 'build-image.yml', repo: repoName, sha, context: 's7-builds/image', inputs: { app: 'fe', sha, ref_name: 'main' } });
    } else if (repoName === 's7-storefront') {
      if (touches(SF_IMAGE_PATHS)) jobs.push({ workflow: 'build-image.yml', repo: repoName, sha, context: 's7-builds/image', inputs: { app: 'storefront', sha, ref_name: 'main' } });
    } else if (repoName === 's7-app') {
      jobs.push({ workflow: 'ci-app.yml', repo: repoName, sha, context: 's7-builds/ci', inputs: { sha, key: 'main' } });
    }
    return jobs;
  }

  if (event === 'pull_request') {
    const pr = p.pull_request;
    if (!PR_ACTIONS.has(p.action) || pr?.state !== 'open') return jobs;
    // Chỉ PR nội bộ (repo private, không có fork) — chặn phòng hờ nếu sau này có fork.
    if (pr.head?.repo?.full_name !== p.repository?.full_name) return jobs;
    jobs.push(...prJobs(repoName, pr));
  }
  return jobs;
}

// Job CI của một PR — dùng chung cho sự kiện PR và lần chạy lại khi main đổi (`rerunPlan`).
function prJobs(repoName, pr) {
  const sha = pr.head.sha;
  const key = `pr-${pr.number}`;
  if (repoName === 's7-be') return [{ workflow: 'test-be.yml', repo: repoName, sha, context: 's7-builds/test', inputs: { sha, base: pr.base.ref, key } }];
  // YC-1289: gate (gồm cổng cóc cách YC-1286) + build kiểm kiểu/trần bundle cho mọi PR FE.
  if (repoName === 's7-fe') return [{ workflow: 'ci-fe.yml', repo: repoName, sha, context: 's7-builds/ci', inputs: { sha, key } }];
  if (repoName === 's7-app') return [{ workflow: 'ci-app.yml', repo: repoName, sha, context: 's7-builds/ci', inputs: { sha, key } }];
  return [];
}

// YC-1303 (13/12/2026) — main đổi ⇒ chạy lại CI các PR đang mở. Status xanh của PR được tính trên main LÚC ĐÓ; main
// chạy tiếp thì xanh ấy cũ đi mà vẫn đứng nguyên. Sự cố: s7-fe#2541 xanh 14:39 trên main cũ, #2540 gộp trước, gộp #2541
// 17:53 ⇒ main FE không build (trùng biến `chatMinutes`), kẹt deploy 4 commit ~25 phút. Git ghép êm — không xung đột chữ.
// Chạy lại thì job PR ghép main mới (ci/lib.sh `merge_main`) ⇒ status về pending rồi đỏ trước khi ai kịp gộp.
// FE: MỌI PR (lỗi kiểu nằm ở tệp khác vẫn vỡ; một lượt ~2,5 phút). BE: chỉ PR trùng tệp — một lượt ~10 phút × 5 máy,
// BE không có kiểm kiểu nên PR không trùng tệp hiếm khi vỡ vì main đổi. s7-app: chưa làm (ít PR).
export const MAX_RERUN = 10; // Worker free: 50 lời gọi con/yêu cầu; mỗi PR ≤ 3 (tệp + dispatch + status).
const RERUN_PATHS = { 's7-fe': [...FE_IMAGE_PATHS, 'scripts/'], 's7-be': BE_TEST_PATHS };
export function rerunPlan(repository, mainFiles, prs, mainSha) {
  const repoName = repository?.name;
  const paths = RERUN_PATHS[repoName];
  if (!paths) return [];
  const hit = (f) => paths.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x));
  const relevant = mainFiles === null ? null : (mainFiles ?? []).filter(hit);
  if (relevant && relevant.length === 0) return [];
  const jobs = [];
  for (const pr of prs) {
    if (jobs.length >= MAX_RERUN) break;
    if (pr.draft || pr.base?.ref !== 'main' || pr.head?.repo?.full_name !== repository.full_name) continue;
    if (repoName === 's7-be' && relevant && pr.files && !pr.files.some((f) => relevant.includes(f))) continue;
    for (const j of prJobs(repoName, pr)) jobs.push({ ...j, description: `main vừa đổi (${String(mainSha).slice(0, 7)}) — chạy lại CI trên bản ghép main mới` });
  }
  return jobs;
}

// PR đang mở nhắm main (mới cập nhật trước). BE kèm danh sách tệp để lọc trùng; lỗi/quá 100 tệp ⇒ files null (coi như trùng).
export async function openPrs(env, repo, withFiles, fetchImpl = fetch) {
  const get = (path) => fetchImpl(`https://api.github.com/${path}`, { headers: ghHeaders(env) });
  const res = await get(`repos/${repo}/pulls?state=open&base=main&sort=updated&direction=desc&per_page=${MAX_RERUN}`);
  // Lỗi ⇒ mảng rỗng KÈM `.error` để fetch() ghi vào thân trả lời webhook (Recent Deliveries) — không im lặng.
  if (!res.ok) return Object.assign([], { error: `HTTP ${res.status}` });
  const prs = await res.json();
  if (withFiles) {
    for (const pr of prs) {
      try {
        const r = await get(`repos/${repo}/pulls/${pr.number}/files?per_page=100`);
        const list = r.ok ? (await r.json()).map((f) => f.filename) : null;
        pr.files = list && list.length < 100 ? list : null;
      } catch { pr.files = null; }
    }
  }
  return prs;
}

function ghHeaders(env) {
  return {
    authorization: `Bearer ${env.GH_TOKEN}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 's7-builds-relay',
  };
}

// Tệp đổi trong một lần push. null = không chắc (không có danh sách commit) → coi như đổi tất cả, thà build thừa
// còn hơn để prod lặng lẽ chạy bản cũ.
function changedFiles(p) {
  const commits = p.commits || [];
  if (commits.length === 0 || p.forced) return null;
  const files = new Set();
  for (const c of commits) for (const f of [...(c.added || []), ...(c.modified || []), ...(c.removed || [])]) files.add(f);
  return [...files];
}

// Tệp đổi giữa `before` và `after` của lần push. undefined = không lấy được (dùng payload); null = không chắc
// (push đầu tiên của nhánh, hoặc API cắt ở 300 tệp) ⇒ coi như đổi tất cả.
export async function compareFiles(env, p, fetchImpl = fetch) {
  const repo = p.repository?.full_name;
  if (!repo || !p.before || !p.after || /^0+$/.test(p.before) || p.ref !== 'refs/heads/main') return undefined;
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/compare/${p.before}...${p.after}?per_page=300`, {
      headers: {
        authorization: `Bearer ${env.GH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 's7-builds-relay',
      },
    });
    if (!res.ok) return undefined;
    const data = await res.json();
    const files = (data.files || []).map((f) => f.filename);
    return files.length >= 300 ? null : files;
  } catch {
    return undefined;
  }
}

async function dispatch(env, job) {
  const res = await gh(env, `repos/${BUILDS_REPO}/actions/workflows/${job.workflow}/dispatches`, { ref: 'main', inputs: job.inputs });
  const ok = res.status === 204;
  // Đặt status ngay trên commit nguồn: dispatch lỗi thì commit hiện ❌ thay vì im lặng.
  await gh(env, `repos/${OWNER}/${job.repo}/statuses/${job.sha}`, {
    state: ok ? 'pending' : 'error',
    context: job.context,
    description: ok ? (job.description ?? 'Đã xếp hàng ở s7-builds') : `Không kích được s7-builds (HTTP ${res.status})`,
    target_url: `https://github.com/${BUILDS_REPO}/actions/workflows/${job.workflow}`,
  });
  return { workflow: job.workflow, inputs: job.inputs, ok, status: res.status, error: ok ? undefined : await res.text() };
}

function gh(env, path, data) {
  return fetch(`https://api.github.com/${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.GH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 's7-builds-relay',
      'content-type': 'application/json',
    },
    body: JSON.stringify(data),
  });
}

async function verifySignature(secret, body, header) {
  if (!secret || !header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  const got = header.slice(7);
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}
