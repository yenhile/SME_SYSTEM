// Mã số thuế mẫu cho script kiểm thử: phải qua kiểm tra chữ số kiểm tra như khi doanh nghiệp gửi đề nghị.
const WEIGHTS = [31, 29, 23, 19, 17, 13, 7, 5, 3];

/** Từ 9 chữ số đầu (hoặc chuỗi số dài hơn, lấy 9 chữ số cuối), trả mã 10 số hợp lệ; tổ hợp không có chữ số kiểm tra thì tăng dần. */
function validTaxCode(seed) {
  for (let base = Number(String(seed).replace(/\D/g, '').slice(-9).padStart(9, '0')); ; base = (base + 1) % 1e9) {
    const digits = String(base).padStart(9, '0');
    const check = 10 - WEIGHTS.reduce((sum, weight, index) => sum + weight * Number(digits[index]), 0) % 11;
    if (check <= 9) return digits + check;
  }
}

module.exports = { validTaxCode };
