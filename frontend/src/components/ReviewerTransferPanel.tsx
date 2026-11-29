import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type { AppraisalReportView, ReviewerView } from '../appraisalWorkspace';
import './appraisal-workspace.css';

interface Candidate { id: string; name: string }

function holderText(reviewer: ReviewerView | null | undefined) {
  if (!reviewer?.holderId) return 'Chưa có — hồ sơ đang ở hàng chờ chung';
  const name = reviewer.holderName ?? 'Thẩm quyền';
  return reviewer.mode === 'CLAIMED' ? `${name} (đã nhận)` : `${name} (đang mở xem)`;
}

/** Quản lý chi nhánh xem ai đang thẩm định và chuyển hồ sơ sang Thẩm quyền khác khi người đó vắng; không quyết định thay. */
export function ReviewerTransferPanel({ loanId, canTransfer, onChanged }: { loanId: string; canTransfer: boolean; onChanged: () => void }) {
  const [reviewer, setReviewer] = useState<ReviewerView | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const report = await api.get<AppraisalReportView | undefined>(`/appraisals/${loanId}`);
      setReviewer(report?.reviewer ?? null);
      if (canTransfer) setCandidates(await api.get<Candidate[]>(`/appraisals/${loanId}/reviewer-candidates`));
    } catch (err) { setError((err as Error).message); }
    finally { setLoading(false); }
  }, [loanId, canTransfer]);

  useEffect(() => { void load(); }, [load]);

  const choices = candidates.filter(person => person.id !== reviewer?.holderId);
  const transfer = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      setReviewer(await api.post<ReviewerView>(`/appraisals/${loanId}/transfer-reviewer`, { toUserId: target, reason: reason.trim() }));
      setNotice('Đã chuyển hồ sơ cho Thẩm quyền được chọn.');
      setTarget(''); setReason('');
      onChanged();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };

  return <section className="portal-card reviewer-transfer" aria-label="Người thẩm định">
    <h4>Người thẩm định</h4>
    {loading ? <p role="status">Đang tải…</p> : <p>Đang xử lý: <strong>{holderText(reviewer)}</strong></p>}
    {error && <p role="alert" className="portal-error">{error}</p>}
    {notice && <p role="status" className="portal-notice">{notice}</p>}
    {canTransfer && !loading && <div className="reviewer-transfer-form">
      <label>Chuyển cho Thẩm quyền
        <select value={target} disabled={busy} onChange={event => setTarget(event.target.value)}>
          <option value="">Chọn Thẩm quyền</option>
          {choices.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </label>
      <label>Lý do chuyển
        <textarea maxLength={1000} disabled={busy} value={reason} placeholder="Ví dụ: Thẩm quyền đang nghỉ phép" onChange={event => setReason(event.target.value)} />
      </label>
      {!choices.length && <p className="portal-notice">Không có Thẩm quyền độc lập nào khác để nhận hồ sơ.</p>}
      <button type="button" className="btn btn-primary" disabled={busy || !target || !reason.trim()} onClick={() => void transfer()}>Chuyển người thẩm định</button>
    </div>}
  </section>;
}
