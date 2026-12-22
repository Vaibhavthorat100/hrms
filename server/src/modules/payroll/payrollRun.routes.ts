import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import {
  authenticate,
  authorize,
  type AuthenticatedRequest,
} from '../../middlewares/auth.middleware.js';
import { logActivity } from '../../utils/logger.js';
import { calculateSalaryComponents } from '../../utils/payroll/salaryCalculator.js';
import {
  generateBankAdviceCSV,
  generateHDFCPayout,
  generateICICIPayout,
} from '../../utils/payout-generator.js';
import {
  calculateGratuityAmount,
  calculateLeaveEncashment,
  calculateNoticeRecovery,
} from '../../utils/fnfCalculations.js';

const router = Router();
router.use(authenticate);

function getMonthName(month: number): string {
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  return months[month - 1] || '';
}

async function attachEmployeeInfoToPayslips(payslips: any): Promise<any> {
  const list = Array.isArray(payslips) ? payslips : [payslips];
  const empIds = [...new Set(list.map((p: any) => p?.employee).filter(Boolean))] as string[];
  if (empIds.length === 0) return payslips;

  const employees = await prisma.employee.findMany({
    where: { id: { in: empIds } },
    select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
  });

  const empMap = new Map(
    employees.map((e) => {
      const pd = (e.personalDetails as any) || {};
      const jd = (e.jobDetails as any) || {};
      return [
        e.id,
        {
          id: e.id,
          _id: e.id,
          employeeId: e.employeeId,
          personalDetails: e.personalDetails
            ? { firstName: pd.firstName, lastName: pd.lastName }
            : undefined,
          jobDetails: e.jobDetails ? { department: jd.department } : undefined,
        },
      ];
    })
  );

  const mapped = list.map((p: any) =>
    p ? { ...p, _id: p.id, employee: empMap.get(p.employee) || p.employee } : p
  );
  return Array.isArray(payslips) ? mapped : mapped[0];
}

async function hydratePayslip(payslip: any) {
  if (!payslip) return null;
  const [emp, genUser, appUser] = await Promise.all([
    payslip.employee ? prisma.employee.findUnique({ where: { id: payslip.employee } }) : null,
    payslip.generatedBy
      ? prisma.user.findUnique({
          where: { id: payslip.generatedBy },
          select: { id: true, name: true, email: true },
        })
      : null,
    payslip.approvedBy
      ? prisma.user.findUnique({
          where: { id: payslip.approvedBy },
          select: { id: true, name: true, email: true },
        })
      : null,
  ]);
  return {
    ...payslip,
    _id: payslip.id,
    employee: emp ? { ...emp, _id: emp.id } : payslip.employee,
    generatedBy: genUser ? { ...genUser, _id: genUser.id } : payslip.generatedBy,
    approvedBy: appUser ? { ...appUser, _id: appUser.id } : payslip.approvedBy,
  };
}

// ==========================================
// PAYROLL RUN ROUTES
// ==========================================

