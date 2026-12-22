import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { SessionProvider, useSession } from '@/app/SessionContext';
import { LanguageProvider } from '@/app/LanguageContext';

import AdminLayout from '@/layouts/AdminLayout';
import EmployeeLayout from '@/layouts/EmployeeLayout';
import SuperAdminLayout from '@/layouts/SuperAdminLayout';

const Page_admin_accountant_acknowledged_copies_page = lazy(() => import('@/pages/admin/accountant/acknowledged-copies/page'));
const Page_admin_accountant_auto_discount_page = lazy(() => import('@/pages/admin/accountant/auto-discount/page'));
const Page_admin_accountant_payment_followup_page = lazy(() => import('@/pages/admin/accountant/payment-followup/page'));
const Page_admin_accountant_payment_management_page = lazy(() => import('@/pages/admin/accountant/payment-management/page'));
const Page_admin_accountant_performance_page = lazy(() => import('@/pages/admin/accountant/performance/page'));
const Page_admin_AdminDashboardPage = lazy(() => import('@/pages/admin/AdminDashboardPage'));
const Page_admin_assets_page = lazy(() => import('@/pages/admin/assets/page'));
const Page_admin_attendance_add_attendance_page = lazy(() => import('@/pages/admin/attendance/add-attendance/page'));
const Page_admin_attendance_import_attendance_page = lazy(() => import('@/pages/admin/attendance/import-attendance/page'));
const Page_admin_attendance_page = lazy(() => import('@/pages/admin/attendance/page'));
const Page_admin_change_password_page = lazy(() => import('@/pages/admin/change-password/page'));
const Page_admin_employees_bulk_page = lazy(() => import('@/pages/admin/employees/bulk/page'));
const Page_admin_employees_new_page = lazy(() => import('@/pages/admin/employees/new/page'));
const Page_admin_employees_page = lazy(() => import('@/pages/admin/employees/page'));
const Page_admin_employees_By_id_edit_page = lazy(() => import('@/pages/admin/employees/[id]/edit/page'));
const Page_admin_employees_By_id_page = lazy(() => import('@/pages/admin/employees/[id]/page'));
const Page_admin_engagement_feed_page = lazy(() => import('@/pages/admin/engagement/feed/page'));
const Page_admin_engagement_page = lazy(() => import('@/pages/admin/engagement/page'));
const Page_admin_engagement_surveys_new_page = lazy(() => import('@/pages/admin/engagement/surveys/new/page'));
const Page_admin_engagement_surveys_page = lazy(() => import('@/pages/admin/engagement/surveys/page'));
const Page_admin_engagement_surveys_By_id_page = lazy(() => import('@/pages/admin/engagement/surveys/[id]/page'));
const Page_admin_engagement_take_survey_By_id_page = lazy(() => import('@/pages/admin/engagement/take-survey/[id]/page'));
const Page_admin_exit_page = lazy(() => import('@/pages/admin/exit/page'));
const Page_admin_exit_By_id_page = lazy(() => import('@/pages/admin/exit/[id]/page'));
const Page_admin_finance_expenses_page = lazy(() => import('@/pages/admin/finance/expenses/page'));
const Page_admin_finance_ledger_page = lazy(() => import('@/pages/admin/finance/ledger/page'));
const Page_admin_finance_page = lazy(() => import('@/pages/admin/finance/page'));
const Page_admin_finance_vendors_page = lazy(() => import('@/pages/admin/finance/vendors/page'));
const Page_admin_handbook_page = lazy(() => import('@/pages/admin/handbook/page'));
const Page_admin_helpdesk_page = lazy(() => import('@/pages/admin/helpdesk/page'));
const Page_admin_helpdesk_By_id_page = lazy(() => import('@/pages/admin/helpdesk/[id]/page'));
const Page_admin_holidays_page = lazy(() => import('@/pages/admin/holidays/page'));
const Page_admin_notifications_notification_settings_page = lazy(() => import('@/pages/admin/notifications/notification-settings/page'));
const Page_admin_notifications_page = lazy(() => import('@/pages/admin/notifications/page'));
const Page_admin_order_all_order_page = lazy(() => import('@/pages/admin/order/all-order/page'));
const Page_admin_order_order_history_page = lazy(() => import('@/pages/admin/order/order-history/page'));
const Page_admin_order_order_verification_page = lazy(() => import('@/pages/admin/order/order-verification/page'));
const Page_admin_order_page = lazy(() => import('@/pages/admin/order/page'));
const Page_admin_order_verified_orders_page = lazy(() => import('@/pages/admin/order/verified-orders/page'));
const Page_admin_organization_attendance_thresholds_page = lazy(() => import('@/pages/admin/organization/attendance-thresholds/page'));
const Page_admin_organization_department_page = lazy(() => import('@/pages/admin/organization/department/page'));
const Page_admin_organization_employee_config_page = lazy(() => import('@/pages/admin/organization/employee-config/page'));
const Page_admin_organization_employeeType_page = lazy(() => import('@/pages/admin/organization/employeeType/page'));
const Page_admin_organization_org_chart_page = lazy(() => import('@/pages/admin/organization/org-chart/page'));
const Page_admin_organization_org_settings_page = lazy(() => import('@/pages/admin/organization/org-settings/page'));
const Page_admin_organization_payslip_structure_page = lazy(() => import('@/pages/admin/organization/payslip-structure/page'));
const Page_admin_organization_permissions_page = lazy(() => import('@/pages/admin/organization/permissions/page'));
const Page_admin_payroll_bonuses_page = lazy(() => import('@/pages/admin/payroll/bonuses/page'));
const Page_admin_payroll_co_approvals_page = lazy(() => import('@/pages/admin/payroll/co-approvals/page'));
const Page_admin_payroll_compliance_generate_page = lazy(() => import('@/pages/admin/payroll/compliance/generate/page'));
const Page_admin_payroll_compliance_page = lazy(() => import('@/pages/admin/payroll/compliance/page'));
const Page_admin_payroll_compliance_By_id_page = lazy(() => import('@/pages/admin/payroll/compliance/[id]/page'));
const Page_admin_payroll_components_page = lazy(() => import('@/pages/admin/payroll/components/page'));
const Page_admin_payroll_investments_page = lazy(() => import('@/pages/admin/payroll/investments/page'));
const Page_admin_payroll_leave_approvals_page = lazy(() => import('@/pages/admin/payroll/leave-approvals/page'));
const Page_admin_payroll_leaves_apply_page = lazy(() => import('@/pages/admin/payroll/leaves/apply/page'));
const Page_admin_payroll_leaves_new_page = lazy(() => import('@/pages/admin/payroll/leaves/new/page'));
const Page_admin_payroll_leaves_page = lazy(() => import('@/pages/admin/payroll/leaves/page'));
const Page_admin_payroll_leaves_By_id_page = lazy(() => import('@/pages/admin/payroll/leaves/[id]/page'));
const Page_admin_payroll_loans_page = lazy(() => import('@/pages/admin/payroll/loans/page'));
const Page_admin_payroll_my_payslip_page = lazy(() => import('@/pages/admin/payroll/my-payslip/page'));
const Page_admin_payroll_ot_approvals_page = lazy(() => import('@/pages/admin/payroll/ot-approvals/page'));
const Page_admin_payroll_page = lazy(() => import('@/pages/admin/payroll/page'));
const Page_admin_payroll_payslip_generate_page = lazy(() => import('@/pages/admin/payroll/payslip/generate/page'));
const Page_admin_payroll_payslip_page = lazy(() => import('@/pages/admin/payroll/payslip/page'));
const Page_admin_payroll_payslip_By_id_page = lazy(() => import('@/pages/admin/payroll/payslip/[id]/page'));
const Page_admin_payroll_reports_comparison_page = lazy(() => import('@/pages/admin/payroll/reports/comparison/page'));
const Page_admin_payroll_roster_page = lazy(() => import('@/pages/admin/payroll/roster/page'));
const Page_admin_payroll_run_page = lazy(() => import('@/pages/admin/payroll/run/page'));
const Page_admin_payroll_run_By_id_page = lazy(() => import('@/pages/admin/payroll/run/[id]/page'));
const Page_admin_payroll_settings_page = lazy(() => import('@/pages/admin/payroll/settings/page'));
const Page_admin_payroll_shifts_page = lazy(() => import('@/pages/admin/payroll/shifts/page'));
const Page_admin_payroll_tax_calculations_page = lazy(() => import('@/pages/admin/payroll/tax-calculations/page'));
const Page_admin_payroll_tax_calculations_tax_calculator_page = lazy(() => import('@/pages/admin/payroll/tax-calculations/tax-calculator/page'));
const Page_admin_payroll_tax_calculations_By_id_page = lazy(() => import('@/pages/admin/payroll/tax-calculations/[id]/page'));
const Page_admin_profile_page = lazy(() => import('@/pages/admin/profile/page'));
const Page_admin_recruitment_ats_page = lazy(() => import('@/pages/admin/recruitment/ats/page'));
const Page_admin_recruitment_interviews_page = lazy(() => import('@/pages/admin/recruitment/interviews/page'));
const Page_admin_recruitment_onboarding_page = lazy(() => import('@/pages/admin/recruitment/onboarding/page'));
const Page_admin_recruitment_page = lazy(() => import('@/pages/admin/recruitment/page'));
const Page_admin_talent_page = lazy(() => import('@/pages/admin/talent/page'));
const Page_admin_tasks_approvals_page = lazy(() => import('@/pages/admin/tasks/approvals/page'));
const Page_admin_tasks_calendar_page = lazy(() => import('@/pages/admin/tasks/calendar/page'));
const Page_admin_tasks_calendar_By_id_page = lazy(() => import('@/pages/admin/tasks/calendar/[id]/page'));
const Page_admin_tasks_create_page = lazy(() => import('@/pages/admin/tasks/create/page'));
const Page_admin_tasks_my_tasks_page = lazy(() => import('@/pages/admin/tasks/my-tasks/page'));
const Page_admin_tasks_page = lazy(() => import('@/pages/admin/tasks/page'));
const Page_admin_tasks_projects_page = lazy(() => import('@/pages/admin/tasks/projects/page'));
const Page_admin_tasks_projects_By_id_page = lazy(() => import('@/pages/admin/tasks/projects/[id]/page'));
const Page_admin_tasks_By_id_page = lazy(() => import('@/pages/admin/tasks/[id]/page'));
const Page_auth_ForgotPasswordPage = lazy(() => import('@/pages/auth/ForgotPasswordPage'));
const Page_auth_RegisterPage = lazy(() => import('@/pages/auth/RegisterPage'));
const Page_auth_ResetPasswordPage = lazy(() => import('@/pages/auth/ResetPasswordPage'));
const Page_careers_CareersPage = lazy(() => import('@/pages/careers/CareersPage'));
const Page_careers_JobDetailPage = lazy(() => import('@/pages/careers/JobDetailPage'));
const Page_careers_OfferResponsePage = lazy(() => import('@/pages/careers/OfferResponsePage'));
const Page_careers_StatusPage = lazy(() => import('@/pages/careers/StatusPage'));
const Page_employee_attendance_add_attendance_page = lazy(() => import('@/pages/employee/attendance/add-attendance/page'));
const Page_employee_attendance_import_page = lazy(() => import('@/pages/employee/attendance/import/page'));
const Page_employee_attendance_page = lazy(() => import('@/pages/employee/attendance/page'));
const Page_employee_change_password_page = lazy(() => import('@/pages/employee/change-password/page'));
const Page_employee_claims_page = lazy(() => import('@/pages/employee/claims/page'));
const Page_employee_dashboard_page = lazy(() => import('@/pages/employee/dashboard/page'));
const Page_employee_engagement_feed_page = lazy(() => import('@/pages/employee/engagement/feed/page'));
const Page_employee_engagement_page = lazy(() => import('@/pages/employee/engagement/page'));
const Page_employee_engagement_surveys_new_page = lazy(() => import('@/pages/employee/engagement/surveys/new/page'));
const Page_employee_engagement_surveys_page = lazy(() => import('@/pages/employee/engagement/surveys/page'));
const Page_employee_engagement_surveys_By_id_page = lazy(() => import('@/pages/employee/engagement/surveys/[id]/page'));
const Page_employee_engagement_take_survey_By_id_page = lazy(() => import('@/pages/employee/engagement/take-survey/[id]/page'));
const Page_employee_exit_page = lazy(() => import('@/pages/employee/exit/page'));
const Page_employee_exit_By_id_page = lazy(() => import('@/pages/employee/exit/[id]/page'));
const Page_employee_handbook_page = lazy(() => import('@/pages/employee/handbook/page'));
const Page_employee_helpdesk_page = lazy(() => import('@/pages/employee/helpdesk/page'));
const Page_employee_helpdesk_By_id_page = lazy(() => import('@/pages/employee/helpdesk/[id]/page'));
const Page_employee_holidays_page = lazy(() => import('@/pages/employee/holidays/page'));
const Page_employee_loans_page = lazy(() => import('@/pages/employee/loans/page'));
const Page_employee_my_payslip_page = lazy(() => import('@/pages/employee/my-payslip/page'));
const Page_employee_notifications_notification_settings_page = lazy(() => import('@/pages/employee/notifications/notification-settings/page'));
const Page_employee_notifications_page = lazy(() => import('@/pages/employee/notifications/page'));
const Page_employee_profile_page = lazy(() => import('@/pages/employee/profile/page'));
const Page_employee_projects_page = lazy(() => import('@/pages/employee/projects/page'));
const Page_employee_projects_By_id_page = lazy(() => import('@/pages/employee/projects/[id]/page'));
const Page_employee_tasks_my_tasks_page = lazy(() => import('@/pages/employee/tasks/my-tasks/page'));
const Page_employee_team_approvals_page = lazy(() => import('@/pages/employee/team-approvals/page'));
const Page_employee_timesheets_page = lazy(() => import('@/pages/employee/timesheets/page'));
const Page_ess_EssPage = lazy(() => import('@/pages/ess/EssPage'));
const Page_LoginPage = lazy(() => import('@/pages/LoginPage'));
const Page_super_admin_ApprovalsPage = lazy(() => import('@/pages/super-admin/ApprovalsPage'));
const Page_super_admin_AuditLogsPage = lazy(() => import('@/pages/super-admin/AuditLogsPage'));
const Page_super_admin_DashboardPage = lazy(() => import('@/pages/super-admin/DashboardPage'));
const Page_super_admin_DemoRequestsPage = lazy(() => import('@/pages/super-admin/DemoRequestsPage'));
const Page_super_admin_organization_AttendanceThresholdsPage = lazy(() => import('@/pages/super-admin/organization/AttendanceThresholdsPage'));
const Page_super_admin_organization_DepartmentPage = lazy(() => import('@/pages/super-admin/organization/DepartmentPage'));
const Page_super_admin_organization_EmployeeConfigPage = lazy(() => import('@/pages/super-admin/organization/EmployeeConfigPage'));
const Page_super_admin_organization_EmployeeTypePage = lazy(() => import('@/pages/super-admin/organization/EmployeeTypePage'));
const Page_super_admin_organization_OrgChartPage = lazy(() => import('@/pages/super-admin/organization/OrgChartPage'));
const Page_super_admin_organization_OrgSettingsPage = lazy(() => import('@/pages/super-admin/organization/OrgSettingsPage'));
const Page_super_admin_organization_PayslipStructurePage = lazy(() => import('@/pages/super-admin/organization/PayslipStructurePage'));
const Page_super_admin_organization_PermissionsPage = lazy(() => import('@/pages/super-admin/organization/PermissionsPage'));
const Page_super_admin_OrganizationsPage = lazy(() => import('@/pages/super-admin/OrganizationsPage'));
const Page_UnauthorizedPage = lazy(() => import('@/pages/UnauthorizedPage'));

