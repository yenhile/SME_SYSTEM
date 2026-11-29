import { stageSteps } from '../loanListDisplay';
import { stageStandardText } from '../slaDisplay';
import type { LoanApplication, StageCode } from '../types';

const STAGES: ReadonlyArray<readonly [StageCode, string]> = [['TIEP_NHAN', 'Tiếp nhận'], ['THAM_DINH', 'Thẩm định'], ['HOAN_TAT', 'Hoàn tất']];

export function CaseStageProgress({ loan }: { loan: LoanApplication }) {
  const standard = (code: StageCode) => {
    const history = [...(loan.stageHistories ?? [])].reverse().find(item => item.stage?.stageCode === code);
    return !history && code !== 'HOAN_TAT' ? 'Theo cấu hình' : stageStandardText(code, history?.slaStandardHours, history?.slaPolicy ?? null);
  };
  const states = stageSteps(loan);
  return <ol className="oc-progress" aria-label="Tiến trình hồ sơ">
    {STAGES.map(([code, label], index) => {
      const state = states[index];
      const done = state === 'done';
      const active = state === 'active';
      const skipped = state === 'skipped';
      return <li key={code} className={done ? 'is-done' : active ? 'is-active' : ''} aria-current={active ? 'step' : undefined}>
        <span className="oc-progress-mark" aria-hidden="true">{done ? '✓' : skipped ? '–' : index + 1}</span>
        <span className="oc-progress-text"><strong>{label}</strong><span>{skipped ? 'Không qua công đoạn này' : `SLA: ${standard(code)}`}</span></span>
      </li>;
    })}
  </ol>;
}
