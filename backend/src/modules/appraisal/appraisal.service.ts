import { Injectable, Logger, BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma.service';
import { WorkflowService } from '../workflow/workflow.service';
import { PredictionService } from '../prediction/prediction.service';
import { assertOfficialAmount, BRANCH_POLICY, LoanActor } from '../workflow/loan-policy';
import { assertIndependent, digest, isEvidenceChanged, proposedRateOf, reportEvidence, validateReport } from './appraisal.logic';
import { assertRateInBand, findActiveBand } from '../rate-bands/rate-band.logic';
import {assertNoCoordinationConflict} from '../assignments/assignment-coordination';
import { COUNTED_APPRAISER_WHERE } from '../users/account-rules';
import { assertReviewerTurn, claimReview, holdUntil, recordReviewerEvent, reviewerState } from './reviewer.logic';
@Injectable()
export class AppraisalService {
  private readonly logger = new Logger(AppraisalService.name);
  constructor(private prisma:PrismaService,private workflow:WorkflowService,private prediction:PredictionService) {}
  async view(id:string, actor?: { id: string; activeRole?: string }) {
    const report = await this.prisma.appraisalReport.findUnique({where:{applicationId:id},include:{versions:{orderBy:{sequence:'desc'}},events:{orderBy:{createdAt:'asc'}}}});
    if (!report) return null;
    if (!actor?.id) return report;

    const loan = await this.prisma.loanApplication.findUnique({ where: { id } });

    let isIndependent = true;
    let clarifyBlockReason: string | null = null;
    if (loan) {
      if (loan.assignedTo === actor.id) {
        isIndependent = false;
        clarifyBlockReason = 'Bạn đang phụ trách hồ sơ này nên không được yêu cầu làm rõ (Maker-Checker).';
      } else if (loan.intakeOfficerId && loan.intakeOfficerId === actor.id) {
        isIndependent = false;
        clarifyBlockReason = 'Bạn là người tiếp nhận ban đầu của hồ sơ này nên không được yêu cầu làm rõ (Maker-Checker).';
      } else {
        const authored = await this.prisma.appraisalReportEvent.findFirst({
          where: {
            reportId: report.id,
            actorId: actor.id,
            kind: { in: ['DRAFT_SAVED', 'SUBMITTED'] },
          },
        });
        if (authored) {
          isIndependent = false;
          clarifyBlockReason = 'Bạn đã tham gia lập hoặc sửa tờ trình nên không được yêu cầu làm rõ (Maker-Checker).';
        }
      }
    }

    const latest = report.versions[0];
    const awaitingDecision = report.status === 'SUBMITTED' && loan?.currentStage === 'THAM_DINH' && !loan.completedAt && Boolean(latest);
    const evidenceChanged = awaitingDecision ? await isEvidenceChanged(this.prisma, loan, latest.evidenceHash) : false;
    const clarifications = report.events.filter(event => event.kind === 'CLARIFICATION_REQUESTED');
    const people = [...new Set([...report.versions.map(version => version.submittedBy), ...clarifications.map(event => event.actorId)])];
    const authors = people.length
      ? await this.prisma.user.findMany({ where: { id: { in: people } }, select: { id: true, fullName: true, username: true } })
      : [];
    const authorNames = new Map(authors.map(author => [author.id, author.fullName || author.username]));

    return {
      ...report,
      versions: report.versions.map(version => ({ ...version, submittedByName: authorNames.get(version.submittedBy) ?? null })),
      events: report.events.map(event => ({ ...event, actorName: event.kind === 'CLARIFICATION_REQUESTED' ? authorNames.get(event.actorId) ?? null : null })),
      evidenceChanged,
      makerChecker: {
        isIndependent,
        canClarify: isIndependent,
        clarifyBlockReason,
      },
      reviewer: loan ? await this.reviewerView(loan, actor, new Date()) : null,
    };
  }
  private body(body:any) {
    if (!body || Object.keys(body).some(k=>!['expectedRevision','clientRequestId','content','message'].includes(k)) || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision<0
      || typeof body.clientRequestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.clientRequestId)) throw new BadRequestException('Cần phiên bản và mã thao tác UUID hợp lệ.');
  }
  async mutate(id:string,kind:'DRAFT_SAVED'|'SUBMITTED'|'CLARIFICATION_REQUESTED',body:any,user:LoanActor) {
    this.body(body);
    const payloadHash=digest({kind,body}); let firstTransition=false,replayed=false;
    await this.prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM loan_applications WHERE id=${id} FOR UPDATE`;
      const loan=await tx.loanApplication.findUnique({where:{id}});
      if (!loan) throw new NotFoundException('Không tìm thấy hồ sơ.');
      if (loan.businessPolicyVersion !== BRANCH_POLICY) throw new BadRequestException('Hồ sơ này giữ quy trình trước khi áp dụng tờ trình mới.');
      if (loan.completedAt || loan.currentStage==='HOAN_TAT') throw new ForbiddenException('Hồ sơ đã kết thúc.');
      await assertNoCoordinationConflict(tx,{applicationId:id},user.id);
      const author=kind!=='CLARIFICATION_REQUESTED';
      if (author) {
        if (user.activeRole!=='CBTD' || loan.assignedTo!==user.id) throw new ForbiddenException('Chỉ CBTD đang được phân công được lập tờ trình.');
      } else {
        if(user.activeRole!=='THAM_QUYEN' || loan.currentStage!=='THAM_DINH') throw new ForbiddenException('Chỉ Thẩm quyền tại Thẩm định được yêu cầu làm rõ.');
        await assertIndependent(tx,loan,user);
        await assertReviewerTurn(tx,loan,user,new Date());
      }
      let report=await tx.appraisalReport.findUnique({where:{applicationId:id}});
      if (report) {
        const prior=await tx.appraisalReportEvent.findUnique({where:{reportId_clientRequestId:{reportId:report.id,clientRequestId:body.clientRequestId}}});
        if(prior) {
          if(prior.actorId!==user.id || prior.payloadHash!==payloadHash) throw new ConflictException('Mã thao tác đã được dùng với nội dung khác.');
          replayed=true;return;
        }
      }
      if ((report?.revision ?? 0)!==body.expectedRevision) throw new ConflictException('Tờ trình đã thay đổi. Vui lòng tải lại.');
      if(!report) report=await tx.appraisalReport.create({data:{applicationId:id,draft:{}}});
      if(kind==='CLARIFICATION_REQUESTED') {
        if(report.status!=='SUBMITTED' || typeof body.message!=='string' || !body.message.trim() || body.message.length>4000) throw new BadRequestException('Cần nội dung làm rõ cụ thể cho bản đã trình.');
        await tx.appraisalReport.update({where:{id:report.id},data:{status:'CLARIFICATION_REQUIRED',revision:{increment:1},clarification:{message:body.message.trim(),actorId:user.id,at:new Date().toISOString()}}});
        await tx.internalNotification.create({data:{userId:loan.assignedTo!,applicationId:id,title:'Tờ trình cần làm rõ',message:`Hồ sơ ${loan.applicationCode}: ${body.message.trim()}`}});
        await claimReview(tx,loan,user);
      } else {
        if(!['DRAFT','CLARIFICATION_REQUIRED'].includes(report.status)) throw new ConflictException('Bản đã trình được khóa. Chỉ sửa khi có yêu cầu làm rõ.');
        if(loan.currentStage!=='TIEP_NHAN' && report.status!=='CLARIFICATION_REQUIRED') throw new ForbiddenException('Chưa mở quyền sửa tờ trình tại công đoạn này.');
        const content=validateReport(kind==='DRAFT_SAVED'?body.content:report.draft,kind==='SUBMITTED');
        if(kind==='SUBMITTED') {
          if(loan.currentStatus==='SUPPLEMENT_REQUIRED' || await tx.supplementRequest.count({where:{applicationId:id,status:'PENDING'}})) throw new ConflictException('Cần hoàn tất bổ sung trước khi trình.');
          if(loan.currentStage==='TIEP_NHAN' && (!loan.isDocumentComplete || loan.currentStatus!=='CHECKED')) throw new BadRequestException('Cần xác nhận đủ chứng từ trước khi trình.');
          if(!loan.officialAmount) throw new BadRequestException('Cần xác nhận hạn mức chính thức trước khi trình.');
          assertOfficialAmount(loan.officialAmount, loan.proposedAmount);
          assertRateInBand(proposedRateOf(content)!, await findActiveBand(tx, loan.loanType, loan.loanTermMonths, new Date()), loan.loanType, 'Lãi suất đề xuất');
          const evidence=await reportEvidence(tx,loan);
          const sequence=await tx.appraisalReportVersion.count({where:{reportId:report.id}})+1;
          await tx.appraisalReportVersion.create({data:{reportId:report.id,sequence,content,evidence,evidenceHash:digest(evidence),submittedBy:user.id}});
          await tx.appraisalReport.update({where:{id:report.id},data:{status:'SUBMITTED',draft:content,revision:{increment:1}}});
          if(loan.currentStage==='TIEP_NHAN') {
            await this.workflow.transitionStage(id,{targetStage:'THAM_DINH',targetStatus:'PENDING_APPRAISAL'},user,new Date(),tx);
            firstTransition=true;
          }
          // Hồ sơ đã có Thẩm quyền nhận thì bản trình lại chỉ báo cho người đó.
          const reviewers=loan.reviewerId?[{id:loan.reviewerId}]:await tx.user.findMany({where:{isActive:true,roles:{some:{role:{code:'THAM_QUYEN'}}}},select:{id:true}});
          for(const reviewer of reviewers) if(reviewer.id!==user.id) await tx.internalNotification.create({data:{userId:reviewer.id,applicationId:id,title:'Tờ trình chờ xem xét',message:`Hồ sơ ${loan.applicationCode} đã trình bản ${sequence}.`}});
        } else await tx.appraisalReport.update({where:{id:report.id},data:{draft:content,revision:{increment:1}}});
      }
      await tx.appraisalReportEvent.create({data:{reportId:report.id,actorId:user.id,kind,clientRequestId:body.clientRequestId,payloadHash,payload:kind==='CLARIFICATION_REQUESTED'?{message:body.message.trim()}:{}}});
    },{timeout:30000});
    // Chấm lại khi trình (lần đầu hoặc bản mới sau làm rõ) và khi Thẩm quyền yêu cầu làm rõ; thao tác lặp (replay) không sinh dự báo trùng, lỗi ML chỉ ghi log.
    if(!replayed && (kind==='SUBMITTED' || kind==='CLARIFICATION_REQUESTED')) await this.prediction.predictForApplication(id).catch((err:any)=>this.logger.warn(`Không tạo được dự báo sau thao tác tờ trình hồ sơ ${id}: ${err?.message??err}`));
    return this.view(id);
  }

  /** Người xem chỉ thấy ai đang giữ hoặc đã nhận; không lộ thời điểm cho vai trò khác ngoài Thẩm quyền và Quản lý. */
  private async reviewerView(loan: any, actor: { id: string }, now: Date) {
    const state = reviewerState(loan, now);
    if (!state.holderId) return { holderId: null, holderName: null, mode: null, holdUntil: null, isMine: false };
    const holder = await this.prisma.user.findUnique({ where: { id: state.holderId }, select: { fullName: true, username: true } });
    return { holderId: state.holderId, holderName: holder?.fullName || holder?.username || null, mode: state.mode, holdUntil: state.holdUntil, isMine: state.holderId === actor.id };
  }

  private async lockOpenAppraisal(tx: any, id: string) {
    await tx.$queryRaw`SELECT id FROM loan_applications WHERE id=${id} FOR UPDATE`;
    const loan = await tx.loanApplication.findUnique({ where: { id } });
    if (!loan) throw new NotFoundException('Không tìm thấy hồ sơ.');
    if (loan.completedAt || loan.currentStage !== 'THAM_DINH') throw new ConflictException('Hồ sơ không còn ở công đoạn Thẩm định.');
    return loan;
  }

  /** Mở hồ sơ hoặc còn thao tác trên trang thì giữ tạm; Thẩm quyền không độc lập hoặc hồ sơ đã có người khác giữ thì chỉ nhận lại tình trạng. */
  async hold(id: string, user: LoanActor, now: Date = new Date()) {
    if (user.activeRole !== 'THAM_QUYEN') throw new ForbiddenException('Chỉ Thẩm quyền giữ hồ sơ để thẩm định.');
    return this.prisma.$transaction(async tx => {
      const loan = await this.lockOpenAppraisal(tx, id);
      const state = reviewerState(loan, now);
      const independent = await assertIndependent(tx, loan, user).then(() => true, () => false);
      if (independent && (!state.holderId || state.holderId === user.id) && state.mode !== 'CLAIMED') {
        await tx.loanApplication.update({ where: { id }, data: { reviewHoldBy: user.id, reviewHoldUntil: holdUntil(now) } });
        return this.reviewerView({ ...loan, reviewHoldBy: user.id, reviewHoldUntil: holdUntil(now) }, user, now);
      }
      return this.reviewerView(loan, user, now);
    });
  }

  /** Rời trang thì bỏ giữ tạm; "Trả lại hàng chờ" thì bỏ cả việc đã nhận. */
  async release(id: string, scope: 'HOLD' | 'CLAIM', user: LoanActor, now: Date = new Date()) {
    if (user.activeRole !== 'THAM_QUYEN') throw new ForbiddenException('Chỉ Thẩm quyền trả hồ sơ về hàng chờ.');
    if (scope !== 'HOLD' && scope !== 'CLAIM') throw new BadRequestException('Phạm vi trả hồ sơ không hợp lệ.');
    return this.prisma.$transaction(async tx => {
      const loan = await this.lockOpenAppraisal(tx, id);
      if (scope === 'CLAIM') {
        if (loan.reviewerId !== user.id) throw new ConflictException('Bạn chưa nhận hồ sơ này nên không có gì để trả lại.');
        await tx.loanApplication.update({ where: { id }, data: { reviewerId: null, reviewHoldBy: null, reviewHoldUntil: null } });
        await recordReviewerEvent(tx, id, user.id, 'REVIEWER_RELEASED', { reviewerId: user.id });
        await this.notifyReviewers(tx, loan, user.id, 'Hồ sơ trở lại hàng chờ', `Hồ sơ ${loan.applicationCode} đã được trả về hàng chờ thẩm định.`);
        return this.reviewerView({ ...loan, reviewerId: null, reviewHoldBy: null }, user, now);
      }
      if (loan.reviewHoldBy === user.id) await tx.loanApplication.update({ where: { id }, data: { reviewHoldBy: null, reviewHoldUntil: null } });
      return this.reviewerView(loan.reviewHoldBy === user.id ? { ...loan, reviewHoldBy: null } : loan, user, now);
    });
  }

  /** Thẩm quyền độc lập, đang hoạt động, không kiêm CBTD mới được Quản lý giao hồ sơ. */
  private async eligibleReviewers(tx: any, loan: any) {
    const people = await tx.user.findMany({ where: COUNTED_APPRAISER_WHERE, select: { id: true, fullName: true, username: true }, orderBy: { username: 'asc' } });
    const authored = await tx.appraisalReportEvent.findMany({ where: { report: { applicationId: loan.id }, kind: { in: ['DRAFT_SAVED', 'SUBMITTED'] } }, select: { actorId: true } });
    const excluded = new Set([loan.assignedTo, loan.intakeOfficerId, ...authored.map((event: any) => event.actorId)].filter(Boolean));
    return people.filter((person: any) => !excluded.has(person.id)).map((person: any) => ({ id: person.id, name: person.fullName || person.username }));
  }

  async reviewerCandidates(id: string, user: LoanActor) {
    if (user.activeRole !== 'QUAN_LY' && user.activeRole !== 'ADMIN') throw new ForbiddenException('Chỉ Quản lý chi nhánh chuyển người thẩm định.');
    const loan = await this.prisma.loanApplication.findUnique({ where: { id } });
    if (!loan) throw new NotFoundException('Không tìm thấy hồ sơ.');
    return this.eligibleReviewers(this.prisma, loan);
  }

  /** Quản lý chuyển hồ sơ đang Thẩm định sang Thẩm quyền khác (người đang giữ nghỉ, quá tải); không quyết định thay. */
  async transferReviewer(id: string, body: any, user: LoanActor, now: Date = new Date()) {
    if (user.activeRole !== 'QUAN_LY') throw new ForbiddenException('Chỉ Quản lý chi nhánh chuyển người thẩm định.');
    const toUserId = typeof body?.toUserId === 'string' ? body.toUserId : '';
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!toUserId) throw new BadRequestException('Cần chọn Thẩm quyền nhận hồ sơ.');
    if (!reason || reason.length > 1000) throw new BadRequestException('Cần nhập lý do chuyển (tối đa 1000 ký tự).');
    return this.prisma.$transaction(async tx => {
      const loan = await this.lockOpenAppraisal(tx, id);
      const previous = reviewerState(loan, now).holderId;
      if (previous === toUserId) throw new ConflictException('Thẩm quyền này đang giữ hồ sơ.');
      if (!(await this.eligibleReviewers(tx, loan)).some((person: any) => person.id === toUserId)) throw new BadRequestException('Người nhận phải là Thẩm quyền đang hoạt động, không kiêm CBTD và không tham gia lập hoặc tiếp nhận hồ sơ này.');
      await tx.loanApplication.update({ where: { id }, data: { reviewerId: toUserId, reviewHoldBy: null, reviewHoldUntil: null } });
      await recordReviewerEvent(tx, id, user.id, 'REVIEWER_TRANSFERRED', { from: previous, to: toUserId, reason });
      const notices = [{ userId: toUserId, applicationId: id, title: 'Bạn được giao thẩm định hồ sơ', message: `Quản lý chuyển hồ sơ ${loan.applicationCode} cho bạn thẩm định. Lý do: ${reason}` }];
      if (previous) notices.push({ userId: previous, applicationId: id, title: 'Hồ sơ đã chuyển người thẩm định', message: `Quản lý chuyển hồ sơ ${loan.applicationCode} sang Thẩm quyền khác. Lý do: ${reason}` });
      await tx.internalNotification.createMany({ data: notices });
      return this.reviewerView({ ...loan, reviewerId: toUserId }, user, now);
    });
  }

  private async notifyReviewers(tx: any, loan: any, exceptId: string, title: string, message: string) {
    const reviewers = await tx.user.findMany({ where: { isActive: true, roles: { some: { role: { code: 'THAM_QUYEN' } } } }, select: { id: true } });
    const data = reviewers.filter((reviewer: any) => reviewer.id !== exceptId).map((reviewer: any) => ({ userId: reviewer.id, applicationId: loan.id, title, message }));
    if (data.length) await tx.internalNotification.createMany({ data });
  }
}
