
# AI Voice Translator — Realtime Conversation

Ứng dụng phiên dịch hội thoại hai chiều:
- Người Việt nói tiếng Việt → AI đọc bản dịch bằng ngôn ngữ đã chọn.
- Người đối diện nói ngôn ngữ đó → AI đọc lại bằng tiếng Việt.
- Microphone tự nghe liên tục; phát âm thanh qua loa điện thoại.
- Dùng **Gemini Live API** (`BidiGenerateContent` WebSocket) qua proxy backend; API key thật chỉ nằm ở backend (`server/.env`).

## 1. Yêu cầu
- Node.js 22 LTS (khuyến nghị) và npm.
- Google Gemini API key có quyền sử dụng Gemini Live API (`models/gemini-2.5-flash-native-audio-latest`).
- **Bản Web**: trình duyệt hiện đại (Chrome, Edge, Safari, Firefox) hỗ trợ WebRTC & microphone (`localhost` hoặc HTTPS).
- **Bản Mobile**: Android Studio/Xcode để tạo ứng dụng native. Expo Go không hỗ trợ `react-native-webrtc`; cần Development Build. Điện thoại và backend cùng mạng LAN khi thử nội bộ.

## 2. Cài backend
```bash
cd server
cp .env.example .env
# Mở .env và điền GEMINI_API_KEY
npm install
npm run dev
```
Backend mặc định chạy `http://0.0.0.0:4000`.
Kiểm tra: `http://localhost:4000/health`

## 3. Chạy bản Web (Vite + React)
```bash
cd web
npm install
npm run dev
```
Mặc định Web chạy tại `http://localhost:5173` và tự proxy `/api` sang backend `http://localhost:4000`.
Nếu triển khai backend ở domain khác, tạo `web/.env` từ `web/.env.example` và điền `VITE_API_URL`.

## 4. Cài mobile (tùy chọn)
```bash
cd mobile
cp .env.example .env
```
Sửa `EXPO_PUBLIC_API_URL` thành IP LAN của máy tính, ví dụ:
`EXPO_PUBLIC_API_URL=http://192.168.1.20:4000`

Sau đó:
```bash
npm install
npx expo prebuild
npx expo run:android
```
iOS (cần macOS + Xcode):
```bash
npx expo run:ios
```
Có thể dùng development build:
```bash
npx expo install expo-dev-client
npx expo start --dev-client
```

## 4. Cách sử dụng
1. Mở ứng dụng, chọn ngôn ngữ người đối diện (ví dụ English).
2. Nhấn **Bắt đầu phiên dịch** và cấp quyền microphone.
3. Đặt điện thoại giữa hai người, bật loa ngoài.
4. Nói từng lượt tự nhiên. AI tự phát hiện khoảng dừng, dịch và đọc qua loa.
5. Nhấn **Kết thúc** khi xong.

## 5. Lưu ý âm thanh quan trọng
- Ứng dụng bật echo cancellation / noise suppression / auto gain control của WebRTC và bật loa ngoài.
- Chống vọng âm phụ thuộc thiết bị, môi trường và âm lượng. Nếu điện thoại thu lại tiếng loa, hãy giảm âm lượng, đặt máy xa tường hoặc dùng tai nghe/loa Bluetooth. Không có giải pháp phần mềm nào bảo đảm triệt vọng tuyệt đối trên mọi điện thoại.
- Đây là phiên dịch theo lượt tự động (VAD), không phải hai người nói chồng lên nhau cùng lúc. Nên đợi loa đọc xong rồi người kia nói.
- Không dùng cho tình huống khẩn cấp hoặc quyết định y tế/pháp lý quan trọng nếu chưa có người phiên dịch kiểm tra.

## 6. Bảo mật và triển khai
- Không đưa `OPENAI_API_KEY` vào app mobile. Backend tạo client secret ngắn hạn và app dùng secret đó để mở WebRTC.
- Khi public production: bắt buộc thêm đăng nhập, giới hạn lượt/phút, quota theo người dùng, HTTPS, logging an toàn và chính sách quyền riêng tư. Endpoint demo hiện chưa có hệ thống tài khoản.
- Mỗi phiên Realtime có thể phát sinh chi phí API theo thời lượng/model. Dừng phiên khi không sử dụng.
- Không commit `.env`.

## 7. Cấu trúc
```text
server/
  src/index.ts
  .env.example
web/
  src/App.tsx
  src/index.css
  vite.config.ts
  package.json
  .env.example
mobile/
  app/index.tsx
  app.json
  package.json
  .env.example
```

## 8. Xử lý lỗi thường gặp
- `OPENAI_API_KEY is not configured`: kiểm tra `server/.env`, khởi động lại backend.
- Không kết nối được backend: kiểm tra IP trong `mobile/.env`, firewall Windows cho phép Node.js cổng 4000, điện thoại và PC cùng Wi-Fi.
- Không có tiếng loa: tăng âm lượng media, cấp quyền microphone, đóng ứng dụng đang chiếm audio, thử build lại native app.
- `Realtime session failed`: kiểm tra API key, quyền truy cập model Realtime, billing và log backend.
- Không nghe được microphone trong Expo Go: đây là giới hạn do dùng native WebRTC; chạy `npx expo run:android` hoặc development build.

## 9. Trạng thái mã nguồn
Đây là bộ mã khởi đầu có triển khai luồng WebRTC và giao diện. Cần chạy build trên thiết bị Android/iOS thật, kiểm tra quyền, âm thanh và tài khoản API của bạn trước khi xem là bản phát hành.
