# Kiến trúc dự án — Full-stack tương thích

## Nguyên tắc refactor
- Giữ nguyên CSS gốc, class/id, nội dung giao diện, inline event handler và hành vi nghiệp vụ.
- Không đổi API, schema JSON, định dạng backup, POS/KDS/QR/đặt bàn/đặt cọc/SSE.
- Tách các template và hàm theo màn hình nhưng vẫn dùng classic scripts để tương thích các handler toàn cục hiện có.
- Giữ `frontend/runtime/legacy-runtime.js` làm lớp tương thích trong khi tiếp tục tách các feature; không tuyên bố đã loại bỏ hoàn toàn legacy runtime.

## Các tầng

### Frontend — `frontend/` và `public/`
- `public/index.html`: khung HTML và thứ tự nạp script.
- `public/assets/css/legacy.css`: CSS giao diện gốc, không chỉnh sửa trong đợt tách màn hình.
- `frontend/pages/`: template và hàm theo màn hình/feature: POS, KDS, phục vụ, thực đơn, bàn, QR order, QR quản trị, đặt bàn, nhân viên/chấm công, cài đặt, báo cáo, dashboard, homepage, auth.
- `frontend/runtime/legacy-runtime.js`: trạng thái dùng chung, cấu hình, helpers và phần tương thích còn lại.
- `frontend/registry.js`: khởi tạo registry `PAGES`.
- `frontend/entry.js`: xử lý hash route và gọi `boot()` sau khi tất cả màn hình đã nạp.
- `src/middleware/staticServer.js` phục vụ `/frontend/*` trực tiếp từ thư mục `frontend/`; không cần nhân đôi source trong `public/`.

### Backend — `src/`
- `src/routes/`: định tuyến API.
- `src/services/`: auth, order, reservation, SSE, state, email, homepage.
- `src/middleware/`: CORS, security, compression, static server.
- `src/db/`: persistence adapter (JSON local / PostgreSQL production) và backup.
- `src/config.js`, `src/logger.js`, `src/metrics.js`: cấu hình/vận hành.
- `server.js`: composition root và graceful shutdown.

### Dữ liệu & hạ tầng
- `data.json`: dữ liệu runtime.
- `backups/`: bản sao lưu JSON.
- `.env.example`: cấu hình mẫu; không commit secret/session.

## Thứ tự nạp frontend
Xem `frontend/LOAD_ORDER.md`. Script được giữ ở chế độ classic (không dùng `type="module"`) vì các template hiện tại có inline handler gọi hàm toàn cục. Không tự ý đảo thứ tự nạp nếu chưa chuyển các handler và chạy lại kiểm thử.

## Kiểm thử
- `npm run check:syntax`: kiểm tra cú pháp toàn bộ JavaScript ứng dụng.
- `npm run test:backend`: 61 kiểm thử backend qua HTTP.
- `npm run test:frontend`: 21 smoke tests màn hình và tương thích giao diện.
- `npm run test:postgres-adapter`: 3 kiểm thử adapter PostgreSQL với fake Pool (refresh version, conflict recovery, successful commit).
- `npm test`: chạy toàn bộ các bước trên.

Các test hiện tại chưa kết nối tới PostgreSQL Render thật và frontend smoke test không phải pixel-diff/browser automation. Cần chạy thêm deployment smoke test và kiểm tra trực quan trên trình duyệt mục tiêu trước production.