function PageLoader() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500">
      Loading EverPeople...
    </div>
  );
}

function ProtectedRoute({
  allowedRoles,
  children,
}: {
  allowedRoles: string[];
  children: React.ReactNode;
}) {
  const { user, loading } = useSession();

  if (loading) return <PageLoader />;
  if (!user) return <Navigate to="/login" replace />;
  if (allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    return <Navigate to="/unauthorized" replace />;
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <BrowserRouter>
      <LanguageProvider>
        <SessionProvider>
          <Suspense fallback={<PageLoader />}>
            <Routes>
          <Route path="/forgot-password" element={<Page_auth_ForgotPasswordPage />} />
          <Route path="/auth/register" element={<Page_auth_RegisterPage />} />
          <Route path="/register" element={<Page_auth_RegisterPage />} />
          <Route path="/reset-password" element={<Page_auth_ResetPasswordPage />} />
          <Route path="/careers" element={<Page_careers_CareersPage />} />
          <Route path="/careers/:jobId" element={<Page_careers_JobDetailPage />} />
          <Route path="/careers/offer" element={<Page_careers_OfferResponsePage />} />
          <Route path="/careers/status" element={<Page_careers_StatusPage />} />
          <Route path="/ess" element={<Page_ess_EssPage />} />
          <Route path="/login" element={<Page_LoginPage />} />
          <Route path="/unauthorized" element={<Page_UnauthorizedPage />} />

              <Route
                element={
                  <ProtectedRoute allowedRoles={['admin', 'company_admin', 'hr', 'super_admin']}>
                    <AdminLayout />
                  </ProtectedRoute>
                }
              >
            <Route path="/admin/accountant/acknowledged-copies" element={<Page_admin_accountant_acknowledged_copies_page />} />
            <Route path="/admin/accountant/auto-discount" element={<Page_admin_accountant_auto_discount_page />} />
            <Route path="/admin/accountant/payment-followup" element={<Page_admin_accountant_payment_followup_page />} />
            <Route path="/admin/accountant/payment-management" element={<Page_admin_accountant_payment_management_page />} />
            <Route path="/admin/accountant/performance" element={<Page_admin_accountant_performance_page />} />
            <Route path="/admin/dashboard" element={<Page_admin_AdminDashboardPage />} />
            <Route path="/admin/assets" element={<Page_admin_assets_page />} />
            <Route path="/admin/attendance/add-attendance" element={<Page_admin_attendance_add_attendance_page />} />
            <Route path="/admin/attendance/import-attendance" element={<Page_admin_attendance_import_attendance_page />} />
            <Route path="/admin/attendance" element={<Page_admin_attendance_page />} />
            <Route path="/admin/change-password" element={<Page_admin_change_password_page />} />
            <Route path="/admin/employees/bulk" element={<Page_admin_employees_bulk_page />} />
            <Route path="/admin/employees/new" element={<Page_admin_employees_new_page />} />
            <Route path="/admin/employees" element={<Page_admin_employees_page />} />
            <Route path="/admin/employees/:id/edit" element={<Page_admin_employees_By_id_edit_page />} />
            <Route path="/admin/employees/:id" element={<Page_admin_employees_By_id_page />} />
            <Route path="/admin/engagement/feed" element={<Page_admin_engagement_feed_page />} />
            <Route path="/admin/engagement" element={<Page_admin_engagement_page />} />
            <Route path="/admin/engagement/surveys/new" element={<Page_admin_engagement_surveys_new_page />} />
            <Route path="/admin/engagement/surveys" element={<Page_admin_engagement_surveys_page />} />
            <Route path="/admin/engagement/surveys/:id" element={<Page_admin_engagement_surveys_By_id_page />} />
            <Route path="/admin/engagement/take-survey/:id" element={<Page_admin_engagement_take_survey_By_id_page />} />
            <Route path="/admin/exit" element={<Page_admin_exit_page />} />
            <Route path="/admin/exit/:id" element={<Page_admin_exit_By_id_page />} />
            <Route path="/admin/finance/expenses" element={<Page_admin_finance_expenses_page />} />
            <Route path="/admin/finance/ledger" element={<Page_admin_finance_ledger_page />} />
            <Route path="/admin/finance" element={<Page_admin_finance_page />} />
            <Route path="/admin/finance/vendors" element={<Page_admin_finance_vendors_page />} />
            <Route path="/admin/handbook" element={<Page_admin_handbook_page />} />
            <Route path="/admin/helpdesk" element={<Page_admin_helpdesk_page />} />
            <Route path="/admin/helpdesk/:id" element={<Page_admin_helpdesk_By_id_page />} />
            <Route path="/admin/holidays" element={<Page_admin_holidays_page />} />
            <Route path="/admin/notifications/notification-settings" element={<Page_admin_notifications_notification_settings_page />} />
            <Route path="/admin/notifications" element={<Page_admin_notifications_page />} />
            <Route path="/admin/order/all-order" element={<Page_admin_order_all_order_page />} />
            <Route path="/admin/order/order-history" element={<Page_admin_order_order_history_page />} />
            <Route path="/admin/order/order-verification" element={<Page_admin_order_order_verification_page />} />
            <Route path="/admin/order" element={<Page_admin_order_page />} />
            <Route path="/admin/order/verified-orders" element={<Page_admin_order_verified_orders_page />} />
            <Route path="/admin/organization/attendance-thresholds" element={<Page_admin_organization_attendance_thresholds_page />} />
            <Route path="/admin/organization/department" element={<Page_admin_organization_department_page />} />
            <Route path="/admin/organization/employee-config" element={<Page_admin_organization_employee_config_page />} />
            <Route path="/admin/organization/employeeType" element={<Page_admin_organization_employeeType_page />} />
            <Route path="/admin/organization/org-chart" element={<Page_admin_organization_org_chart_page />} />
            <Route path="/admin/organization/org-settings" element={<Page_admin_organization_org_settings_page />} />
            <Route path="/admin/organization/payslip-structure" element={<Page_admin_organization_payslip_structure_page />} />
            <Route path="/admin/organization/permissions" element={<Page_admin_organization_permissions_page />} />
            <Route path="/admin/payroll/bonuses" element={<Page_admin_payroll_bonuses_page />} />
            <Route path="/admin/payroll/co-approvals" element={<Page_admin_payroll_co_approvals_page />} />
            <Route path="/admin/payroll/compliance/generate" element={<Page_admin_payroll_compliance_generate_page />} />
            <Route path="/admin/payroll/compliance" element={<Page_admin_payroll_compliance_page />} />
            <Route path="/admin/payroll/compliance/:id" element={<Page_admin_payroll_compliance_By_id_page />} />
            <Route path="/admin/payroll/components" element={<Page_admin_payroll_components_page />} />
            <Route path="/admin/payroll/investments" element={<Page_admin_payroll_investments_page />} />
            <Route path="/admin/payroll/leave-approvals" element={<Page_admin_payroll_leave_approvals_page />} />
            <Route path="/admin/payroll/leaves/apply" element={<Page_admin_payroll_leaves_apply_page />} />
            <Route path="/admin/payroll/leaves/new" element={<Page_admin_payroll_leaves_new_page />} />
            <Route path="/admin/payroll/leaves" element={<Page_admin_payroll_leaves_page />} />
            <Route path="/admin/payroll/leaves/:id" element={<Page_admin_payroll_leaves_By_id_page />} />
            <Route path="/admin/payroll/loans" element={<Page_admin_payroll_loans_page />} />
            <Route path="/admin/payroll/my-payslip" element={<Page_admin_payroll_my_payslip_page />} />
            <Route path="/admin/payroll/ot-approvals" element={<Page_admin_payroll_ot_approvals_page />} />
            <Route path="/admin/payroll" element={<Page_admin_payroll_page />} />
            <Route path="/admin/payroll/payslip/generate" element={<Page_admin_payroll_payslip_generate_page />} />
            <Route path="/admin/payroll/payslip" element={<Page_admin_payroll_payslip_page />} />
            <Route path="/admin/payroll/payslip/:id" element={<Page_admin_payroll_payslip_By_id_page />} />
            <Route path="/admin/payroll/reports/comparison" element={<Page_admin_payroll_reports_comparison_page />} />
            <Route path="/admin/payroll/roster" element={<Page_admin_payroll_roster_page />} />
            <Route path="/admin/payroll/run" element={<Page_admin_payroll_run_page />} />
            <Route path="/admin/payroll/run/:id" element={<Page_admin_payroll_run_By_id_page />} />
            <Route path="/admin/payroll/settings" element={<Page_admin_payroll_settings_page />} />
            <Route path="/admin/payroll/shifts" element={<Page_admin_payroll_shifts_page />} />
            <Route path="/admin/payroll/tax-calculations" element={<Page_admin_payroll_tax_calculations_page />} />
            <Route path="/admin/payroll/tax-calculations/tax-calculator" element={<Page_admin_payroll_tax_calculations_tax_calculator_page />} />
            <Route path="/admin/payroll/tax-calculations/:id" element={<Page_admin_payroll_tax_calculations_By_id_page />} />
            <Route path="/admin/profile" element={<Page_admin_profile_page />} />
            <Route path="/admin/recruitment/ats" element={<Page_admin_recruitment_ats_page />} />
            <Route path="/admin/recruitment/interviews" element={<Page_admin_recruitment_interviews_page />} />
            <Route path="/admin/recruitment/onboarding" element={<Page_admin_recruitment_onboarding_page />} />
            <Route path="/admin/recruitment" element={<Page_admin_recruitment_page />} />
            <Route path="/admin/talent" element={<Page_admin_talent_page />} />
            <Route path="/admin/tasks/approvals" element={<Page_admin_tasks_approvals_page />} />
            <Route path="/admin/tasks/calendar" element={<Page_admin_tasks_calendar_page />} />
            <Route path="/admin/tasks/calendar/:id" element={<Page_admin_tasks_calendar_By_id_page />} />
            <Route path="/admin/tasks/create" element={<Page_admin_tasks_create_page />} />
            <Route path="/admin/tasks/my-tasks" element={<Page_admin_tasks_my_tasks_page />} />
            <Route path="/admin/tasks" element={<Page_admin_tasks_page />} />
            <Route path="/admin/tasks/projects" element={<Page_admin_tasks_projects_page />} />
            <Route path="/admin/tasks/projects/:id" element={<Page_admin_tasks_projects_By_id_page />} />
            <Route path="/admin/tasks/:id" element={<Page_admin_tasks_By_id_page />} />
              </Route>

              <Route
                element={
                  <ProtectedRoute allowedRoles={['employee', 'attendance_only', 'admin', 'company_admin', 'hr', 'super_admin']}>
                    <EmployeeLayout />
                  </ProtectedRoute>
                }
              >
            <Route path="/employee/attendance/add-attendance" element={<Page_employee_attendance_add_attendance_page />} />
            <Route path="/employee/attendance/import" element={<Page_employee_attendance_import_page />} />
            <Route path="/employee/attendance" element={<Page_employee_attendance_page />} />
            <Route path="/employee/change-password" element={<Page_employee_change_password_page />} />
            <Route path="/employee/claims" element={<Page_employee_claims_page />} />
            <Route path="/employee/dashboard" element={<Page_employee_dashboard_page />} />
            <Route path="/employee/engagement/feed" element={<Page_employee_engagement_feed_page />} />
            <Route path="/employee/engagement" element={<Page_employee_engagement_page />} />
            <Route path="/employee/engagement/surveys/new" element={<Page_employee_engagement_surveys_new_page />} />
            <Route path="/employee/engagement/surveys" element={<Page_employee_engagement_surveys_page />} />
            <Route path="/employee/engagement/surveys/:id" element={<Page_employee_engagement_surveys_By_id_page />} />
            <Route path="/employee/engagement/take-survey/:id" element={<Page_employee_engagement_take_survey_By_id_page />} />
            <Route path="/employee/exit" element={<Page_employee_exit_page />} />
            <Route path="/employee/exit/:id" element={<Page_employee_exit_By_id_page />} />
            <Route path="/employee/handbook" element={<Page_employee_handbook_page />} />
            <Route path="/employee/helpdesk" element={<Page_employee_helpdesk_page />} />
            <Route path="/employee/helpdesk/:id" element={<Page_employee_helpdesk_By_id_page />} />
            <Route path="/employee/holidays" element={<Page_employee_holidays_page />} />
            <Route path="/employee/loans" element={<Page_employee_loans_page />} />
            <Route path="/employee/my-payslip" element={<Page_employee_my_payslip_page />} />
            <Route path="/employee/notifications/notification-settings" element={<Page_employee_notifications_notification_settings_page />} />
            <Route path="/employee/notifications" element={<Page_employee_notifications_page />} />
            <Route path="/employee/profile" element={<Page_employee_profile_page />} />
            <Route path="/employee/projects" element={<Page_employee_projects_page />} />
            <Route path="/employee/projects/:id" element={<Page_employee_projects_By_id_page />} />
            <Route path="/employee/tasks/my-tasks" element={<Page_employee_tasks_my_tasks_page />} />
            <Route path="/employee/team-approvals" element={<Page_employee_team_approvals_page />} />
            <Route path="/employee/timesheets" element={<Page_employee_timesheets_page />} />
              </Route>

              <Route
                element={
                  <ProtectedRoute allowedRoles={['super_admin']}>
                    <SuperAdminLayout />
                  </ProtectedRoute>
                }
              >
            <Route path="/super-admin/approvals" element={<Page_super_admin_ApprovalsPage />} />
            <Route path="/super-admin/audit-logs" element={<Page_super_admin_AuditLogsPage />} />
            <Route path="/super-admin/dashboard" element={<Page_super_admin_DashboardPage />} />
            <Route path="/super-admin/demo-requests" element={<Page_super_admin_DemoRequestsPage />} />
            <Route path="/super-admin/organization/attendance-thresholds" element={<Page_super_admin_organization_AttendanceThresholdsPage />} />
            <Route path="/super-admin/organization/department" element={<Page_super_admin_organization_DepartmentPage />} />
            <Route path="/super-admin/organization/employee-config" element={<Page_super_admin_organization_EmployeeConfigPage />} />
            <Route path="/super-admin/organization/employeeType" element={<Page_super_admin_organization_EmployeeTypePage />} />
            <Route path="/super-admin/organization/org-chart" element={<Page_super_admin_organization_OrgChartPage />} />
            <Route path="/super-admin/organization/org-settings" element={<Page_super_admin_organization_OrgSettingsPage />} />
            <Route path="/super-admin/organization/payslip-structure" element={<Page_super_admin_organization_PayslipStructurePage />} />
            <Route path="/super-admin/organization/permissions" element={<Page_super_admin_organization_PermissionsPage />} />
            <Route path="/super-admin/organizations" element={<Page_super_admin_OrganizationsPage />} />
              </Route>

              <Route path="/" element={<Navigate to="/login" replace />} />
              <Route path="*" element={<Navigate to="/login" replace />} />
            </Routes>
          </Suspense>
          <Toaster richColors closeButton position="top-right" />
        </SessionProvider>
      </LanguageProvider>
    </BrowserRouter>
  );
}
