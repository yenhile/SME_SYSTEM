import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

let server;
let table;
let queue;
let dashboard;
let report;
let sla;
before(async () => {
  server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
  table = await server.ssrLoadModule('/src/components/LoanTable.tsx');
  queue = await server.ssrLoadModule('/src/components/AppraisalQueue.tsx');
  dashboard = await server.ssrLoadModule('/src/components/dashboard/ApproverDashboard.tsx');
  report = await server.ssrLoadModule('/src/components/AppraisalReportCard.tsx');
  sla = await server.ssrLoadModule('/src/slaDisplay.ts');
});
after(() => server?.close());

const summary = over => ({ policy: 'PA1', standardHours: 40, netWorkHours: 30, remainingHours: 10, dueAt: '2026-12-11T05:00:00.000Z', waitingEnterprise: false, isOverdue: false, error: null, ...over });
const prediction = (riskLevel, delayProbability) => ({ id: 'p', riskLevel, delayProbability, topReasonsJson: '["Đã dùng 31.2/40 giờ làm việc, còn 8.8 giờ"]', modelVersion: 'v4.0-THAM_DINH', predictionTimestamp: '2026-12-09T14:58:00.000Z' });
const loan = (over = {}) => ({
  id: '1', applicationCode: 'SME-20261201-8003', currentStage: 'THAM_DINH', currentStatus: 'PENDING_APPRAISAL', completedAt: null, businessPolicyVersion: 'V1',
  company: { companyName: 'Công ty A', taxCode: '0000100193' }, slaSummary: summary(), delayPredictions: [prediction('CAO', 0.75)], predictionStatus: 'AVAILABLE', supplementRequests: [], ...over,
});
const urgent = () => loan();
const overdue = () => loan({ slaSummary: summary({ isOverdue: true, remainingHours: 0 }), delayPredictions: [prediction('CAO', 0.7285)] });
const normal = () => loan({ delayPredictions: [prediction('THAP', 0.2)] });
const none = () => loan({ delayPredictions: [], predictionStatus: 'NONE' });
const paused = (probability = 0.75) => loan({ currentStatus: 'SUPPLEMENT_REQUIRED', slaSummary: summary({ waitingEnterprise: true, dueAt: null }), delayPredictions: [prediction('CAO', probability)] });
const text = html => html.replace(/ title="[^"]*"/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const queueCell = row => renderToStaticMarkup(createElement(queue.QueueDeadline, { loan: row }));
const dashCell = row => renderToStaticMarkup(createElement(dashboard.QueueSlaChips, { loan: row }));

test('the appraisal queue names the urgent forecast and the overdue loan on the row', () => {
  assert.match(text(queueCell(urgent())), /Nguy cơ: Khẩn/);
  assert.match(queueCell(urgent()), /title="Nguy cơ trễ SLA: Khẩn · 75,0%"/);
  assert.match(queueCell(overdue()), /lt-status lt-status-red">Quá hạn</);
  assert.doesNotMatch(queueCell(overdue()), /Khẩn/);
});

test('the appraisal queue says when there is no forecast and never calls it normal', () => {
  assert.match(text(queueCell(none())), /Chưa có dự báo/);
  assert.doesNotMatch(queueCell(none()), /Bình thường/);
  assert.doesNotMatch(text(queueCell(normal())), /Chưa có dự báo|Nguy cơ/);
  assert.doesNotMatch(text(queueCell({ ...overdue(), delayPredictions: [], predictionStatus: 'NONE' })), /Chưa có dự báo/);
});

test('the approver dashboard shows the urgent forecast next to the SLA state', () => {
  assert.match(text(dashCell(urgent())), /^Trong hạn Nguy cơ: Khẩn$/);
  assert.equal(text(dashCell(overdue())), 'Quá hạn');
  assert.equal(text(dashCell(normal())), 'Trong hạn');
  assert.equal(text(dashCell(none())), 'Trong hạn');
});

test('a loan paused for the enterprise carries no urgent mark', () => {
  assert.match(text(queueCell(paused())), /Tạm dừng/);
  assert.doesNotMatch(queueCell(paused()), /Khẩn|Quá hạn/);
  assert.equal(text(dashCell(paused())), 'Tạm dừng');
  assert.equal(table.rowAttention(paused()), null);
  assert.equal(table.rowAttention(urgent()), 'danger');
  assert.equal(table.rowAttention(overdue()), 'danger');
});

test('only the lists of the authority carry the prefix; other lists keep their wording', () => {
  assert.equal(text(renderToStaticMarkup(createElement(table.LoanStatusBadges, { loan: urgent() }))), 'Đang thẩm định Khẩn');
  assert.equal(text(renderToStaticMarkup(createElement(table.LoanStatusBadges, { loan: urgent(), riskPrefix: true }))), 'Đang thẩm định Nguy cơ: Khẩn');
  assert.equal(text(renderToStaticMarkup(createElement(table.LoanStatusBadges, { loan: overdue(), riskPrefix: true }))), 'Đang thẩm định Quá hạn');
});

test('the risk block follows the real SLA state instead of an old forecast', () => {
  assert.deepEqual(sla.riskView(overdue()), { text: 'Quá hạn', showReasons: false });
  assert.deepEqual(sla.riskView({ ...overdue(), delayPredictions: [], predictionStatus: 'NONE' }), { text: 'Quá hạn', showReasons: false });
  assert.deepEqual(sla.riskView(paused(1)), { text: 'SLA tạm dừng', showReasons: false });
  assert.deepEqual(sla.riskView(urgent()), { text: 'Khẩn · 75,0%', showReasons: true });
  assert.deepEqual(sla.riskView(urgent(), 0), { text: 'Khẩn · 75%', showReasons: true });
  assert.deepEqual(sla.riskView(none()), { text: 'Chưa dự báo', showReasons: false });
});

test('a closed loan is not shown as still being clarified', () => {
  const view = { id: 'r', status: 'CLARIFICATION_REQUIRED', clarification: { message: 'Làm rõ doanh thu' }, versions: [{ id: 'v1', sequence: 1, content: {}, submittedAt: '2026-11-29T10:00:00.000Z' }], events: [] };
  const card = (row, finished) => text(renderToStaticMarkup(createElement(report.AppraisalReportCard, { loan: row, report: view, finished })));
  assert.doesNotMatch(card(loan({ currentStage: 'HOAN_TAT', currentStatus: 'CLOSED_TIMEOUT', completedAt: '2026-11-29T15:00:00.000Z' }), true), /CBTD đang làm rõ|Yêu cầu làm rõ:/);
  assert.match(card(loan(), false), /CBTD đang làm rõ .*Yêu cầu làm rõ:/);
});
