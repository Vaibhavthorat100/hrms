import { Router, type Response } from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import prisma from '../../config/prisma.js';
import { logActivity } from '../../utils/logger.js';
import { sendEmail } from '../../utils/email/service.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

// ============================================================================
// Shared Helpers
// ============================================================================

async function attachAttendanceRelations(records: any[]) {
  if (!records.length) return [];

  const empIds = [...new Set(records.map((r) => r.employee).filter(Boolean))] as string[];
  const userIds = new Set<string>();
  for (const r of records) {
    if (r.proxyDetails?.markedBy) userIds.add(String(r.proxyDetails.markedBy));
    if (r.proxyDetails?.approvedBy) userIds.add(String(r.proxyDetails.approvedBy));
  }

  const [employees, users] = await Promise.all([
    empIds.length
      ? prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
        })
      : [],
    userIds.size
      ? prisma.user.findMany({
          where: { id: { in: [...userIds] } },
          select: { id: true, name: true },
        })
      : [],
  ]);

  const orgIds = [
    ...new Set(employees.map((e) => (e.jobDetails as any)?.organizationId).filter(Boolean).map(String)),
  ];
  const orgs = orgIds.length
    ? await prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } })
    : [];
  const orgMap = new Map(orgs.map((o) => [o.id, o]));
  const empMap = new Map(
    employees.map((e) => {
      const jd = e.jobDetails as Record<string, any> | null;
      const orgId = jd?.organizationId ? String(jd.organizationId) : null;
      const org = orgId ? orgMap.get(orgId) : null;
      const jobDetails = jd && typeof jd === 'object' ? { ...jd, organizationId: org || jd.organizationId } : jd;
      return [e.id, { ...e, jobDetails }];
    })
  );
  const userMap = new Map(users.map((u) => [u.id, u]));

  return records.map((r) => {
    const emp = empMap.get(r.employee) || r.employee;
    let proxyDetails = r.proxyDetails;
    if (proxyDetails && typeof proxyDetails === 'object') {
      proxyDetails = {
        ...proxyDetails,
        markedBy: proxyDetails.markedBy ? userMap.get(String(proxyDetails.markedBy)) || proxyDetails.markedBy : proxyDetails.markedBy,
        approvedBy: proxyDetails.approvedBy ? userMap.get(String(proxyDetails.approvedBy)) || proxyDetails.approvedBy : proxyDetails.approvedBy,
      };
    }
    return { ...r, employee: emp, proxyDetails };
  });
}

async function checkAttendanceThresholds(date: Date, activeStatuses: string[]) {
  try {
    const thresholds = await prisma.attendanceThreshold.findMany({ where: { isActive: true } });
    if (thresholds.length === 0) return;

    const thresholdOrgIds = new Set<string>();
    const thresholdCatIds = new Set<string>();
    for (const t of thresholds) {
      const criteria = Array.isArray(t.criteria) ? (t.criteria as any[]) : [];
      for (const c of criteria) {
        if (c?.organizationId) thresholdOrgIds.add(String(c.organizationId));
        if (c?.categoryId) thresholdCatIds.add(String(c.categoryId));
      }
    }

    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    const attendanceRecords = await prisma.attendance.findMany({
      where: {
        date: { gte: startOfDay, lte: endOfDay },
        status: { in: activeStatuses },
      },
    });

    const empIds = [...new Set(attendanceRecords.map((r) => r.employee).filter(Boolean))] as string[];
    const employees = empIds.length
      ? await prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, jobDetails: true } })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, e]));

    for (const emp of employees) {
      const jd = emp.jobDetails as Record<string, any> | null;
      if (jd?.organizationId) thresholdOrgIds.add(String(jd.organizationId));
      if (jd?.categoryId) thresholdCatIds.add(String(jd.categoryId));
    }

    const [orgs, cats] = await Promise.all([
      thresholdOrgIds.size
        ? prisma.organization.findMany({ where: { id: { in: [...thresholdOrgIds] } }, select: { id: true, name: true } })
        : [],
      thresholdCatIds.size
        ? prisma.employeeCategory.findMany({ where: { id: { in: [...thresholdCatIds] } }, select: { id: true, employeeCategory: true } })
        : [],
    ]);
    const orgMap = new Map(orgs.map((o) => [o.id, o]));
    const catMap = new Map(cats.map((c) => [c.id, c]));

    const attendanceCount: Record<string, { organizationId?: string; organizationName: string; employeeType: string; subType: string | null; count: number }> = {};

    attendanceRecords.forEach((record) => {
      const employee = empMap.get(record.employee);
      if (!employee) return;
      const jd = employee.jobDetails as Record<string, any> | null;
      const orgId = jd?.organizationId ? String(jd.organizationId) : undefined;
      const orgObj = orgId ? orgMap.get(orgId) : null;
      const catObj = jd?.categoryId ? catMap.get(String(jd.categoryId)) : null;
      const employeeType = catObj?.employeeCategory || jd?.employeeType || 'Unknown';
      const key = `${orgId}-${employeeType}-null`;

      if (!attendanceCount[key]) {
        attendanceCount[key] = {
          organizationId: orgId,
          organizationName: orgObj?.name || 'Unknown',
          employeeType,
          subType: null,
          count: 0,
        };
      }
      attendanceCount[key].count++;
    });

    for (const threshold of thresholds) {
      const criteria = Array.isArray(threshold.criteria) ? (threshold.criteria as any[]) : [];
      if (criteria.length === 0) continue;

      let currentTotalCount = 0;
      const breakdown: string[] = [];
      const involvedOrgs = new Set<string>();
      const involvedCategories = new Set<string>();

      for (const criterion of criteria) {
        if (!criterion.organizationId) continue;
        const orgId = String(criterion.organizationId);
        const orgObj = orgMap.get(orgId);
        const catObj = criterion.categoryId ? catMap.get(String(criterion.categoryId)) : null;
        const orgName = orgObj?.name || 'Unknown';
        const categoryName = catObj?.employeeCategory || 'Unknown';
        const subType = criterion.subType;

        involvedOrgs.add(orgName);
        involvedCategories.add(categoryName);

        if (subType) {
          const key = `${orgId}-${categoryName}-${subType}`;
          currentTotalCount += attendanceCount[key]?.count || 0;
        } else {
          const prefix = `${orgId}-${categoryName}-`;
          Object.keys(attendanceCount).forEach((k) => {
            if (k.startsWith(prefix)) currentTotalCount += attendanceCount[k].count;
          });
        }

        breakdown.push(`${orgName} - ${categoryName}${subType ? ` (${subType})` : ''}`);
      }

      if (currentTotalCount > threshold.threshold) {
        const groupName = [...involvedCategories].join(', ');
        const orgName = [...involvedOrgs].join(', ');

        const notification = await prisma.notification.create({
          data: {
            type: 'threshold-exceeded',
            title: `Attendance Threshold Exceeded: ${groupName}`,
            message: `Combined count for ${breakdown.join(', ')} exceeded limit of ${threshold.threshold} (current: ${currentTotalCount})`,
            priority: 'high',
            organization: String(criteria[0].organizationId),
            details: {
              categoryName: groupName,
              organization: orgName,
              currentCount: currentTotalCount,
              threshold: threshold.threshold,
              exceededBy: currentTotalCount - threshold.threshold,
              date,
            },
          },
        });

        try {
          const recipientEmail = process.env.ATTENDANCE_THRESHOLD_EMAIL || process.env.EMAIL_USER;
          if (recipientEmail) {
            await sendEmail({
              to: recipientEmail,
              subject: `⚠️ Attendance Threshold Exceeded Alert - ${groupName}`,
              html: `<p>The attendance count for <strong>${groupName}</strong> (${orgName}) has reached <strong>${currentTotalCount}</strong>, exceeding threshold <strong>${threshold.threshold}</strong> on ${new Date(date).toLocaleDateString()}.</p>`,
            });
            await prisma.notification.update({
              where: { id: notification.id },
              data: { emailSent: true, emailRecipient: recipientEmail },
            });
          }
        } catch (emailError) {
          console.error('Failed to send threshold email:', emailError);
        }
      }
    }
  } catch (error) {
    console.error('Error checking attendance thresholds:', error);
  }
}

