# Mini-Surf (V2 — Single WebView2)

Trình duyệt mini siêu nhẹ chạy trên Windows (`tao` + `wry` + **1 WebView2 duy nhất**, file `.exe` chỉ ~0.76 MB) tối ưu để lướt **Facebook Reels, Facebook Feed, YouTube Shorts, TikTok** gọn đẹp và kín đáo khi làm việc.

## Điểm nổi bật
* **Trang Welcome & Cài đặt riêng, siêu nhẹ:** Mở app vào ngay trang Welcome chọn nhanh **Reels, Facebook, Threads, Shorts, YouTube, TikTok**, tiếp tục trang xem gần nhất, hoặc chỉnh đầy đủ cài đặt mượt mà không lag.
* **1 WebView2 tràn viền 100%, 0px giật layout:** Khi đang xem có thanh nổi gọn ở giữa mép trên (**Trang chủ / Thoát xem**, **Cài đặt nhanh**, **Tắt tiếng**, **Màn che**, kéo di chuyển), không dùng hiệu ứng blur nặng trên video.
* **Icon chuẩn sắc nét:** Bộ icon SVG vector trong HUD + icon cửa sổ & khay hệ thống vẽ khử răng cưa 4x (`>_`).
* **Auto-Scroll thông minh (`Alt + S`):**
  * **Reels / Shorts / TikTok:** Tự chuyển sang clip tiếp theo ngay khi video chạy hết (hỗ trợ cả video lặp vòng `loop=true`, tôn trọng khi bạn tự Pause).
  * **Facebook Feed:** Tự cuộn mượt 3 mức tốc độ (`Chậm / Vừa / Nhanh`), tự tạm dừng khi bạn cuộn chuột hoặc gõ bình luận.
* **Kín đáo & gọn gàng:**
  * Tự ẩn thanh banner logo xanh của Facebook (`[role="banner"]`) và header YouTube Shorts.
  * **Màn che Terminal giả lập (`Alt + W` hoặc bật *Che khi rời*):** Phủ lớp cửa sổ `TERMINAL / VITE` giống VS Code + tự Pause & Mute video ngay lập tức.
  * **Dịu màu (`Alt + G`):** Giảm độ rực màu video cho hòa với nền IDE tối.
  * **Kéo cửa sổ cực tiện:** Giữ **`Alt` + kéo chuột** ở bất kỳ đâu trong cửa sổ hoặc kéo thanh đầu trang / thanh nổi.
* **Chặn quảng cáo 3 lớp:** Tầng mạng WebView2 + [adblock.js](adblock.js) lọc Facebook/Reels/Shorts/TikTok + tự nạp extension MV3 unpacked trong `extensions/<tên-ext>/manifest.json`.

## Phím tắt toàn cục
| Phím tắt | Tác dụng |
|---|---|
| `Alt + H` | Thoát đang xem & quay về trang Welcome |
| `Alt + C` | Mở / Đóng bảng điều khiển nhanh (hoặc đổi tab Cài đặt trên Welcome) |
| `Alt + 1..6` | Đổi nhanh `Reels · Facebook · Threads · Shorts · YouTube · TikTok` |
| `Alt + Q` | Ẩn / Hiện tức thì (ẩn là tự Pause & Mute) |
| `Alt + W` | Bật / Tắt màn che Terminal VS Code |
| `Alt + S` | Bật / Tắt Auto-Scroll |
| `Alt + M` | Tắt / Bật tiếng ở tầng WebView2 |
| `Alt + -` / `Alt + =` | Giảm / Tăng âm lượng 10% (giữ xuyên suốt mọi clip) |
| `Alt + G` | Bật / Tắt chế độ dịu màu (giảm chói) |
| `Alt + [` / `Alt + ]` | Giảm / Tăng độ rõ cửa sổ |
| `Alt + Kéo chuột` | Di chuyển cửa sổ ở bất kỳ vị trí nào |
