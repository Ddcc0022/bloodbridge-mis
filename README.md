# BloodBridge MIS — Hệ thống Điều phối & Cảnh báo Nhóm máu Khẩn cấp theo Bán kính

Phần mềm **Progressive Web App (PWA) + Hệ thống Thông tin Quản lý (MIS)** cài được lên điện thoại (Android/iOS) và máy tính (Windows/macOS), tích hợp định vị GPS thực tế, công thức khoảng cách Haversine, quy tắc chu kỳ hiến máu 84 ngày và thông báo đẩy Web Push (VAPID).

## Chạy phần mềm nhanh
1. Cài đặt thư viện (chỉ cần làm 1 lần):
   ```bash
   npm install
   ```
2. Khởi động phần mềm:
   ```bash
   npm start
   ```
   Hoặc bấm đúp file `start-app.bat`. Truy cập `http://localhost:3456`.

## Cài lên Điện thoại & Dùng GPS + Push Notification thật
Do trình duyệt di động (Chrome Android, Safari iOS) yêu cầu **HTTPS** để bật GPS và nhận Web Push Notification:
1. Chạy file `start-mobile-https.bat` để tạo đường hầm HTTPS miễn phí (`https://...lhr.life`) trỏ về máy chủ cục bộ.
2. Dán link `https://...` vào nút **📲 Tải về Điện thoại** trên giao diện web để tạo mã QR và quét bằng camera điện thoại.
3. **Android (Chrome):** Chọn menu `⋮` → *Cài đặt ứng dụng* để cài thành app trên màn hình chính.
4. **iPhone (Safari iOS 16.4+):** Chọn *Chia sẻ (Share)* → *Thêm vào Màn hình chính*, sau đó mở từ biểu tượng ngoài màn hình chính và bấm **Bật Thông báo**.

## Chạy kiểm thử tự động
```bash
npm test
```