function calculateLeaveSummary(leaves: any[] = []) {
  let totalDays = 0;
  let paidLeaves = 0;
  let unpaidLeaves = 0;
  let halfDayPaidLeaves = 0;
  let halfDayUnpaidLeaves = 0;

  leaves.forEach((leave) => {
    const type = (leave.leaveType || '').toLowerCase();
    if (type.includes('unpaid')) {
      if (type.includes('half')) {
        halfDayUnpaidLeaves += 1;
        totalDays += 0.5;
      } else {
        unpaidLeaves += 1;
        totalDays += 1;
      }
    } else {
      if (type.includes('half')) {
        halfDayPaidLeaves += 1;
        totalDays += 0.5;
      } else {
        paidLeaves += 1;
        totalDays += 1;
      }
    }
  });

  const thisMonthUnpaid = unpaidLeaves + halfDayUnpaidLeaves * 0.5;
  return {
    summary: { totalDays, paidLeaves, unpaidLeaves, halfDayPaidLeaves, halfDayUnpaidLeaves },
    thisMonthUnpaid,
  };
}

async function updateAnnualBalanceForYear(employeeId: string, year: number, organizationId: string | null) {
  const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
  const ps = (employee?.payslipStructure || {}) as Record<string, any>;
  let totalEntitled = ps.totalLeaveEntitled || 0;

  if (!totalEntitled && organizationId) {
    const config = await prisma.payrollConfig.findFirst({ where: { company: organizationId } });
    totalEntitled = config?.annualPaidLeaveQuota || ps.totalLeaveEntitled || 0;
  }

  const allYearLeaves = await prisma.leave.findMany({ where: { employeeId, year } });

  for (const monthRecord of allYearLeaves) {
    const balanceAtMonthStart = totalEntitled;
    const summary = (monthRecord.summary || {}) as Record<string, any>;
    const thisMonthPaidUsed = (summary.paidLeaves || 0) + (summary.halfDayPaidLeaves || 0) * 0.5;
    const thisMonthUnpaid = (summary.unpaidLeaves || 0) + (summary.halfDayUnpaidLeaves || 0) * 0.5;
    const balanceAtMonthEnd = balanceAtMonthStart - thisMonthPaidUsed;

    await prisma.leave.update({
      where: { id: monthRecord.id },
      data: {
        annualLeaveBalance: {
          totalEntitled,
          used: thisMonthPaidUsed,
          remaining: balanceAtMonthEnd,
          balanceAtMonthStart,
          thisMonthUnpaid,
        },
      },
    });
  }
}

async function populateLeave(leave: any) {
  if (!leave) return null;
  const [emp, org] = await Promise.all([
    leave.employeeId
      ? prisma.employee.findUnique({
          where: { id: leave.employeeId },
          select: { id: true, personalDetails: true, employeeId: true, status: true },
        })
      : null,
    leave.organizationId
      ? prisma.organization.findUnique({ where: { id: leave.organizationId }, select: { id: true, name: true } })
      : null,
  ]);
  return {
    ...leave,
    employeeId: emp || leave.employeeId,
    organizationId: org || leave.organizationId,
  };
}

function getMonthName(month: number) {
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  return months[month - 1] || '';
}

// ============================================================================
// /attendance (and export / import)
// ============================================================================

