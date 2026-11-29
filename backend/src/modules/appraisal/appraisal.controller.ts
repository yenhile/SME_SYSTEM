import { Body, Controller, Get, HttpStatus, Param, Post, Put, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { RoleCode } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { LoanAccessGuard } from '../../common/guards/loan-access.guard';
import { LoanActor } from '../workflow/loan-policy';
import { AppraisalService } from './appraisal.service';
@Controller('appraisals')
@UseGuards(JwtAuthGuard,RolesGuard,LoanAccessGuard)
@Roles(RoleCode.CBTD,RoleCode.THAM_QUYEN,RoleCode.QUAN_LY,RoleCode.ADMIN)
export class AppraisalController {
  constructor(private service:AppraisalService) {}
  @Get(':applicationId')
  async view(
    @Param('applicationId') id: string,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user?: any,
  ) {
    const report = await this.service.view(id, user);
    if (!report) {
      if (res?.status) res.status(HttpStatus.NO_CONTENT);
      return;
    }
    return report;
  }
  @Put(':applicationId/draft') @Roles(RoleCode.CBTD)
  save(@Param('applicationId') id:string,@Body() body:any,@CurrentUser() user:LoanActor) {return this.service.mutate(id,'DRAFT_SAVED',body,user);}
  @Post(':applicationId/submit') @Roles(RoleCode.CBTD)
  submit(@Param('applicationId') id:string,@Body() body:any,@CurrentUser() user:LoanActor) {return this.service.mutate(id,'SUBMITTED',body,user);}
  @Post(':applicationId/clarify') @Roles(RoleCode.THAM_QUYEN)
  clarify(@Param('applicationId') id:string,@Body() body:any,@CurrentUser() user:LoanActor) {return this.service.mutate(id,'CLARIFICATION_REQUESTED',body,user);}
  @Post(':applicationId/hold') @Roles(RoleCode.THAM_QUYEN)
  hold(@Param('applicationId') id:string,@CurrentUser() user:LoanActor) {return this.service.hold(id,user);}
  @Post(':applicationId/release') @Roles(RoleCode.THAM_QUYEN)
  release(@Param('applicationId') id:string,@Body() body:any,@CurrentUser() user:LoanActor) {return this.service.release(id,body?.scope,user);}
  @Get(':applicationId/reviewer-candidates') @Roles(RoleCode.QUAN_LY,RoleCode.ADMIN)
  reviewerCandidates(@Param('applicationId') id:string,@CurrentUser() user:LoanActor) {return this.service.reviewerCandidates(id,user);}
  @Post(':applicationId/transfer-reviewer') @Roles(RoleCode.QUAN_LY)
  transferReviewer(@Param('applicationId') id:string,@Body() body:any,@CurrentUser() user:LoanActor) {return this.service.transferReviewer(id,body,user);}
}
