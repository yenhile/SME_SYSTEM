const { test } = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { reviewerState, assertReviewerTurn, REVIEW_HOLD_MINUTES } = require('../dist/modules/appraisal/reviewer.logic');
const { AppraisalService } = require('../dist/modules/appraisal/appraisal.service');
const { classifyQueueRow } = require('../dist/modules/loan-applications/appraisal-queue');

const NOW = new Date('2026-11-30T03:00:00Z');
const later = minutes => new Date(NOW.getTime() + minutes * 60000);
const people = {
  'tq-a': { id: 'tq-a', fullName: 'Thẩm quyền A', roles: ['THAM_QUYEN'] },
  'tq-b': { id: 'tq-b', fullName: 'Thẩm quyền B', roles: ['THAM_QUYEN'] },
  'cbtd-1': { id: 'cbtd-1', fullName: 'CBTD', roles: ['CBTD'] },
};

function fixture(over = {}) {
  const state = {
    loan: { id: 'loan-1', applicationCode: 'SME-1', currentStage: 'THAM_DINH', completedAt: null, assignedTo: 'cbtd-1', intakeOfficerId: 'cbtd-1', reviewerId: null, reviewHoldBy: null, reviewHoldUntil: null, ...over },
    events: [{ actorId: 'cbtd-1', kind: 'SUBMITTED' }],
    notices: [],
  };
  const tx = {
    $queryRaw: async () => [],
    loanApplication: {
      findUnique: async () => ({ ...state.loan }),
      update: async ({ data }) => { Object.assign(state.loan, data); return { ...state.loan }; },
    },
    user: {
      findUnique: async ({ where }) => people[where.id] ?? null,
      findMany: async () => Object.values(people).filter(person => person.roles.includes('THAM_QUYEN')),
    },
    appraisalReport: { findUnique: async () => ({ id: 'report-1' }) },
    appraisalReportEvent: {
      findFirst: async ({ where }) => state.events.find(event => event.actorId === where.actorId && where.kind.in.includes(event.kind)) ?? null,
      findMany: async () => state.events.filter(event => ['DRAFT_SAVED', 'SUBMITTED'].includes(event.kind)),
      create: async ({ data }) => { state.events.push(data); return data; },
    },
    internalNotification: { createMany: async ({ data }) => { state.notices.push(...data); } },
  };
  const prisma = { ...tx, $transaction: async run => run(tx) };
  return { state, service: new AppraisalService(prisma, {}, {}) };
}
const A = { id: 'tq-a', activeRole: 'THAM_QUYEN' };
const B = { id: 'tq-b', activeRole: 'THAM_QUYEN' };
const MANAGER = { id: 'ql-1', activeRole: 'QUAN_LY' };

test('người đã nhận hồ sơ đứng trước người giữ tạm; giữ tạm hết hạn đúng mốc thì hồ sơ trở về hàng chờ', () => {
  assert.equal(REVIEW_HOLD_MINUTES, 30);
  assert.deepEqual(reviewerState({ reviewerId: 'tq-a', reviewHoldBy: 'tq-b', reviewHoldUntil: later(10) }, NOW).holderId, 'tq-a');
  assert.equal(reviewerState({ reviewHoldBy: 'tq-b', reviewHoldUntil: later(10) }, NOW).mode, 'HOLD');
  assert.equal(reviewerState({ reviewHoldBy: 'tq-b', reviewHoldUntil: NOW }, NOW).holderId, null);
  assert.equal(reviewerState({}, NOW).holderId, null);
});

test('Thẩm quyền khác thao tác khi hồ sơ đang có người giữ thì bị từ chối kèm tên người giữ', async () => {
  const { service } = fixture();
  const tx = { user: { findUnique: async () => people['tq-a'] } };
  await assert.rejects(assertReviewerTurn(tx, { reviewHoldBy: 'tq-a', reviewHoldUntil: later(5) }, B, NOW), e => e.getStatus() === 409 && /Thẩm quyền A đang xử lý/.test(e.message));
  await assert.rejects(assertReviewerTurn(tx, { reviewerId: 'tq-a' }, B, NOW), e => e.getStatus() === 409 && /đã nhận hồ sơ này/.test(e.message));
  await assertReviewerTurn(tx, { reviewerId: 'tq-a' }, A, NOW);
  await assertReviewerTurn(tx, { reviewHoldBy: 'tq-a', reviewHoldUntil: NOW }, B, NOW);
  assert.ok(service);
});