router.get('/run', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const orgId = req.query.orgId ? String(req.query.orgId) : null;
    const year = req.query.year ? String(req.query.year) : null;

    const filter: any = {};
    if (orgId) {
      filter.organizationId = orgId;
    } else if (authUser.role === 'admin') {
      filter.organizationId = authUser.organizationId;
    }
    if (year) filter.year = parseInt(year, 10);

    const rawRuns = await prisma.payrollRun.findMany({
      where: filter,
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });

    const orgIds = [...new Set(rawRuns.map((r) => r.organizationId).filter(Boolean))] as string[];
    const userIds = [...new Set(rawRuns.map((r) => r.generatedBy).filter(Boolean))] as string[];

    const [orgs, users] = await Promise.all([
      orgIds.length > 0
        ? prisma.organization.findMany({
            where: { id: { in: orgIds } },
            select: { id: true, name: true },
          })
        : [],
      userIds.length > 0
        ? prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);

    const orgMap = new Map(orgs.map((o) => [o.id, { ...o, _id: o.id }]));
    const userMap = new Map(users.map((u) => [u.id, { ...u, _id: u.id }]));

    const runs = rawRuns.map((r) => ({
      ...r,
      _id: r.id,
      organizationId: orgMap.get(r.organizationId) || r.organizationId,
      generatedBy: (r.generatedBy ? userMap.get(r.generatedBy) : null) || r.generatedBy,
    }));

    res.json(runs);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/run', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    let { month, year, orgId, generatedBy } = req.body;

    if (authUser.role === 'admin') {
      orgId = authUser.organizationId;
      generatedBy = authUser.id;
    }

    const parsedMonth = parseInt(month, 10);
    const parsedYear = parseInt(year, 10);

    if (!parsedMonth || !parsedYear || !orgId) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const existingRun = await prisma.payrollRun.findFirst({
      where: { month: parsedMonth, year: parsedYear, organizationId: orgId },
    });
    if (existingRun) {
      res.status(400).json({
        error: `Payroll run for ${parsedMonth}/${parsedYear} already exists.`,
      });
      return;
    }

    const runId = `PRUN-${parsedYear}${String(parsedMonth).padStart(2, '0')}-${Math.floor(1000 + Math.random() * 9000)}`;

    const run = await prisma.payrollRun.create({
      data: {
        runId,
        month: parsedMonth,
        year: parsedYear,
        organizationId: orgId,
        generatedBy: generatedBy || authUser.id,
        status: 'Draft',
        periodStart: new Date(parsedYear, parsedMonth - 1, 1),
        periodEnd: new Date(parsedYear, parsedMonth, 0),
      },
    });

    await logActivity({
      action: 'initialized',
      entity: 'PayrollRun',
      entityId: run.runId,
      description: `Initialized payroll run for ${parsedMonth}/${parsedYear}`,
      performedBy: { userId: generatedBy || authUser.id },
      req,
    });

    res.status(201).json({ ...run, _id: run.id });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/run/batch', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  let payrollRun: any = null;
  try {
    const authUser = req.user!;
    let { month, year, orgId } = req.body;

    month = parseInt(month, 10);
    year = parseInt(year, 10);

    if (authUser.role === 'admin') {
      orgId = authUser.organizationId;
    }

    if (!orgId || orgId === 'undefined' || orgId === 'null') {
      const firstOrg = await prisma.organization.findFirst();
      if (firstOrg) orgId = firstOrg.id;
    }

    if (!month || !year || !orgId) {
      res.status(400).json({ error: 'Missing required fields (month, year, orgId)' });
      return;
    }

    const now = new Date();
    const currentMonth = now.getMonth() + 1;
    const currentYear = now.getFullYear();

    if (year > currentYear || (year === currentYear && month > currentMonth)) {
      res.status(400).json({
        error: 'Cannot run payroll for future months. Please select the current or a previous month.',
      });
      return;
    }

    const existingRun = await prisma.payrollRun.findFirst({
      where: { month, year, organizationId: orgId },
    });
    if (existingRun) {
      res.status(409).json({
        error: 'A Payroll Run already exists for this period.',
        existingRunId: existingRun.id,
      });
      return;
    }

    const employees = await prisma.employee.findMany({
      where: {
        jobDetails: { path: ['organizationId'], equals: orgId },
        status: 'Active',
      },
    });

    if (employees.length === 0) {
      res.status(404).json({ error: 'No active employees found for this organization.' });
      return;
    }

    const existingPayslips = await prisma.payslip.findMany({
      where: { month, year, organizationId: orgId },
      select: { employee: true },
    });
    const existingEmpIds = existingPayslips.map((p) => p.employee.toString());

    const eligibleEmployees = employees.filter((emp) => !existingEmpIds.includes(emp.id.toString()));

    if (eligibleEmployees.length === 0) {
      res.status(409).json({
        error: 'All active employees already have payslips generated for this period.',
      });
      return;
    }

    const runId = `PRUN-${year}${String(month).padStart(2, '0')}-${Math.floor(1000 + Math.random() * 9000)}`;
    payrollRun = await prisma.payrollRun.create({
      data: {
        runId,
        month,
        year,
        organizationId: orgId,
        generatedBy: authUser.id,
        status: 'Draft',
        periodStart: new Date(year, month - 1, 1),
        periodEnd: new Date(year, month, 0),
      },
    });

    const generatedPayslips: any[] = [];
    const errors: any[] = [];
    let totalGross = 0;
    let totalNet = 0;
    let totalDeductions = 0;
    const stateConfigs: Record<string, any> = {};

    for (const employeeDoc of eligibleEmployees) {
      try {
        const payslipStructure = employeeDoc.payslipStructure as any;
        const jobDetails = employeeDoc.jobDetails as any;
        const salaryDetails = employeeDoc.salaryDetails as any;

        if (!payslipStructure || !payslipStructure.basicSalary) {
          errors.push({ employeeId: employeeDoc.employeeId, error: 'Missing salary structure' });
          continue;
        }

        const workState = jobDetails?.workState || 'Maharashtra';
        if (!(workState in stateConfigs)) {
          const config = await prisma.statutoryConfig.findFirst({
            where: { state: { equals: workState, mode: 'insensitive' } },
          });
          stateConfigs[workState] = config;
        }

        const totalDays = new Date(year, month, 0).getDate();

        const salaryCalc: any = await calculateSalaryComponents(employeeDoc, month, year, {
          workingDaysInMonth: totalDays,
          statutoryConfig: stateConfigs[workState],
        });

        const grossSalary = salaryCalc.totalEarnings;
        const netSalary = salaryCalc.netSalary;

        totalGross += grossSalary;
        totalNet += netSalary;
        totalDeductions += salaryCalc.totalDeductions;

        const uniqueSuffix =
          Date.now().toString().slice(-6) + Math.floor(Math.random() * 1000).toString().padStart(3, '0');
        const payslipId = `PSL-${uniqueSuffix}`;

        generatedPayslips.push({
          payslipId,
          payrollRunId: payrollRun.id,
          employee: employeeDoc.id,
          employeeType: jobDetails?.employeeType || null,
          organizationId: orgId,
          organizationName: jobDetails?.organization || 'Organization',
          month,
          year,
          status: 'Draft',
          salaryType: salaryCalc.salaryType || 'monthly',
          basicSalary: salaryCalc.basicSalary,
          earnings: salaryCalc.earnings.map((e: any) => ({
            type: e.name,
            amount: e.calculatedAmount,
            percentage: e.percentage || 0,
            calculationType: e.calculationType || 'percentage',
          })),
          deductions: salaryCalc.deductions.map((d: any) => ({
            type: d.name,
            amount: d.calculatedAmount,
            percentage: d.percentage || 0,
            calculationType: d.calculationType || 'percentage',
          })),
          leaveDays: (salaryCalc.paidLeaves || 0) + (salaryCalc.lopDays || 0),
          paidLeaveDays: salaryCalc.paidLeaves || 0,
          unpaidLeaveDays: salaryCalc.lopDays || 0,
          totalDays: salaryCalc.totalDays || totalDays,
          weeklyOffs: salaryCalc.weeklyOffs || 0,
          halfDays: salaryCalc.halfDays || 0,
          holidays: salaryCalc.holidays || 0,
          workingDays: salaryCalc.workingDays || 0,
          presentDays: salaryCalc.presentDays || 0,
          paidDays: salaryCalc.paidDays || 0,
          overtimeHours: salaryCalc.overtimeHours || 0,
          overtimeAmount: salaryCalc.overtimeAmount || 0,
          grossSalary,
          totalDeductions: salaryCalc.totalDeductions,
          netSalary,
          generatedBy: authUser.id,
          paymentMethod: salaryDetails?.bankAccount?.accountNumber ? 'Bank Transfer' : 'Manual',
        });
      } catch (empError) {
        const err = empError as Error;
        console.error(`Error processing employee ${employeeDoc.employeeId}: `, err);
        errors.push({ employeeId: employeeDoc.employeeId, error: err.message });
      }
    }

    if (generatedPayslips.length > 0) {
      await prisma.payslip.createMany({ data: generatedPayslips });

      await prisma.retroAdjustment.updateMany({
        where: {
          employeeId: { in: generatedPayslips.map((p) => p.employee) },
          status: 'Pending',
        },
        data: {
          status: 'Applied',
          appliedInMonth: month,
          appliedInYear: year,
        },
      });

      await prisma.payrollRun.update({
        where: { id: payrollRun.id },
        data: {
          totalGrossSalary: totalGross,
          totalNetSalary: totalNet,
          totalDeductions,
          totalEmployees: generatedPayslips.length,
          processedEmployees: generatedPayslips.length,
        },
      });
    } else {
      await prisma.payrollRun.delete({ where: { id: payrollRun.id } });
      res.status(400).json({
        error: 'Failed to generate any payslips. Ensure employees have salary structures.',
      });
      return;
    }

    await logActivity({
      action: 'batch_generated',
      entity: 'PayrollRun',
      entityId: payrollRun.runId,
      description: `Batch generated ${generatedPayslips.length} payslips for ${month}/${year}`,
      performedBy: { userId: authUser.id },
      req,
    });

    res.status(201).json({
      message: `Successfully generated ${generatedPayslips.length} draft payslips.`,
      runId: payrollRun.id,
      employeesProcessed: generatedPayslips.length,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    const err = error as Error;
    console.error('Batch Payroll Error:', err);
    if (payrollRun && payrollRun.id) {
      try {
        await prisma.payrollRun.delete({ where: { id: payrollRun.id } });
      } catch (cleanupErr) {
        console.error('Failed to cleanup empty PayrollRun:', cleanupErr);
      }
    }
    res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
});

router.get('/run/validate', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const month = parseInt(String(req.query.month || ''), 10);
    const year = parseInt(String(req.query.year || ''), 10);
    let orgId = req.query.orgId ? String(req.query.orgId) : null;

    if (authUser.role === 'admin') {
      orgId = authUser.organizationId || null;
    }

    if (!orgId || orgId === 'undefined' || orgId === 'null') {
      const defaultOrg = await prisma.organization.findFirst();
      if (defaultOrg) orgId = defaultOrg.id;
    }

    if (!month || !year || !orgId) {
      res.status(400).json({ error: 'Missing month, year, or orgId' });
      return;
    }

    const employees = await prisma.employee.findMany({
      where: {
        jobDetails: { path: ['organizationId'], equals: orgId },
        status: 'Active',
      },
    });

    const daysInMonth = new Date(year, month, 0).getDate();
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0, 23, 59, 59);

    const issues: { critical: any[]; warnings: any[]; info: any[] } = {
      critical: [],
      warnings: [],
      info: [],
    };

    const analytics = {
      newJoiners: 0,
      missingCompliance: 0,
      estimatedFullBasic: 0,
      estimatedFullGross: 0,
      estimatedProratedGross: 0,
    };

    let readyCount = 0;

    for (const emp of employees) {
      const pd = (emp.personalDetails as any) || {};
      const ps = (emp.payslipStructure as any) || {};
      const sd = (emp.salaryDetails as any) || {};

      const empName = `${pd.firstName || ''} ${pd.lastName || ''}`.trim();
      const empId = emp.employeeId;
      let hasIssue = false;

      if (!ps || !ps.basicSalary) {
        issues.critical.push({
          employeeId: empId,
          employeeName: empName,
          type: 'MISSING_SALARY_STRUCTURE',
          message: 'No salary structure assigned. Cannot calculate payroll.',
        });
        hasIssue = true;
      }

      const bank = sd.bankAccount;
      if (!bank || !bank.accountNumber || !bank.ifscCode) {
        issues.critical.push({
          employeeId: empId,
          employeeName: empName,
          type: 'MISSING_BANK_DETAILS',
          message: 'Incomplete bank details (Account No / IFSC missing). Cannot process payout.',
        });
        hasIssue = true;
      }

      if (emp.isTDSApplicable && (!sd.panNumber || sd.panNumber.length < 10)) {
        issues.warnings.push({
          employeeId: empId,
          employeeName: empName,
          type: 'MISSING_PAN',
          message: 'PAN number missing but TDS is applicable. Higher TDS rate may apply.',
        });
        hasIssue = true;
      }

      const attendanceCount = await prisma.attendance.count({
        where: {
          employee: emp.id,
          date: { gte: startDate, lte: endDate },
        },
      });

      const expectedDays = Math.floor((daysInMonth * 5) / 7);
      if (attendanceCount < expectedDays * 0.5) {
        issues.warnings.push({
          employeeId: empId,
          employeeName: empName,
          type: 'LOW_ATTENDANCE_RECORDS',
          message: `Only ${attendanceCount} attendance records found for the month. Expected ~${expectedDays}. Verify attendance data.`,
        });
        hasIssue = true;
      }

      const joiningDate = pd.dateOfJoining ? new Date(pd.dateOfJoining) : null;
      if (joiningDate && joiningDate >= startDate && joiningDate <= endDate) {
        const joiningDay = joiningDate.getDate();
        const workingDays = daysInMonth - joiningDay + 1;
        issues.info.push({
          employeeId: empId,
          employeeName: empName,
          type: 'MID_MONTH_JOINER',
          message: `Joined on ${joiningDate.toLocaleDateString('en-IN')}. Salary will be prorated to ${workingDays}/${daysInMonth} days.`,
        });
      }

      if (!hasIssue) readyCount++;

      const fullBasic = ps.basicSalary || 0;
      const fullGross = ps.grossSalary || 0;
      analytics.estimatedFullBasic += fullBasic;
      analytics.estimatedFullGross += fullGross;

      let proratedGross = fullGross;
      if (joiningDate && joiningDate >= startDate && joiningDate <= endDate) {
        const joiningDay = joiningDate.getDate();
        const workingDays = daysInMonth - joiningDay + 1;
        proratedGross = (fullGross / daysInMonth) * workingDays;
        analytics.newJoiners++;
      }
      analytics.estimatedProratedGross += proratedGross;

      const hasCritical = issues.critical.some((i) => i.employeeId === empId);
      if (hasCritical) analytics.missingCompliance++;
    }

    const totalEmployees = employees.length;
    const isReady = issues.critical.length === 0;

    res.json({
      isReady,
      summary: {
        totalEmployees,
        readyCount,
        criticalIssues: issues.critical.length,
        warnings: issues.warnings.length,
        infoNotices: issues.info.length,
        ...analytics,
      },
      issues,
    });
  } catch (error) {
    const err = error as Error;
    console.error('Validation Error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/run/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawRun = await prisma.payrollRun.findUnique({ where: { id } });

    if (!rawRun) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }

    const [org, genUser, rawPayslips] = await Promise.all([
      rawRun.organizationId
        ? prisma.organization.findUnique({
            where: { id: rawRun.organizationId },
            select: { id: true, name: true },
          })
        : null,
      rawRun.generatedBy
        ? prisma.user.findUnique({
            where: { id: rawRun.generatedBy },
            select: { id: true, name: true },
          })
        : null,
      prisma.payslip.findMany({ where: { payrollRunId: rawRun.id } }),
    ]);

    const empIds = [...new Set(rawPayslips.map((p) => p.employee).filter(Boolean))] as string[];
    const employees =
      empIds.length > 0
        ? await prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
          })
        : [];
    const empMap = new Map(employees.map((e) => [e.id, { ...e, _id: e.id }]));

    const run = {
      ...rawRun,
      _id: rawRun.id,
      organizationId: org ? { ...org, _id: org.id } : rawRun.organizationId,
      generatedBy: genUser ? { ...genUser, _id: genUser.id } : rawRun.generatedBy,
    };

    const payslips = rawPayslips.map((p) => ({
      ...p,
      _id: p.id,
      employee: empMap.get(p.employee) || p.employee,
    }));

    res.json({ run, payslips });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/run/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { status, updatedBy } = req.body;

    const existing = await prisma.payrollRun.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }

    if (existing.status === 'Locked' || existing.status === 'Cancelled') {
      res.status(400).json({ error: 'Cannot modify a Locked or Cancelled payroll run.' });
      return;
    }

    const updateData: any = {
      status: status || existing.status,
    };
    if (status === 'Locked') {
      updateData.lockedBy = updatedBy;
      updateData.lockedAt = new Date();
    }

    const run = await prisma.payrollRun.update({
      where: { id },
      data: updateData,
    });

    await logActivity({
      action: 'updated',
      entity: 'PayrollRun',
      entityId: run.runId,
      description: `Payroll run status changed to ${run.status}`,
      performedBy: { userId: updatedBy },
      req,
    });

    res.json({ ...run, _id: run.id });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/run/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);

    const run = await prisma.payrollRun.findUnique({ where: { id } });
    if (!run) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }

    if (run.status === 'Locked') {
      res.status(400).json({ error: 'Cannot rollback a Locked payroll run.' });
      return;
    }

    await prisma.payslip.deleteMany({
      where: {
        month: run.month,
        year: run.year,
        status: 'Draft',
      },
    });

    await prisma.retroAdjustment.updateMany({
      where: { appliedInMonth: run.month, appliedInYear: run.year },
      data: { status: 'Pending', appliedInMonth: null, appliedInYear: null },
    });

    await prisma.payrollRun.delete({ where: { id } });

    await logActivity({
      action: 'deleted',
      entity: 'PayrollRun',
      entityId: run.runId,
      description: `Rolled back and deleted payroll run for ${run.month}/${run.year}`,
      performedBy: { userId: run.generatedBy },
      req,
    });

    res.json({ message: 'Payroll run rolled back and deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Rollback Error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/run/:id/export-bank', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const format = req.query.format ? String(req.query.format) : 'hdfc';

    const run = await prisma.payrollRun.findUnique({ where: { id } });
    if (!run) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }

    const rawPayslips = await prisma.payslip.findMany({
      where: {
        payrollRunId: run.id,
        netSalary: { gt: 0 },
      },
    });

    if (rawPayslips.length === 0) {
      res.status(404).json({ error: 'No finalized payslips found with positive net salary for this run.' });
      return;
    }

    const empIds = [...new Set(rawPayslips.map((p) => p.employee).filter(Boolean))] as string[];
    const employees =
      empIds.length > 0 ? await prisma.employee.findMany({ where: { id: { in: empIds } } }) : [];
    const empMap = new Map(employees.map((e) => [e.id, { ...e, _id: e.id }]));

    const payslips = rawPayslips.map((p) => ({
      ...p,
      _id: p.id,
      employee: empMap.get(p.employee) || null,
    }));

    let csvContent = '';
    let fileName = '';

    if (format.toLowerCase() === 'hdfc') {
      const senderAcc = '50200012345678';
      csvContent = generateHDFCPayout(payslips, senderAcc);
      fileName = `HDFC_Transfer_${run.month}_${run.year}.csv`;
    } else if (format.toLowerCase() === 'icici') {
      csvContent = generateICICIPayout(payslips);
      fileName = `ICICI_Transfer_${run.month}_${run.year}.csv`;
    } else {
      res.status(400).json({ error: 'Unsupported bank format. Supported: hdfc, icici' });
      return;
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.status(200).send(csvContent);
  } catch (error) {
    const err = error as Error;
    console.error('Export Error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.put('/run/:id/lock', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);

    const run = await prisma.payrollRun.findUnique({ where: { id } });
    if (!run) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }

    if (authUser.role === 'admin' && run.organizationId.toString() !== authUser.organizationId) {
      res.status(403).json({ error: 'Forbidden: This payroll run belongs to another organization' });
      return;
    }

    if (run.status !== 'Draft') {
      res.status(400).json({ error: `Cannot lock a run that is currently ${run.status}` });
      return;
    }

    const updatedRun = await prisma.payrollRun.update({
      where: { id },
      data: {
        status: 'Locked',
        lockedBy: authUser.id,
        lockedAt: new Date(),
      },
    });

    await prisma.payslip.updateMany({
      where: { payrollRunId: run.id, status: 'Draft' },
      data: { status: 'Locked' },
    });

    await logActivity({
      action: 'locked',
      entity: 'PayrollRun',
      entityId: run.runId,
      description: `Locked payroll run ${run.runId} for ${run.month}/${run.year}`,
      performedBy: { userId: authUser.id },
      req,
    });

    res.status(200).json({
      message: 'Payroll run locked successfully',
      run: { ...updatedRun, _id: updatedRun.id },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Lock Payroll Run Error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/run/:id/process', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);

    const run = await prisma.payrollRun.findUnique({ where: { id } });
    if (!run) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }
    if (run.status === 'Locked' || run.status === 'Cancelled') {
      res.status(400).json({ error: 'Cannot process a Locked or Cancelled payroll run.' });
      return;
    }

    const logs: any[] = Array.isArray(run.logs) ? [...run.logs] : [];
    logs.push({ message: 'Started recalculation...', level: 'info' });

    await prisma.payrollRun.update({
      where: { id },
      data: { status: 'Processing', logs },
    });

    const employees = await prisma.employee.findMany({
      where: {
        jobDetails: { path: ['organizationId'], equals: run.organizationId },
        status: 'Active',
      },
    });

    let totalGross = 0;
    let totalDeductions = 0;
    let totalNet = 0;
    let processedCount = 0;
    let failedCount = 0;

    const [org, payrollConfig] = await Promise.all([
      prisma.organization.findUnique({ where: { id: run.organizationId }, select: { name: true } }),
      prisma.payrollConfig.findFirst({ where: { company: run.organizationId } }),
    ]);

    const stateConfigs: Record<string, any> = {};

    for (const employee of employees) {
      const pd = (employee.personalDetails as any) || {};
      const jd = (employee.jobDetails as any) || {};
      const sd = (employee.salaryDetails as any) || {};
      try {
        const workState = jd.workState || 'Maharashtra';
        if (!(workState in stateConfigs)) {
          stateConfigs[workState] = await prisma.statutoryConfig.findFirst({
            where: { state: { equals: workState, mode: 'insensitive' } },
          });
        }
        const statutoryConfig = stateConfigs[workState];

        const salaryCalc: any = await calculateSalaryComponents(employee, run.month, run.year, {
          payrollConfig,
          statutoryConfig,
        });

        const payslipId = `PSL-${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;

        const payslipData: any = {
          payrollRunId: run.id,
          employee: employee.id,
          month: run.month,
          year: run.year,
          basicSalary: Math.round(salaryCalc.basicSalary),
          grossSalary: Math.round(salaryCalc.totalEarnings),
          totalDeductions: Math.round(salaryCalc.totalDeductions),
          netSalary: Math.round(salaryCalc.netSalary),
          earnings: salaryCalc.earnings.map((e: any) => ({
            type: e.name,
            amount: Math.round(e.calculatedAmount),
            calculationType: e.calculationType || 'fixed',
            percentage: e.percentage || 0,
          })),
          deductions: salaryCalc.deductions.map((d: any) => ({
            type: d.name,
            amount: Math.round(d.calculatedAmount),
            calculationType: d.calculationType || 'fixed',
            percentage: d.percentage || 0,
          })),
          workingDays: salaryCalc.workingDays,
          presentDays: salaryCalc.presentDays,
          lopDays: salaryCalc.lopDays || 0,
          leaveDays: (salaryCalc.paidLeaves || 0) + (salaryCalc.lopDays || 0),
          paidLeaveDays: salaryCalc.paidLeaves || 0,
          totalDays: salaryCalc.totalDays,
          weeklyOffs: salaryCalc.weeklyOffs,
          holidays: salaryCalc.holidays,
          status: 'Draft',
          organizationId: run.organizationId,
          organizationName: org?.name || jd.organization || 'N/A',
          salaryType: salaryCalc.salaryType,
          generatedBy: run.generatedBy,
          overtimeHours: salaryCalc.overtimeHours || 0,
          overtimeAmount: salaryCalc.overtimeAmount || 0,
          paymentMethod: sd.bankAccount?.accountNumber ? 'Bank Transfer' : 'Manual',
        };

        const existingPayslip = await prisma.payslip.findFirst({
          where: { employee: employee.id, month: run.month, year: run.year },
        });
        if (existingPayslip) {
          await prisma.payslip.update({
            where: { id: existingPayslip.id },
            data: payslipData,
          });
        } else {
          await prisma.payslip.create({
            data: { ...payslipData, payslipId },
          });
        }

        if (salaryCalc.retroList && salaryCalc.retroList.length > 0) {
          await prisma.retroAdjustment.updateMany({
            where: { id: { in: salaryCalc.retroList.map((r: any) => r.retroId) } },
            data: { status: 'Applied', appliedInMonth: run.month, appliedInYear: run.year },
          });
        }

        totalGross += Math.round(salaryCalc.totalEarnings);
        totalDeductions += Math.round(salaryCalc.totalDeductions);
        totalNet += Math.round(salaryCalc.netSalary);
        processedCount++;
      } catch (err) {
        const e = err as Error;
        console.error(
          `Error processing employee ${employee.employeeId} (${pd.firstName} ${pd.lastName}):`,
          e
        );
        failedCount++;
        logs.push({
          message: `Failed for ${pd.firstName} ${pd.lastName} (${employee.employeeId}): ${e.message}`,
          level: 'error',
          employeeId: employee.id,
        });
      }
    }

    logs.push({
      message: `Recalculation finished. ${processedCount} succeeded, ${failedCount} failed.`,
      level: 'info',
    });

    const updatedRun = await prisma.payrollRun.update({
      where: { id },
      data: {
        status: 'Draft',
        totalEmployees: employees.length,
        processedEmployees: processedCount,
        failedEmployeesCount: failedCount,
        totalGrossSalary: Math.round(totalGross),
        totalDeductions: Math.round(totalDeductions),
        totalNetSalary: Math.round(totalNet),
        needsRecalculation: false,
        recalculationReason: null,
        logs,
      },
    });

    res.json({
      message: 'Batch processing completed',
      processedCount,
      failedCount,
      run: { ...updatedRun, _id: updatedRun.id, employeesProcessed: processedCount },
      totals: { totalGross, totalDeductions, totalNet },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Batch Processor Error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.put('/run/:id/publish', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);

    const run = await prisma.payrollRun.findUnique({ where: { id } });
    if (!run) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }

    if (authUser.role === 'admin' && run.organizationId.toString() !== authUser.organizationId) {
      res.status(403).json({ error: 'Forbidden: This payroll run belongs to another organization' });
      return;
    }

    if (run.status !== 'Locked') {
      res.status(400).json({ error: 'A payroll run must be Locked before it can be Published' });
      return;
    }

    const updatedRun = await prisma.payrollRun.update({
      where: { id },
      data: {
        status: 'Published',
        approvedBy: authUser.id,
        approvedAt: new Date(),
      },
    });

    await prisma.payslip.updateMany({
      where: { payrollRunId: run.id, status: 'Locked' },
      data: { status: 'Published' },
    });

    await logActivity({
      action: 'published',
      entity: 'PayrollRun',
      entityId: run.runId,
      description: `Published payroll run ${run.runId} for ${run.month}/${run.year}`,
      performedBy: { userId: authUser.id },
      req,
    });

    res.status(200).json({
      message: 'Payroll run published successfully. Payslips are now visible to employees.',
      run: { ...updatedRun, _id: updatedRun.id },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Publish Payroll Run Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// PAYSLIP ROUTES
// ==========================================

router.get('/payslip', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const month = req.query.month ? String(req.query.month) : null;
    const year = req.query.year ? String(req.query.year) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const employee = req.query.employee ? String(req.query.employee) : null;
    const skip = (page - 1) * limit;

    const filter: any = {};

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      filter.organizationId = authUser.organizationId;
    } else if (authUser.role === 'employee') {
      filter.employee = authUser.id;
      if (!status) filter.status = 'Published';
    } else if (authUser.role === 'super_admin' && (employeeId || employee)) {
      filter.employee = employeeId || employee;
    }

    if (month) filter.month = parseInt(month, 10);
    if (year) filter.year = parseInt(year, 10);
    if (status) filter.status = status;
    if (employeeId && authUser.role !== 'employee') filter.employee = employeeId;
    if (employee && authUser.role !== 'employee') filter.employee = employee;

    const [rawPayslips, total] = await Promise.all([
      prisma.payslip.findMany({
        where: filter,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.payslip.count({ where: filter }),
    ]);

    const payslips = await attachEmployeeInfoToPayslips(rawPayslips);

    res.json({
      payslips,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching payslips:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/payslip/check', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employee = req.query.employee ? String(req.query.employee) : null;
    const month = parseInt(String(req.query.month || ''), 10);
    const year = parseInt(String(req.query.year || ''), 10);

    if (!employee || !month || !year) {
      res.status(400).json({ error: 'Missing required parameters' });
      return;
    }

    const rawExisting = await prisma.payslip.findFirst({
      where: {
        employee,
        month,
        year,
        status: { not: 'Cancelled' },
      },
    });

    const existingPayslip = await attachEmployeeInfoToPayslips(rawExisting);

    res.json({
      exists: !!existingPayslip,
      payslip: existingPayslip,
    });
  } catch (error) {
    console.error('Error checking payslip:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/payslip', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    if (!body.employee || !body.month || !body.year || !body.organizationName || !body.salaryType) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const existingPayslip = await prisma.payslip.findFirst({
      where: {
        employee: body.employee,
        month: parseInt(body.month, 10),
        year: parseInt(body.year, 10),
        status: { not: 'Cancelled' },
      },
    });

    if (existingPayslip) {
      res.status(409).json({
        error: 'DUPLICATE_PAYSLIP',
        message: `A payslip for ${getMonthName(parseInt(body.month, 10))} ${body.year} already exists for this employee.`,
        existingPayslipId: existingPayslip.id,
      });
      return;
    }

    const employeeRecord = await prisma.employee.findUnique({ where: { id: body.employee } });
    if (!employeeRecord) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const targetOrgId = authUser.role === 'admin' ? authUser.organizationId : body.organizationId;
    const empOrgId = (employeeRecord.jobDetails as any)?.organizationId?.toString();

    if (authUser.role === 'admin' && empOrgId !== authUser.organizationId) {
      res.status(403).json({ error: 'Forbidden: Employee belongs to another organization' });
      return;
    }

    const employeeType = (employeeRecord as any).employeeType || (employeeRecord.jobDetails as any)?.employeeType || null;
    const uniqueSuffix =
      Date.now().toString().slice(-6) + Math.floor(Math.random() * 1000).toString().padStart(3, '0');
    const payslipId = `PSL-${uniqueSuffix}`;

    if (!targetOrgId) {
      res.status(400).json({ error: 'Organization ID is required' });
      return;
    }

    const createdPayslip = await prisma.payslip.create({
      data: {
        employee: body.employee,
        organizationId: targetOrgId,
        payrollRunId: body.payrollRunId ?? null,
        payslipId,
        month: parseInt(body.month, 10),
        year: parseInt(body.year, 10),
        basicSalary: Number(body.basicSalary ?? 0),
        earnings: body.earnings ?? [],
        deductions: body.deductions ?? [],
        grossSalary: Number(body.grossSalary ?? 0),
        totalDeductions: Number(body.totalDeductions ?? 0),
        netSalary: Number(body.netSalary ?? 0),
        workingDays: Number(body.workingDays ?? 0),
        presentDays: Number(body.presentDays ?? 0),
        leaveDays: Number(body.leaveDays ?? 0),
        paidLeaveDays: Number(body.paidLeaveDays ?? 0),
        unpaidLeaveDays: Number(body.unpaidLeaveDays ?? 0),
        overtimeHours: Number(body.overtimeHours ?? 0),
        overtimeAmount: Number(body.overtimeAmount ?? 0),
        totalDays: Number(body.totalDays ?? 0),
        weeklyOffs: Number(body.weeklyOffs ?? 0),
        halfDays: Number(body.halfDays ?? 0),
        holidays: Number(body.holidays ?? 0),
        paidDays: Number(body.paidDays ?? 0),
        status: body.status || 'Draft',
        paymentDate: body.paymentDate ? new Date(body.paymentDate) : null,
        paymentMethod: body.paymentMethod ?? null,
        notes: body.notes ?? null,
        organizationName: body.organizationName,
        salaryType: body.salaryType,
        employeeType,
        generatedBy: authUser.id,
        approvedBy: body.approvedBy ?? null,
        pfDetails: body.pfDetails ?? undefined,
        esicDetails: body.esicDetails ?? undefined,
        professionalTax: Number(body.professionalTax ?? 0),
        leaveDetails: body.leaveDetails ?? undefined,
        lopDays: Number(body.lopDays ?? 0),
        isPFApplicable: Boolean(body.isPFApplicable ?? false),
        isESICApplicable: Boolean(body.isESICApplicable ?? false),
        isPTApplicable: Boolean(body.isPTApplicable ?? false),
      },
    });

    const payslip = await attachEmployeeInfoToPayslips(createdPayslip);

    await logActivity({
      action: 'generated',
      entity: 'Payslip',
      entityId: payslip.payslipId,
      description: `Generated payslip for ${payslip.employee?.personalDetails?.firstName} ${payslip.employee?.personalDetails?.lastName} (${getMonthName(parseInt(body.month, 10))} ${body.year})`,
      performedBy: {
        userId: body.generatedBy || authUser.id,
        name: 'Admin/User',
      },
      details: {
        employeeId: body.employee,
        month: body.month,
        year: body.year,
        netSalary: payslip.netSalary,
      },
      req,
    });

    res.status(201).json(payslip);
  } catch (error: any) {
    if (error.code === 'P2002') {
      res.status(409).json({
        error: 'DUPLICATE_PAYSLIP',
        message: 'A payslip for this employee and period already exists.',
      });
      return;
    }
    console.error('Error creating payslip:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/payslip/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawPayslip = await prisma.payslip.findUnique({ where: { id } });

    if (!rawPayslip) {
      res.status(404).json({ error: 'Payslip not found' });
      return;
    }

    const payslip = await hydratePayslip(rawPayslip);
    res.json(payslip);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/payslip/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);

    const existing = await prisma.payslip.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Payslip not found' });
      return;
    }

    const { id: _id, _id: _mongoId, createdAt: _ca, updatedAt: _ua, ...updateData } = req.body;

    const updated = await prisma.payslip.update({
      where: { id },
      data: updateData,
    });

    const payslip = await hydratePayslip(updated);
    res.json(payslip);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/payslip/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);

    const existing = await prisma.payslip.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Payslip not found' });
      return;
    }

    await prisma.payslip.delete({ where: { id } });
    res.json({ message: 'Payslip deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// PAYOUT ROUTE
// ==========================================

router.post('/payout', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { payrollRunId, action } = req.body;

    const payrollRun = await prisma.payrollRun.findUnique({ where: { id: payrollRunId } });
    if (!payrollRun) {
      res.status(404).json({ error: 'Payroll Run not found' });
      return;
    }

    if (authUser.role === 'admin' && payrollRun.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({ error: 'Forbidden: Not your organization' });
      return;
    }

    if (payrollRun.status !== 'Published' && payrollRun.status !== 'Paid') {
      res.status(400).json({ error: 'Payroll must be Published before initiating bank payout.' });
      return;
    }

    const rawPayslips = await prisma.payslip.findMany({ where: { payrollRunId } });
    const empIds = [...new Set(rawPayslips.map((p) => p.employee).filter(Boolean))] as string[];
    const employees =
      empIds.length > 0
        ? await prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true, salaryDetails: true },
          })
        : [];
    const empMap = new Map(employees.map((e) => [e.id, { ...e, _id: e.id }]));

    if (action === 'generate_advice') {
      const payslips = rawPayslips.map((p) => ({
        ...p,
        _id: p.id,
        employee: empMap.get(p.employee) || null,
      }));

      const csvContent = generateBankAdviceCSV(payslips);

      await prisma.payrollRun.update({
        where: { id: payrollRunId },
        data: { payoutStatus: 'Processing' },
      });

      res.json({
        message: 'Bank advice generated',
        csvContent,
        fileName: `Salary_Payout_${payrollRun.month}_${payrollRun.year}.csv`,
      });
      return;
    } else if (action === 'mark_paid') {
      const now = new Date();
      await prisma.payrollRun.update({
        where: { id: payrollRunId },
        data: {
          status: 'Paid',
          payoutStatus: 'Completed',
          payoutDate: now,
        },
      });

      await prisma.payslip.updateMany({
        where: { payrollRunId: payrollRun.id },
        data: { status: 'Paid', paymentDate: now },
      });

      const notifications = rawPayslips
        .filter((slip) => empMap.has(slip.employee))
        .map((slip) => ({
          type: 'salary-payout',
          title: 'Salary Credited',
          message: `Your salary for ${payrollRun.month}/${payrollRun.year} has been processed. Net Payable: ₹${slip.netSalary.toFixed(2)}`,
          priority: 'high',
          employee: slip.employee,
          organization: payrollRun.organizationId,
          emailSent: false,
          details: {
            payrollRunId: payrollRun.id,
            payslipId: slip.id,
            amount: slip.netSalary,
            month: payrollRun.month,
            year: payrollRun.year,
          },
        }));

      if (notifications.length > 0) {
        await prisma.notification.createMany({ data: notifications });
      }

      res.json({ message: 'Payout marked as completed and notifications sent' });
      return;
    }

    res.status(400).json({ error: 'Invalid action' });
  } catch (error) {
    const err = error as Error;
    console.error('Payout API Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// FNF (FULL & FINAL SETTLEMENT) ROUTES
// ==========================================

router.post('/fnf', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;
    const { exitRequestId, action } = body;

    if (!exitRequestId) {
      res.status(400).json({ error: 'Exit Request ID is required' });
      return;
    }

    const exitRequest = await prisma.exitRequest.findUnique({ where: { id: exitRequestId } });
    if (!exitRequest) {
      res.status(404).json({ error: 'Exit Request not found' });
      return;
    }

    const employee = await prisma.employee.findUnique({ where: { id: exitRequest.employee } });
    if (!employee) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    if (authUser.role === 'admin') {
      const empOrgId = (employee.jobDetails as any)?.organizationId?.toString();
      if (empOrgId !== authUser.organizationId) {
        res.status(403).json({ error: 'Forbidden: Not your organization' });
        return;
      }
    }

    let fnf = await prisma.fnFSettlement.findUnique({ where: { exitRequest: exitRequestId } });

    if (action === 'calculate' || !fnf) {
      const pd = (employee.personalDetails as any) || {};
      const joiningDate = new Date(pd.dateOfJoining);
      const lastWorkingDate = new Date(exitRequest.lastWorkingDate);
      const tenureYears =
        (lastWorkingDate.getTime() - joiningDate.getTime()) / (1000 * 60 * 60 * 24 * 365.25);

      const salaryStructure = (employee.payslipStructure as any) || {};
      const basicSalary = salaryStructure.basicSalary || 0;
      const grossSalary = salaryStructure.grossSalary || 0;

      const currentYear = lastWorkingDate.getFullYear();
      const leaveRecord = await prisma.leave.findFirst({
        where: {
          employeeId: employee.id,
          year: currentYear,
        },
        orderBy: { month: 'desc' },
      });

      const leaveBalance = (leaveRecord?.annualLeaveBalance as any)?.remaining || 0;
      const leaveEncashmentAmount = calculateLeaveEncashment(leaveBalance, basicSalary);
      const gratuityAmount =
        employee.gratuityApplicable === 'yes' ? calculateGratuityAmount(basicSalary, tenureYears) : 0;

      const noticeShortfallDays = body.noticeShortfallDays || 0;
      const noticeRecoveryAmount = calculateNoticeRecovery(noticeShortfallDays, grossSalary);

      const exitMonth = lastWorkingDate.getMonth() + 1;
      const daysInMonth = new Date(currentYear, exitMonth, 0).getDate();
      const daysWorked = body.daysWorked || lastWorkingDate.getDate();

      const proratedSalary = Math.round((grossSalary / daysInMonth) * daysWorked);

      const fnfData = {
        employee: employee.id,
        exitRequest: exitRequest.id,
        resignationDate: exitRequest.resignationDate,
        lastWorkingDate: exitRequest.lastWorkingDate,
        salaryMonth: { month: exitMonth, year: currentYear },
        daysWorked,
        totalDaysInMonth: daysInMonth,
        salaryDetailsSnapshot: {
          basicSalary,
          grossSalary,
          salaryType: salaryStructure.salaryType,
        },
        earnings: {
          totalEarnings: proratedSalary,
          basic: Math.round((basicSalary / daysInMonth) * daysWorked),
        },
        leaveEncashment: {
          eligibleDays: leaveBalance,
          amount: leaveEncashmentAmount,
          formula: '(Basic / 26) * Balance',
        },
        gratuity: {
          isApplicable: employee.gratuityApplicable === 'yes',
          tenureYears: parseFloat(tenureYears.toFixed(2)),
          amount: gratuityAmount,
        },
        noticePeriod: {
          shortfallDays: noticeShortfallDays,
          recoveryAmount: noticeRecoveryAmount,
        },
        grossPayable: proratedSalary + leaveEncashmentAmount + gratuityAmount,
        totalRecoveries: noticeRecoveryAmount,
        netPayable: proratedSalary + leaveEncashmentAmount + gratuityAmount - noticeRecoveryAmount,
        status: 'Draft',
      };

      if (fnf) {
        fnf = await prisma.fnFSettlement.update({
          where: { id: fnf.id },
          data: fnfData,
        });
      } else {
        fnf = await prisma.fnFSettlement.create({ data: fnfData });
      }
    }

    res.json({ ...fnf, _id: fnf.id });
  } catch (error) {
    const err = error as Error;
    console.error('FnF Error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/fnf', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const exitRequestId = req.query.exitRequestId ? String(req.query.exitRequestId) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;

    const where: any = {};
    if (exitRequestId) where.exitRequest = exitRequestId;
    if (employeeId) where.employee = employeeId;

    if (Object.keys(where).length === 0) {
      res.status(400).json({ error: 'Provide exitRequestId or employeeId' });
      return;
    }

    const fnf = await prisma.fnFSettlement.findFirst({ where });
    if (!fnf) {
      res.json(null);
      return;
    }

    const [emp, exitReq] = await Promise.all([
      prisma.employee.findUnique({
        where: { id: fnf.employee },
        select: { id: true, personalDetails: true },
      }),
      prisma.exitRequest.findUnique({
        where: { id: fnf.exitRequest },
      }),
    ]);

    const pd = (emp?.personalDetails as any) || {};

    res.json({
      ...fnf,
      _id: fnf.id,
      employee: emp
        ? {
            _id: emp.id,
            id: emp.id,
            personalDetails: {
              firstName: pd.firstName,
              lastName: pd.lastName,
            },
          }
        : fnf.employee,
      exitRequest: exitReq ? { ...exitReq, _id: exitReq.id } : fnf.exitRequest,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// REPORTS ROUTES
// ==========================================

function detectReason(p1: any, p2: any): string {
  const reasons: string[] = [];
  if (p2.basicSalary !== p1.basicSalary) reasons.push('Basic Change');

  const p1Lop = p1.leaveDetails?.leaveDeduction || 0;
  const p2Lop = p2.leaveDetails?.leaveDeduction || 0;
  if (p2Lop !== p1Lop) reasons.push(`LOP Variance (${p2Lop - p1Lop})`);

  if (p2.grossSalary > p1.grossSalary && p2.basicSalary === p1.basicSalary) {
    reasons.push('Earnings Increased');
  }
  if (p2.grossSalary < p1.grossSalary && p2.basicSalary === p1.basicSalary && p2Lop === p1Lop) {
    reasons.push('Earnings Decreased');
  }

  return reasons.join(', ') || 'Other Adjustment';
}

router.get('/reports/comparison', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const runId1 = req.query.runId1 ? String(req.query.runId1) : null;
    const runId2 = req.query.runId2 ? String(req.query.runId2) : null;

    if (!runId1 || !runId2) {
      res.status(400).json({ error: 'Missing runId1 or runId2' });
      return;
    }

    const [run1, run2] = await Promise.all([
      prisma.payrollRun.findUnique({ where: { id: runId1 } }),
      prisma.payrollRun.findUnique({ where: { id: runId2 } }),
    ]);

    if (!run1 || !run2) {
      res.status(404).json({ error: 'One or both payroll runs not found' });
      return;
    }

    const [rawPayslips1, rawPayslips2] = await Promise.all([
      prisma.payslip.findMany({ where: { month: run1.month, year: run1.year } }),
      prisma.payslip.findMany({ where: { month: run2.month, year: run2.year } }),
    ]);

    const empIds = [
      ...new Set([...rawPayslips1.map((p) => p.employee), ...rawPayslips2.map((p) => p.employee)].filter(Boolean)),
    ] as string[];

    const employees =
      empIds.length > 0
        ? await prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true, jobDetails: true },
          })
        : [];

    const empMap = new Map(employees.map((e) => [e.id, { ...e, _id: e.id }]));

    const payslips1 = rawPayslips1
      .map((p) => ({ ...p, employee: empMap.get(p.employee) || null }))
      .filter((p) => p.employee);
    const payslips2 = rawPayslips2
      .map((p) => ({ ...p, employee: empMap.get(p.employee) || null }))
      .filter((p) => p.employee);

    const highLevelVariance = {
      run1: {
        period: `${run1.month}/${run1.year}`,
        gross: run1.totalGrossSalary,
        net: run1.totalNetSalary,
        employees: run1.processedEmployees,
      },
      run2: {
        period: `${run2.month}/${run2.year}`,
        gross: run2.totalGrossSalary,
        net: run2.totalNetSalary,
        employees: run2.processedEmployees,
      },
      variance: {
        gross: run2.totalGrossSalary - run1.totalGrossSalary,
        net: run2.totalNetSalary - run1.totalNetSalary,
        employees: run2.processedEmployees - run1.processedEmployees,
      },
      variancePercentage: {
        gross: run1.totalGrossSalary
          ? ((run2.totalGrossSalary - run1.totalGrossSalary) / run1.totalGrossSalary) * 100
          : 0,
        net: run1.totalNetSalary
          ? ((run2.totalNetSalary - run1.totalNetSalary) / run1.totalNetSalary) * 100
          : 0,
      },
    };

    const employees1Map = new Map(payslips1.map((p: any) => [String(p.employee.id), p]));
    const employees2Map = new Map(payslips2.map((p: any) => [String(p.employee.id), p]));
    const allEmployeeIds = new Set([...employees1Map.keys(), ...employees2Map.keys()]);

    const newJoiners: any[] = [];
    const exits: any[] = [];
    const salaryChanges: any[] = [];

    for (const empId of allEmployeeIds) {
      const p1: any = employees1Map.get(empId);
      const p2: any = employees2Map.get(empId);

      if (p1 && !p2) {
        const pd = p1.employee.personalDetails || {};
        const jd = p1.employee.jobDetails || {};
        exits.push({
          id: empId,
          name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
          department: jd.department,
          lastNetSalary: p1.netSalary,
        });
      } else if (!p1 && p2) {
        const pd = p2.employee.personalDetails || {};
        const jd = p2.employee.jobDetails || {};
        newJoiners.push({
          id: empId,
          name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
          department: jd.department,
          currentNetSalary: p2.netSalary,
        });
      } else if (p1 && p2) {
        const netVariance = p2.netSalary - p1.netSalary;
        const grossVariance = p2.grossSalary - p1.grossSalary;

        if (Math.abs(netVariance) > 0 || Math.abs(grossVariance) > 0) {
          const pd = p2.employee.personalDetails || {};
          const jd = p2.employee.jobDetails || {};
          salaryChanges.push({
            id: empId,
            name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
            department: jd.department,
            designation: jd.designation,
            previousNet: p1.netSalary,
            currentNet: p2.netSalary,
            netVariance,
            previousGross: p1.grossSalary,
            currentGross: p2.grossSalary,
            grossVariance,
            reason: detectReason(p1, p2),
          });
        }
      }
    }

    res.json({
      meta: {
        run1: { id: run1.id, label: `${run1.month}/${run1.year}` },
        run2: { id: run2.id, label: `${run2.month}/${run2.year}` },
      },
      summary: highLevelVariance,
      details: {
        newJoiners,
        exits,
        salaryChanges,
        totalChanges: salaryChanges.length,
      },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Comparison Error:', err);
    res.status(500).json({ error: err.message });
  }
});

async function generatePFReport(month: string, year: string) {
  const payslips = await prisma.payslip.findMany({
    where: {
      month: parseInt(month, 10),
      year: parseInt(year, 10),
      isPFApplicable: true,
    },
    select: { employee: true, pfDetails: true },
  });

  const grouped = new Map<string, any>();
  for (const p of payslips) {
    const pf = (p.pfDetails as any) || {};
    const existing = grouped.get(p.employee) || {
      _id: p.employee,
      totalEmployeeContribution: 0,
      totalEmployerContribution: 0,
      totalPensionContribution: 0,
    };
    existing.totalEmployeeContribution += pf.employeeContribution || 0;
    existing.totalEmployerContribution += pf.employerContribution || 0;
    existing.totalPensionContribution += pf.pensionContribution || 0;
    grouped.set(p.employee, existing);
  }
  return Array.from(grouped.values());
}

async function generateESICReport(month: string, year: string) {
  const payslips = await prisma.payslip.findMany({
    where: {
      month: parseInt(month, 10),
      year: parseInt(year, 10),
      isESICApplicable: true,
    },
    select: { employee: true, esicDetails: true },
  });

  const grouped = new Map<string, any>();
  for (const p of payslips) {
    const esic = (p.esicDetails as any) || {};
    const existing = grouped.get(p.employee) || {
      _id: p.employee,
      totalEmployeeContribution: 0,
      totalEmployerContribution: 0,
    };
    existing.totalEmployeeContribution += esic.employeeContribution || 0;
    existing.totalEmployerContribution += esic.employerContribution || 0;
    grouped.set(p.employee, existing);
  }
  return Array.from(grouped.values());
}

async function generatePTReport(month: string, year: string) {
  const payslips = await prisma.payslip.findMany({
    where: {
      month: parseInt(month, 10),
      year: parseInt(year, 10),
      isPTApplicable: true,
    },
    select: { employee: true, professionalTax: true },
  });

  const grouped = new Map<string, any>();
  for (const p of payslips) {
    const existing = grouped.get(p.employee) || {
      _id: p.employee,
      totalProfessionalTax: 0,
    };
    existing.totalProfessionalTax += p.professionalTax || 0;
    grouped.set(p.employee, existing);
  }
  return Array.from(grouped.values());
}

router.get('/reports/statutory', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const month = String(req.query.month || '');
    const year = String(req.query.year || '');
    const reportType = String(req.query.type || '');

    let reportData: any[] = [];

    switch (reportType) {
      case 'PF':
        reportData = await generatePFReport(month, year);
        break;
      case 'ESIC':
        reportData = await generateESICReport(month, year);
        break;
      case 'PT':
        reportData = await generatePTReport(month, year);
        break;
      default:
        res.status(400).json({ error: 'Invalid report type' });
        return;
    }

    res.json({ report: reportData });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.get('/reports/ytd', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const financialYear = req.query.financialYear ? String(req.query.financialYear) : null;

    if (!employeeId || !financialYear) {
      res.status(400).json({ error: 'Missing employeeId or financialYear' });
      return;
    }

    const [startYearStr, endYearStr] = financialYear.split('-');
    const startYear = parseInt(startYearStr, 10);
    const endYear = 2000 + parseInt(endYearStr, 10);

    const payslips = await prisma.payslip.findMany({
      where: {
        employee: employeeId,
        status: { not: 'Cancelled' },
        OR: [
          { year: startYear, month: { gte: 4 } },
          { year: endYear, month: { lte: 3 } },
        ],
      },
      orderBy: [{ year: 'asc' }, { month: 'asc' }],
    });

    const ytdData: {
      employeeId: string;
      financialYear: string;
      totalGross: number;
      totalDeductions: number;
      totalNet: number;
      totalBasic: number;
      earningsBreakdown: Record<string, number>;
      deductionsBreakdown: Record<string, number>;
      monthsProcessed: number;
      payslips: any[];
    } = {
      employeeId,
      financialYear,
      totalGross: 0,
      totalDeductions: 0,
      totalNet: 0,
      totalBasic: 0,
      earningsBreakdown: {},
      deductionsBreakdown: {},
      monthsProcessed: payslips.length,
      payslips: payslips.map((p) => ({
        month: p.month,
        year: p.year,
        netSalary: p.netSalary,
        grossSalary: p.grossSalary,
      })),
    };

    payslips.forEach((p) => {
      ytdData.totalGross += p.grossSalary;
      ytdData.totalDeductions += p.totalDeductions;
      ytdData.totalNet += p.netSalary;
      ytdData.totalBasic += p.basicSalary;

      const earnings = Array.isArray(p.earnings) ? (p.earnings as any[]) : [];
      earnings.forEach((e) => {
        ytdData.earningsBreakdown[e.type] = (ytdData.earningsBreakdown[e.type] || 0) + e.amount;
      });

      const deductions = Array.isArray(p.deductions) ? (p.deductions as any[]) : [];
      deductions.forEach((d) => {
        ytdData.deductionsBreakdown[d.type] = (ytdData.deductionsBreakdown[d.type] || 0) + d.amount;
      });
    });

    ytdData.totalGross = Math.round(ytdData.totalGross);
    ytdData.totalDeductions = Math.round(ytdData.totalDeductions);
    ytdData.totalNet = Math.round(ytdData.totalNet);
    ytdData.totalBasic = Math.round(ytdData.totalBasic);

    res.json(ytdData);
  } catch (error) {
    const err = error as Error;
    console.error('YTD Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ADMIN PAYSLIPS ROUTER (/api/v1/admin/payslips)
// ==========================================

export const adminPayslipsRouter = Router();
adminPayslipsRouter.use(authenticate);

adminPayslipsRouter.get(
  '/',
  authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const month = req.query.month ? String(req.query.month) : null;
      const year = req.query.year ? String(req.query.year) : null;
      const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;

      const filter: any = {};

      if (authUser.role !== 'super_admin') {
        if (authUser.role === 'employee') {
          filter.employee = authUser.id;
        } else {
          filter.organizationId = authUser.organizationId;
        }
      }

      if (month) filter.month = parseInt(month, 10);
      if (year) filter.year = parseInt(year, 10);
      if (employeeId) filter.employee = employeeId;

      const rawPayslips = await prisma.payslip.findMany({
        where: filter,
        orderBy: { createdAt: 'desc' },
      });

      const payslips = await attachEmployeeInfoToPayslips(rawPayslips);

      res.json({ success: true, payslips });
    } catch (error) {
      const err = error as Error;
      console.error('GET PAYSLIPS ERROR:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

adminPayslipsRouter.post(
  '/',
  authorize(['admin', 'hr', 'company_admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const body = req.body;
      const {
        employee,
        month,
        year,
        basicSalary,
        earnings,
        deductions,
        grossSalary,
        totalDeductions,
        netSalary,
        workingDays,
        presentDays,
        leaveDays,
        paidLeaveDays,
        unpaidLeaveDays,
        overtimeHours,
        overtimeAmount,
        notes,
        organizationName,
        salaryType,
      } = body;

      const empId = employee || body.employeeId;

      if (!empId || !month || !year || basicSalary === undefined || grossSalary === undefined) {
        res.status(400).json({ success: false, error: 'Missing required fields' });
        return;
      }

      const now = new Date();
      const currentMonth = now.getMonth() + 1;
      const currentYear = now.getFullYear();

      if (year > currentYear || (year === currentYear && month > currentMonth)) {
        res.status(400).json({
          success: false,
          error: 'Cannot generate payslip for future months.',
        });
        return;
      }

      const formattedEarnings = (earnings || []).map((e: any) => ({
        type: e.type || e.name || 'Other',
        amount: e.amount || 0,
        percentage: e.percentage || 0,
        calculationType: e.calculationType || 'percentage',
      }));

      const formattedDeductions = (deductions || []).map((d: any) => ({
        type: d.type || d.name || 'Other',
        amount: d.amount || 0,
        percentage: d.percentage || 0,
        calculationType: d.calculationType || 'percentage',
      }));

      const existing = await prisma.payslip.findFirst({
        where: {
          employee: empId,
          month: parseInt(month, 10),
          year: parseInt(year, 10),
          status: { not: 'Cancelled' },
        },
      });

      if (existing) {
        res.status(400).json({
          success: false,
          error: 'DUPLICATE_PAYSLIP',
          message: 'Payslip already exists for this period',
          existingPayslipId: existing.id,
        });
        return;
      }

      const employeeRecord = await prisma.employee.findUnique({ where: { id: empId } });
      if (!employeeRecord) {
        res.status(404).json({ success: false, error: 'Employee not found' });
        return;
      }

      const jd = (employeeRecord.jobDetails as any) || {};
      const ps = (employeeRecord.payslipStructure as any) || {};
      let orgName = organizationName || jd.organization;
      const orgId = jd.organizationId || authUser.organizationId;

      if (!orgName && jd.organizationId?.name) {
        orgName = jd.organizationId.name;
      }
      if (!orgName) orgName = 'Unknown Organization';

      const payslipData: any = {
        employee: empId,
        month: parseInt(month, 10),
        year: parseInt(year, 10),
        basicSalary: Number(basicSalary),
        earnings: formattedEarnings,
        deductions: formattedDeductions,
        grossSalary: Number(grossSalary),
        totalDeductions: Number(totalDeductions ?? 0),
        netSalary: Number(netSalary ?? 0),
        workingDays: Number(workingDays || 30),
        presentDays: Number(presentDays || 30),
        leaveDays: Number(leaveDays || 0),
        paidLeaveDays: Number(paidLeaveDays || 0),
        unpaidLeaveDays: Number(unpaidLeaveDays || 0),
        overtimeHours: Number(overtimeHours || 0),
        overtimeAmount: Number(overtimeAmount || 0),
        status: 'Generated',
        notes: notes || '',
        organizationId: orgId,
        organizationName: orgName,
        salaryType: salaryType || ps.salaryType || 'monthly',
        generatedBy: authUser.id,
        payslipId: `PSL-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      };

      const payslip = await prisma.payslip.create({ data: payslipData });
      res.status(201).json({ success: true, payslip: { ...payslip, _id: payslip.id } });
    } catch (error) {
      const err = error as Error;
      console.error('POST PAYSLIPS ERROR:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

export default router;
