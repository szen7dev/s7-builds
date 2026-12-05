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

/** Quyết định ở khung giờ. `affected` = kết quả `worker-deps.mjs --changed` ('yes' | 'no'); giá trị khác (không so được) ⇒ coi như đổi. */
export function windowDecision({ main, worker, affected, runId }) {
  if (!main) return { tag: null, reason: 'khong_co_main' };
  if (worker && worker.sha === main.sha) return { tag: null, reason: 'worker_da_moi' };
  if (affected === 'no') return { tag: null, reason: 'worker_khong_doi' };
  return { tag: `worker-${runId}-${main.sha}`, reason: affected === 'yes' ? 'worker_doi' : 'khong_so_duoc' };
}

/** Quyết định ở lượt gộp thường: chỉ gắn ngay khi chạy tay với `worker_now=true`. */
export function pushWorkerDecision({ affected, workerNow }) {
  if (affected === 'no') return { tagNow: false, reason: 'worker_khong_doi' };
  return workerNow ? { tagNow: true, reason: 'vá_gấp' } : { tagNow: false, reason: 'cho_khung_gio' };
}

// CLI cho workflow: `node worker-window.mjs latest <tiền tố>` đọc JSON `{tags:[…]}` (ghcr tags/list) ở stdin ⇒ in `run sha tag` hoặc rỗng.
//                   `node worker-window.mjs decide <mainSha> <workerSha|-> <affected> <runId>` ⇒ in `tag reason` (tag `-` = không gắn).
const argv1 = process.argv[1] ? process.argv[1].split('\\').join('/') : '';
if (argv1.endsWith('/worker-window.mjs')) {
  const [cmd, ...a] = process.argv.slice(2);
  if (cmd === 'latest') {
    let s = ''; for await (const d of process.stdin) s += d;
    let tags = []; try { tags = JSON.parse(s).tags ?? []; } catch { /* kho lỗi ⇒ rỗng */ }
    const t = latestTag(tags, a[0]);
    process.stdout.write(t ? `${t.run} ${t.sha} ${t.tag}` : '');
  } else if (cmd === 'decide') {
    const d = windowDecision({ main: a[0] && a[0] !== '-' ? { sha: a[0] } : null, worker: a[1] && a[1] !== '-' ? { sha: a[1] } : null, affected: a[2], runId: a[3] });
    process.stdout.write(`${d.tag ?? '-'} ${d.reason}`);
  } else if (cmd === 'push') {
    const d = pushWorkerDecision({ affected: a[0], workerNow: a[1] === 'true' });
    process.stdout.write(`${d.tagNow ? 'yes' : 'no'} ${d.reason}`);
  }
}
