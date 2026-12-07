// backend/prisma/seed.js
const { PrismaClient, RoleCode, LoanType, StageCode, LoanStatus, DocumentType } = require('@prisma/client');
const bcrypt = require('bcryptjs');

const prisma = new PrismaClient();

async function main() {
  console.log('--- KHỞI ĐỘNG SEED DỮ LIỆU CƠ SỞ CHO SME LOAN WORKFLOW ---');

  // 1. Tạo danh mục Roles
  console.log('1. Khởi tạo danh mục Roles...');
  const rolesData = [
    { code: RoleCode.ADMIN, name: 'Quản trị viên hệ thống', description: 'Toàn quyền cấu hình người dùng, phân quyền và danh mục' },
    { code: RoleCode.CBTD, name: 'Cán bộ tín dụng', description: 'Tiếp nhận, kiểm tra hồ sơ, yêu cầu bổ sung và quản lý hồ sơ phụ trách' },
    { code: RoleCode.THAM_QUYEN, name: 'Cán bộ thẩm quyền', description: 'Thẩm định hồ sơ, đánh giá rủi ro và ra quyết định phê duyệt/từ chối' },
    { code: RoleCode.QUAN_LY, name: 'Quản lý chi nhánh', description: 'Giám sát tiến độ SLA toàn chi nhánh, xem cảnh báo AI và điều chuyển hồ sơ' },
  ];

  const roles = {};
  for (const r of rolesData) {
    roles[r.code] = await prisma.role.upsert({
      where: { code: r.code },
      update: { name: r.name, description: r.description },
      create: r,
    });
  }

  // 2. Tạo danh mục Workflow Stages (Định mức SLA chuẩn)
  console.log('2. Khởi tạo các công đoạn Workflow & SLA định mức...');
  const stagesData = [
    { stageCode: StageCode.TIEP_NHAN, stageName: 'Tiếp nhận & Kiểm tra hồ sơ', standardSlaHours: 112, orderIndex: 1 },
    { stageCode: StageCode.THAM_DINH, stageName: 'Thẩm định hồ sơ & Năng lực rủi ro', standardSlaHours: 40, orderIndex: 2 },
    { stageCode: StageCode.HOAN_TAT, stageName: 'Hoàn tất & Phê duyệt giải ngân', standardSlaHours: 8, orderIndex: 3 },
  ];

  const stages = {};
  for (const s of stagesData) {
    stages[s.stageCode] = await prisma.workflowStage.upsert({
      where: { stageCode: s.stageCode },
      update: { stageName: s.stageName, standardSlaHours: s.standardSlaHours, orderIndex: s.orderIndex },
      create: s,
    });
  }

  // 3. Khởi tạo tài khoản người dùng mẫu cho 4 Actor
  if (process.env.NODE_ENV === 'production') throw new Error('Không seed tài khoản test_* (mật khẩu ngắn, chỉ cho kiểm thử tự động) trên môi trường production.');
  console.log('3. Khởi tạo tài khoản mẫu cho 4 Actor...');
  // Local test accounts requested by PO; passwords remain bcrypt-hashed in the database.
  const usersData = [
    {
      username: 'test_admin',
      password: '123456',
      fullName: 'Kiểm thử Quản trị viên',
      email: 'test_admin@sme-loan.example',
      role: RoleCode.ADMIN,
    },
    {
      username: 'test_cbtd',
      password: '123456',
      fullName: 'Kiểm thử Cán bộ tín dụng',
      email: 'test_cbtd@sme-loan.example',
      role: RoleCode.CBTD,
    },
    {
      username: 'test_tham_quyen',
      password: '123456',
      fullName: 'Kiểm thử Cán bộ thẩm quyền',
      email: 'test_tham_quyen@sme-loan.example',
      role: RoleCode.THAM_QUYEN,
    },
    {
      username: 'test_quan_ly',
      password: '123456',
      fullName: 'Kiểm thử Quản lý chi nhánh',
      email: 'test_quan_ly@sme-loan.example',
      role: RoleCode.QUAN_LY,
    },
  ];

  const users = {};
  for (const u of usersData) {
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(u.password, salt);

    // Chỉ tạo khi chưa có: chạy lại seed không đặt lại mật khẩu hay mở khóa tài khoản đã được Admin xử lý.
    const user = await prisma.user.upsert({
      where: { username: u.username },
      update: {},
      create: {
        username: u.username,
        passwordHash,
        fullName: u.fullName,
        email: u.email,
        phone: u.phone,
        branchName: 'Chi nhánh TP.HCM',
      },
    });
    users[u.username] = user;

    // Gán Role
    await prisma.userRole.upsert({
      where: {
        userId_roleId: {
          userId: user.id,
          roleId: roles[u.role].id,
        },
      },
      update: {},
      create: {
        userId: user.id,
        roleId: roles[u.role].id,
      },
    });
  }

  // 4. Khởi tạo danh mục Doanh nghiệp SME mẫu
  console.log('4. Khởi tạo Doanh nghiệp SME mẫu...');
  const companiesData = [
    {
      taxCode: '0314567890',
      companyName: 'Công ty TNHH Sản Xuất May Mặc An Phú',
      industry: 'Sản xuất dệt may',
      establishedYear: 2018,
      annualRevenue: 28500000000, // 28.5 tỷ
      charterCapital: 10000000000, // 10 tỷ
      representativeName: 'Phạm Văn An',
      phone: '02838123456',
      address: 'Khu công nghiệp Tân Bình, Quận Tân Phú, TP.HCM',
    },
    {
      taxCode: '0317891234',
      companyName: 'Công ty Cổ phần Cơ Khí & Xây Dựng Nam Thành',
      industry: 'Xây dựng công trình',
      establishedYear: 2016,
      annualRevenue: 45000000000, // 45 tỷ
      charterCapital: 18000000000, // 18 tỷ
      representativeName: 'Nguyễn Thành Nam',
      phone: '02837654321',
      address: 'Đường Nguyễn Thị Thập, Quận 7, TP.HCM',
    },
    {
      taxCode: '0319876543',
      companyName: 'Công ty TNHH Nông Sản & Thực Phẩm Xanh',
      industry: 'Chế biến & Xuất khẩu nông sản',
      establishedYear: 2015,
      annualRevenue: 85000000000, // 85 tỷ
      charterCapital: 25000000000, // 25 tỷ
      representativeName: 'Lê Thị Thu Xanh',
      phone: '02839988776',
      address: 'Xã Tân Nhựt, Huyện Bình Chánh, TP.HCM',
    },
    {
      taxCode: '0316543210',
      companyName: 'Công ty TNHH Thương Mại & Vận Tải Đông Á',
      industry: 'Vận tải hàng hóa & Kho bãi',
      establishedYear: 2021,
      annualRevenue: 15200000000, // 15.2 tỷ
      charterCapital: 6000000000,  // 6 tỷ
      representativeName: 'Hoàng Văn Đông',
      phone: '02835556677',
      address: 'Phường Linh Trung, TP. Thủ Đức, TP.HCM',
    },
  ];

  const companies = {};
  for (const c of companiesData) {
    companies[c.taxCode] = await prisma.company.upsert({
      where: { taxCode: c.taxCode },
      update: c,
      create: c,
    });
  }

  // 5. Khởi tạo Hồ sơ Vay mẫu trải đều các trạng thái
  console.log('5. Khởi tạo Hồ sơ Vay mẫu...');

  // Hồ sơ 1: An Phú - Vay 3.5 tỷ (ĐÃ_PHÊ_DUYỆT)
  const sample = { companyId: companies['0314567890'].id, loanPurpose: 'Bổ sung vốn lưu động thu mua nguyên phụ liệu may mặc phục vụ đơn hàng quý 4' };
  if (!(await prisma.loanApplication.findFirst({ where: sample }))) {
    const [{ last }] = await prisma.$queryRaw`SELECT GREATEST(COALESCE(MAX(substring(application_code FROM '-([0-9]+)$')::int), 8000), 8000) AS last FROM loan_applications WHERE application_code LIKE 'SME-20260901-%'`;
    await prisma.loanApplication.create({
      data: {
        applicationCode: `SME-20260901-${last + 1}`,
        companyId: companies['0314567890'].id,
        loanPurpose: 'Bổ sung vốn lưu động thu mua nguyên phụ liệu may mặc phục vụ đơn hàng quý 4',
        loanType: LoanType.VAY_VON_LUU_DONG,
        proposedAmount: 3500000000,
        officialAmount: 3500000000,
        approvedAmount: 3500000000,
        loanTermMonths: 12,
        interestRate: 8.5,
        currentStage: StageCode.HOAN_TAT,
        currentStatus: LoanStatus.APPROVED,
        assignedTo: users['test_cbtd'].id,
        isDocumentComplete: true,
        supplementCount: 0,
        createdAt: new Date('2026-09-01T08:30:00Z'),
        completedAt: new Date('2026-09-03T16:00:00Z'),
      },
    });
  }

  // Hồ sơ mẫu có lịch sử công đoạn và dự báo được dựng bởi `npm run seed:demo` (scripts/seed-demo.cjs), không tạo ở đây.

  // Định mức 112/40 giờ chỉ đúng khi tính theo giờ làm việc, nên PA1 được bật cùng lúc với định mức.
  const calendarVersion = 'VN-20260101-20270131-v2';
  const activation = await prisma.slaPolicyActivation.findFirst({ where: { policyCode: 'PA1', calendarVersion } });
  if (!activation) {
    await prisma.slaPolicyActivation.create({ data: { policyCode: 'PA1', calendarVersion, activatedAt: new Date(), note: 'Lịch vận hành 2026, kéo dài đến 31/01/2027' } });
  }

  console.log('--- SEED DỮ LIỆU THÀNH CÔNG VÀ HOÀN TẤT ---');
}

main()
  .catch((e) => {
    console.error('Lỗi khi seed dữ liệu:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
