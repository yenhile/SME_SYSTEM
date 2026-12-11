const {withCoordination}=require('./helpers/coordination-fixture.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('reflect-metadata');
const {Reflector}=require('@nestjs/core');
const {RolesGuard}=require('../dist/common/guards/roles.guard');
const {WorkflowService}=require('../dist/modules/workflow/workflow.service');
const {WorkflowController}=require('../dist/modules/workflow/workflow.controller');

const NOW=new Date('2026-11-12T03:00:00Z');
const manager={id:'manager',activeRole:'QUAN_LY'};
function fixture({loan={},supplements,history,portal=null,mailer}={}) {
  const state={loan:{id:'loan1',currentStage:'TIEP_NHAN',currentStatus:'SUPPLEMENT_REQUIRED',completedAt:null,...loan},
    supplements:supplements??[{id:'s1',status:'PENDING',requestedAt:new Date('2026-10-28T03:00:00Z'),deadlineAt:null}],
    history:history??{id:'h1',enteredAt:new Date('2026-10-27T03:00:00Z'),pausedAt:new Date('2026-10-27T05:00:00Z'),pausedDurationHours:1,slaStandardHours:4},
    loanUpdates:[],supplementUpdates:[],historyUpdates:[],historyCreates:[],notices:[],mails:[],locks:0,predicted:0};
  const tx={
    $queryRaw:async()=>{state.locks++;return[];},
    loanApplication:{findUnique:async()=>state.loan,update:async({data})=>{state.loanUpdates.push(data);return{...state.loan,...data};}},
    supplementRequest:{findMany:async()=>state.supplements,updateMany:async({where,data})=>{state.supplementUpdates.push({where,data});return{count:1};}},
    workflowStage:{findUnique:async()=>({id:'stage-done',standardSlaHours:8})},
    applicationStageHistory:{findFirst:async()=>state.history,update:async({data})=>{state.historyUpdates.push(data);},create:async({data})=>{state.historyCreates.push(data);}},
    // SLA PA1: chưa có mốc kích hoạt nên công đoạn dùng cách tính cũ; không có khoảng dừng PA1.
    slaPolicyActivation:{findFirst:async()=>null},
    applicationStagePause:{findMany:async()=>[],updateMany:async()=>({count:0})},
    internalNotification:{createMany:async({data})=>{state.notices.push(...data);return{count:data.length};}},
  };
  const prisma={$transaction:async fn=>fn(tx),portalRequest:{findUnique:async()=>portal}};
  const prediction={predictForApplication:async()=>{state.predicted++;}};
  const service=new WorkflowService(withCoordination(prisma),prediction,mailer??{sendDecisionResult:async(...args)=>{state.mails.push(args);}});
  return {state,close:(dto,user=manager,now=NOW)=>service.closeOverdueSupplement('loan1',dto,user,now)};
}
const rejects=async(promise,status)=>assert.rejects(promise,e=>e.getStatus()===status);

test('manager closes an overdue loan: status, completion time, reason and handler are recorded',async()=>{
  const {state,close}=fixture();
  await close({reason:'  Doanh nghiệp không phản hồi  '});
  assert.equal(state.locks,1);
  const update=state.loanUpdates[0];
  assert.equal(update.currentStage,'HOAN_TAT');assert.equal(update.currentStatus,'CLOSED_TIMEOUT');
  assert.equal(update.completedAt.getTime(),NOW.getTime());
  assert.equal(update.rejectionNote,'Doanh nghiệp không phản hồi');
  assert.equal(update.rejectionReasonCode,'TC05'); // Quá hạn thời gian bổ sung chứng từ
  assert.equal(state.historyCreates.length,1);
  assert.equal(state.historyCreates[0].handledBy,'manager');
  assert.equal(state.historyCreates[0].enteredAt.getTime(),NOW.getTime());
  assert.match(state.historyCreates[0].notes,/quá hạn bổ sung/i);assert.match(state.historyCreates[0].notes,/Doanh nghiệp không phản hồi/);
  assert.equal(state.historyUpdates[0].handledBy,'manager');
  assert.equal(state.predicted,0);
});
test('pending supplements are expired, not resolved',async()=>{
  const {state,close}=fixture();
  await close({reason:'Quá hạn'});
  assert.equal(state.supplementUpdates.length,1);
  assert.equal(state.supplementUpdates[0].where.status,'PENDING');
  assert.equal(state.supplementUpdates[0].data.status,'EXPIRED');
  assert.equal(state.supplementUpdates[0].data.resolvedAt,undefined);
});
test('the paused SLA clock is finalised so the closed stage is not wrongly marked delayed',async()=>{
  const {state,close}=fixture();
  await close({reason:'Quá hạn'});
  const update=state.historyUpdates[0];
  assert.equal(update.exitedAt.getTime(),NOW.getTime());
  const pausedHours=(NOW.getTime()-new Date('2026-10-27T05:00:00Z').getTime())/3600000;
  assert.ok(Math.abs(update.pausedDurationHours-(1+pausedHours))<0.01);
  assert.equal(update.pausedAt,null);
  const actual=(NOW.getTime()-new Date('2026-10-27T03:00:00Z').getTime())/3600000;
  assert.ok(Math.abs(update.actualDurationHours-actual)<0.01);
  assert.ok(Math.abs(update.netWorkDurationHours-(actual-1-pausedHours))<0.01);
  assert.equal(update.isDelayed,false);
});
test('a blank reason is refused and nothing is written',async()=>{
  for(const reason of [undefined,'','   ']) {
    const {state,close}=fixture();
    await rejects(close({reason}),400);
    assert.equal(state.loanUpdates.length+state.supplementUpdates.length+state.historyCreates.length,0);
  }
});
test('a loan that is not yet overdue cannot be closed',async()=>{
  let f=fixture({supplements:[{id:'s1',status:'PENDING',requestedAt:new Date('2026-11-09T03:00:00Z'),deadlineAt:null}]});
  await rejects(f.close({reason:'x'}),400);
  f=fixture({supplements:[{id:'s1',status:'PENDING',requestedAt:new Date('2026-10-01T03:00:00Z'),deadlineAt:new Date('2026-11-20T03:00:00Z')}]});
  await rejects(f.close({reason:'x'}),400);
  assert.equal(f.state.loanUpdates.length,0);
});
test('an explicit deadline in the past makes the loan closable',async()=>{
  const {state,close}=fixture({supplements:[{id:'s1',status:'PENDING',requestedAt:new Date('2026-11-10T03:00:00Z'),deadlineAt:new Date('2026-11-11T03:00:00Z')}]});
  await close({reason:'x'});
  assert.equal(state.loanUpdates.length,1);
});
test('only loans waiting for supplement and not finished can be closed',async()=>{
  for(const loan of [{currentStatus:'RECEIVED'},{currentStatus:'PENDING_APPRAISAL',currentStage:'THAM_DINH'},{completedAt:new Date(),currentStage:'HOAN_TAT',currentStatus:'CLOSED_TIMEOUT'}]) {
    const {state,close}=fixture({loan});
    await rejects(close({reason:'x'}),400);
    assert.equal(state.loanUpdates.length,0);
  }
  const none=fixture({supplements:[]});
  await rejects(none.close({reason:'x'}),400);
});
test('only the QUAN_LY role may close, and a missing loan is 404',async()=>{
  for(const activeRole of ['CBTD','THAM_QUYEN','ADMIN']) {
    const {state,close}=fixture();
    await rejects(close({reason:'x'},{id:'u',activeRole}),403);
    assert.equal(state.loanUpdates.length,0);
  }
  const prisma={$transaction:async fn=>fn({$queryRaw:async()=>[],loanApplication:{findUnique:async()=>null}})};
  await rejects(new WorkflowService(withCoordination(prisma),{}).closeOverdueSupplement('x',{reason:'r'},manager,NOW),404);
});
test('close endpoint is limited to QUAN_LY while transition stays with CBTD and THAM_QUYEN',()=>{
  const guard=new RolesGuard(new Reflector());
  const ctx=(method,roles)=>({getHandler:()=>WorkflowController.prototype[method],getClass:()=>WorkflowController,switchToHttp:()=>({getRequest:()=>({user:{roles}})})});
  assert.equal(guard.canActivate(ctx('closeOverdueSupplement',['QUAN_LY'])),true);
  for(const role of ['CBTD','THAM_QUYEN','ADMIN']) assert.throws(()=>guard.canActivate(ctx('closeOverdueSupplement',[role])),e=>e.getStatus()===403);
  assert.throws(()=>guard.canActivate(ctx('transitionStage',['QUAN_LY'])),e=>e.getStatus()===403);
  assert.equal(guard.canActivate(ctx('transitionStage',['CBTD'])),true);
});
test('a closed loan can no longer be moved through the workflow',async()=>{
  const tx={$queryRaw:async()=>[],loanApplication:{findUnique:async()=>({id:'loan1',currentStage:'HOAN_TAT',currentStatus:'CLOSED_TIMEOUT',completedAt:new Date()})}};
  const service=new WorkflowService(withCoordination({$transaction:async fn=>fn(tx)}),{});
  await rejects(service.transitionStage('loan1',{targetStage:'THAM_DINH',targetStatus:'PENDING_APPRAISAL'},{id:'cbtd',activeRole:'CBTD'}),400);
});

test('D4-04: manager cannot close overdue if they are assigned officer or intake officer', async () => {
  // 1. Manager is assignedTo
  const fAssigned = fixture({ loan: { assignedTo: 'manager', intakeOfficerId: 'other' } });
  await rejects(fAssigned.close({ reason: 'Overdue' }), 403);
  assert.equal(fAssigned.state.loanUpdates.length, 0);

  // 2. Manager is intakeOfficerId (even if assignedTo is different)
  const fIntake = fixture({ loan: { assignedTo: 'other', intakeOfficerId: 'manager' } });
  await rejects(fIntake.close({ reason: 'Overdue' }), 403);
  assert.equal(fIntake.state.loanUpdates.length, 0);

  // 3. Independent manager (neither assignedTo nor intakeOfficerId) succeeds
  const fIndependent = fixture({ loan: { assignedTo: 'officer-a', intakeOfficerId: 'officer-b' } });
  await fIndependent.close({ reason: 'Overdue' });
  assert.equal(fIndependent.state.loanUpdates.length, 1);
});

const settle=()=>new Promise(resolve=>setImmediate(resolve));
test("đóng quá hạn báo CBTD phụ trách trong hệ thống",async()=>{
  const {state,close}=fixture({loan:{assignedTo:"cbtd",applicationCode:"SME-9"}});
  await close({reason:"Lý do nội bộ không gửi doanh nghiệp"});
  assert.equal(state.notices.length,1);
  assert.equal(state.notices[0].userId,"cbtd");
  assert.match(state.notices[0].title,/đóng do quá hạn bổ sung/i);
  assert.match(state.notices[0].message,/SME-9/);
});
test("đóng quá hạn hồ sơ từ cổng gửi email với lý do công khai TC05, không kèm lý do nội bộ",async()=>{
  const {state,close}=fixture({loan:{assignedTo:"cbtd",applicationCode:"SME-9"},portal:{reference:"DN-29",account:{email:"dn@example.test"}}});
  await close({reason:"Lý do nội bộ không gửi doanh nghiệp"});await settle();await settle();
  assert.deepEqual(state.mails,[["dn@example.test","DN-29","SME-9","CLOSED_TIMEOUT","Quá hạn thời gian bổ sung chứng từ"]]);
  assert.doesNotMatch(JSON.stringify(state.mails),/nội bộ/);
});
test("hồ sơ tại quầy không gửi email; gửi email lỗi vẫn giữ hồ sơ đã đóng",async()=>{
  const quay=fixture({loan:{assignedTo:"cbtd",applicationCode:"SME-9"}});
  await quay.close({reason:"x"});await settle();await settle();
  assert.equal(quay.state.mails.length,0);
  const broken=fixture({loan:{assignedTo:"cbtd",applicationCode:"SME-9"},portal:{reference:"DN-29",account:{email:"dn@example.test"}},mailer:{sendDecisionResult:async()=>{throw new Error("brevo down");}}});
  const result=await broken.close({reason:"x"});await settle();await settle();
  assert.equal(result.currentStatus,"CLOSED_TIMEOUT");
});

test('a loan whose day 10 is a public holiday can only be closed from the next working day',async()=>{
  const {state,close}=fixture({supplements:[{id:'s1',status:'PENDING',requestedAt:new Date('2026-12-22T10:00:00+07:00'),deadlineAt:null}]});
  for(const now of ['2027-01-01T10:00:00+07:00','2027-01-04T09:59:00+07:00']) await rejects(close({reason:'x'},manager,new Date(now)),400);
  assert.equal(state.loanUpdates.length,0);
  await close({reason:'x'},manager,new Date('2027-01-04T10:00:00+07:00'));
  assert.equal(state.loanUpdates[0].currentStatus,'CLOSED_TIMEOUT');
});
