import { Injectable, BadRequestException, NotFoundException, ForbiddenException, Logger, Optional } from '@nestjs/common';
import { LoanStatus, StageCode, SupplementStatus } from '@prisma/client';
import { PrismaService } from '../../prisma.service';
import {assertNoCoordinationConflict,obsoleteCoordination} from '../assignments/assignment-coordination';
import { PredictionService } from '../prediction/prediction.service';
import { TransitionStageDto } from './dto/transition-stage.dto';
import { CloseOverdueDto } from './dto/close-overdue.dto';
import { overdueAt as supplementDueAt } from '../supplements/supplement-deadlines';
import { waitingOn } from '../supplements/portal-supplement';
import { computeStageClosing, loadPauseIntervals, resolveStageSla } from './sla/sla-policy';
import { assertBranchAmount } from './loan-policy';
import { assertReportDecision, decisionRateReason, digest, isValidRate, proposedRateOf } from '../appraisal/appraisal.logic';
import { assertReviewerTurn } from '../appraisal/reviewer.logic';
import { randomUUID } from 'node:crypto';
import { assertRateInBand, bandView, findActiveBand, type RateBandView } from '../rate-bands/rate-band.logic';
import { GENERIC_REJECTION, isPublicRejectionReasonCode, OVERDUE_CLOSE_REASON_CODE, PUBLIC_REJECTION_REASONS } from '../portal/portal.tracking';
import { PortalMailer } from '../portal/portal.mailer';
import { Prisma } from '@prisma/client';

function decisionNotice(applicationCode: string, dto: TransitionStageDto) {
  if (dto.targetStatus === LoanStatus.APPROVED) {
    return {
      title: 'Hồ sơ đã được phê duyệt',
      message: `Hồ sơ ${applicationCode} đã được phê duyệt ${Number(dto.approvedAmount).toLocaleString('vi-VN')} VNĐ, lãi suất ${Number(dto.interestRate).toLocaleString('vi-VN')}%/năm.`,
    };
  }
  const code = dto.rejectionReasonCode as string;
  return {
    title: 'Hồ sơ bị từ chối',
    message: `Hồ sơ ${applicationCode} bị từ chối: ${code} - ${PUBLIC_REJECTION_REASONS[code]}. Giải trình: ${dto.rejectionNote?.trim()}`,
  };
}

