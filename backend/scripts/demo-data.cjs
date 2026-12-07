// Doanh nghiệp mô phỏng dùng mã số thuế 10 chữ số mở đầu "00" và địa chỉ "đường mô phỏng".
// Phải khớp cả hai mới coi là dữ liệu demo, để lệnh dựng lại không xóa nhầm doanh nghiệp nhập tay.
// Mã "DEMO..." còn trong cơ sở dữ liệu đã dựng từ trước cũng là dữ liệu demo.
const DEMO_TAX_PREFIX = '00';
const DEMO_ADDRESS_MARK = 'đường mô phỏng';
const FIRST_SEQUENCE = 100000;

const demoCompanyWhere = {
  OR: [
    { taxCode: { startsWith: 'DEMO' } },
    { taxCode: { startsWith: DEMO_TAX_PREFIX }, address: { contains: DEMO_ADDRESS_MARK } },
  ],
};

const demoTaxCode = sequence => DEMO_TAX_PREFIX + String(sequence).padStart(8, '0');

const lastDemoTaxSequence = taxCodes => taxCodes
  .filter(code => /^00\d{8}$/.test(code))
  .reduce((last, code) => Math.max(last, Number(code)), FIRST_SEQUENCE);

module.exports = { DEMO_ADDRESS_MARK, demoCompanyWhere, demoTaxCode, lastDemoTaxSequence };
