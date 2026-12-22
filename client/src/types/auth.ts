export type UserRole = 'super_admin' | 'admin' | 'hr' | 'company_admin' | 'employee' | 'attendance_only';

export interface SessionUser {
  id: string;
  _id?: string;
  name: string;
  email: string;
  role: UserRole;
  employeeId?: string;
  organizationId?: string | null;
  companyName?: string;
  department?: string;
}

export interface LoginResponse {
  user?: SessionUser;
  message?: string;
}
