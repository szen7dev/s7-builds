# s7-builds

Repo **public** dựng/kiểm tra cho các repo private `s7-be`, `s7-fe`, `s7-app`, `s7-storefront` — chạy GitHub Actions miễn phí,
repo nguồn không tốn phút nào.

```
push/PR ở repo nguồn ──webhook──► Cloudflare Worker `s7-builds-relay` (relay/)
        kiểm chữ ký HMAC, lọc nhánh main + paths ──► status "pending" trên commit + workflow_dispatch
s7-builds: build-image (be|fe|storefront) → ghcr.io/szen7dev/s7-<app>:main-<run_id>-<sha7>
           test-be (5 job song song: gate + test chia 4 phần `--test-shard`, trần 30 phút/phần; job ket-qua gom
           ⇒ một status s7-builds/test; phần đỏ/quá giờ thêm status s7-builds/test-<phần> mang tên tệp đỏ) · ci-app (typecheck/lint/test)
           checklist-index (s7-be: sinh lại docs/CHECKLIST-TONG-QUAN.md từ docs/checklist/ sau khi gộp main)
           ──► status s7-builds/{image,test,checklist,checklist-index,ci,secrets} gửi về đúng commit nguồn
ImageUpdater (s7-kubernetes-prod) nhận tag mới → ArgoCD rollout — phía GitOps không đổi gì.
build-image (main) đẩy `sha-<run>-<sha7>` trước, `ci/freshness.mjs` so với main: chỉ khi sau commit không còn commit nào
           đổi tệp của ảnh mới gắn `main-<run>-<sha7>` + `latest` (LOI-0018: webhook trễ từng làm prod LÙI bản)
           ⭐ YC-1374 (18/12/2026) — ảnh be/fe: `main-` CHỈ gắn khi status test (`s7-builds/test` / `s7-builds/ci`) XANH trên đúng
           sha. Chưa xanh ⇒ status ảnh "chờ … xanh mới gắn main-"; test-be/ci-fe (key `main`) xanh ⇒ kích build-image
           `promote=true` (không dựng lại) ⇒ gắn nếu commit MỚI HƠN bản đang chạy (chỉ tiến, không lùi). Commit main chưa có test
           ⇒ build-image tự kích (ci-fe trên main chỉ chạy theo đường này). Vá gấp: `-f force=true` ⇒ luật cũ, bỏ qua chờ test.
           Luật + lý do: `ci/promote.mjs`.
reconcile (10 phút/lần): đỉnh main quá 10 phút chưa có status dựng ảnh mà có tệp ảnh đổi ⇒ tự kích build-image
           (webhook trễ/mất). Lượt trùng sau đó bị job `check` của build-image bỏ qua (`-f force=true` để ép dựng lại).
           Đỉnh đang chờ test: test xanh mà chưa gắn ⇒ kích promote; chưa có test / test treo pending quá 60 phút ⇒ kích lại test.
           Đỉnh không đổi ảnh (chỉ docs) ⇒ xét cùng luật đó cho commit gần nhất đã có status ảnh (27/12/2026: prod đứng ~12 giờ).
           ⭐ YC-1373 (18/12/2026): cùng lượt đó đặt status `s7-builds/core-review` trên mọi PR mở của s7-be — PR chạm lõi tiền
           (acc, cash, party, posting, kho/giá vốn của store, chạy + hạch toán lương) ⇒ pending tới khi chủ dự án gắn nhãn
           `core-approved`. Agent không gộp khi status này khác success. Luật + danh sách đường dẫn: `ci/core-review.mjs`.
cleanup: xoá run xanh ngay, run đỏ/huỷ xoá lúc 00:00 (lớp phụ — log đã không chứa mã private).
worker-window (12:15 và 22:00 giờ VN, từ 05/12/2026): worker Chat (Zalo/Telegram/WhatsApp/Email) CHỈ được cập nhật ở hai khung này —
           ảnh `main-*` mới nhất khác bản worker đang chạy và mã worker có đổi ⇒ gắn `worker-<run>-<sha7>`. Lượt gộp thường không
           khởi động lại worker nữa (status ghi "worker đổi — chờ khung 12:15/22:00"). Lý do + luật: `ci/worker-window.mjs`.
```