@Injectable()
export class WorkflowService {
  private readonly logger = new Logger(WorkflowService.name);
  constructor(private prisma: PrismaService, private predictionService: PredictionService, @Optional() private mailer?: PortalMailer) {}
  getWorkflowStages() { return this.prisma.workflowStage.findMany({ orderBy: { orderIndex: 'asc' } }); }
  async getWorkflowHistory(applicationId: string) {
    return this.prisma.applicationStageHistory.findMany({ where: { applicationId }, include: { stage: true, handler: { select: { id: true, fullName: true, username: true } } }, orderBy: { enteredAt: 'asc' } });
  }
  async transitionStage(applicationId: string, dto: TransitionStageDto, user: { id: string; activeRole: string }, clock: Date = new Date(), transaction?: Prisma.TransactionClient) {
    const run = async (tx: Prisma.TransactionClient) => {
      // Serialize competing transitions of the same application.
      await tx.$queryRaw`SELECT id FROM loan_applications WHERE id = ${applicationId} FOR UPDATE`;
      const loan = await tx.loanApplication.findUnique({ where: { id: applicationId } });
      if (!loan) throw new NotFoundException('Không tìm thấy hồ sơ.');
      await assertNoCoordinationConflict(tx,{applicationId},user.id,dto.targetStage==='HOAN_TAT'&&['APPROVED','REJECTED'].includes(dto.targetStatus));
      if (loan.completedAt || loan.currentStage === StageCode.HOAN_TAT) throw new BadRequestException('Hồ sơ đã kết thúc, không thể chuyển trạng thái.');
      if (loan.currentStatus === LoanStatus.SUPPLEMENT_REQUIRED) throw new BadRequestException('Cần giải quyết yêu cầu bổ sung trước khi chuyển công đoạn.');
      const fromReception = loan.currentStage === StageCode.TIEP_NHAN;
      if (user.activeRole !== (fromReception ? 'CBTD' : 'THAM_QUYEN')) throw new ForbiddenException('Vai trò đang dùng không được xử lý công đoạn này.');
      if (fromReception && loan.assignedTo !== user.id) throw new ForbiddenException('Hồ sơ chưa được phân công cho bạn.');
      if (!fromReception && loan.assignedTo === user.id) throw new ForbiddenException('Bạn đã xử lý hồ sơ này ở công đoạn Tiếp nhận nên không được tự thẩm định hoặc phê duyệt.');
      let decidedReport: { report: any; version: any } | null = null;
      let rateDecision: { approvedInterestRate: number; proposedInterestRate: number | null; interestRateReason: string | null; band: RateBandView | null } | null = null;
      if (loan.businessPolicyVersion) {
        assertBranchAmount(loan.officialAmount || loan.proposedAmount);
        if (fromReception) {
          const report = await tx.appraisalReport.findUnique({where:{applicationId}});
          if (report?.status !== 'SUBMITTED') throw new BadRequestException('Cần lập và trình tờ trình trước khi chuyển Thẩm định.');
        } else {
          decidedReport = await assertReportDecision(tx,loan,user,dto.reportVersionId);
        }
      }
      if (!fromReception) await assertReviewerTurn(tx, loan, user, clock);
      const amount = Number(loan.officialAmount || loan.proposedAmount);
      if (fromReception) {
        if (dto.targetStage !== StageCode.THAM_DINH || dto.targetStatus !== LoanStatus.PENDING_APPRAISAL) throw new BadRequestException('Tiếp nhận chỉ được chuyển sang Thẩm định.');
        if (!loan.isDocumentComplete || loan.currentStatus !== LoanStatus.CHECKED) throw new BadRequestException('Cần xác nhận đầy đủ chứng từ trước khi chuyển thẩm định.');
      } else if (dto.targetStage === StageCode.HOAN_TAT && dto.targetStatus === LoanStatus.REJECTED) {
        if (!isPublicRejectionReasonCode(dto.rejectionReasonCode)) throw new BadRequestException('Mã lý do từ chối không hợp lệ. Phải thuộc danh mục chuẩn TC01-TC05.');
        if (dto.rejectionReasonCode === OVERDUE_CLOSE_REASON_CODE) throw new BadRequestException('TC05 chỉ dùng khi Quản lý đóng hồ sơ quá hạn bổ sung. Thẩm quyền từ chối bằng TC01–TC04.');
        if (!dto.rejectionNote?.trim()) throw new BadRequestException('Cần mã và lý do từ chối.');
      } else if (dto.targetStage === StageCode.HOAN_TAT && dto.targetStatus === LoanStatus.APPROVED) {
        if (amount > 10000000000) throw new BadRequestException('Khoản vay vượt hạn mức chi nhánh (tối đa 10 tỷ), không thể phê duyệt.');
        if (!Number.isFinite(dto.approvedAmount) || dto.approvedAmount! <= 0 || dto.approvedAmount! > amount) throw new BadRequestException('Số tiền phê duyệt phải dương và không vượt hạn mức.');
        if (!isValidRate(dto.interestRate)) throw new BadRequestException('Lãi suất phải từ 0 đến 100%/năm, tối đa 2 chữ số thập phân.');
        const band = await findActiveBand(tx, loan.loanType, loan.loanTermMonths, clock);
        assertRateInBand(dto.interestRate, band, loan.loanType, 'Lãi suất phê duyệt');
        const proposedInterestRate = decidedReport ? proposedRateOf(decidedReport.version.content) : null;
        if (decidedReport && proposedInterestRate === null) throw new BadRequestException('Tờ trình chưa có lãi suất đề xuất. Yêu cầu CBTD làm rõ và trình lại với lãi suất đề xuất trước khi phê duyệt.');
        if (decidedReport) rateDecision = { approvedInterestRate: dto.interestRate, proposedInterestRate, interestRateReason: decisionRateReason(dto.interestRate, proposedInterestRate, dto.interestRateReason), band: bandView(band) };
      } else throw new BadRequestException('Cặp công đoạn và trạng thái không hợp lệ.');
      if (dto.officialAmount !== undefined) throw new BadRequestException('Xác định hạn mức ở công đoạn tiếp nhận, trước khi chuyển thẩm định.');
      const target = await tx.workflowStage.findUnique({ where: { stageCode: dto.targetStage } });
      if (!target) throw new BadRequestException('Chưa cấu hình công đoạn đích.');
      if (decidedReport) {
        await tx.appraisalReport.update({ where: { id: decidedReport.report.id }, data: { status: 'DECIDED', decidedVersionId: decidedReport.version.id, revision: { increment: 1 } } });
        if (rateDecision) await tx.appraisalReportEvent.create({ data: { reportId: decidedReport.report.id, actorId: user.id, kind: 'RATE_DECIDED', clientRequestId: randomUUID(), payloadHash: digest(rateDecision), payload: rateDecision } });
      }
      const now = clock;
      const terminal = dto.targetStage === StageCode.HOAN_TAT;
      if(terminal)await obsoleteCoordination(tx,{applicationId},'LOAN_COMPLETED');
      // Cách tính của công đoạn mới được chốt ngay lúc mở; công đoạn đang mở giữ cách tính đã lưu của nó.
      const mode = await resolveStageSla(tx, now, !terminal);
      const current = await tx.applicationStageHistory.findFirst({ where: { applicationId, exitedAt: null }, orderBy: { enteredAt: 'desc' } });
      if (current) {
        const closing = computeStageClosing(current, await loadPauseIntervals(tx, current.id, current.slaPolicy), now);
        await tx.applicationStageHistory.update({ where: { id: current.id }, data: { exitedAt: now, ...closing, handledBy: user.id } });
      }
      await tx.applicationStageHistory.create({ data: {
        applicationId, stageId: target.id, enteredAt: now, slaStandardHours: target.standardSlaHours,
        handledBy: user.id, notes: dto.notes, ...mode,
        ...(terminal ? { exitedAt: now, actualDurationHours: 0, netWorkDurationHours: 0 } : {}),
      } });
      if (terminal && loan.assignedTo) {
        await tx.internalNotification.createMany({ data: [{ userId: loan.assignedTo, applicationId, ...decisionNotice(loan.applicationCode, dto) }] });
      }
      return tx.loanApplication.update({ where: { id: applicationId }, data: {
        currentStage: dto.targetStage, currentStatus: dto.targetStatus,
        completedAt: terminal ? now : null,
        ...(terminal && !fromReception ? { reviewerId: user.id, reviewHoldBy: null, reviewHoldUntil: null } : {}),
        ...(dto.targetStatus === LoanStatus.APPROVED ? { approvedAmount: dto.approvedAmount, interestRate: dto.interestRate } : {}),
        ...(dto.targetStatus === LoanStatus.REJECTED ? { rejectionReasonCode: dto.rejectionReasonCode, rejectionNote: dto.rejectionNote } : {}),
      } });
    };
    const updated = transaction ? await run(transaction) : await this.prisma.$transaction(run, { timeout: 30000 });
    if (!transaction && updated.currentStage !== StageCode.HOAN_TAT) {
      try { await this.predictionService.predictForApplication(applicationId); }
      catch (err) { this.logger.warn(`Không cập nhật được dự báo AI: ${(err as Error).message}`); }
    }
    if (!transaction) this.notifyDecision(updated);
    return updated;
  }