router.get('/attendance', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const date = req.query.date ? String(req.query.date) : undefined;
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '100'), 10);
    const skip = (page - 1) * limit;

    let isPastDate = false;
    if (date) {
      const queryDate = new Date(date);
      const today = new Date();
      isPastDate = new Date(queryDate.toDateString()) < new Date(today.toDateString());
    }

    if (date && isPastDate) {
      const queryDate = new Date(date);
      const startOfQueryDay = new Date(queryDate);
      startOfQueryDay.setHours(0, 0, 0, 0);
      const endOfQueryDay = new Date(queryDate);
      endOfQueryDay.setHours(23, 59, 59, 999);

      const orgWhere: Record<string, any> = { status: 'Active' };
      if (authUser.role === 'admin' || authUser.role === 'supervisor') {
        orgWhere.jobDetails = { path: ['organizationId'], equals: authUser.organizationId };
      } else if (authUser.role === 'super_admin' && organizationId) {
        orgWhere.jobDetails = { path: ['organizationId'], equals: organizationId };
      }

      const activeEmployees = await prisma.employee.findMany({ where: orgWhere });
      const existingRecords = await prisma.attendance.findMany({
        where: { date: { gte: startOfQueryDay, lte: endOfQueryDay } },
        select: { employee: true },
      });
      const existingEmployeeIds = new Set(existingRecords.map((r) => r.employee));

      const holidayOrgId = authUser.organizationId || (authUser.role === 'super_admin' ? organizationId : null);
      const holiday = holidayOrgId
        ? await prisma.holiday.findFirst({
            where: { organizationId: holidayOrgId, date: { gte: startOfQueryDay, lte: endOfQueryDay }, status: 'Active' },
          })
        : null;

      const dayOfWeek = queryDate.getDay();
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

      for (const emp of activeEmployees) {
        if (!existingEmployeeIds.has(emp.id)) {
          try {
            const approvedLeave = await prisma.leaveApplication.findFirst({
              where: {
                employee: emp.id,
                status: 'Approved',
                startDate: { lte: endOfQueryDay },
                endDate: { gte: startOfQueryDay },
              },
            });

            let defaultStatus = 'Absent';
            let notes = 'Auto-marked Absent (Shift End)';
            if (approvedLeave) {
              defaultStatus = 'Leave';
              notes = `Approved Leave: ${approvedLeave.leaveType}`;
            } else if (holiday) {
              defaultStatus = 'Holiday';
              notes = `Holiday: ${holiday.name}`;
            } else if (isWeekend) {
              defaultStatus = 'Weekly Off';
              notes = 'Weekly Off';
            }

            await prisma.attendance.create({
              data: { employee: emp.id, date: queryDate, status: defaultStatus, checkIn: null, checkOut: null, totalHours: 0, notes },
            });
          } catch (err) {
            console.error(`Failed to self-heal attendance for employee ${emp.id}:`, err);
          }
        }
      }
    }

    const where: Record<string, any> = {};
    if ((authUser.role === 'admin' || authUser.role === 'supervisor') && authUser.organizationId) {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId } },
        select: { id: true },
      });
      where.employee = { in: orgEmployees.map((e) => e.id) };
    } else if (authUser.role === 'employee' || authUser.role === 'attendance_only') {
      where.employee = authUser.id;
    } else if (authUser.role === 'super_admin' && organizationId) {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: organizationId } },
        select: { id: true },
      });
      where.employee = { in: orgEmployees.map((e) => e.id) };
    }

    if (date) {
      const startOfDay = new Date(date);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(date);
      endOfDay.setHours(23, 59, 59, 999);
      where.date = { gte: startOfDay, lte: endOfDay };
    } else if (startDate && endDate) {
      where.date = { gte: new Date(startDate), lte: new Date(endDate) };
    } else if (startDate) {
      where.date = { gte: new Date(startDate) };
    } else if (endDate) {
      where.date = { lte: new Date(endDate) };
    }

    if (employeeId) {
      if (where.employee && Array.isArray(where.employee.in)) {
        where.employee = where.employee.in.includes(employeeId) ? employeeId : { in: [] };
      } else if (typeof where.employee === 'string' && where.employee !== employeeId) {
        where.employee = { in: [] };
      } else {
        where.employee = employeeId;
      }
    }

    if (status) where.status = status;

    const rawAttendance = await prisma.attendance.findMany({
      where,
      orderBy: { date: 'desc' },
      skip,
      take: limit,
    });
    let attendance = await attachAttendanceRelations(rawAttendance);

    if (date && !isPastDate) {
      const queryDate = new Date(date);
      const orgWhere: Record<string, any> = { status: 'Active' };
      if (authUser.role === 'admin' || authUser.role === 'supervisor') {
        orgWhere.jobDetails = { path: ['organizationId'], equals: authUser.organizationId };
      } else if (authUser.role === 'super_admin' && organizationId) {
        orgWhere.jobDetails = { path: ['organizationId'], equals: organizationId };
      }

      const rawActiveEmployees = await prisma.employee.findMany({ where: orgWhere });
      const activeOrgIds = [
        ...new Set(rawActiveEmployees.map((e) => (e.jobDetails as any)?.organizationId).filter(Boolean).map(String)),
      ];
      const activeOrgs = activeOrgIds.length
        ? await prisma.organization.findMany({ where: { id: { in: activeOrgIds } }, select: { id: true, name: true } })
        : [];
      const activeOrgMap = new Map(activeOrgs.map((o) => [o.id, o]));
      const activeEmployees = rawActiveEmployees.map((e) => {
        const jd = e.jobDetails as Record<string, any> | null;
        const orgId = jd?.organizationId ? String(jd.organizationId) : null;
        const org = orgId ? activeOrgMap.get(orgId) : null;
        const jobDetails = jd && typeof jd === 'object' ? { ...jd, organizationId: org || jd.organizationId } : jd;
        return { ...e, jobDetails };
      });

      const physicalEmpIds = new Set(attendance.map((r) => r.employee?.id || r.employee));
      const startOfQueryDay = new Date(queryDate);
      startOfQueryDay.setHours(0, 0, 0, 0);
      const endOfQueryDay = new Date(queryDate);
      endOfQueryDay.setHours(23, 59, 59, 999);
      const holidayOrgId = authUser.organizationId || (authUser.role === 'super_admin' ? organizationId : null);
      const holiday = holidayOrgId
        ? await prisma.holiday.findFirst({
            where: { organizationId: holidayOrgId, date: { gte: startOfQueryDay, lte: endOfQueryDay }, status: 'Active' },
          })
        : null;

      const dayOfWeek = queryDate.getDay();
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

      const virtualRecords: any[] = [];
      for (const emp of activeEmployees) {
        if (!physicalEmpIds.has(emp.id)) {
          if (employeeId && employeeId !== emp.id) continue;

          const approvedLeave = await prisma.leaveApplication.findFirst({
            where: { employee: emp.id, status: 'Approved', startDate: { lte: endOfQueryDay }, endDate: { gte: startOfQueryDay } },
          });

          let defaultStatus = 'Absent';
          let notes = 'Expected Absent (No Clock-In Yet)';
          if (approvedLeave) {
            defaultStatus = 'Leave';
            notes = `Approved Leave: ${approvedLeave.leaveType}`;
          } else if (holiday) {
            defaultStatus = 'Holiday';
            notes = `Holiday: ${holiday.name}`;
          } else if (isWeekend) {
            defaultStatus = 'Weekly Off';
            notes = 'Weekly Off';
          }

          if (status && defaultStatus !== status) continue;

          virtualRecords.push({
            _id: `virtual-${emp.id}-${date}`,
            employee: emp,
            date: queryDate,
            status: defaultStatus,
            checkIn: null,
            checkOut: null,
            totalHours: 0,
            notes,
            isVirtual: true,
          });
        }
      }
      attendance = [...attendance, ...virtualRecords];
    }

    const defaultShiftOrgId = authUser.organizationId || (authUser.role === 'super_admin' ? organizationId : null);
    const defaultShift = defaultShiftOrgId
      ? await prisma.workingShift.findFirst({ where: { organizationId: defaultShiftOrgId, isDefault: true } })
      : null;

    attendance = await Promise.all(
      attendance.map(async (rec) => {
        const record = { ...rec };
        if (record.employee && record.employee.id) {
          const recDate = new Date(record.date);
          const startOfRecDay = new Date(recDate);
          startOfRecDay.setHours(0, 0, 0, 0);
          const endOfRecDay = new Date(recDate);
          endOfRecDay.setHours(23, 59, 59, 999);

          const roster = await prisma.shiftRoster.findFirst({
            where: { employeeId: record.employee.id, date: { gte: startOfRecDay, lte: endOfRecDay } },
          });
          const rosterShift = roster?.shiftId
            ? await prisma.workingShift.findUnique({ where: { id: roster.shiftId } })
            : null;
          const shift = rosterShift || defaultShift;

          const shiftStartStr = shift?.startTime || '09:00';
          const lateCutoffStr = shift?.lateCutoffTime || '09:15';
          const halfDayCutoffStr = shift?.halfDayCutoffTime || '12:30';
          const minHours = shift?.halfDayMinHours || 4;

          if (record.checkIn && record.status !== 'Absent' && record.status !== 'On Leave') {
            const checkInTime = new Date(record.checkIn);
            const [lateH, lateM] = lateCutoffStr.split(':').map(Number);
            const lateCutoffTime = new Date(checkInTime);
            lateCutoffTime.setHours(lateH, lateM, 0, 0);

            const [startH, startM] = shiftStartStr.split(':').map(Number);
            const shiftStartTime = new Date(checkInTime);
            shiftStartTime.setHours(startH, startM, 0, 0);

            if (checkInTime > lateCutoffTime) {
              record.lateMinutes = Math.floor((checkInTime.getTime() - shiftStartTime.getTime()) / (1000 * 60));
            } else {
              record.lateMinutes = 0;
            }

            const [hdH, hdM] = halfDayCutoffStr.split(':').map(Number);
            const halfDayCutoffTime = new Date(checkInTime);
            halfDayCutoffTime.setHours(hdH, hdM, 0, 0);

            if (checkInTime > halfDayCutoffTime) {
              record.status = 'Half-day';
              record.notes = record.notes ? `${record.notes} (Auto Half-day: Checked-in after cutoff)` : 'Auto Half-day: Checked-in after cutoff';
            } else if (record.checkOut) {
              const totalHours = record.totalHours || 0;
              if (totalHours > 0 && totalHours < minHours) {
                record.status = 'Half-day';
                record.notes = record.notes ? `${record.notes} (Auto Half-day: Worked hours < ${minHours}h)` : `Auto Half-day: Worked hours < ${minHours}h`;
              }
            }
          }
        } else {
          record.lateMinutes = 0;
        }
        return record;
      })
    );

    let total = await prisma.attendance.count({ where });
    if (date && !isPastDate) total = attendance.length;

    res.json({
      success: true,
      attendance,
      pagination: { total, page, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching attendance:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/attendance', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const {
      employee,
      date,
      checkIn,
      checkOut,
      status,
      isProxy,
      proxyDetails,
      overtimeHours,
      notes,
      location,
      ipAddress,
      deviceId,
      attendanceMethod = 'Web',
    } = req.body;

    if (!employee || !date || !status) {
      res.status(400).json({ success: false, error: 'Employee, date, and status are required' });
      return;
    }

    const empRecordForAuth = await prisma.employee.findUnique({ where: { id: employee } });
    if (!empRecordForAuth) {
      res.status(404).json({ success: false, error: 'Employee not found' });
      return;
    }
    const empJd = (empRecordForAuth.jobDetails || {}) as Record<string, any>;
    if (authUser.role === 'admin' && empJd.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({ success: false, error: 'Forbidden: Employee belongs to another organization' });
      return;
    } else if ((authUser.role === 'employee' || authUser.role === 'attendance_only') && authUser.id !== employee.toString()) {
      res.status(403).json({ success: false, error: 'Forbidden: You can only log your own attendance' });
      return;
    }

    const attendanceDate = new Date(date);
    const startOfDay = new Date(attendanceDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(attendanceDate);
    endOfDay.setHours(23, 59, 59, 999);

    const existingAttendance = await prisma.attendance.findFirst({
      where: { employee, date: { gte: startOfDay, lte: endOfDay } },
    });
    if (existingAttendance) {
      res.status(400).json({ success: false, error: 'Attendance record already exists for this employee and date' });
      return;
    }

    let isGeofenceVerified = false;
    let distanceFromOffice: number | null = null;
    let verificationFailureReason: string | null = null;

    if (attendanceMethod === 'Mobile' || attendanceMethod === 'Web') {
      const assignedOfficeId = empJd.assignedOfficeId;
      if (assignedOfficeId && location?.coordinates) {
        const office = await prisma.officeLocation.findUnique({ where: { id: String(assignedOfficeId) } });
        const coords = office?.coordinates as Record<string, any> | null;
        if (office && coords && office.isActive) {
          const R = 6371e3;
          const lat1 = (location.coordinates[1] * Math.PI) / 180;
          const lat2 = (coords.latitude * Math.PI) / 180;
          const deltaLat = ((coords.latitude - location.coordinates[1]) * Math.PI) / 180;
          const deltaLng = ((coords.longitude - location.coordinates[0]) * Math.PI) / 180;

          const a =
            Math.sin(deltaLat / 2) * Math.sin(deltaLat / 2) +
            Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) * Math.sin(deltaLng / 2);
          const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          distanceFromOffice = R * c;

          const allowedRadius = office.radius || 100;
          if (distanceFromOffice <= allowedRadius) {
            isGeofenceVerified = true;
          } else {
            verificationFailureReason = `Outside allowed radius. Distance: ${Math.round(distanceFromOffice)}m, Allowed: ${allowedRadius}m`;
          }
        }
      }
    }

    let totalHours = 0;
    if (checkIn && checkOut) {
      totalHours = parseFloat(((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / (1000 * 60 * 60)).toFixed(2));
    }

    const rawAttendance = await prisma.attendance.create({
      data: {
        employee,
        date: attendanceDate,
        checkIn: checkIn ? new Date(checkIn) : null,
        checkOut: checkOut ? new Date(checkOut) : null,
        totalHours,
        status,
        isProxy: isProxy || false,
        proxyDetails: isProxy ? proxyDetails : undefined,
        overtimeHours: overtimeHours || 0,
        notes,
        location: { type: 'Point', coordinates: location?.coordinates || [0, 0], accuracy: location?.accuracy },
        attendanceMethod,
        distanceFromOffice,
        isGeofenceVerified,
        verificationFailureReason,
        ipAddress,
        deviceId,
      },
    });

    const [attendance] = await attachAttendanceRelations([rawAttendance]);
    checkAttendanceThresholds(attendanceDate, ['Present', 'Leave']).catch((err) => console.error('Error in threshold check:', err));

    res.json({ success: true, attendance });
  } catch (error) {
    const err = error as Error;
    console.error('Error creating attendance:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/attendance', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { employee, date, checkIn, checkOut, status, overtimeHours, notes, location } = req.body;

    if (employee) {
      const empRecordForAuth = await prisma.employee.findUnique({ where: { id: employee } });
      if (empRecordForAuth) {
        const jd = (empRecordForAuth.jobDetails || {}) as Record<string, any>;
        if (authUser.role === 'admin' && jd.organizationId?.toString() !== authUser.organizationId) {
          res.status(403).json({ success: false, error: 'Forbidden: Employee belongs to another organization' });
          return;
        } else if ((authUser.role === 'employee' || authUser.role === 'attendance_only') && authUser.id !== employee.toString()) {
          res.status(403).json({ success: false, error: 'Forbidden: You can only update your own attendance' });
          return;
        }
      }
    }

    if (!employee || !date) {
      res.status(400).json({ success: false, error: 'Employee and date are required' });
      return;
    }

    const attendanceDate = new Date(date);
    const startOfDay = new Date(attendanceDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(attendanceDate);
    endOfDay.setHours(23, 59, 59, 999);

    const existingRecord = await prisma.attendance.findFirst({
      where: { employee, date: { gte: startOfDay, lte: endOfDay } },
    });
    if (!existingRecord) {
      res.status(404).json({ success: false, error: 'Attendance record not found' });
      return;
    }

    const updateData: Record<string, any> = {};
    const effectiveCheckIn = checkIn !== undefined ? (checkIn ? new Date(checkIn) : null) : existingRecord.checkIn;
    const effectiveCheckOut = checkOut !== undefined ? (checkOut ? new Date(checkOut) : null) : existingRecord.checkOut;

    if (checkIn !== undefined) updateData.checkIn = effectiveCheckIn;
    if (checkOut !== undefined) updateData.checkOut = effectiveCheckOut;
    if (status !== undefined) updateData.status = status;
    if (overtimeHours !== undefined) updateData.overtimeHours = overtimeHours;
    if (notes !== undefined) updateData.notes = notes;
    if (location !== undefined) updateData.location = location;

    if (effectiveCheckIn && effectiveCheckOut) {
      updateData.totalHours = parseFloat(((effectiveCheckOut.getTime() - effectiveCheckIn.getTime()) / (1000 * 60 * 60)).toFixed(2));
    } else if (effectiveCheckOut === null) {
      updateData.totalHours = 0;
    }

    const rawUpdated = await prisma.attendance.update({ where: { id: existingRecord.id }, data: updateData });
    const [updatedAttendance] = await attachAttendanceRelations([rawUpdated]);

    try {
      const orgId =
        updatedAttendance.employee?.jobDetails?.organizationId?.id ||
        updatedAttendance.employee?.jobDetails?.organizationId ||
        authUser.organizationId;
      const month = attendanceDate.getMonth() + 1;
      const year = attendanceDate.getFullYear();

      if (status && orgId) {
        const activeRun = await prisma.payrollRun.findFirst({
          where: { organizationId: String(orgId), month, year, status: { in: ['Draft', 'Processing'] } },
        });
        if (activeRun) {
          const existingLogs = Array.isArray(activeRun.logs) ? activeRun.logs : [];
          const firstName = updatedAttendance.employee?.personalDetails?.firstName || '';
          const lastName = updatedAttendance.employee?.personalDetails?.lastName || '';
          await prisma.payrollRun.update({
            where: { id: activeRun.id },
            data: {
              needsRecalculation: true,
              recalculationReason: `Attendance status changed to "${status}" for ${firstName} ${lastName} on ${attendanceDate.toDateString()}`,
              logs: [
                ...existingLogs,
                {
                  message: `Recalculation advised: Attendance status updated to "${status}" for ${firstName} on ${attendanceDate.toDateString()}`,
                  level: 'warning',
                  employeeId: updatedAttendance.employee?.id,
                },
              ],
            },
          });
        }
      }
    } catch (alertErr) {
      console.error('Non-critical error triggering payroll alert:', alertErr);
    }

    res.json({ success: true, attendance: updatedAttendance });
  } catch (error) {
    const err = error as Error;
    console.error('Error updating attendance:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/attendance', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Attendance ID is required' });
      return;
    }

    const record = await prisma.attendance.findUnique({ where: { id } });
    if (!record) {
      res.status(404).json({ success: false, error: 'Attendance record not found' });
      return;
    }

    if (authUser.role !== 'super_admin') {
      const emp = record.employee
        ? await prisma.employee.findUnique({ where: { id: record.employee }, select: { jobDetails: true } })
        : null;
      const recordOrgId = (emp?.jobDetails as any)?.organizationId?.toString();
      if (recordOrgId !== authUser.organizationId) {
        res.status(403).json({ success: false, error: 'Forbidden: Access is denied' });
        return;
      }
    }

    await prisma.attendance.delete({ where: { id } });
    res.json({ success: true, message: 'Attendance record deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Error deleting attendance:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/attendance/export', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const organizationId = (req.query.organizationId ? String(req.query.organizationId) : undefined) || authUser.organizationId;

    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' || (authUser.role === 'super_admin' && organizationId)) {
      const orgId = organizationId || authUser.organizationId;
      if (orgId) {
        const orgEmployees = await prisma.employee.findMany({
          where: { jobDetails: { path: ['organizationId'], equals: orgId } },
          select: { id: true },
        });
        where.employee = { in: orgEmployees.map((e) => e.id) };
      }
    }

    if (startDate && endDate) {
      where.date = { gte: new Date(startDate), lte: new Date(endDate) };
    }

    const rawAttendance = await prisma.attendance.findMany({ where, orderBy: { date: 'desc' } });
    const empIds = [...new Set(rawAttendance.map((r) => r.employee).filter(Boolean))] as string[];
    const employees = empIds.length
      ? await prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
        })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, e]));

    const excelData = rawAttendance.map((record) => {
      const emp = empMap.get(record.employee);
      const pd = emp?.personalDetails as Record<string, any> | undefined;
      return {
        'Employee ID': emp?.employeeId || 'N/A',
        'Employee Name': emp ? `${pd?.firstName || ''} ${pd?.lastName || ''}`.trim() : 'N/A',
        Date: new Date(record.date).toLocaleDateString(),
        Status: record.status,
        'Check In': record.checkIn ? new Date(record.checkIn).toLocaleTimeString() : 'N/A',
        'Check Out': record.checkOut ? new Date(record.checkOut).toLocaleTimeString() : 'N/A',
        'Total Hours': record.totalHours || 0,
      };
    });

    const worksheet = XLSX.utils.json_to_sheet(excelData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Attendance');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=attendance.xlsx');
    res.status(200).send(buffer);
  } catch (error) {
    const err = error as Error;
    console.error('EXPORT ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/attendance/export/export', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : undefined;

    const where: Record<string, any> = {};
    if (startDate && endDate) {
      where.date = { gte: new Date(startDate), lte: new Date(endDate) };
    }
    if (employeeId) where.employee = employeeId;

    const employees = await prisma.employee.findMany({
      select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
    });
    const employeeIds = employees.map((emp) => emp.id);
    if (employeeIds.length > 0 && !employeeId) {
      where.employee = { in: employeeIds };
    }

    const rawAttendance = await prisma.attendance.findMany({ where, orderBy: { date: 'desc' } });
    const empMap = new Map(employees.map((e) => [e.id, e]));

    const transformedAttendance = rawAttendance.map((record) => {
      const emp = empMap.get(record.employee);
      return {
        _id: record.id,
        date: record.date,
        status: record.status,
        checkIn: record.checkIn,
        checkOut: record.checkOut,
        overtimeHours: record.overtimeHours,
        notes: record.notes,
        employee: emp
          ? { employeeId: emp.employeeId, personalDetails: emp.personalDetails, jobDetails: emp.jobDetails }
          : null,
      };
    });

    res.status(200).json({ success: true, attendance: transformedAttendance, count: transformedAttendance.length });
  } catch (error) {
    console.error('Export API error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post(
  '/attendance/import',
  authorize(['admin', 'hr', 'company_admin', 'super_admin']),
  upload.single('file'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ success: false, error: 'No file uploaded' });
        return;
      }

      const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
      const sheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[sheetName];
      const data = XLSX.utils.sheet_to_json<Record<string, any>>(worksheet);

      let successCount = 0;
      let failedCount = 0;
      const errors: string[] = [];

      for (const row of data) {
        try {
          const employeeCode = row['Employee Code'];
          const dateStr = row['Date'];
          const status = row['Status'];
          const checkInStr = row['Check In'];
          const checkOutStr = row['Check Out'];

          if (!employeeCode || !dateStr || !status) {
            failedCount++;
            errors.push(`Missing required fields in row: ${JSON.stringify(row)}`);
            continue;
          }

          const employee = await prisma.employee.findUnique({ where: { employeeId: String(employeeCode) } });
          if (!employee) {
            failedCount++;
            errors.push(`Employee not found: ${employeeCode}`);
            continue;
          }

          const attendanceDate = new Date(dateStr);
          const startOfDay = new Date(attendanceDate);
          startOfDay.setHours(0, 0, 0, 0);
          const endOfDay = new Date(attendanceDate);
          endOfDay.setHours(23, 59, 59, 999);

          const existingRecord = await prisma.attendance.findFirst({
            where: { employee: employee.id, date: { gte: startOfDay, lte: endOfDay } },
          });
          if (existingRecord) {
            failedCount++;
            errors.push(`Attendance already exists for ${employeeCode} on ${dateStr}`);
            continue;
          }

          let totalHours = 0;
          if (checkInStr && checkOutStr) {
            const diffMs = new Date(checkOutStr).getTime() - new Date(checkInStr).getTime();
            totalHours = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));
          }

          await prisma.attendance.create({
            data: {
              employee: employee.id,
              date: new Date(dateStr),
              status: String(status),
              checkIn: checkInStr ? new Date(checkInStr) : null,
              checkOut: checkOutStr ? new Date(checkOutStr) : null,
              totalHours,
              attendanceMethod: 'Excel Import',
            },
          });
          successCount++;
        } catch (rowError: any) {
          failedCount++;
          errors.push(`Error processing row: ${rowError.message}`);
        }
      }

      res.json({
        success: true,
        message: `Import complete. ${successCount} successful, ${failedCount} failed.`,
        errors: errors.length > 0 ? errors : undefined,
      });
    } catch (error) {
      const err = error as Error;
      console.error('IMPORT ERROR:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

router.post('/attendance/import/import', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { attendanceRecords } = req.body;
    if (!Array.isArray(attendanceRecords) || attendanceRecords.length === 0) {
      res.status(400).json({ error: 'No attendance records received' });
      return;
    }

    let success = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const record of attendanceRecords) {
      try {
        const { employeeCode, employeeName, date, status, checkIn, checkOut, workedHours, dayType } = record;
        const employee = await prisma.employee.findUnique({ where: { employeeId: String(employeeCode) } });
        if (!employee) {
          failed++;
          errors.push(`Employee not found: ${employeeCode} (${employeeName || 'Unknown'})`);
          continue;
        }

        const allowedStatus = ['Present', 'Absent', 'Leave', 'Weekend'];
        if (!allowedStatus.includes(status)) {
          failed++;
          errors.push(`Invalid status "${status}" for ${employeeCode} on ${date}`);
          continue;
        }

        const existing = await prisma.attendance.findFirst({
          where: { employee: employee.id, date: new Date(date) },
        });
        if (existing) {
          failed++;
          errors.push(`Duplicate entry: ${employeeCode} (${employeeName || 'Unknown'}) already has attendance on ${new Date(date).toLocaleDateString()}`);
          continue;
        }

        let totalHours = 0;
        let overtimeHours = 0;
        if (checkIn && checkOut) {
          totalHours = parseFloat(((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / (1000 * 60 * 60)).toFixed(2));
          if (employee.otApplicable === 'yes' && employee.workingHr && totalHours > employee.workingHr) {
            overtimeHours = parseFloat((totalHours - employee.workingHr).toFixed(2));
          }
        }

        await prisma.attendance.create({
          data: {
            employee: employee.id,
            date: new Date(date),
            status,
            checkIn: checkIn ? new Date(checkIn) : null,
            checkOut: checkOut ? new Date(checkOut) : null,
            totalHours,
            overtimeHours,
            dayType: dayType || 'Full',
            workedHours: workedHours || 0,
          },
        });
        success++;
      } catch (err: any) {
        failed++;
        errors.push(`Error processing record: ${err.message}`);
      }
    }

    if (failed > 0) {
      sendEmail({
        to: 'gaikwadsameer422@gmail.com',
        subject: `🚨 Attendance Import Alert: ${failed} Failed Records`,
        html: `<p>Import summary: ${success} succeeded, ${failed} failed out of ${attendanceRecords.length}.</p><ul>${errors.map((e) => `<li>${e}</li>`).join('')}</ul>`,
      }).catch((e) => console.error('Failed to send mismatch email:', e));
    }

    if (success > 0) {
      const uniqueDates = [...new Set(attendanceRecords.map((r: any) => r.date))];
      for (const dateStr of uniqueDates) {
        checkAttendanceThresholds(new Date(dateStr), ['Present', 'On Leave']).catch((e) =>
          console.error(`Error checking thresholds for date ${dateStr}:`, e)
        );
      }
    }

    res.json({
      success,
      failed,
      errors,
      message: `Import completed: ${success} successful, ${failed} failed${failed > 0 ? ' (Email sent with details)' : ''}`,
      emailSent: failed > 0,
    });
  } catch (error) {
    const err = error as Error;
    console.error('Import error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /leaves & /leaves/:id
// ============================================================================

router.get('/leaves', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const organizationType = req.query.organizationType ? String(req.query.organizationType) : undefined;
    const month = req.query.month ? String(req.query.month) : undefined;
    const year = req.query.year ? String(req.query.year) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : undefined;
    const search = req.query.search ? String(req.query.search) : undefined;
    const supervisorUserId = req.query.supervisorUserId ? String(req.query.supervisorUserId) : undefined;
    const skip = (page - 1) * limit;

    const where: Record<string, any> = {};
    if ((authUser.role === 'admin' || authUser.role === 'supervisor') && authUser.organizationId) {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId } },
        select: { id: true },
      });
      where.employeeId = { in: orgEmployees.map((e) => e.id) };
    } else if (authUser.role === 'employee') {
      where.employeeId = authUser.id;
    }

    let supervisorEmployeeIds: string[] | null = null;
    if (supervisorUserId && supervisorUserId !== 'undefined') {
      let supervisorEmployeeId: string | null = null;
      try {
        const supervisorUser = await prisma.user.findUnique({ where: { id: supervisorUserId } });
        if (supervisorUser?.employeeId) supervisorEmployeeId = supervisorUser.employeeId;
      } catch {}

      const supervisorEmployee = supervisorEmployeeId
        ? await prisma.employee.findUnique({ where: { employeeId: supervisorEmployeeId } })
        : await prisma.employee.findUnique({ where: { id: supervisorUserId } }).catch(() => null);

      if (supervisorEmployee) {
        const supervisees = await prisma.employee.findMany({
          where: {
            OR: [
              { jobDetails: { path: ['reportingManager'], equals: supervisorEmployee.id } },
              { attendanceApproval: { path: ['shift1Supervisor'], equals: supervisorEmployee.id } },
              { attendanceApproval: { path: ['shift2Supervisor'], equals: supervisorEmployee.id } },
            ],
          },
          select: { id: true },
        });
        supervisorEmployeeIds = supervisees.map((s) => s.id);
      } else {
        supervisorEmployeeIds = [];
      }
    }

    if (employeeId) {
      where.employeeId = employeeId;
      if (supervisorUserId && supervisorUserId !== 'undefined') {
        const isAllowed = Array.isArray(supervisorEmployeeIds) && supervisorEmployeeIds.includes(employeeId);
        if (!isAllowed) where.employeeId = { in: [] };
      }
    } else if (supervisorEmployeeIds !== null) {
      where.employeeId = { in: supervisorEmployeeIds };
    }

    if (organizationId) where.organizationId = organizationId;
    if (organizationType) where.organizationType = organizationType;
    if (month) where.month = parseInt(month, 10);
    if (year) where.year = parseInt(year, 10);
    if (status) where.status = status;
    if (search) {
      where.OR = [
        { employeeName: { contains: search, mode: 'insensitive' } },
        { employeeCode: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [rawLeaves, total] = await Promise.all([
      prisma.leave.findMany({
        where,
        orderBy: [{ year: 'desc' }, { month: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
      }),
      prisma.leave.count({ where }),
    ]);

    const empIds = [...new Set(rawLeaves.map((l) => l.employeeId).filter(Boolean))] as string[];
    const orgIds = [...new Set(rawLeaves.map((l) => l.organizationId).filter(Boolean))] as string[];
    const [employees, orgs] = await Promise.all([
      empIds.length
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true, employeeId: true, status: true },
          })
        : [],
      orgIds.length ? prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : [],
    ]);
    const empMap = new Map(employees.map((e) => [e.id, e]));
    const orgMap = new Map(orgs.map((o) => [o.id, o]));

    const leaves = rawLeaves.map((l) => ({
      ...l,
      employeeId: empMap.get(l.employeeId) || l.employeeId,
      organizationId: l.organizationId ? orgMap.get(l.organizationId) || l.organizationId : null,
    }));

    res.json({
      leaves,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error in GET /api/v1/admin/leaves:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/leaves', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { employeeId, month, year, leaves, notes, status = 'Draft', createdBy, updatedBy } = req.body;

    if (!employeeId || !month || !year) {
      res.status(400).json({ error: 'Employee ID, month, and year are required' });
      return;
    }

    const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const jd = (employee.jobDetails || {}) as Record<string, any>;
    const pd = (employee.personalDetails || {}) as Record<string, any>;

    if (authUser.role === 'admin' && jd.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({ error: 'Forbidden: Cannot apply leave for employee in another organization' });
      return;
    }

    const existingRecord = await prisma.leave.findFirst({
      where: { employeeId, month: parseInt(month, 10), year: parseInt(year, 10) },
    });
    if (existingRecord) {
      res.status(409).json({
        error: 'A leave record already exists for this employee in this month. Please use the edit function to modify it.',
        existingRecordId: existingRecord.id,
      });
      return;
    }

    const parsedLeaves = leaves || [];
    const { summary, thisMonthUnpaid } = calculateLeaveSummary(parsedLeaves);
    const orgId = jd.organizationId ? String(jd.organizationId) : null;

    let leaveRecord = await prisma.leave.create({
      data: {
        employeeId,
        employeeCode: employee.employeeId,
        employeeName: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
        organizationId: orgId,
        organizationType: jd.organizationType || 'Unknown',
        department: jd.departmentId?.toString() || jd.department || 'Unknown',
        month: parseInt(month, 10),
        year: parseInt(year, 10),
        leaves: parsedLeaves,
        summary,
        annualLeaveBalance: { totalEntitled: 0, used: 0, remaining: 0, balanceAtMonthStart: 0, thisMonthUnpaid },
        notes: notes || '',
        status,
        createdBy,
        updatedBy,
      },
    });

    const hasUnpaidLeaves = parsedLeaves.some(
      (leave: any) => leave.leaveType === 'Unpaid' || leave.leaveType === 'Half-Day Unpaid'
    );
    if (hasUnpaidLeaves || status === 'Approved') {
      await updateAnnualBalanceForYear(employeeId, parseInt(year, 10), orgId);
      leaveRecord = (await prisma.leave.findUnique({ where: { id: leaveRecord.id } }))!;
    }

    const responseRecord = await populateLeave(leaveRecord);

    await logActivity({
      action: 'created',
      entity: 'Leave',
      entityId: leaveRecord.id,
      description: `Applied leave for ${leaveRecord.employeeName} (${getMonthName(parseInt(month, 10))} ${year})`,
      performedBy: { userId: createdBy, name: 'Admin/User' },
      details: { employeeId, month, year, totalDays: parsedLeaves.length },
      req,
    });

    res.status(201).json(responseRecord);
  } catch (error) {
    const err = error as Error;
    console.error('Error in POST /api/v1/admin/leaves:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/leaves/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const leave = await prisma.leave.findUnique({ where: { id } });
    if (!leave) {
      res.status(404).json({ error: 'Leave record not found' });
      return;
    }
    res.json(await populateLeave(leave));
  } catch (error) {
    const err = error as Error;
    console.error('Error in GET /api/v1/admin/leaves/:id:', err);
    res.status(500).json({ error: err.message });
  }
});

router.put('/leaves/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const existing = await prisma.leave.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Leave record not found' });
      return;
    }

    const effectiveLeaves = body.leaves || (Array.isArray(existing.leaves) ? existing.leaves : []);
    const { summary, thisMonthUnpaid } = calculateLeaveSummary(effectiveLeaves);
    const currentBalance =
      existing.annualLeaveBalance && typeof existing.annualLeaveBalance === 'object'
        ? { ...(existing.annualLeaveBalance as Record<string, any>), thisMonthUnpaid }
        : { totalEntitled: 0, used: 0, remaining: 0, balanceAtMonthStart: 0, thisMonthUnpaid };

    const updateData: Record<string, any> = { summary, annualLeaveBalance: currentBalance };
    if (body.leaves) updateData.leaves = body.leaves;
    if (body.notes !== undefined) updateData.notes = body.notes;
    if (body.status) updateData.status = body.status;
    if (body.updatedBy) updateData.updatedBy = body.updatedBy;

    let updated = await prisma.leave.update({ where: { id }, data: updateData });

    const hasUnpaidLeaves =
      body.leaves && body.leaves.some((l: any) => l.leaveType === 'Unpaid' || l.leaveType === 'Half-Day Unpaid');
    if (hasUnpaidLeaves || body.status === 'Approved') {
      await updateAnnualBalanceForYear(existing.employeeId, existing.year, existing.organizationId);
      updated = (await prisma.leave.findUnique({ where: { id } }))!;
    }

    res.json(await populateLeave(updated));
  } catch (error) {
    const err = error as Error;
    console.error('Error in PUT /api/v1/admin/leaves/:id:', err);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/leaves/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const leave = await prisma.leave.findUnique({ where: { id } });
    if (!leave) {
      res.status(404).json({ error: 'Leave record not found' });
      return;
    }

    const { employeeId, year, organizationId } = leave;
    await prisma.leave.delete({ where: { id } });
    await updateAnnualBalanceForYear(employeeId, year, organizationId);

    res.json({ message: 'Leave record deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Error in DELETE /api/v1/admin/leaves/:id:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /holidays & /holidays/:id
// ============================================================================

router.get('/holidays', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const holidayListId = req.query.holidayListId ? String(req.query.holidayListId) : undefined;
    const year = req.query.year ? String(req.query.year) : undefined;

    const where: Record<string, any> = { status: 'Active' };
    if ((authUser.role === 'admin' || authUser.role === 'employee' || authUser.role === 'supervisor') && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    } else if (organizationId) {
      where.organizationId = organizationId;
    }
    if (holidayListId) where.holidayListId = holidayListId;
    if (year) {
      where.date = { gte: new Date(`${year}-01-01`), lte: new Date(`${year}-12-31`) };
    }

    const holidays = await prisma.holiday.findMany({ where, orderBy: { date: 'asc' } });
    res.json({ success: true, holidays });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/holidays', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = { ...req.body };
    if (authUser.role === 'admin') body.organizationId = authUser.organizationId;

    const holiday = await prisma.holiday.create({
      data: {
        ...body,
        date: body.date ? new Date(body.date) : undefined,
        endDate: body.endDate ? new Date(body.endDate) : undefined,
        createdBy: body.createdBy || authUser.id,
      },
    });
    res.status(201).json({ success: true, holiday });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/holidays/:id', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const body = req.body;

    const holiday = await prisma.holiday.findUnique({ where: { id } });
    if (!holiday) {
      res.status(404).json({ success: false, error: 'Holiday not found' });
      return;
    }
    if (authUser.role === 'admin' && holiday.organizationId?.toString() !== authUser.organizationId?.toString()) {
      res.status(403).json({ success: false, error: 'Access denied' });
      return;
    }

    const data: Record<string, any> = { ...body, updatedBy: authUser.id };
    if (body.date !== undefined) data.date = new Date(body.date);
    if (body.endDate !== undefined) data.endDate = body.endDate ? new Date(body.endDate) : null;

    const updatedHoliday = await prisma.holiday.update({ where: { id }, data });
    res.json({ success: true, holiday: updatedHoliday });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/holidays/:id', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);

    const holiday = await prisma.holiday.findUnique({ where: { id } });
    if (!holiday) {
      res.status(404).json({ success: false, error: 'Holiday not found' });
      return;
    }
    if (authUser.role === 'admin' && holiday.organizationId?.toString() !== authUser.organizationId?.toString()) {
      res.status(403).json({ success: false, error: 'Access denied' });
      return;
    }

    await prisma.holiday.delete({ where: { id } });
    res.json({ success: true, message: 'Holiday deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /holiday-lists & /holiday-lists/:id
// ============================================================================

router.get('/holiday-lists', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const year = req.query.year ? String(req.query.year) : undefined;

    const where: Record<string, any> = { status: 'Active' };
    if (authUser.role === 'admin' || authUser.role === 'employee' || authUser.role === 'supervisor') {
      where.organizationId = authUser.organizationId;
    } else if (organizationId) {
      where.organizationId = organizationId;
    }
    if (year) where.year = Number(year);

    const rawLists = await prisma.holidayList.findMany({
      where,
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    });

    const locIds = [...new Set(rawLists.flatMap((l) => l.applicableLocations || []))];
    const locations = locIds.length ? await prisma.officeLocation.findMany({ where: { id: { in: locIds } } }) : [];
    const locMap = new Map(locations.map((loc) => [loc.id, loc]));

    const holidayLists = await Promise.all(
      rawLists.map(async (list) => {
        const [totalCount, restrictedCount] = await Promise.all([
          prisma.holiday.count({ where: { holidayListId: list.id, status: 'Active' } }),
          prisma.holiday.count({ where: { holidayListId: list.id, status: 'Active', isRestricted: true } }),
        ]);
        return {
          ...list,
          applicableLocations: (list.applicableLocations || []).map((id) => locMap.get(id) || id),
          holidayCount: totalCount,
          restrictedCount,
        };
      })
    );

    res.json({ success: true, holidayLists });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/holiday-lists', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = { ...req.body };
    if (authUser.role === 'admin') body.organizationId = authUser.organizationId;

    if (body.isDefault) {
      await prisma.holidayList.updateMany({
        where: { organizationId: body.organizationId, year: Number(body.year), isDefault: true },
        data: { isDefault: false },
      });
    }

    const holidayList = await prisma.holidayList.create({
      data: { ...body, year: Number(body.year), createdBy: authUser.id },
    });
    res.status(201).json({ success: true, holidayList });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/holiday-lists/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const where: Record<string, any> = { id };
    if (authUser.role === 'admin' || authUser.role === 'employee' || authUser.role === 'supervisor') {
      where.organizationId = authUser.organizationId;
    }

    const rawList = await prisma.holidayList.findFirst({ where });
    if (!rawList) {
      res.status(404).json({ success: false, error: 'Holiday List not found' });
      return;
    }

    const locIds = rawList.applicableLocations || [];
    const locations = locIds.length ? await prisma.officeLocation.findMany({ where: { id: { in: locIds } } }) : [];
    const locMap = new Map(locations.map((loc) => [loc.id, loc]));

    res.json({
      success: true,
      holidayList: { ...rawList, applicableLocations: locIds.map((locId) => locMap.get(locId) || locId) },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/holiday-lists/:id', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const body = req.body;

    const where: Record<string, any> = { id };
    if (authUser.role === 'admin') where.organizationId = authUser.organizationId;

    const existing = await prisma.holidayList.findFirst({ where });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Holiday List not found or unauthorized' });
      return;
    }

    if (body.isDefault) {
      await prisma.holidayList.updateMany({
        where: { organizationId: existing.organizationId, year: existing.year, isDefault: true, id: { not: id } },
        data: { isDefault: false },
      });
    }

    const holidayList = await prisma.holidayList.update({
      where: { id },
      data: { ...body, updatedBy: authUser.id },
    });
    res.json({ success: true, holidayList });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/holiday-lists/:id', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);

    const where: Record<string, any> = { id };
    if (authUser.role === 'admin') where.organizationId = authUser.organizationId;

    const existing = await prisma.holidayList.findFirst({ where });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Holiday List not found or unauthorized' });
      return;
    }

    await prisma.holidayList.delete({ where: { id } });
    res.json({ success: true, message: 'Holiday List deleted' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