## CI của PR chặn "xanh trên main cũ" (YC-1303, 13/12/2026)

Sự cố 13/12: s7-fe#2541 xanh trên main cũ, #2540 gộp trước nó; git ghép êm mà main FE không build ⇒ kẹt deploy ~25 phút.
Hai lớp:

- **Lớp 1 — CI PR kiểm bản ĐÃ GHÉP main mới nhất.** `ci-fe.yml` và `test-be.yml` (khi có `base`) gọi `merge_main`
  (`ci/lib.sh`): tạo commit ghép THẬT `origin/main` vào đầu PR rồi mới gate/build/test. Xung đột ⇒ job thoát 1, status
  đỏ "Xung đột với main (<sha7>) — ghép origin/main vào nhánh…". Xanh ⇒ mô tả status có `đã ghép main <sha7>` — đối chiếu
  với `git rev-parse --short=7 origin/main` lúc CI chạy (test-be gom sha từ các phần bằng `merged_mains`; main đổi giữa
  lúc các phần chạy ⇒ ghi đủ các sha).
- **Lớp 2 — main đổi ⇒ relay chạy lại CI các PR đang mở** (`relay/src/index.js` `rerunPlan`): push main s7-fe đổi tệp
  của ảnh ⇒ chạy lại MỌI PR mở nhắm main; s7-be ⇒ chỉ PR có tệp TRÙNG tệp vừa đổi trên main (không biết tệp ⇒ coi như
  trùng). Bỏ PR nháp, PR từ fork, PR không nhắm main; s7-app không chạy lại; trần 10 PR/lần push. Kết quả ghi ở thân trả
  lời webhook: `"rerun":{"open":<số PR mở>,"jobs":<số job>}` — lỗi lấy danh sách PR ⇒ `"error":"HTTP <mã>"` (xem ở
  Settings › Webhooks › Recent Deliveries của repo nguồn, hoặc `gh api repos/szen7dev/<repo>/hooks/<id>/deliveries/<id>`).
- **Quyền token:** Lớp 2 gọi `GET /repos/szen7dev/<repo>/pulls` (+ `/pulls/<n>/files` cho s7-be) bằng `GH_TOKEN` của Worker
  ⇒ PAT phải có **Pull requests: Read** trên s7-be và s7-fe. Thiếu ⇒ `"rerun":{"error":"HTTP 403"}`, không PR nào được
  chạy lại (đo thật 13/12 với token s7-ci-20261121). Lớp 1 không cần thêm quyền.
- Không thay cho branch protection "require branch up to date" — chủ dự án quyết định riêng.

## Vá gấp worker Chat (không chờ khung giờ)

```bash
gh workflow run worker-window.yml --repo szen7dev/s7-builds                                   # đưa ảnh main mới nhất vào worker nếu mã worker đổi
gh workflow run build-image.yml --repo szen7dev/s7-builds -f app=be -f sha=<full sha> -f force=true -f worker_now=true   # dựng lại + gắn worker ngay
```

## Chạy tay (khi webhook/Worker trục trặc)

```bash
gh workflow run build-image.yml --repo szen7dev/s7-builds -f app=be -f sha=<full sha>
gh workflow run test-be.yml     --repo szen7dev/s7-builds -f sha=<full sha> [-f base=main]
gh workflow run ci-app.yml      --repo szen7dev/s7-builds -f sha=<full sha>
gh workflow run checklist-index.yml --repo szen7dev/s7-builds -f sha=<full sha main s7-be>
```

## Bí mật