  /** Best effort after commit: only portal loans are emailed, and a delivery failure never undoes the decision. */
  private notifyDecision(loan: { id: string; applicationCode: string; currentStatus: LoanStatus; rejectionReasonCode?: string | null }) {
    if (!this.mailer || (loan.currentStatus !== LoanStatus.APPROVED && loan.currentStatus !== LoanStatus.REJECTED && loan.currentStatus !== LoanStatus.CLOSED_TIMEOUT)) return;
    const mailer = this.mailer;
    const outcome = loan.currentStatus;
    void (async () => {
      const request = await this.prisma.portalRequest.findUnique({ where: { loanId: loan.id }, select: { reference: true, account: { select: { email: true } } } });
      if (!request?.account?.email) return;
      const reason = outcome === LoanStatus.REJECTED
        ? (isPublicRejectionReasonCode(loan.rejectionReasonCode) ? PUBLIC_REJECTION_REASONS[loan.rejectionReasonCode] : GENERIC_REJECTION)
        : outcome === LoanStatus.CLOSED_TIMEOUT ? PUBLIC_REJECTION_REASONS[OVERDUE_CLOSE_REASON_CODE] : null;
      await mailer.sendDecisionResult(request.account.email, request.reference, loan.applicationCode, outcome, reason);
    })().catch(() => this.logger.warn(`Không gửi được email kết quả hồ sơ ${loan.applicationCode}.`));
  }

