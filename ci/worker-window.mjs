// ⭐ KHUNG CẬP NHẬT WORKER CHAT (2026-12-05, chủ dự án chốt "gom theo khung giờ").
//
// Sự cố đo được sáng 05/12: worker Zalo/Telegram/WhatsApp khởi động lại 5 lần trong 4 giờ (07:37, 09:03, 09:55, 10:51, 11:07) dù đã có lọc
// "chỉ khởi động lại khi mã worker đổi" (s7-be `scripts/worker-deps.mjs`). Lý do: bao đóng import của worker chiếm gần 1/3 mã nguồn (kéo qua
// các phân hệ nghiệp vụ dùng chung) ⇒ gần như lượt gộp nào cũng "đụng worker". Mỗi lần khởi động lại: kết nối lại phiên Zalo 1–2 phút + một
// đợt dồn lệnh lên CSDL ngay sau khi khởi động.
//
// Luật mới:
//   · Lượt gộp thường (`build-image.yml`, push main) KHÔNG gắn tag `worker-*` nữa, chỉ ghi "worker đổi — chờ khung giờ" vào status.
//   · `worker-window.yml` chạy 2 khung vắng mỗi ngày (12:15 và 22:00 giờ VN): worker đang chạy khác commit API và mã worker có đổi kể từ đó
//     ⇒ gắn tag `worker-<run>-<sha>` cho CHÍNH ảnh `main-*` mới nhất (không dựng lại) ⇒ ImageUpdater đưa vào các Deployment worker.
//   · Vá gấp: chạy tay `worker-window.yml`, hoặc `build-image.yml` với `worker_now=true`.
// Đánh đổi chủ dự án đã chấp nhận: worker có thể chạy bản cũ hơn API tới ~10 giờ (trước đây cũng đã lệch, chỉ ngắn hơn).

/** Tag `<tiền tố>-<run>-<sha7>` có run lớn nhất (so theo SỐ) — `null` nếu không có. */
export function latestTag(tags, prefix) {
  const re = new RegExp(`^${prefix}-(\\d+)-([0-9a-f]{7})$`);
  let best = null;
  for (const t of tags ?? []) {
    const m = re.exec(t);
    if (!m) continue;
    const run = Number(m[1]);
    if (!best || run > best.run) best = { run, sha: m[2], tag: t };
  }
  return best;
}

/* ⭐ SỰ CỐ 05/12/2026 13:03 (lượt chạy tay đầu tiên) — `tags/list?n=10000` của ghcr trả danh sách BỊ CẮT (kho s7-be quá nhiều tag, trả theo
   thứ tự chữ) ⇒ "main mới nhất" ra bản CŨ `c129e27` (run 39964884297) ⇒ nhánh "không so được ⇒ coi như đổi" gắn `worker-*` trỏ bản cũ ⇒
   ImageUpdater đưa worker Chat LÙI về bản cũ 13:06–13:10 (đè bằng build-image `worker_now`). Vá ba lớp:
     · `listAllTags` đi hết các trang theo `Link: rel="next"`; trang lỗi ⇒ ném lỗi, không trả danh sách thiếu;
     · ảnh main có run NHỎ hơn worker đang chạy ⇒ không gắn, báo lỗi (worker không bao giờ được lùi);
     · không so được mã worker ⇒ KHÔNG gắn, báo lỗi (trước: coi như đổi — chính nhánh này đã gắn bản cũ). Vá gấp vẫn có `worker_now`. */

/** Mọi tag của kho ghcr `<chủ>/<tên>` (đi hết các trang). `token` = bearer đọc kho. Trang lỗi ⇒ ném lỗi. */
export async function listAllTags(repo, token, fetchImpl = fetch) {
  const out = [];
  let url = `https://ghcr.io/v2/${repo}/tags/list?n=1000`;
  for (let page = 0; url; page += 1) {
    if (page >= 500) throw new Error('quá nhiều trang tag');
    const r = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`ghcr tags/list lỗi ${r.status}`);
    out.push(...((await r.json()).tags ?? []));
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(r.headers.get('link') ?? '');
    url = m ? new URL(m[1], 'https://ghcr.io').href : null;
  }
  return out;
}

/** Quyết định ở khung giờ. `affected` = kết quả `worker-deps.mjs --changed` ('yes' | 'no'); giá trị khác = không so được ⇒ không gắn, báo lỗi. */
export function windowDecision({ main, worker, affected, runId }) {
  if (!main) return { tag: null, reason: 'khong_co_main' };
  if (worker && worker.sha === main.sha) return { tag: null, reason: 'worker_da_moi' };
  if (worker && Number(main.run) < Number(worker.run)) return { tag: null, reason: 'main_cu_hon_worker', fail: true };
  if (affected === 'no') return { tag: null, reason: 'worker_khong_doi' };
  if (affected !== 'yes') return { tag: null, reason: 'khong_so_duoc', fail: true };
  return { tag: `worker-${runId}-${main.sha}`, reason: 'worker_doi' };
}

/** Quyết định ở lượt gộp thường: chỉ gắn ngay khi chạy tay với `worker_now=true`. */
export function pushWorkerDecision({ affected, workerNow }) {
  if (affected === 'no') return { tagNow: false, reason: 'worker_khong_doi' };
  return workerNow ? { tagNow: true, reason: 'vá_gấp' } : { tagNow: false, reason: 'cho_khung_gio' };
}

// CLI cho workflow:
//   `node worker-window.mjs latest <tiền tố> <kho ghcr>` (env REG_PAT) ⇒ in `run sha tag` của tag mới nhất, rỗng nếu kho không có; lỗi ⇒ thoát 1.
//   `node worker-window.mjs decide <mainRun> <mainSha> <workerRun> <workerSha> <affected> <runId>` (`-` = không có) ⇒ in `tag reason fail`.
//   `node worker-window.mjs push <affected> <worker_now>` ⇒ in `yes|no reason`.
const argv1 = process.argv[1] ? process.argv[1].split('\\').join('/') : '';
if (argv1.endsWith('/worker-window.mjs')) {
  const [cmd, ...a] = process.argv.slice(2);
  const opt = (v) => (v && v !== '-' ? v : null);
  if (cmd === 'latest') {
    try {
      const auth = Buffer.from(`x:${process.env.REG_PAT ?? ''}`).toString('base64');
      const tr = await fetch(`https://ghcr.io/token?scope=repository:${a[1]}:pull`, { headers: { Authorization: `Basic ${auth}` } });
      if (!tr.ok) throw new Error(`ghcr token lỗi ${tr.status}`);
      const t = latestTag(await listAllTags(a[1], (await tr.json()).token), a[0]);
      process.stdout.write(t ? `${t.run} ${t.sha} ${t.tag}` : '');
    } catch (e) { console.error(`không tra được tag ${a[0]}: ${e.message}`); process.exit(1); }
  } else if (cmd === 'decide') {
    const d = windowDecision({ main: opt(a[1]) ? { run: a[0], sha: a[1] } : null, worker: opt(a[3]) ? { run: a[2], sha: a[3] } : null, affected: a[4], runId: a[5] });
    process.stdout.write(`${d.tag ?? '-'} ${d.reason} ${d.fail ? 'fail' : 'ok'}`);
  } else if (cmd === 'push') {
    const d = pushWorkerDecision({ affected: a[0], workerNow: a[1] === 'true' });
    process.stdout.write(`${d.tagNow ? 'yes' : 'no'} ${d.reason}`);
  }
}
