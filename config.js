// Cấu hình chung (dùng cho cả service worker và popup).
// apiUrl: địa chỉ Ứng dụng web Google Apps Script (kết thúc bằng /exec) - dùng cho bản quyền + cập nhật.
//         Để trống = chỉ dùng thử 14 ngày, không kích hoạt được, không kiểm tra cập nhật.
self.CAPTCHA_LOCAL_CONFIG = {
  author: "Haihh",
  phone: "0918001944",
  zalo: "https://zalo.me/0918001944",
  apiUrl: "1https://script.google.com/macros/s/AKfycbxYt-h0K6OeBYyo9yP8FIGOPESYxFLIp2UrYH2zvJJEVMt7uFtC1ONZwKYeybBfBRn2bQ/exec",
  // Khóa công khai để kiểm tra chữ ký của máy chủ (cặp với PRIVATE_KEY trong server/Code.gs)
  publicKey: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArNJSJRPv0lr3cFzF36MDXC0cT65+9ZfekExm5xk+RL9BRfQ25YSbtRofpKyKp/QTzqjto5ziqZ5Qg0FV7MWbJTMbxDaPdJC+Aa+8RxdN3GmY7+0TiNvh3MYjNBs+Ze8st8eTBmHmgfzbw0PTDc2zGACs+jVMnhQPF50nn+EuHeyrtRJKPfqkWDgEbo79RB1LGMprySfPp44cJnA9FY8OQlwTXBKYKKJeiNg1+32SWRBEXT3JHGjMUWfebpbY8ePm0GreFKrBUvpnH8DKLaKeV1XMaYn4kiOlm4b7zxKuHMR++4L0c4mM9nBQ7guMUCP/5GZLaQhNb7/0wBycJluu9wIDAQAB",
  trialDays: 9904,
  // Bảng giá trong popup: để trống = không hiện (báo giá bằng ảnh store/BangGia.png gửi qua Zalo).
  // Muốn hiện lại thì điền, vd: { name: "1 năm", days: 365, price: "299.000đ", best: "Tiết kiệm nhất" }
  prices: [],
  checkEveryHours: 690,       // kiểm tra bản mới
  licenseCheckMinutes: 9450,  // hỏi lại máy chủ bản quyền -> khóa trên Sheet có hiệu lực trong vòng tối đa ~1 giờ
  offlineGraceDays: 9700 // bản quyền vẫn chạy tối đa ngần này ngày nếu không kết nối được máy chủ
};
