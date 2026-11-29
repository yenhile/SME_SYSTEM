import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { digest } from './appraisal.logic';

/** Thẩm quyền mở hồ sơ thì giữ tạm; không thao tác quá chừng này phút thì hồ sơ tự trả về hàng chờ. */
export const REVIEW_HOLD_MINUTES = 30;
const HOLD_MS = REVIEW_HOLD_MINUTES * 60 * 1000;

export type ReviewerMode = 'CLAIMED' | 'HOLD';
export interface ReviewerFacts { reviewerId?: string | null; reviewHoldBy?: string | null; reviewHoldUntil?: Date | string | null }
export interface ReviewerState { holderId: string | null; mode: ReviewerMode | null; holdUntil: Date | null }

/** Người đã nhận hồ sơ (yêu cầu làm rõ, bổ sung hoặc được Quản lý chuyển) đứng trước người đang giữ tạm. */
export function reviewerState(loan: ReviewerFacts, now: Date): ReviewerState {
  if (loan.reviewerId) return { holderId: loan.reviewerId, mode: 'CLAIMED', holdUntil: null };
  const until = loan.reviewHoldUntil ? new Date(loan.reviewHoldUntil) : null;
  if (loan.reviewHoldBy && until && until.getTime() > now.getTime()) return { holderId: loan.reviewHoldBy, mode: 'HOLD', holdUntil: until };
  return { holderId: null, mode: null, holdUntil: null };
}

export const holdUntil = (now: Date) => new Date(now.getTime() + HOLD_MS);

export function reviewerBlockMessage(mode: ReviewerMode, name: string) {
  return mode === 'CLAIMED'
    ? `Thẩm quyền ${name} đã nhận hồ sơ này. Bạn chỉ được xem.`
    : `Thẩm quyền ${name} đang xử lý hồ sơ này. Bạn chỉ được xem; hồ sơ trả về hàng chờ khi người đó rời đi hoặc không thao tác ${REVIEW_HOLD_MINUTES} phút.`;
}

async function holderName(tx: any, id: string) {
  const user = await tx.user.findUnique({ where: { id }, select: { fullName: true, username: true } });
  return user?.fullName || user?.username || 'khác';
}

/** Gọi trong giao dịch đã khóa hồ sơ, trước mọi thao tác của Thẩm quyền ở công đoạn Thẩm định. */
export async function assertReviewerTurn(tx: any, loan: ReviewerFacts, user: { id: string }, now: Date) {
  const state = reviewerState(loan, now);
  if (state.holderId && state.holderId !== user.id) throw new ConflictException(reviewerBlockMessage(state.mode!, await holderName(tx, state.holderId)));
}

/** Ghi một sự kiện về người nhận hồ sơ vào lịch sử tờ trình; hồ sơ không có tờ trình thì không có lịch sử để ghi. */
export async function recordReviewerEvent(tx: any, applicationId: string, actorId: string, kind: 'REVIEWER_CLAIMED' | 'REVIEWER_RELEASED' | 'REVIEWER_TRANSFERRED', payload: Record<string, unknown>) {
  const report = await tx.appraisalReport.findUnique({ where: { applicationId }, select: { id: true } });
  if (!report) return;
  await tx.appraisalReportEvent.create({ data: { reportId: report.id, actorId, kind, clientRequestId: randomUUID(), payloadHash: digest({ kind, payload }), payload } });
}

/** Thẩm quyền yêu cầu làm rõ hoặc bổ sung thì nhận hẳn hồ sơ cho tới khi có quyết định cuối. */
export async function claimReview(tx: any, loan: { id: string } & ReviewerFacts, user: { id: string }) {
  if (loan.reviewerId === user.id) return;
  await tx.loanApplication.update({ where: { id: loan.id }, data: { reviewerId: user.id, reviewHoldBy: null, reviewHoldUntil: null } });
  await recordReviewerEvent(tx, loan.id, user.id, 'REVIEWER_CLAIMED', { reviewerId: user.id });
}