  /**
   * DEC-02 / TK-08: Quản lý đóng thủ công hồ sơ đã quá hạn bổ sung sang CLOSED_TIMEOUT.
   * Không có đường đóng tự động. Hồ sơ vào công đoạn HOAN_TAT nên mọi thao tác ghi sau đó bị khóa.
   */
  async closeOverdueSupplement(applicationId: string, dto: CloseOverdueDto, user: { id: string; activeRole: string }, now: Date = new Date()) {
    if (user.activeRole !== 'QUAN_LY') throw new ForbiddenException('Chỉ Quản lý được đóng hồ sơ quá hạn bổ sung.');
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('Cần nhập lý do đóng hồ sơ.');
    const closed = await this.prisma.$transaction(async tx => {
      // Khóa hồ sơ để không tranh chấp với hoàn tất bổ sung hoặc chuyển bước.
      await tx.$queryRaw`SELECT id FROM loan_applications WHERE id = ${applicationId} FOR UPDATE`;
      const loan = await tx.loanApplication.findUnique({ where: { id: applicationId } });
      if (!loan) throw new NotFoundException('Không tìm thấy hồ sơ.');
      await assertNoCoordinationConflict(tx,{applicationId},user.id);
      if (loan.assignedTo === user.id || (loan.intakeOfficerId && loan.intakeOfficerId === user.id)) {
        throw new ForbiddenException('Bạn đang phụ trách hoặc là người tiếp nhận ban đầu của hồ sơ này nên không được tự đóng hồ sơ.');
      }
      if (loan.completedAt || loan.currentStage === StageCode.HOAN_TAT) throw new BadRequestException('Hồ sơ đã kết thúc.');
      if (loan.currentStatus !== LoanStatus.SUPPLEMENT_REQUIRED) throw new BadRequestException('Chỉ đóng được hồ sơ đang chờ bổ sung.');
      const pending = await tx.supplementRequest.findMany({ where: { applicationId, status: SupplementStatus.PENDING } });
      // Chỉ yêu cầu còn chờ doanh nghiệp mới được tính quá hạn; doanh nghiệp đã gửi đủ thì ngân hàng phải kiểm tra, không đóng thay.
      if (!pending.some(item => waitingOn(item) === 'ENTERPRISE' && supplementDueAt(item.requestedAt, item.deadlineAt).getTime() <= now.getTime())) {
        throw new BadRequestException('Hồ sơ chưa quá hạn bổ sung.');
      }
      const target = await tx.workflowStage.findUnique({ where: { stageCode: StageCode.HOAN_TAT } });
      if (!target) throw new BadRequestException('Chưa cấu hình công đoạn kết thúc.');

      await tx.supplementRequest.updateMany({ where: { applicationId, status: SupplementStatus.PENDING }, data: { status: SupplementStatus.EXPIRED } });

      // Hồ sơ đang chờ bổ sung nên đồng hồ SLA đang tạm dừng: tính nốt thời gian tạm dừng trước khi đóng công đoạn.
      const mode = await resolveStageSla(tx, now, false);
      const current = await tx.applicationStageHistory.findFirst({ where: { applicationId, exitedAt: null }, orderBy: { enteredAt: 'desc' } });
      if (current) {
        const closing = computeStageClosing(current, await loadPauseIntervals(tx, current.id, current.slaPolicy), now);
        await tx.applicationStageHistory.update({ where: { id: current.id }, data: { exitedAt: now, pausedAt: null, ...closing, handledBy: user.id } });
        // Khoảng dừng PA1 còn mở được đóng cùng công đoạn để không còn khoảng "đang dừng" trên công đoạn đã kết thúc.
        await tx.applicationStagePause.updateMany({ where: { historyId: current.id, endedAt: null }, data: { endedAt: now } });
      }
      await tx.applicationStageHistory.create({ data: {
        applicationId, stageId: target.id, enteredAt: now, exitedAt: now, actualDurationHours: 0, netWorkDurationHours: 0,
        slaStandardHours: target.standardSlaHours, handledBy: user.id, ...mode,
        notes: `Đóng hồ sơ do quá hạn bổ sung: ${reason}`,
      } });
      await obsoleteCoordination(tx,{applicationId},'LOAN_COMPLETED');
      if (loan.assignedTo) await tx.internalNotification.createMany({ data: [{ userId: loan.assignedTo, applicationId, title: 'Hồ sơ đã đóng do quá hạn bổ sung', message: `Hồ sơ ${loan.applicationCode} đã được Quản lý đóng do doanh nghiệp không bổ sung chứng từ đúng hạn.` }] });
      return tx.loanApplication.update({ where: { id: applicationId }, data: {
        currentStage: StageCode.HOAN_TAT, currentStatus: LoanStatus.CLOSED_TIMEOUT, completedAt: now, rejectionReasonCode: OVERDUE_CLOSE_REASON_CODE, rejectionNote: reason, updatedAt: now,
      } });
    });
    this.notifyDecision(closed);
    return closed;
  }
}