| Ở đâu | Tên | Là gì |
|---|---|---|
| s7-builds (Actions secret) | `SRC_TOKEN` | fine-grained PAT: Contents R + Commit statuses RW trên s7-be/s7-fe/s7-app/s7-storefront, Actions RW trên s7-builds, **Pull requests R trên s7-be** (YC-1373 `core-review`) |
| s7-builds (Actions secret) | `CHECKLIST_TOKEN` | fine-grained PAT **riêng**: CHỈ Contents **RW** trên s7-be — `checklist-index.yml` đẩy commit bảng tổng lên main. Tách khỏi `SRC_TOKEN` để token dùng trong job chạy `npm ci` vẫn chỉ đọc |
| s7-builds (Actions secret) | `LOG_KEY` | khoá mã hoá log đầy đủ của run đỏ (artifact `logs-encrypted`); bản sao ở máy dev `~/.s7-builds-logkey` |
| Worker | `GH_TOKEN` | cùng PAT trên (s7-ci-20261121) — **cần thêm Pull requests: Read** trên s7-be/s7-fe cho Lớp 2 (`rerunPlan`, YC-1303) |
| Worker + webhook 3 repo nguồn | `WEBHOOK_SECRET` | chuỗi ký webhook |
| ghcr package s7-be, s7-fe, s7-storefront | Manage Actions access | thêm `s7-builds` quyền **Write** (để `GITHUB_TOKEN` đẩy được ảnh) |

PAT có hạn — hết hạn thì mọi commit hiện status ❌ "Không kích được s7-builds (HTTP 401)".

## An toàn khi repo public
- Mọi job có `if: github.repository == 'szen7dev/s7-builds'`; không workflow nào chạy theo `pull_request`.
- Workflow từ PR fork phải được duyệt tay (fork PR approval = all external contributors).
- Cache Docker để ở ghcr (private), **không** dùng `type=gha` — cache Actions repo public có thể bị đọc từ PR fork.
- **Log không in mã private** (kể cả lúc run ĐANG chạy — ai cũng xem trực tiếp được): install/gate/test/
  docker build/gitleaks chạy qua `quiet` trong `ci/lib.sh`, log công khai chỉ có dòng ✔/✖ + số pass/fail.
  Chi tiết (tên file test đỏ, file:dòng gitleaks) gửi về **mô tả status trên commit private**; log đầy đủ
  của run đỏ là artifact **mã hoá** 1 ngày → `scripts/xem-log.sh <run_id>`.
- Checkout `fetch-depth: 1` + fetch lịch sử **im lặng** (`git fetch -q`) — `fetch-depth: 0` in tên mọi nhánh.
- `SRC_TOKEN` chỉ nằm ở env của bước checkout/fetch/status — `npm ci`/`yarn install` (script cài đặt của
  thư viện bên thứ ba) và `docker build` không đọc được. Action bên thứ ba ghim theo **SHA**.
- Không gọi `docker/build-push-action` (tự đính bản ghi build + summary vào run công khai) — gọi thẳng `docker buildx build`.
- Không ghi bất kỳ chuỗi giống khoá nào vào file (JWT test sinh ngẫu nhiên mỗi run).
- `gitleaks` (`--redact`) quét cây mã be/fe (build-image) và app (ci-app) → status `s7-builds/secrets`,
  **không chặn** build/deploy. Chỉ ra số lượng ở log công khai; file:dòng ở status commit private.
  Phát hiện chỉ nằm trong `test/`, `*.test.*`, `fixtures/`… (dữ liệu giả của phép thử) ⇒ status vẫn xanh,
  mô tả ghi số mẫu; có phát hiện NGOÀI test mới đỏ.

## Tải tệp trong workflow
Mọi lệnh `curl` trong `.github/workflows/` phải có `--retry 5 --retry-all-errors --retry-delay 3 --max-time 30`: GitHub trả 503
một lần là cả run đỏ và deploy kẹt (28/12/2026). `node --test ci/test/ci-download-retry.test.mjs` kiểm luật này.

## Xem log đầy đủ của run đỏ
```bash
scripts/xem-log.sh <run_id>     # cần ~/.s7-builds-logkey; giải vào ./log-<run_id>/
```

## Worker
```bash
cd relay && npm i && npm test && npx wrangler deploy
```
Bộ lọc paths nằm ở đầu `relay/src/index.js` — Dockerfile repo nguồn COPY thêm thư mục thì nhớ thêm vào đây.
