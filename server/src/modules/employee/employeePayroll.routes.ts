import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import {
  authenticate,
  authorize,
  type AuthenticatedRequest,
} from '../../middlewares/auth.middleware.js';
import { logActivity } from '../../utils/logger.js';
import payrollRunRoutes from '../payroll/payrollRun.routes.js';
import payrollOpsRoutes from '../payroll/payrollOps.routes.js';
import payrollConfigRoutes from '../payroll/payrollConfig.routes.js';

const router = Router();
router.use(authenticate);

// Employee-scoped / enhanced overrides for /api/v1/employee/payroll/*
router.get('/approvals', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const type = req.query.type ? String(req.query.type) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : null;

    const where: any = {};

    const orgFilterId =
      authUser.role === 'admin' || authUser.role === 'supervisor'
        ? authUser.organizationId
        : authUser.role === 'super_admin' && organizationId
          ? organizationId
          : null;

    if (authUser.role === 'employee') {
      where.initiatedBy = authUser.id;
    } else if (orgFilterId) {
      const [orgUsers, orgEmployees] = await Promise.all([
        prisma.user.findMany({
          where: { organizationId: orgFilterId },
          select: { id: true },
        }),
        prisma.employee.findMany({
          where: { jobDetails: { path: ['organizationId'], equals: orgFilterId } },
          select: { id: true },
        }),
      ]);
      const allowedIds = [...orgUsers.map((u) => u.id), ...orgEmployees.map((e) => e.id)];
      where.initiatedBy = { in: allowedIds };
    }

    if (type) where.type = type;
    if (status) where.status = status;

    const rawApprovals = await prisma.approvalWorkflow.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    const personIds = new Set<string>();
    for (const a of rawApprovals) {
      if (a.initiatedBy) personIds.add(a.initiatedBy);
      if (Array.isArray(a.steps)) {
        for (const step of a.steps as any[]) {
          if (step?.approver) personIds.add(step.approver);
        }
      }
    }

    const idList = Array.from(personIds);
    const personMap = new Map<string, any>();
    if (idList.length > 0) {
      const [users, employees] = await Promise.all([
        prisma.user.findMany({
          where: { id: { in: idList } },
          select: { id: true, name: true, email: true },
        }),
        prisma.employee.findMany({
          where: { id: { in: idList } },
          select: { id: true, personalDetails: true },
        }),
      ]);

      for (const e of employees) {
        const pd = (e.personalDetails as any) || {};
        const name = [pd.firstName, pd.lastName].filter(Boolean).join(' ');
        personMap.set(e.id, {
          id: e.id,
          _id: e.id,
          name: name || pd.email || 'Employee',
          email: pd.email || null,
        });
      }
      for (const u of users) {
        personMap.set(u.id, { id: u.id, _id: u.id, name: u.name, email: u.email });
      }
    }

    const approvals = rawApprovals.map((a) => ({
      ...a,
      _id: a.id,
      initiatedBy: personMap.get(a.initiatedBy) || a.initiatedBy,
      steps: Array.isArray(a.steps)
        ? a.steps.map((step: any) => ({
            ...step,
            approver: step?.approver ? personMap.get(step.approver) || step.approver : step?.approver,
          }))
        : a.steps,
    }));

    res.json({ approvals });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.get('/overtime', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const status = req.query.status ? String(req.query.status) : null;

    const where: any = {};

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId ?? undefined } },
        select: { id: true },
      });
      where.employee = { in: orgEmployees.map((e) => e.id) };
    } else if (authUser.role === 'employee') {
      where.employee = authUser.id;
    }

    if (employeeId && authUser.role !== 'employee') where.employee = employeeId;
    if (status) where.status = status;

    const requests = await prisma.overtimeRequest.findMany({
      where,
      orderBy: { date: 'desc' },
    });

    const empIds = [...new Set(requests.map((r) => r.employee).filter(Boolean))] as string[];
    const approverIds = [...new Set(requests.map((r) => r.approvedBy).filter(Boolean))] as string[];

    const [employees, approvers] = await Promise.all([
      empIds.length
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: {
              id: true,
              personalDetails: true,
              employeeId: true,
              payslipStructure: true,
              workingHr: true,
              salaryDetails: true,
              jobDetails: true,
            },
          })
        : [],
      approverIds.length
        ? prisma.user.findMany({
            where: { id: { in: approverIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);

    const empMap = new Map(employees.map((e) => [e.id, e]));
    const approverMap = new Map(approvers.map((u) => [u.id, u]));

    const firstEmp = requests.length ? empMap.get(requests[0].employee) : null;
    const companyId = authUser.organizationId || (firstEmp?.jobDetails as any)?.organizationId;
    const config = companyId
      ? await prisma.payrollConfig.findFirst({ where: { company: companyId } })
      : null;

    const enrichedRequests = requests.map((otReq) => {
      const emp = empMap.get(otReq.employee) || null;
      const approvedByUser = otReq.approvedBy ? approverMap.get(otReq.approvedBy) || null : null;
      let earnedAmount = 0;

      if (config && emp) {
        const sd = (emp.salaryDetails as any) || {};
        const ps = (emp.payslipStructure as any) || {};
        let rate = sd.overtimeRate || 0;
        if (!rate) {
          if (config.overtimeCalculationType === 'Fixed') {
            rate = config.overtimeRate || 0;
          } else {
            const basic = ps.basicSalary || 0;
            const days = config.workingDaysPerMonth || 26;
            const hrs = emp.workingHr || 9;
            rate = (basic / days / hrs) * (config.overtimeRate || 1.5);
          }
        }
        earnedAmount = Math.round(otReq.hours * rate);
      }

      return {
        ...otReq,
        _id: otReq.id,
        employee: emp,
        approvedBy: approvedByUser,
        earnedAmount,
      };
    });

    res.json({ success: true, requests: enrichedRequests });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post(
  '/overtime',
  authorize(['admin', 'super_admin', 'employee', 'supervisor']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const { employee, date, hours, reason } = req.body;

      if (!employee || !date || !hours || !reason) {
        res.status(400).json({ success: false, error: 'Missing required fields' });
        return;
      }

      if (hours <= 0 || hours > 24) {
        res.status(400).json({ success: false, error: 'Hours must be between 1 and 24' });
        return;
      }

      if (authUser.role === 'admin' || authUser.role === 'supervisor') {
        const targetEmployee = await prisma.employee.findUnique({ where: { id: employee } });
        if (!targetEmployee) {
          res.status(404).json({ success: false, error: 'Employee not found' });
          return;
        }
        const jd = (targetEmployee.jobDetails as any) || {};
        if (authUser.role === 'admin' && jd.organizationId?.toString() !== authUser.organizationId) {
          res.status(403).json({
            success: false,
            error: 'Forbidden: Employee not in your organization',
          });
          return;
        }
      }

      const newRequest = await prisma.overtimeRequest.create({
        data: {
          employee,
          date: new Date(date),
          hours: Number(hours),
          reason,
          status: 'Pending',
        },
      });

      res.status(201).json({ success: true, request: { ...newRequest, _id: newRequest.id } });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

router.post('/leave-applications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      employeeId,
      leaveType,
      startDate,
      endDate,
      totalDays,
      reason,
      contactNumber,
      addressDuringLeave,
      isAdvanceLeave,
      attachments,
    } = req.body;

    if (!employeeId || !leaveType || !startDate || !endDate || !totalDays || !reason) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const application = await prisma.leaveApplication.create({
      data: {
        employee: employeeId,
        leaveType,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        totalDays: parseFloat(totalDays),
        reason,
        contactNumber: contactNumber || null,
        addressDuringLeave: addressDuringLeave || null,
        isAdvanceLeave: Boolean(isAdvanceLeave),
        attachments: attachments || [],
        status: 'Pending',
      },
    });

    const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
    const pd = (employee?.personalDetails as any) || {};

    await logActivity({
      action: 'created',
      entity: 'LeaveApplication',
      entityId: application.id,
      description: `New leave application from ${pd.firstName || 'Employee'} (${totalDays} days)`,
      performedBy: {
        userId: employeeId,
        name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
      },
      req,
    });

    res.status(201).json({ ...application, _id: application.id });
  } catch (error) {
    const err = error as Error;
    console.error('Error in POST /employee/payroll/leave-applications:', err);
    res.status(500).json({ error: err.message });
  }
});

const ADMIN_ONLY_PREFIXES = ['/run', '/payout', '/fnf', '/settings', '/components', '/fix-attendance', '/test-sync'];

router.use((req: AuthenticatedRequest, res: Response, next) => {
  const role = req.user?.role;
  if (role === 'admin' || role === 'super_admin' || role === 'hr' || role === 'company_admin') {
    return next();
  }
  if (ADMIN_ONLY_PREFIXES.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`))) {
    res.status(403).json({ success: false, message: 'Forbidden: Admin access required' });
    return;
  }
  next();
});

// Delegate allowed shared payroll endpoints
router.use('/', payrollRunRoutes);
router.use('/', payrollOpsRoutes);
router.use('/', payrollConfigRoutes);

export default router;
