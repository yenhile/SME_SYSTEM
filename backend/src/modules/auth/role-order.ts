import { RoleCode } from '@prisma/client';

/** Tài khoản nhiều vai trò luôn nhận vai trò theo thứ tự này, nên lần đầu đăng nhập vào cùng một khu làm việc. */
export const ROLE_ORDER: readonly string[] = [RoleCode.CBTD, RoleCode.THAM_QUYEN, RoleCode.QUAN_LY, RoleCode.ADMIN];

export function sortRoles(roles: readonly string[]): string[] {
  const rank = (role: string) => { const index = ROLE_ORDER.indexOf(role); return index < 0 ? ROLE_ORDER.length : index; };
  return [...roles].sort((a, b) => rank(a) - rank(b));
}