test('A mở hồ sơ thì giữ tạm 30 phút; B mở cùng lúc chỉ thấy A đang giữ; quá 30 phút B giữ được', async () => {
  const { state, service } = fixture();
  const first = await service.hold('loan-1', A, NOW);
  assert.equal(first.isMine, true);
  assert.equal(first.mode, 'HOLD');
  assert.equal(state.loan.reviewHoldUntil.getTime(), later(30).getTime());
  const second = await service.hold('loan-1', B, later(10));
  assert.equal(second.isMine, false);
  assert.equal(second.holderName, 'Thẩm quyền A');
  assert.equal(state.loan.reviewHoldBy, 'tq-a');
  const third = await service.hold('loan-1', B, later(31));
  assert.equal(third.isMine, true);
  assert.equal(state.loan.reviewHoldBy, 'tq-b');
});

test('A rời trang thì bỏ giữ tạm; B vào xử lý được ngay', async () => {
  const { state, service } = fixture();
  await service.hold('loan-1', A, NOW);
  const released = await service.release('loan-1', 'HOLD', A, later(1));
  assert.equal(released.holderId, null);
  assert.equal(state.loan.reviewHoldBy, null);
  assert.equal((await service.hold('loan-1', B, later(2))).isMine, true);
});

test('Thẩm quyền không độc lập mở hồ sơ không giữ hồ sơ', async () => {
  const { state, service } = fixture();
  const result = await service.hold('loan-1', { id: 'cbtd-1', activeRole: 'THAM_QUYEN' }, NOW);
  assert.equal(result.holderId, null);
  assert.equal(state.loan.reviewHoldBy, null);
});

test('người đã nhận hồ sơ trả lại hàng chờ thì các Thẩm quyền khác được báo; người chưa nhận không trả được', async () => {
  const { state, service } = fixture({ reviewerId: 'tq-a' });
  await assert.rejects(service.release('loan-1', 'CLAIM', B, NOW), e => e.getStatus() === 409);
  await service.release('loan-1', 'CLAIM', A, NOW);
  assert.equal(state.loan.reviewerId, null);
  assert.ok(state.events.some(event => event.kind === 'REVIEWER_RELEASED'));
  assert.deepEqual(state.notices.map(notice => notice.userId), ['tq-b']);
});

test('Quản lý chuyển hồ sơ A đã nhận sang B: B nhận, A và B được báo, có lịch sử; không chuyển cho người không độc lập', async () => {
  const { state, service } = fixture({ reviewerId: 'tq-a' });
  await assert.rejects(service.transferReviewer('loan-1', { toUserId: 'tq-b', reason: 'A nghỉ phép' }, A, NOW), e => e.getStatus() === 403);
  await assert.rejects(service.transferReviewer('loan-1', { toUserId: 'tq-b', reason: ' ' }, MANAGER, NOW), e => e.getStatus() === 400);
  await assert.rejects(service.transferReviewer('loan-1', { toUserId: 'cbtd-1', reason: 'x' }, MANAGER, NOW), e => e.getStatus() === 400);
  const result = await service.transferReviewer('loan-1', { toUserId: 'tq-b', reason: 'A nghỉ phép' }, MANAGER, NOW);
  assert.equal(result.holderId, 'tq-b');
  assert.equal(state.loan.reviewerId, 'tq-b');
  assert.deepEqual(state.notices.map(notice => notice.userId).sort(), ['tq-a', 'tq-b']);
  const event = state.events.find(item => item.kind === 'REVIEWER_TRANSFERRED');
  assert.deepEqual(event.payload, { from: 'tq-a', to: 'tq-b', reason: 'A nghỉ phép' });
  await assert.rejects(service.transferReviewer('loan-1', { toUserId: 'tq-b', reason: 'lặp' }, MANAGER, NOW), e => e.getStatus() === 409);
});

test('danh sách người nhận chỉ gồm Thẩm quyền độc lập và chỉ Quản lý xem được', async () => {
  const { service } = fixture();
  assert.deepEqual((await service.reviewerCandidates('loan-1', MANAGER)).map(person => person.id), ['tq-a', 'tq-b']);
  await assert.rejects(service.reviewerCandidates('loan-1', A), e => e.getStatus() === 403);
});

test('hàng việc: hồ sơ Thẩm quyền khác đã nhận nằm ở nhóm Thẩm quyền khác xử lý; người nhận và Quản lý vẫn thấy chờ quyết định', () => {
  const row = { currentStatus: 'PENDING_APPRAISAL', businessPolicyVersion: 'v', assignedTo: 'cbtd-1', intakeOfficerId: 'cbtd-1', reviewerId: 'tq-a', supplementRequests: [], coordinationRequests: [], appraisalReport: { status: 'SUBMITTED', versions: [{ evidenceHash: 'h' }], events: [] } };
  assert.deepEqual(classifyQueueRow(row, false, B), { group: 'OTHER_REVIEWER', reason: 'TAKEN_BY_OTHER' });
  assert.deepEqual(classifyQueueRow(row, false, A), { group: 'DECIDE', reason: 'SUBMITTED' });
  assert.deepEqual(classifyQueueRow(row, false, MANAGER), { group: 'DECIDE', reason: 'SUBMITTED' });
});
