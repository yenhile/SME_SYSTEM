const {withCoordination}=require('./helpers/coordination-fixture.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('reflect-metadata');
const {waitingOn,createMetadata,respond,review,safeView}=require('../dist/modules/supplements/portal-supplement');
const {classifyQueueRow}=require('../dist/modules/loan-applications/appraisal-queue');
const {isOfficerTurn,officerTask,isAwaitingDecision,OFFICER_TURN_SELECT}=require('../dist/modules/loan-applications/officer-turn');
const {buildTracking}=require('../dist/modules/portal/portal.tracking');
const {PortalSupplementsService}=require('../dist/modules/supplements/portal-supplements.service');
const {SupplementRemindersService}=require('../dist/modules/supplements/supplement-reminders.service');
const {WorkflowService}=require('../dist/modules/workflow/workflow.service');
const {DashboardService}=require('../dist/modules/dashboard/dashboard.service');

const id='b3c70099-c9d5-479a-9a61-6cb27c357066';
const tq={id:'tq',activeRole:'THAM_QUYEN'},manager={id:'m',activeRole:'QUAN_LY'};
const ask=()=>createMetadata([{documentGroup:'A',documentTypeCode:'A_CHARTER',reason:'x'},{documentGroup:'A',documentTypeCode:'A_BUSINESS_REGISTRATION',reason:'y'}],id);
let file=0;
function upload(m,index){const old=m.files.filter(f=>f.itemId===m.items[index].id).at(-1);m.files.push({id:`f${++file}`,itemId:m.items[index].id,...(old?{supersedesId:old.id}:{})});m.events.push({type:'UPLOADED'});}
const send=m=>respond(m,m.files.filter(f=>!f.submittedAt).map(f=>f.id));
const judge=(m,index,accepted)=>review(m,m.items[index].id,{accepted,message:'ly do'});
const side=m=>waitingOn({portalSupplement:m});
const sentAll=()=>{const m=ask();upload(m,0);upload(m,1);send(m);return m;};

test('responsibility follows what was formally sent, not the mark on an item',()=>{
  const m=ask();assert.equal(side(m),'ENTERPRISE');
  upload(m,0);upload(m,1);assert.equal(side(m),'ENTERPRISE','tải tệp chưa phải là gửi');
  send(m);assert.equal(side(m),'BANK');
  judge(m,0,false);assert.equal(side(m),'BANK','còn mục chưa kiểm tra');
  judge(m,1,true);assert.equal(side(m),'BANK','chưa gửi danh sách sửa');
  m.events.push({type:'RETURNED'});assert.equal(side(m),'ENTERPRISE');
  upload(m,0);assert.equal(side(m),'ENTERPRISE');
  send(m);assert.equal(side(m),'BANK');
  judge(m,0,true);assert.equal(side(m),'BANK','đã đạt hết nhưng chưa hoàn tất');
});

const POLICY='SME_BRANCH_20261031_V1';
const loan=(over={})=>({currentStage:'THAM_DINH',currentStatus:'SUPPLEMENT_REQUIRED',businessPolicyVersion:POLICY,assignedTo:'cbtd',intakeOfficerId:'cbtd',reviewerId:'tq',coordinationRequests:[],
  supplementRequests:[{id:'s',portalSupplement:sentAll()}],appraisalReport:{status:'SUBMITTED',versions:[{evidenceHash:'h'}],events:[]},...over});

test('a fully answered supplement is the reviewer\'s work, whatever the report state',()=>{
  const work={group:'DECIDE',reason:'SUPPLEMENT_REVIEW'};
  assert.deepEqual(classifyQueueRow(loan(),false,tq),work);
  assert.deepEqual(classifyQueueRow(loan({reviewerId:null}),false,tq),work);
  assert.deepEqual(classifyQueueRow(loan(),false,manager),work);
  assert.deepEqual(classifyQueueRow(loan({appraisalReport:{status:'CLARIFICATION_REQUIRED',versions:[{evidenceHash:'h'}],events:[]}}),false,tq),work);
});
test('independence and the reviewer who took the case still win over a fully answered supplement',()=>{
  assert.deepEqual(classifyQueueRow(loan({assignedTo:'tq'}),false,tq),{group:'OTHER_REVIEWER',reason:'NOT_INDEPENDENT'});
  assert.deepEqual(classifyQueueRow(loan({reviewerId:'tq2'}),false,tq),{group:'OTHER_REVIEWER',reason:'TAKEN_BY_OTHER'});
});
test('any request the enterprise still owes keeps the loan with the enterprise',()=>{
  assert.deepEqual(classifyQueueRow(loan({supplementRequests:[{id:'a',portalSupplement:sentAll()},{id:'b',portalSupplement:ask()}]}),false,tq),{group:'ENTERPRISE',reason:'SUPPLEMENT'});
  assert.deepEqual(classifyQueueRow(loan({supplementRequests:[{id:'a',portalSupplement:null}]}),false,tq),{group:'ENTERPRISE',reason:'SUPPLEMENT'});
});
test('changed evidence is the reviewer\'s work until the clarification is sent',()=>{
  const facts={currentStatus:'PENDING_APPRAISAL',supplementRequests:[]};
  assert.deepEqual(classifyQueueRow(loan(facts),true,tq),{group:'DECIDE',reason:'EVIDENCE_CHANGED'});
  assert.deepEqual(classifyQueueRow(loan({...facts,appraisalReport:{status:'CLARIFICATION_REQUIRED',versions:[{evidenceHash:'h'}],events:[]}}),true,tq),{group:'CBTD',reason:'CLARIFICATION'});
  assert.deepEqual(classifyQueueRow(loan({...facts,coordinationRequests:[{id:'c'}]}),true,tq),{group:'CBTD',reason:'CONFLICT'});
});
test('the officer gets no task while the report is locked, and coordination reasons stay open',()=>{
  for(const [row,changed] of [[loan(),false],[loan({currentStatus:'PENDING_APPRAISAL',supplementRequests:[]}),true]]){
    assert.equal(isOfficerTurn(row,changed),false);assert.equal(officerTask(row,changed),null);assert.equal(isAwaitingDecision(row,changed),false);
  }
  assert.equal(isAwaitingDecision(loan({currentStatus:'PENDING_APPRAISAL',supplementRequests:[]}),false),true);
  assert.equal(OFFICER_TURN_SELECT.supplementRequests.select.portalSupplement,true);
});

const requestedAt=new Date('2026-10-26T03:00:00Z'),late=new Date('2026-11-06T04:00:00Z');
function scan(m){
  const row={id:'s1',applicationId:'l',requestedAt,deadlineAt:null,reminderSentAt:null,reminderEmailSentAt:null,overdueAt:null,portalSupplement:m,application:{id:'l',applicationCode:'HS',assignedTo:'cbtd',portalRequest:null}};
  const prisma={$transaction:async fn=>fn(prisma),supplementRequest:{findMany:async()=>[row],updateMany:async({data})=>{Object.assign(row,data);return{count:1};}},internalNotification:{create:async()=>({})}};
  return new SupplementRemindersService(withCoordination(prisma),{sendSupplementReminder:async()=>{}}).scan(late);
}
function close(m){
  const updates=[];
  const tx={$queryRaw:async()=>[],loanApplication:{findUnique:async()=>({id:'l',currentStage:'THAM_DINH',currentStatus:'SUPPLEMENT_REQUIRED',completedAt:null}),update:async({data})=>{updates.push(data);return data;}},
    supplementRequest:{findMany:async()=>[{id:'s1',status:'PENDING',requestedAt,deadlineAt:null,portalSupplement:m}],updateMany:async()=>({count:1})},workflowStage:{findUnique:async()=>({id:'d',standardSlaHours:4})},
    applicationStageHistory:{findFirst:async()=>null,create:async()=>({})},slaPolicyActivation:{findFirst:async()=>null}};
  return new WorkflowService(withCoordination({$transaction:async fn=>fn(tx)}),{predictForApplication:async()=>{}}).closeOverdueSupplement('l',{reason:'Quá hạn'},manager,late).then(()=>updates);
}
test('the enterprise is neither marked late nor closed before the correction list is sent',async()=>{
  const cases=[sentAll(),sentAll(),sentAll()];
  judge(cases[1],0,false);judge(cases[2],0,false);judge(cases[2],1,true);
  for(const m of cases){assert.deepEqual(await scan(m),{reminded:0,overdue:0});await assert.rejects(close(m),e=>e.getStatus()===400);}
  cases[2].events.push({type:'RETURNED'});
  assert.deepEqual(await scan(cases[2]),{reminded:0,overdue:1});
  assert.equal((await close(cases[2]))[0].currentStatus,'CLOSED_TIMEOUT');
});

function portalFixture(application){
  const m=ask();m.items.length=1;m.files.push({id:id.replace('b3','b4'),itemId:m.items[0].id,filePath:'x'});
  const notices=[];let row={id:'s',applicationId:'l',status:'PENDING',application,portalSupplement:m};
  const tx={$queryRaw:async()=>[],portalRequest:{findFirst:async()=>({id:'p',loanId:'l'})},applicationStageHistory:{findFirst:async()=>null},
    supplementRequest:{findUnique:async()=>structuredClone(row),updateMany:async({data})=>{row={...row,portalSupplement:structuredClone(data.portalSupplement)};return{count:1};}},
    internalNotification:{create:async({data})=>{notices.push(data);},createMany:async({data})=>{notices.push(...data);}}};
  const service=new PortalSupplementsService(withCoordination({...tx,$transaction:fn=>fn(tx)}));
  service.fileBytes=async()=>Buffer.from('x');
  const body={expectedRevision:0,clientRequestId:id,documentIds:[m.files[0].id]};
  return {notices,respond:over=>service.respond('p','owner','s',{...body,...over})};
}
test('sending the answer tells the one banker who must check it, once',async()=>{
  for(const [application,userId] of [[{currentStage:'THAM_DINH',assignedTo:'cbtd',reviewerId:'tq',applicationCode:'SME-1'},'tq'],[{currentStage:'TIEP_NHAN',assignedTo:'cbtd',reviewerId:null,applicationCode:'SME-1'},'cbtd']]){
    const f=portalFixture(application);await f.respond();await f.respond();
    assert.equal(f.notices.length,1);assert.equal(f.notices[0].userId,userId);assert.equal(f.notices[0].applicationId,'l');assert.match(f.notices[0].message,/SME-1/);
  }
});
test('a case nobody took stays in the shared queue without a broadcast, and a refused answer tells nobody',async()=>{
  const shared=portalFixture({currentStage:'THAM_DINH',assignedTo:'cbtd',reviewerId:null,applicationCode:'SME-1'});await shared.respond();assert.equal(shared.notices.length,0);
  const refused=portalFixture({currentStage:'THAM_DINH',assignedTo:'cbtd',reviewerId:'tq',applicationCode:'SME-1'});
  await assert.rejects(refused.respond({documentIds:[]}));assert.equal(refused.notices.length,0);
});

test('the portal shows the running stage once the enterprise has sent everything',()=>{
  const request={id:'r',reference:'DN-1',status:'ACCEPTED'};
  const view=(currentStage,...m)=>buildTracking(request,{currentStage,currentStatus:'SUPPLEMENT_REQUIRED',supplementRequests:m.map(portalSupplement=>({portalSupplement}))});
  assert.equal(view('THAM_DINH',sentAll()).status.label,'Đang thẩm định');
  assert.equal(view('TIEP_NHAN',sentAll()).status.label,'Đang kiểm tra hồ sơ');
  assert.equal(view('THAM_DINH',ask()).status.code,'SUPPLEMENT_REQUIRED');
  assert.equal(view('THAM_DINH',sentAll(),ask()).status.code,'SUPPLEMENT_REQUIRED');
  assert.equal(view('THAM_DINH').status.code,'SUPPLEMENT_REQUIRED');
  assert.equal(safeView({id:'s',status:'PENDING',portalSupplement:sentAll()}).waitingOn,'BANK');
  assert.equal(safeView({id:'s',status:'PENDING',portalSupplement:ask()}).waitingOn,'ENTERPRISE');
});

test('the approval figure counts decidable loans only; SLA figures keep the whole queue',async()=>{
  const late={policy:'PA1',standardHours:40,netWorkHours:50,remainingHours:0,dueAt:new Date(),waitingEnterprise:false,isOverdue:true,error:null},ok={...late,netWorkHours:1,remainingHours:39,isOverdue:false};
  const items=[['SUBMITTED',ok],['LEGACY',ok],['SUPPLEMENT_REVIEW',late],['EVIDENCE_CHANGED',ok]].map(([queueReason,slaSummary],i)=>({id:`q${i}`,loanType:'THAU_CHI',queueReason,slaSummary}));
  const svc=new DashboardService({applicationStageHistory:{findMany:async()=>[]}},{findAll:async()=>({items,total:4})});
  const result=await svc.getApproverDashboard({id:'tq',activeRole:'THAM_QUYEN',roles:['THAM_QUYEN']},new Date());
  assert.equal(result.kpis.waiting,2);assert.equal(result.kpis.needsReview,2);
  assert.equal(result.kpis.overdue,1);assert.equal(result.queueSla.overdue,1);assert.equal(result.waitByLoanType[0].count,4);
});
