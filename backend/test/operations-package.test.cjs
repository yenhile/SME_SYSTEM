const { test } = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { ValidationPipe } = require('@nestjs/common');
const { CreateSupplementDto } = require('../dist/modules/supplements/dto/create-supplement.dto');
const { sortRoles } = require('../dist/modules/auth/role-order');

test('E4: hạn bổ sung gửi kèm bị bỏ qua, hạn luôn tính theo quy tắc ngày 10', async () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: false });
  const dto = await pipe.transform({ requestContent: 'Bổ sung BCTC', deadlineAt: '2020-01-01T00:00:00Z' }, { type: 'body', metatype: CreateSupplementDto });
  assert.equal(dto.deadlineAt, undefined);
});

test('E3: vai trò của tài khoản luôn theo một thứ tự cố định', () => {
  assert.deepEqual(sortRoles(['ADMIN', 'QUAN_LY', 'CBTD', 'THAM_QUYEN']), ['CBTD', 'THAM_QUYEN', 'QUAN_LY', 'ADMIN']);
  assert.deepEqual(sortRoles(['QUAN_LY', 'CBTD']), ['CBTD', 'QUAN_LY']);
});
