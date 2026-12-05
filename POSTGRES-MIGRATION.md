# PostgreSQL persistence trên Render

## Cách lưu dữ liệu

Ứng dụng dùng một hàng duy nhất trong bảng `restaurant_app_state` để lưu toàn bộ state JSON hiện tại dưới dạng `JSONB`. Cách này giữ nguyên cấu trúc dữ liệu mà POS, KDS, QR order, đặt bàn, nhân viên, cấu hình trang chủ và các service hiện tại đang sử dụng; không cần đổi giao diện hoặc API payload. PostgreSQL tự tạo bảng khi khởi động.

- `id = 1`: bản ghi state duy nhất.
- `version`: phiên bản đồng bộ dùng cho optimistic concurrency.
- `state_json`: toàn bộ dữ liệu ứng dụng dạng JSONB.
- Mỗi lần cập nhật được ghi bằng câu lệnh `UPDATE ... WHERE version = expectedVersion`; nếu phiên bản không khớp, ứng dụng từ chối ghi đè và trả lỗi lưu dữ liệu.
- API chỉ xác nhận thành công sau khi PostgreSQL commit.
- SSE tiếp tục phát thông báo phiên bản sau mỗi thay đổi trong tiến trình hiện tại.
- Trước khi xử lý API, mỗi instance kiểm tra phiên bản PostgreSQL; nếu instance khác đã commit, cache trong RAM được làm mới và phát sự kiện phiên bản cho các client kết nối.
- Nếu hai instance cùng ghi trên một version, instance ghi sau tải lại snapshot đã commit và trả HTTP 409; không tự ghi đè snapshot cũ.

## Thiết lập Render

1. Tạo một PostgreSQL database trên Render.
2. Sao chép **Internal Database URL** của database (nếu web service và database cùng region).
3. Vào Web Service → Environment, thêm `DATABASE_URL` với giá trị Internal Database URL. Không commit URL này vào Git.
4. Để `DATABASE_SSL` mặc định (TLS bật). Chỉ đặt `DATABASE_SSL=false` khi dùng PostgreSQL local không TLS.
5. Đảm bảo Build Command cài dependency (`npm install`) và Start Command là `npm start` hoặc `node server.js`.
6. Deploy. Server sẽ đợi PostgreSQL kết nối, tạo bảng và nạp dữ liệu trước khi mở cổng HTTP. Nếu PostgreSQL không sẵn sàng, server dừng khởi động thay vì tự tạo dữ liệu rỗng ghi đè dữ liệu thật.

## Nhập dữ liệu JSON cũ

**Khuyến nghị khi chuyển từ Render Free:** trước khi deploy code mới, tải một bản backup JSON từ ứng dụng cũ (hoặc dùng `data.json` / backup JSON mà bạn đang giữ trên máy). Tạo PostgreSQL trên Render, sao chép **External Database URL**, rồi chạy script import từ máy tính có file JSON:

Windows PowerShell:

```powershell
$env:DATABASE_URL="<EXTERNAL_DATABASE_URL>"
node scripts/import-json-to-postgres.js .\data.json
```

macOS/Linux:

```bash
DATABASE_URL="<EXTERNAL_DATABASE_URL>" node scripts/import-json-to-postgres.js ./data.json
```

Script tạo bảng và chỉ import nếu bảng chưa có dữ liệu; nếu đã có hàng `id=1`, script dừng và không ghi đè. File JSON gốc được giữ nguyên. Có thể truyền đường dẫn tới file backup JSON thay cho `data.json`. Sau khi import thành công, cấu hình **Internal Database URL** vào Web Service trên Render rồi deploy.

Ngoài ra, khi bảng chưa có hàng `id=1`, ứng dụng tự nhập `data.json` có sẵn trong filesystem khi khởi động. Đây là thao tác chỉ chạy khi bảng trống. Khi bảng đã có dữ liệu, PostgreSQL là nguồn dữ liệu chuẩn; file JSON không được tự động import lại để tránh ghi đè dữ liệu mới.

**Quan trọng:** Render Free Web Service có filesystem tạm. Nếu `data.json` đã mất do deploy/restart/spin-down trước khi bạn bật PostgreSQL, ứng dụng không thể tự khôi phục dữ liệu đã mất từ source code. Hãy lấy bản sao lưu JSON gần nhất nếu có và đặt nó làm `data.json` trước lần khởi động PostgreSQL đầu tiên, hoặc nhập bản sao lưu theo quy trình riêng. Không xóa file backup cũ cho đến khi xác nhận dữ liệu trên PostgreSQL đầy đủ.

## Kiểm tra sau deploy

- Mở log Render, xác nhận có dòng `Đã kết nối PostgreSQL và nạp dữ liệu`.
- Đăng nhập, kiểm tra menu, bàn, đơn hàng, đặt bàn, nhân viên và cấu hình trang chủ.
- Tạo một thay đổi thử, chờ API trả thành công, reload và kiểm tra trên thiết bị thứ hai.
- Restart/redeploy service và xác nhận dữ liệu vẫn còn.
- Giữ lại file JSON backup ngoại tuyến trước khi chuyển đổi.

## Giới hạn gói miễn phí Render

Render Free Postgres hiện hết hạn sau **30 ngày**; sau đó có thêm 14 ngày để nâng cấp trước khi dữ liệu bị xóa. Free Postgres có giới hạn 1 GB và không có backup tự động. Vì vậy PostgreSQL giúp dữ liệu không phụ thuộc filesystem ephemeral của web service, nhưng **Render Free Postgres không phải lưu trữ miễn phí vĩnh viễn**. Hãy đặt lịch export/backup ra nơi khác và nâng cấp database trước ngày hết hạn nếu muốn giữ dữ liệu liên tục. Xem https://render.com/docs/free.
