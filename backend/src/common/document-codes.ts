import type { Prisma } from '@prisma/client';

type CodeTx = Pick<Prisma.TransactionClient, '$queryRaw'>;

const VIETNAM_OFFSET_MS = 7 * 3600000;

export async function nextDocumentCode(tx: CodeTx, prefix: 'DN'): Promise<string> {
  if (prefix !== 'DN') throw new Error('Unsupported document code prefix');
  const rows = await tx.$queryRaw<{ value: string }[]>`SELECT nextval('portal_request_reference_seq'::regclass)::text AS value`;
  const value = rows[0]?.value;
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw new Error('Database did not allocate a valid document code');
  return `${prefix}-${value}`;
}

/**
 * Mã hồ sơ vay `SME-<ngày tạo giờ Việt Nam>-<số trong ngày, từ 8001>`.
 * Phải gọi trong cùng transaction tạo hồ sơ: khóa theo ngày giữ đến khi hồ sơ được ghi, nên hai lần tạo đồng thời không trùng số.
 */
export async function nextLoanCode(tx: CodeTx, createdAt: Date = new Date()): Promise<string> {
  const day = new Date(createdAt.getTime() + VIETNAM_OFFSET_MS).toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `SME-${day}-`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${prefix}))::text`;
  const rows = await tx.$queryRaw<{ last: number | null }[]>`SELECT MAX(substring(application_code FROM '-([0-9]+)$')::int) AS last FROM loan_applications WHERE application_code LIKE ${`${prefix}%`}`;
  return `${prefix}${Math.max(rows[0]?.last ?? 0, 8000) + 1}`;
}
