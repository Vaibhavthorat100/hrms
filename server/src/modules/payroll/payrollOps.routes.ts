import { Router, type Response } from 'express';
import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import prisma from '../../config/prisma.js';
import {
  authenticate,
  authorize,
  type AuthenticatedRequest,
} from '../../middlewares/auth.middleware.js';
import { logActivity } from '../../utils/logger.js';
import { calculateSalaryComponents, updateComputedSalary } from '../../utils/payroll/salaryCalculator.js';
import { syncLeaveApplicationToPayroll } from '../../utils/payroll/leave-sync-engine.js';
import { calculateEffectiveLeaveDays } from '../../utils/leave-calculator.js';
import { sendEmail } from '../../utils/email/service.js';
import { sendAttendanceThresholdNotification } from '../../utils/notifications.js';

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

// ==========================================
// APPROVALS
// ==========================================

router.get('/approvals', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const type = req.query.type ? String(req.query.type) : null;
    const status = req.query.status ? String(req.query.status) : null;

    const where: any = {};
    if (authUser.role === 'employee') {
      where.initiatedBy = authUser.id;
    }
    if (type) where.type = type;
    if (status) where.status = status;

    const rawApprovals = await prisma.approvalWorkflow.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    const userIds = new Set<string>();
    rawApprovals.forEach((a) => {
      if (a.initiatedBy) userIds.add(a.initiatedBy);
      if (Array.isArray(a.steps)) {
        a.steps.forEach((s: any) => {
          if (s?.approver && typeof s.approver === 'string') {
            userIds.add(s.approver);
          }
        });
      }
    });

    const idList = [...userIds];
    const [employees, users] = idList.length
      ? await Promise.all([
          prisma.employee.findMany({
            where: { id: { in: idList } },
            select: { id: true, personalDetails: true },
          }),
          prisma.user.findMany({
            where: { id: { in: idList } },
            select: { id: true, name: true, email: true },
          }),
        ])
      : [[], []];

    const personMap = new Map<string, any>();
    users.forEach((u) => personMap.set(u.id, { _id: u.id, id: u.id, name: u.name, email: u.email }));
    employees.forEach((e) => {
      const pd = (e.personalDetails as any) || {};
      const name = [pd.firstName, pd.lastName].filter(Boolean).join(' ') || pd.name || '';
      personMap.set(e.id, { _id: e.id, id: e.id, name, email: pd.email || '' });
    });

    const approvals = rawApprovals.map((a) => ({
      ...a,
      _id: a.id,
      initiatedBy: personMap.get(a.initiatedBy) || a.initiatedBy,
      steps: Array.isArray(a.steps)
        ? a.steps.map((s: any) => ({
            ...s,
            approver: typeof s?.approver === 'string' ? personMap.get(s.approver) || s.approver : s?.approver,
          }))
        : [],
    }));

    res.json({ approvals });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ATTENDANCE & IMPORT / EXPORT / FIX
// ==========================================

async function populateAttendanceRecords(records: any[]) {
  if (!records.length) return [];

  const empIds = new Set<string>();
  const userIds = new Set<string>();
  records.forEach((r) => {
    if (r.employee) empIds.add(r.employee);
    if (r.proxyDetails?.markedBy) userIds.add(r.proxyDetails.markedBy);
    if (r.proxyDetails?.approvedBy) userIds.add(r.proxyDetails.approvedBy);
  });

  const employees = empIds.size
    ? await prisma.employee.findMany({
        where: { id: { in: [...empIds] } },
        select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
      })
    : [];

  const orgIds = [...new Set(employees.map((e) => (e.jobDetails as any)?.organizationId).filter(Boolean))] as string[];
  const [orgs, users] = await Promise.all([
    orgIds.length
      ? prisma.organization.findMany({
          where: { id: { in: orgIds } },
          select: { id: true, name: true },
        })
      : [],
    userIds.size
      ? prisma.user.findMany({
          where: { id: { in: [...userIds] } },
          select: { id: true, name: true },
        })
      : [],
  ]);

  const orgMap = new Map(orgs.map((o) => [o.id, { _id: o.id, id: o.id, name: o.name }]));
  const userMap = new Map(users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name }]));
  const empMap = new Map(
    employees.map((e) => {
      const jd = e.jobDetails ? { ...(e.jobDetails as any) } : {};
      if (jd.organizationId && orgMap.has(jd.organizationId)) {
        jd.organizationId = orgMap.get(jd.organizationId);
      }
      return [
        e.id,
        {
          _id: e.id,
          id: e.id,
          employeeId: e.employeeId,
          personalDetails: e.personalDetails,
          jobDetails: jd,
        },
      ];
    })
  );

  return records.map((r) => ({
    ...r,
    _id: r.id,
    employee: empMap.get(r.employee) || r.employee,
    proxyDetails: r.proxyDetails
      ? {
          ...r.proxyDetails,
          markedBy: userMap.get(r.proxyDetails.markedBy) || r.proxyDetails.markedBy,
          approvedBy: userMap.get(r.proxyDetails.approvedBy) || r.proxyDetails.approvedBy,
        }
      : r.proxyDetails,
  }));
}

async function checkAttendanceThresholds(date: Date, statuses: string[] = ['Present', 'Leave']) {
  try {
    const thresholds = await prisma.attendanceThreshold.findMany({
      where: { isActive: true },
    });
    if (thresholds.length === 0) return;

    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    const attendanceRecords = await prisma.attendance.findMany({
      where: {
        date: { gte: startOfDay, lte: endOfDay },
        status: { in: statuses },
      },
    });

    const empIds = [...new Set(attendanceRecords.map((r) => r.employee).filter(Boolean))] as string[];
    const employees = empIds.length
      ? await prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, jobDetails: true },
        })
      : [];

    const orgIds = new Set<string>();
    const catIds = new Set<string>();
    employees.forEach((e) => {
      const jd = (e.jobDetails as any) || {};
      if (jd.organizationId) orgIds.add(jd.organizationId);
      if (jd.categoryId) catIds.add(jd.categoryId);
    });
    thresholds.forEach((t) => {
      if (Array.isArray(t.criteria)) {
        t.criteria.forEach((c: any) => {
          if (c.organizationId) orgIds.add(c.organizationId);
          if (c.categoryId) catIds.add(c.categoryId);
        });
      }
    });

    const [orgs, categories] = await Promise.all([
      orgIds.size
        ? prisma.organization.findMany({
            where: { id: { in: [...orgIds] } },
            select: { id: true, name: true },
          })
        : [],
      catIds.size
        ? prisma.employeeCategory.findMany({
            where: { id: { in: [...catIds] } },
            select: { id: true, employeeCategory: true },
          })
        : [],
    ]);

    const orgMap = new Map(orgs.map((o) => [o.id, o]));
    const catMap = new Map(categories.map((c) => [c.id, c]));
    const empMap = new Map(employees.map((e) => [e.id, e]));

    const attendanceCount: Record<string, any> = {};

    attendanceRecords.forEach((record) => {
      const employee = empMap.get(record.employee);
      if (!employee) return;

      const jd = (employee.jobDetails as any) || {};
      const orgId = jd.organizationId?.toString();
      const orgObj = orgId ? orgMap.get(orgId) : null;
      const catObj = jd.categoryId ? catMap.get(jd.categoryId) : null;
      const employeeType = catObj?.employeeCategory || jd.employeeType || 'Unknown';
      const subType = null;

      const key = `${orgId}-${employeeType}-${subType || 'null'}`;
      if (!attendanceCount[key]) {
        attendanceCount[key] = {
          organizationId: orgId,
          organizationName: orgObj?.name || 'Unknown',
          employeeType,
          subType,
          count: 0,
        };
      }
      attendanceCount[key].count++;
    });

    for (const threshold of thresholds) {
      if (!Array.isArray(threshold.criteria) || threshold.criteria.length === 0) continue;

      let currentTotalCount = 0;
      const breakdown: string[] = [];
      const involvedOrgs = new Set<string>();
      const involvedCategories = new Set<string>();

      for (const criterion of threshold.criteria as any[]) {
        if (!criterion.organizationId) continue;

        const orgId = criterion.organizationId.toString();
        const orgObj = orgMap.get(orgId);
        const catObj = criterion.categoryId ? catMap.get(criterion.categoryId.toString()) : null;
        const categoryName = catObj?.employeeCategory || 'Unknown';
        const subType = criterion.subType;

        involvedOrgs.add(orgObj?.name || 'Unknown');
        involvedCategories.add(categoryName);

        if (subType) {
          const key = `${orgId}-${categoryName}-${subType}`;
          currentTotalCount += attendanceCount[key]?.count || 0;
        } else {
          const prefix = `${orgId}-${categoryName}-`;
          Object.keys(attendanceCount).forEach((k) => {
            if (k.startsWith(prefix)) {
              currentTotalCount += attendanceCount[k].count;
            }
          });
        }

        breakdown.push(`${orgObj?.name || 'Unknown'} - ${categoryName}${subType ? ` (${subType})` : ''}`);
      }

      if (currentTotalCount > threshold.threshold) {
        const groupName = [...involvedCategories].join(', ');
        const orgName = [...involvedOrgs].join(', ');

        const firstCrit = (threshold.criteria as any[])[0];
        const notification = await prisma.notification.create({
          data: {
            type: 'threshold-exceeded',
            title: `Attendance Threshold Exceeded: ${groupName}`,
            message: `Combined count for ${breakdown.join(', ')} exceeded limit of ${threshold.threshold} (current: ${currentTotalCount})`,
            priority: 'high',
            organization: firstCrit.organizationId,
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
          await sendAttendanceThresholdNotification({
            employeeType: groupName,
            organization: orgName,
            currentCount: currentTotalCount,
            threshold: threshold.threshold,
            date,
          });

          await prisma.notification.update({
            where: { id: notification.id },
            data: {
              emailSent: true,
              emailRecipient: process.env.ATTENDANCE_THRESHOLD_EMAIL || process.env.SMTP_USER,
            },
          });
        } catch (emailError) {
          console.error('Failed to send email notification:', emailError);
        }
      }
    }
  } catch (error) {
    console.error('Error checking attendance thresholds:', error);
  }
}

router.get('/attendance', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const date = req.query.date ? String(req.query.date) : null;
    const startDate = req.query.startDate ? String(req.query.startDate) : null;
    const endDate = req.query.endDate ? String(req.query.endDate) : null;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '100'), 10);
    const skip = (page - 1) * limit;

    const where: any = {};
    let allowedEmployeeIds: string[] | null = null;

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId ?? undefined } },
        select: { id: true },
      });
      allowedEmployeeIds = orgEmployees.map((e) => e.id);
      where.employee = { in: allowedEmployeeIds };
    } else if (authUser.role === 'employee' || authUser.role === 'attendance_only') {
      where.employee = authUser.id;
    } else if (authUser.role === 'super_admin' && organizationId) {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: organizationId } },
        select: { id: true },
      });
      allowedEmployeeIds = orgEmployees.map((e) => e.id);
      where.employee = { in: allowedEmployeeIds };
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
      if (allowedEmployeeIds !== null) {
        const isAllowed = allowedEmployeeIds.includes(employeeId);
        where.employee = isAllowed ? employeeId : { in: [] };
      } else if (typeof where.employee === 'string' && where.employee !== employeeId) {
        where.employee = { in: [] };
      } else {
        where.employee = employeeId;
      }
    }

    if (status) where.status = status;

    const [rawAttendance, total] = await Promise.all([
      prisma.attendance.findMany({
        where,
        orderBy: { date: 'desc' },
        skip,
        take: limit,
      }),
      prisma.attendance.count({ where }),
    ]);

    const attendance = await populateAttendanceRecords(rawAttendance);

    res.json({
      success: true,
      attendance,
      pagination: {
        total,
        page,
        pages: Math.ceil(total / limit),
      },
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
    const jd = (empRecordForAuth.jobDetails as any) || {};

    if (authUser.role === 'admin' && jd.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Employee belongs to another organization',
      });
      return;
    } else if (
      (authUser.role === 'employee' || authUser.role === 'attendance_only') &&
      authUser.id !== employee.toString()
    ) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: You can only log your own attendance',
      });
      return;
    }

    const attendanceDate = new Date(date);
    const startOfDay = new Date(attendanceDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(attendanceDate);
    endOfDay.setHours(23, 59, 59, 999);

    const existingAttendance = await prisma.attendance.findFirst({
      where: {
        employee,
        date: { gte: startOfDay, lte: endOfDay },
      },
    });

    if (existingAttendance) {
      res.status(400).json({
        success: false,
        error: 'Attendance record already exists for this employee and date',
      });
      return;
    }

    let isGeofenceVerified = false;
    let distanceFromOffice: number | null = null;
    let verificationFailureReason: string | null = null;

    if ((attendanceMethod === 'Mobile' || attendanceMethod === 'Web') && jd.assignedOfficeId && location?.coordinates) {
      const office = await prisma.officeLocation.findUnique({
        where: { id: jd.assignedOfficeId },
      });
      const coords = office?.coordinates as any;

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
          isGeofenceVerified = false;
          verificationFailureReason = `Outside allowed radius. Distance: ${Math.round(distanceFromOffice)}m, Allowed: ${allowedRadius}m`;
        }
      }
    }

    let totalHours = 0;
    if (checkIn && checkOut) {
      const checkInTime = new Date(checkIn);
      const checkOutTime = new Date(checkOut);
      const diffMs = checkOutTime.getTime() - checkInTime.getTime();
      totalHours = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));
    }

    const createdAttendance = await prisma.attendance.create({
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
        notes: notes || null,
        location: {
          type: 'Point',
          coordinates: location?.coordinates || [0, 0],
          accuracy: location?.accuracy,
        },
        attendanceMethod,
        distanceFromOffice,
        isGeofenceVerified,
        verificationFailureReason,
        ipAddress: ipAddress || null,
        deviceId: deviceId || null,
      },
    });

    const [attendance] = await populateAttendanceRecords([createdAttendance]);

    checkAttendanceThresholds(attendanceDate).catch((error) => {
      console.error('Error in threshold check:', error);
    });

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
        const jd = (empRecordForAuth.jobDetails as any) || {};
        if (authUser.role === 'admin' && jd.organizationId?.toString() !== authUser.organizationId) {
          res.status(403).json({
            success: false,
            error: 'Forbidden: Employee belongs to another organization',
          });
          return;
        } else if (
          (authUser.role === 'employee' || authUser.role === 'attendance_only') &&
          authUser.id !== employee.toString()
        ) {
          res.status(403).json({
            success: false,
            error: 'Forbidden: You can only update your own attendance',
          });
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
      where: {
        employee,
        date: { gte: startOfDay, lte: endOfDay },
      },
    });

    if (!existingRecord) {
      res.status(404).json({ success: false, error: 'Attendance record not found' });
      return;
    }

    let updatedRecord;

    if (checkOut) {
      if (existingRecord.checkIn) {
        const checkInTime = new Date(existingRecord.checkIn);
        const checkOutTime = new Date(checkOut);
        const diffMs = checkOutTime.getTime() - checkInTime.getTime();
        const totalHours = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));

        updatedRecord = await prisma.attendance.update({
          where: { id: existingRecord.id },
          data: {
            checkOut: checkOutTime,
            totalHours,
            status: status || 'Present',
          },
        });
      } else {
        res.status(404).json({ success: false, error: 'Attendance record not found' });
        return;
      }
    } else {
      const updateData: any = {};
      if (checkIn) updateData.checkIn = new Date(checkIn);
      if (status) updateData.status = status;
      if (overtimeHours !== undefined) updateData.overtimeHours = overtimeHours;
      if (notes !== undefined) updateData.notes = notes;
      if (location) updateData.location = location;

      const newCheckIn = checkIn ? new Date(checkIn) : existingRecord.checkIn;
      const newCheckOut = existingRecord.checkOut;

      if (newCheckIn && newCheckOut) {
        const diffMs = new Date(newCheckOut).getTime() - new Date(newCheckIn).getTime();
        updateData.totalHours = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));
      }

      updatedRecord = await prisma.attendance.update({
        where: { id: existingRecord.id },
        data: updateData,
      });
    }

    const [updatedAttendance] = await populateAttendanceRecords([updatedRecord]);
    res.json({ success: true, attendance: updatedAttendance });
  } catch (error) {
    const err = error as Error;
    console.error('Error updating attendance:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/attendance', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : null;

    if (!id) {
      res.status(400).json({ success: false, error: 'Attendance ID is required' });
      return;
    }

    const existing = await prisma.attendance.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Attendance record not found' });
      return;
    }

    await prisma.attendance.delete({ where: { id } });
    res.json({ success: true, message: 'Attendance record deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Error deleting attendance:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/attendance/export', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user;
    const startDate = req.query.startDate ? String(req.query.startDate) : null;
    const endDate = req.query.endDate ? String(req.query.endDate) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;

    const where: any = {};
    if (startDate && endDate) {
      where.date = { gte: new Date(startDate), lte: new Date(endDate) };
    }

    const employeeWhere: any = {};
    if (authUser && (authUser.role === 'supervisor' || authUser.role === 'Supervisor') && authUser.department) {
      employeeWhere.jobDetails = { path: ['department'], equals: authUser.department };
    }

    const employees = await prisma.employee.findMany({
      where: employeeWhere,
      select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
    });
    const empMap = new Map(employees.map((e) => [e.id, e]));
    const employeeIds = employees.map((emp) => emp.id);

    if (employeeId) {
      where.employee = employeeId;
    } else if (employeeIds.length > 0) {
      where.employee = { in: employeeIds };
    }

    const attendance = await prisma.attendance.findMany({
      where,
      orderBy: { date: 'desc' },
    });

    const transformedAttendance = attendance.map((record) => {
      const emp = empMap.get(record.employee);
      return {
        _id: record.id,
        id: record.id,
        date: record.date,
        status: record.status,
        checkIn: record.checkIn,
        checkOut: record.checkOut,
        overtimeHours: record.overtimeHours,
        notes: record.notes,
        employee: emp
          ? {
              employeeId: emp.employeeId,
              personalDetails: emp.personalDetails,
              jobDetails: emp.jobDetails,
            }
          : null,
      };
    });

    res.status(200).json({
      success: true,
      attendance: transformedAttendance,
      count: transformedAttendance.length,
    });
  } catch (error) {
    console.error('Export API error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

const mailTransporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASSWORD,
  },
});

async function sendMismatchEmail(
  errors: string[],
  failedCount: number,
  successCount: number,
  totalRecords: number
) {
  if (errors.length === 0) return;

  const emailHTML = `
    <!DOCTYPE html>
    <html>
    <body style="font-family: Arial, sans-serif; color: #333;">
      <div style="max-width: 800px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #f59e0b; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
          <h2 style="margin: 0;">Attendance Import Mismatch Report</h2>
          <p style="margin: 5px 0 0 0;">Date: ${new Date().toLocaleString()}</p>
        </div>
        <div style="background-color: #f9fafb; padding: 20px; border: 1px solid #e5e7eb;">
          <p><strong>Total Records:</strong> ${totalRecords}</p>
          <p><strong>Successful:</strong> ${successCount}</p>
          <p><strong>Failed:</strong> ${failedCount}</p>
          <p><strong>Success Rate:</strong> ${((successCount / totalRecords) * 100).toFixed(1)}%</p>
          <div>
            <h3>Error Details (${errors.length} issues)</h3>
            ${errors.map((e, i) => `<div><strong>#${i + 1}:</strong> ${e}</div>`).join('')}
          </div>
        </div>
      </div>
    </body>
    </html>
  `;

  try {
    await mailTransporter.sendMail({
      from: process.env.EMAIL_USER,
      to: 'gaikwadsameer422@gmail.com',
      subject: `Attendance Import Alert: ${failedCount} Failed Records`,
      html: emailHTML,
    });
  } catch (error) {
    console.error('Failed to send mismatch email:', error);
  }
}

router.post('/attendance/import', async (req: AuthenticatedRequest, res: Response) => {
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
        const { employeeCode, employeeName, date, status, checkIn, checkOut, workedHours, dayType } =
          record;

        const employee = await prisma.employee.findUnique({
          where: { employeeId: employeeCode },
        });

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

        const recordDate = new Date(date);
        const existing = await prisma.attendance.findFirst({
          where: { employee: employee.id, date: recordDate },
        });

        if (existing) {
          failed++;
          errors.push(
            `Duplicate entry: ${employeeCode} (${employeeName || 'Unknown'}) already has attendance on ${recordDate.toLocaleDateString()}`
          );
          continue;
        }

        let totalHours = 0;
        let overtimeHours = 0;

        if (checkIn && checkOut) {
          const checkInTime = new Date(checkIn);
          const checkOutTime = new Date(checkOut);
          const diffMs = checkOutTime.getTime() - checkInTime.getTime();
          totalHours = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));

          if (employee.otApplicable === 'yes' && employee.workingHr) {
            const standardWorkingHours = employee.workingHr;
            if (totalHours > standardWorkingHours) {
              overtimeHours = parseFloat((totalHours - standardWorkingHours).toFixed(2));
            }
          }
        }

        await prisma.attendance.create({
          data: {
            employee: employee.id,
            date: recordDate,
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
      } catch (err) {
        const e = err as Error;
        failed++;
        errors.push(`Error processing record: ${e.message}`);
      }
    }

    if (failed > 0) {
      await sendMismatchEmail(errors, failed, success, attendanceRecords.length);
    }

    if (success > 0) {
      const uniqueDates = [...new Set(attendanceRecords.map((r: any) => r.date))];
      for (const dateStr of uniqueDates) {
        try {
          await checkAttendanceThresholds(new Date(dateStr), ['Present', 'On Leave']);
        } catch (error) {
          console.error(`Error checking thresholds for date ${dateStr}:`, error);
        }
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

router.get('/fix-attendance', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const month = 4;
    const year = 2026;

    const payslips = await prisma.payslip.findMany({ where: { month, year } });
    let updatedCount = 0;

    for (const payslip of payslips) {
      const employee = await prisma.employee.findUnique({ where: { id: payslip.employee } });
      if (!employee) continue;

      const result: any = await calculateSalaryComponents(employee, month, year, {
        workingDaysInMonth: payslip.totalDays,
      });

      await prisma.payslip.update({
        where: { id: payslip.id },
        data: {
          presentDays: result.presentDays,
          paidDays: result.paidDays,
          paidLeaveDays: result.paidLeaves,
          unpaidLeaveDays: result.lopDays,
        },
      });
      updatedCount++;
    }

    res.json({
      success: true,
      message: `Successfully updated ${updatedCount} payslips for April 2026.`,
      details: 'Present Days logic (Working - LOP - Leaves) applied globally.',
    });
  } catch (error) {
    const err = error as Error;
    console.error('[FixScript] Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// BONUSES
// ==========================================

router.get('/bonuses', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const where: any = {};

    if (user.role === 'employee') {
      const employee = await prisma.employee.findUnique({ where: { id: user.id } });
      const jd = (employee?.jobDetails as any) || {};
      const deptId = jd.departmentId;

      const audienceOr: any[] = [
        { targetAudience: 'All' },
        { targetAudience: 'Individual', employees: { has: user.id } },
      ];
      if (deptId) {
        audienceOr.push({ targetAudience: 'Department', department: deptId });
      }

      where.status = { not: 'Cancelled' };
      if (jd.organizationId) {
        where.AND = [{ OR: audienceOr }, { organizationId: jd.organizationId }];
      } else {
        where.OR = audienceOr;
      }
    } else if (user.role === 'admin' || user.role === 'supervisor') {
      if (user.organizationId) {
        where.organizationId = user.organizationId;
      }
      const status = req.query.status ? String(req.query.status) : null;
      if (status) where.status = status;
    } else {
      const status = req.query.status ? String(req.query.status) : null;
      if (status) where.status = status;
    }

    const rawBonuses = await prisma.bonus.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    const empIds = new Set<string>();
    const deptIds = new Set<string>();
    const userIds = new Set<string>();

    rawBonuses.forEach((b) => {
      (b.employees || []).forEach((id) => empIds.add(id));
      if (b.department) deptIds.add(b.department);
      if (b.createdBy) userIds.add(b.createdBy);
      if (b.approvedBy) userIds.add(b.approvedBy);
    });

    const [emps, depts, users] = await Promise.all([
      empIds.size
        ? prisma.employee.findMany({
            where: { id: { in: [...empIds] } },
            select: { id: true, personalDetails: true },
          })
        : [],
      deptIds.size
        ? prisma.department.findMany({
            where: { id: { in: [...deptIds] } },
            select: { id: true, departmentName: true },
          })
        : [],
      userIds.size
        ? prisma.user.findMany({
            where: { id: { in: [...userIds] } },
            select: { id: true, name: true },
          })
        : [],
    ]);

    const empMap = new Map(
      emps.map((e) => {
        const pd = (e.personalDetails as any) || {};
        return [
          e.id,
          {
            _id: e.id,
            id: e.id,
            personalDetails: { firstName: pd.firstName, lastName: pd.lastName },
          },
        ];
      })
    );
    const deptMap = new Map(depts.map((d) => [d.id, { _id: d.id, id: d.id, departmentName: d.departmentName }]));
    const userMap = new Map(users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name }]));

    const bonuses = rawBonuses.map((b) => ({
      ...b,
      _id: b.id,
      employees: (b.employees || []).map((id) => empMap.get(id) || id),
      department: b.department ? deptMap.get(b.department) || b.department : null,
      createdBy: (b.createdBy ? userMap.get(b.createdBy) : null) || b.createdBy,
      approvedBy: b.approvedBy ? userMap.get(b.approvedBy) || b.approvedBy : null,
    }));

    res.json({ bonuses });
  } catch (error) {
    console.error('Error fetching bonuses:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

router.post('/bonuses', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const body = req.body;
    const {
      title,
      description,
      type,
      amount,
      issuanceType,
      percentageBasis,
      targetAudience,
      employees,
      department,
      paymentDate,
    } = body;

    if (!title || !amount || !paymentDate) {
      res.status(400).json({ message: 'Missing required fields' });
      return;
    }

    if (targetAudience === 'Individual' && (!employees || employees.length === 0)) {
      res.status(400).json({ message: 'Please select employees for Individual bonus' });
      return;
    }

    if (targetAudience === 'Department' && !department) {
      res.status(400).json({ message: 'Please select a department' });
      return;
    }

    const orgId = user.role === 'admin' ? user.organizationId : body.organizationId;

    const newBonus = await prisma.bonus.create({
      data: {
        title,
        description: description || null,
        type: type || 'Performance',
        amount: parseFloat(amount),
        issuanceType: issuanceType || 'Fixed',
        percentageBasis: percentageBasis || null,
        targetAudience: targetAudience || 'Individual',
        employees: targetAudience === 'Individual' ? employees : [],
        department: targetAudience === 'Department' ? department : null,
        paymentDate: new Date(paymentDate),
        status: 'Pending',
        createdBy: user.id,
        organizationId: orgId || '',
      },
    });

    let targetEmployeeIds: string[] = [];
    const empWhere: any = {};

    if (user.role === 'admin' && user.organizationId) {
      empWhere.jobDetails = { path: ['organizationId'], equals: user.organizationId };
    }

    if (targetAudience === 'Individual') {
      targetEmployeeIds = employees;
    } else if (targetAudience === 'Department') {
      const deptAnd: any[] = [{ jobDetails: { path: ['departmentId'], equals: department } }];
      if (user.role === 'admin' && user.organizationId) {
        deptAnd.push({ jobDetails: { path: ['organizationId'], equals: user.organizationId } });
      }
      const departmentEmployees = await prisma.employee.findMany({
        where: { AND: deptAnd },
        select: { id: true },
      });
      targetEmployeeIds = departmentEmployees.map((e) => e.id);
    } else if (targetAudience === 'All') {
      const allEmployees = await prisma.employee.findMany({
        where: empWhere,
        select: { id: true },
      });
      targetEmployeeIds = allEmployees.map((e) => e.id);
    }

    if (targetEmployeeIds.length > 0) {
      const notifications = targetEmployeeIds.map((empId) => ({
        type: 'bonus',
        title: `New Bonus: ${title}`,
        message: `A new ${type} bonus has been initiated. Status: Pending.`,
        priority: 'medium',
        employee: empId,
        details: {
          bonusId: newBonus.id,
          amount: issuanceType === 'Fixed' ? amount : `${amount}% of ${percentageBasis}`,
          paymentDate,
        },
      }));

      try {
        await prisma.notification.createMany({ data: notifications });
      } catch (notifError) {
        console.error('Error inserting notifications:', notifError);
      }
    }

    res.json({ message: 'Bonus created successfully', bonus: { ...newBonus, _id: newBonus.id } });
  } catch (error) {
    console.error('Error creating bonus:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

router.put('/bonuses/:id', authorize(['admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const id = String(req.params.id);
    const { status } = req.body;

    const existingBonus = await prisma.bonus.findUnique({ where: { id } });
    if (!existingBonus) {
      res.status(404).json({ message: 'Bonus not found' });
      return;
    }

    const updateData: any = {};
    if (status) {
      updateData.status = status;
      if (status === 'Approved') {
        updateData.approvedBy = user.id;
      }
    }

    const bonus = await prisma.bonus.update({
      where: { id },
      data: updateData,
    });

    if (status === 'Approved' || status === 'Paid' || status === 'Rejected') {
      let targetEmployeeIds: string[] = [];

      if (bonus.targetAudience === 'Individual') {
        targetEmployeeIds = bonus.employees || [];
      } else if (bonus.targetAudience === 'Department' && bonus.department) {
        const departmentEmployees = await prisma.employee.findMany({
          where: { jobDetails: { path: ['departmentId'], equals: bonus.department } },
          select: { id: true },
        });
        targetEmployeeIds = departmentEmployees.map((e) => e.id);
      } else if (bonus.targetAudience === 'All') {
        const allEmployees = await prisma.employee.findMany({ select: { id: true } });
        targetEmployeeIds = allEmployees.map((e) => e.id);
      }

      if (targetEmployeeIds.length > 0) {
        const notifications = targetEmployeeIds.map((empId) => ({
          type: 'bonus',
          title: `Bonus Update: ${bonus.title}`,
          message: `Your bonus status has been updated to: ${status}.`,
          priority: status === 'Paid' ? 'high' : 'medium',
          employee: empId,
          details: {
            bonusId: bonus.id,
            status,
            actionDate: new Date(),
          },
        }));
        await prisma.notification.createMany({ data: notifications });
      }
    }

    res.json({ message: 'Bonus updated successfully', bonus: { ...bonus, _id: bonus.id } });
  } catch (error) {
    console.error('Error updating bonus:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

router.delete('/bonuses/:id', authorize(['admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const bonus = await prisma.bonus.findUnique({ where: { id } });

    if (!bonus) {
      res.status(404).json({ message: 'Bonus not found' });
      return;
    }

    if (bonus.status !== 'Pending') {
      res.status(400).json({ message: 'Cannot delete processed bonus' });
      return;
    }

    await prisma.bonus.delete({ where: { id } });
    res.json({ message: 'Bonus deleted successfully' });
  } catch (error) {
    console.error('Error deleting bonus:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

// ==========================================
// COMP-OFF
// ==========================================

router.get('/comp-off', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const status = req.query.status ? String(req.query.status) : null;

    const where: any = {};
    if (employeeId) where.employee = employeeId;
    if (status) where.status = status;

    const rawRequests = await prisma.compOffRequest.findMany({
      where,
      orderBy: { date: 'desc' },
    });

    const empIds = [...new Set(rawRequests.map((r) => r.employee).filter(Boolean))] as string[];
    const approverIds = [...new Set(rawRequests.map((r) => r.approvedBy).filter(Boolean))] as string[];

    const [emps, users] = await Promise.all([
      empIds.length
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, employeeId: true, personalDetails: true },
          })
        : [],
      approverIds.length
        ? prisma.user.findMany({
            where: { id: { in: approverIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);

    const empMap = new Map(
      emps.map((e) => [e.id, { _id: e.id, id: e.id, employeeId: e.employeeId, personalDetails: e.personalDetails }])
    );
    const userMap = new Map(users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name }]));

    const requests = rawRequests.map((r) => ({
      ...r,
      _id: r.id,
      employee: empMap.get(r.employee) || r.employee,
      approvedBy: r.approvedBy ? userMap.get(r.approvedBy) || r.approvedBy : null,
    }));

    res.json({ success: true, requests });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/comp-off', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { employee, date, type, days, reason } = req.body;

    if (!employee || !date || !type || !days || !reason) {
      res.status(400).json({ success: false, error: 'Missing required fields' });
      return;
    }

    if (type === 'Use') {
      const emp = await prisma.employee.findUnique({ where: { id: employee } });
      if (!emp || (emp.compOffBalance || 0) < days) {
        res.status(400).json({ success: false, error: 'Insufficient C-Off balance' });
        return;
      }
    }

    const newRequest = await prisma.compOffRequest.create({
      data: {
        employee,
        date: new Date(date),
        type,
        days: parseFloat(days),
        reason,
        status: 'Pending',
      },
    });

    res.status(201).json({ success: true, request: { ...newRequest, _id: newRequest.id } });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/comp-off/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { status, adminNotes, approvedBy } = req.body;

    if (!['Approved', 'Rejected'].includes(status)) {
      res.status(400).json({ success: false, error: 'Invalid status' });
      return;
    }

    const coRequest = await prisma.compOffRequest.findUnique({ where: { id } });
    if (!coRequest) {
      res.status(404).json({ success: false, error: 'Request not found' });
      return;
    }

    if (coRequest.status !== 'Pending') {
      res.status(400).json({ success: false, error: 'Request already processed' });
      return;
    }

    if (status === 'Approved') {
      const employee = await prisma.employee.findUnique({ where: { id: coRequest.employee } });
      if (!employee) throw new Error('Employee not found');

      let newBalance = employee.compOffBalance || 0;
      if (coRequest.type === 'Earn') {
        newBalance += coRequest.days;
      } else if (coRequest.type === 'Use') {
        if (newBalance < coRequest.days) {
          res.status(400).json({
            success: false,
            error: 'Insufficient balance at time of approval',
          });
          return;
        }
        newBalance -= coRequest.days;
      }

      await prisma.employee.update({
        where: { id: employee.id },
        data: { compOffBalance: newBalance },
      });
    }

    const updated = await prisma.compOffRequest.update({
      where: { id },
      data: {
        status,
        adminNotes: adminNotes ?? null,
        approvedBy: approvedBy ?? null,
        approvedAt: new Date(),
      },
    });

    res.json({ success: true, request: { ...updated, _id: updated.id } });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// EMPLOYEES (ADMIN PAYROLL)
// ==========================================

async function populateEmployees(employees: any[]) {
  if (!employees.length) return [];

  const empRefIds = new Set<string>();
  const deptIds = new Set<string>();
  const orgIds = new Set<string>();
  const buIds = new Set<string>();
  const teamIds = new Set<string>();
  const ccIds = new Set<string>();
  const empTypeIds = new Set<string>();
  const catIds = new Set<string>();
  const shiftIds = new Set<string>();

  employees.forEach((e) => {
    const jd = (e.jobDetails as any) || {};
    const aa = (e.attendanceApproval as any) || {};
    if (jd.reportingManager) empRefIds.add(jd.reportingManager);
    if (jd.teamLead) empRefIds.add(jd.teamLead);
    if (aa.shift1Supervisor) empRefIds.add(aa.shift1Supervisor);
    if (aa.shift2Supervisor) empRefIds.add(aa.shift2Supervisor);
    if (jd.departmentId) deptIds.add(jd.departmentId);
    if (jd.organizationId) orgIds.add(jd.organizationId);
    if (jd.businessUnitId) buIds.add(jd.businessUnitId);
    if (jd.teamId) teamIds.add(jd.teamId);
    if (jd.costCenterId) ccIds.add(jd.costCenterId);
    if (jd.employeeTypeId) empTypeIds.add(jd.employeeTypeId);
    if (jd.categoryId) catIds.add(jd.categoryId);
    if (jd.defaultShift) shiftIds.add(jd.defaultShift);
  });

  const [refEmps, depts, orgs, bus, teams, ccs, empTypes, cats, shifts] = await Promise.all([
    empRefIds.size
      ? prisma.employee.findMany({
          where: { id: { in: [...empRefIds] } },
          select: { id: true, employeeId: true, personalDetails: true },
        })
      : [],
    deptIds.size
      ? prisma.department.findMany({
          where: { id: { in: [...deptIds] } },
          select: { id: true, departmentName: true },
        })
      : [],
    orgIds.size
      ? prisma.organization.findMany({
          where: { id: { in: [...orgIds] } },
          select: { id: true, name: true },
        })
      : [],
    buIds.size
      ? prisma.businessUnit.findMany({
          where: { id: { in: [...buIds] } },
          select: { id: true, name: true },
        })
      : [],
    teamIds.size
      ? prisma.team.findMany({
          where: { id: { in: [...teamIds] } },
          select: { id: true, name: true },
        })
      : [],
    ccIds.size
      ? prisma.costCenter.findMany({
          where: { id: { in: [...ccIds] } },
          select: { id: true, name: true, code: true },
        })
      : [],
    empTypeIds.size
      ? prisma.employeeType.findMany({
          where: { id: { in: [...empTypeIds] } },
          select: { id: true, employeeType: true },
        })
      : [],
    catIds.size
      ? prisma.employeeCategory.findMany({
          where: { id: { in: [...catIds] } },
          select: { id: true, employeeCategory: true },
        })
      : [],
    shiftIds.size
      ? prisma.workingShift.findMany({
          where: { id: { in: [...shiftIds] } },
          select: { id: true, name: true, startTime: true, endTime: true, color: true },
        })
      : [],
  ]);

  const refEmpMap = new Map(
    refEmps.map((e) => {
      const pd = (e.personalDetails as any) || {};
      return [
        e.id,
        {
          _id: e.id,
          id: e.id,
          employeeId: e.employeeId,
          personalDetails: { firstName: pd.firstName, lastName: pd.lastName },
        },
      ];
    })
  );
  const deptMap = new Map(depts.map((d) => [d.id, { _id: d.id, id: d.id, departmentName: d.departmentName }]));
  const orgMap = new Map(orgs.map((o) => [o.id, { _id: o.id, id: o.id, name: o.name }]));
  const buMap = new Map(bus.map((b) => [b.id, { _id: b.id, id: b.id, name: b.name }]));
  const teamMap = new Map(teams.map((t) => [t.id, { _id: t.id, id: t.id, name: t.name }]));
  const ccMap = new Map(ccs.map((c) => [c.id, { _id: c.id, id: c.id, name: c.name, code: c.code }]));
  const empTypeMap = new Map(empTypes.map((t) => [t.id, { _id: t.id, id: t.id, employeeType: t.employeeType }]));
  const catMap = new Map(cats.map((c) => [c.id, { _id: c.id, id: c.id, employeeCategory: c.employeeCategory }]));
  const shiftMap = new Map(
    shifts.map((s) => [
      s.id,
      { _id: s.id, id: s.id, name: s.name, startTime: s.startTime, endTime: s.endTime, color: s.color },
    ])
  );

  return employees.map((e) => {
    const jd = e.jobDetails ? { ...(e.jobDetails as any) } : {};
    if (jd.reportingManager) jd.reportingManager = refEmpMap.get(jd.reportingManager) || jd.reportingManager;
    if (jd.teamLead) jd.teamLead = refEmpMap.get(jd.teamLead) || jd.teamLead;
    if (jd.departmentId) jd.departmentId = deptMap.get(jd.departmentId) || jd.departmentId;
    if (jd.organizationId) jd.organizationId = orgMap.get(jd.organizationId) || jd.organizationId;
    if (jd.businessUnitId) jd.businessUnitId = buMap.get(jd.businessUnitId) || jd.businessUnitId;
    if (jd.teamId) jd.teamId = teamMap.get(jd.teamId) || jd.teamId;
    if (jd.costCenterId) jd.costCenterId = ccMap.get(jd.costCenterId) || jd.costCenterId;
    if (jd.employeeTypeId) jd.employeeTypeId = empTypeMap.get(jd.employeeTypeId) || jd.employeeTypeId;
    if (jd.categoryId) jd.categoryId = catMap.get(jd.categoryId) || jd.categoryId;
    if (jd.defaultShift) jd.defaultShift = shiftMap.get(jd.defaultShift) || jd.defaultShift;

    const aa = e.attendanceApproval ? { ...(e.attendanceApproval as any) } : {};
    if (aa.shift1Supervisor) aa.shift1Supervisor = refEmpMap.get(aa.shift1Supervisor) || aa.shift1Supervisor;
    if (aa.shift2Supervisor) aa.shift2Supervisor = refEmpMap.get(aa.shift2Supervisor) || aa.shift2Supervisor;

    const { password: _pwd, ...rest } = e;
    return {
      ...rest,
      _id: e.id,
      jobDetails: jd,
      attendanceApproval: aa,
    };
  });
}

async function populateEmployee(e: any) {
  if (!e) return null;
  const [populated] = await populateEmployees([e]);
  return populated;
}

const cleanObjectId = (val: any) => {
  if (!val || val === '') return null;
  if (typeof val === 'object' && (val._id || val.id)) return val._id || val.id;
  return val;
};

const cleanEmployeeIdFields = (data: any) => {
  const cleaned = { ...data };

  if (cleaned.jobDetails) {
    cleaned.jobDetails = { ...cleaned.jobDetails };
    const jdKeys = [
      'departmentId',
      'organizationId',
      'reportingManager',
      'teamLead',
      'supervisor',
      'employeeTypeId',
      'categoryId',
      'businessUnitId',
      'teamId',
      'costCenterId',
      'assignedOfficeId',
      'defaultShift',
      'holidayListId',
    ];
    for (const k of jdKeys) {
      cleaned.jobDetails[k] = cleanObjectId(cleaned.jobDetails[k]);
    }
  }

  if (cleaned.attendanceApproval) {
    cleaned.attendanceApproval = { ...cleaned.attendanceApproval };
    cleaned.attendanceApproval.shift1Supervisor = cleanObjectId(cleaned.attendanceApproval.shift1Supervisor);
    cleaned.attendanceApproval.shift2Supervisor = cleanObjectId(cleaned.attendanceApproval.shift2Supervisor);
  }

  if (cleaned.createdBy) cleaned.createdBy = cleanObjectId(cleaned.createdBy);
  if (cleaned.updatedBy) cleaned.updatedBy = cleanObjectId(cleaned.updatedBy);
  return cleaned;
};

const validateEmployeeData = (data: any): string[] => {
  const errors: string[] = [];
  if (data.role === 'attendance_only') return errors;

  if (!data.personalDetails?.firstName) errors.push('First name is required');
  if (!data.personalDetails?.lastName) errors.push('Last name is required');
  if (!data.personalDetails?.email) errors.push('Email is required');
  if (!data.personalDetails?.phone) errors.push('Phone number is required');
  if (!data.personalDetails?.dateOfJoining) errors.push('Date of joining is required');
  if (!data.jobDetails?.organizationId) errors.push('Organization is required');
  if (!data.jobDetails?.departmentId) errors.push('Department is required');
  if (!data.workingHr) errors.push('Working hours are required');

  if (!data.payslipStructure) {
    errors.push('Payslip structure is required');
  } else {
    if (!data.payslipStructure.basicSalary || data.payslipStructure.basicSalary <= 0) {
      errors.push('Basic salary must be greater than 0');
    }
    if (!data.payslipStructure.salaryType) {
      errors.push('Salary type is required');
    }
  }

  if (!data.salaryDetails?.bankAccount?.accountNumber) errors.push('Bank account number is required');
  if (!data.salaryDetails?.bankAccount?.bankName) errors.push('Bank name is required');
  if (!data.salaryDetails?.bankAccount?.ifscCode) errors.push('IFSC code is required');

  return errors;
};

async function checkDocumentRequirements(employee: any) {
  try {
    const requirements = await prisma.documentRequirement.findMany({ where: { isActive: true } });
    if (requirements.length === 0) return;

    const submittedDocs = Array.isArray(employee.documents) ? employee.documents : [];
    const submittedTypes = submittedDocs.map((doc: any) => doc.categoryName || doc.name).filter(Boolean);
    const missingDocuments: any[] = [];

    requirements.forEach((requirement) => {
      if (requirement.isRequired) {
        const isSubmitted = submittedTypes.some(
          (type: string) =>
            type.toLowerCase().includes(requirement.documentType.toLowerCase()) ||
            requirement.documentType.toLowerCase().includes(type.toLowerCase())
        );

        if (!isSubmitted) {
          missingDocuments.push({
            documentType: requirement.documentType,
            reminderSent: false,
            reminderDate: new Date(),
            nextReminderDate: new Date(Date.now() + requirement.reminderDays * 24 * 60 * 60 * 1000),
          });
        }
      }
    });

    if (missingDocuments.length > 0) {
      await prisma.documentReminder.create({
        data: {
          employeeId: employee.id,
          missingDocuments,
          status: 'pending',
          createdBy: employee.createdBy || employee.updatedBy || 'system',
        },
      });
    }
  } catch (error) {
    console.error('Error checking document requirements:', error);
  }
}

router.get('/employees', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const department = req.query.department ? String(req.query.department) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const search = req.query.search ? String(req.query.search) : null;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : null;
    const otApplicable = req.query.otApplicable ? String(req.query.otApplicable) : null;
    const esicApplicable = req.query.esicApplicable ? String(req.query.esicApplicable) : null;
    const pfApplicable = req.query.pfApplicable ? String(req.query.pfApplicable) : null;
    const probation = req.query.probation ? String(req.query.probation) : null;
    const supervisorUserId = req.query.supervisorUserId ? String(req.query.supervisorUserId) : null;
    const role = req.query.role ? String(req.query.role) : null;

    const skip = (page - 1) * limit;
    const andConditions: any[] = [];

    if (supervisorUserId && supervisorUserId !== 'undefined') {
      let supervisorEmployeeId: string | null = null;
      try {
        const supervisorUser = await prisma.user.findUnique({ where: { id: supervisorUserId } });
        if (supervisorUser?.employeeId) supervisorEmployeeId = supervisorUser.employeeId;
      } catch {
        // ignore
      }

      let supervisorEmployee = null;
      if (supervisorEmployeeId) {
        supervisorEmployee = await prisma.employee.findUnique({
          where: { employeeId: supervisorEmployeeId },
        });
      } else {
        supervisorEmployee = await prisma.employee
          .findUnique({ where: { id: supervisorUserId } })
          .catch(() => null);
      }

      if (supervisorEmployee) {
        const supervisees = await prisma.employee.findMany({
          where: {
            OR: [
              { attendanceApproval: { path: ['shift1Supervisor'], equals: supervisorEmployee.id } },
              { attendanceApproval: { path: ['shift2Supervisor'], equals: supervisorEmployee.id } },
            ],
          },
          select: { id: true },
        });
        andConditions.push({ id: { in: supervisees.map((s) => s.id) } });
      } else {
        andConditions.push({ id: { in: [] } });
      }
    }

    if (authUser.role === 'admin' && authUser.organizationId) {
      andConditions.push({ jobDetails: { path: ['organizationId'], equals: authUser.organizationId } });
    } else if (organizationId) {
      andConditions.push({ jobDetails: { path: ['organizationId'], equals: organizationId } });
    }
    if (department) andConditions.push({ jobDetails: { path: ['departmentId'], equals: department } });
    if (status) andConditions.push({ status });
    if (otApplicable) andConditions.push({ otApplicable });
    if (esicApplicable) andConditions.push({ esicApplicable });
    if (pfApplicable) andConditions.push({ pfApplicable });
    if (probation) andConditions.push({ probation });
    if (role) andConditions.push({ role });

    if (search) {
      andConditions.push({
        OR: [
          { employeeId: { contains: search, mode: 'insensitive' } },
          { personalDetails: { path: ['firstName'], string_contains: search } },
          { personalDetails: { path: ['lastName'], string_contains: search } },
          { personalDetails: { path: ['email'], string_contains: search } },
          { jobDetails: { path: ['designation'], string_contains: search } },
        ],
      });
    }

    const where = andConditions.length > 0 ? { AND: andConditions } : {};

    const [rawEmployees, total, statusGroup] = await Promise.all([
      prisma.employee.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.employee.count({ where }),
      prisma.employee.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ]);

    const employees = await populateEmployees(rawEmployees);
    const statusCounts = statusGroup.map((g) => ({ _id: g.status, count: g._count._all }));

    res.json({
      success: true,
      data: employees,
      counts: {
        status: statusCounts,
        category: [],
        experienceType: [],
      },
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error in GET /api/v1/admin/payroll/employees:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/employees', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    const validationErrors = validateEmployeeData(body);
    if (validationErrors.length > 0) {
      res.status(400).json({ error: 'Validation failed', details: validationErrors });
      return;
    }

    const cleanedBody = cleanEmployeeIdFields(body);

    if (cleanedBody.personalDetails?.email) {
      const existingEmail = await prisma.employee.findFirst({
        where: {
          personalDetails: { path: ['email'], equals: cleanedBody.personalDetails.email },
        },
      });
      if (existingEmail) {
        res.status(400).json({ error: 'Email already exists' });
        return;
      }
    }

    if (cleanedBody.employeeId) {
      const existingEmployeeId = await prisma.employee.findUnique({
        where: { employeeId: cleanedBody.employeeId },
      });
      if (existingEmployeeId) {
        res.status(400).json({ error: 'Employee ID already exists' });
        return;
      }
    }

    let employeeId = cleanedBody.employeeId;
    if (!employeeId) {
      const lastEmployee = await prisma.employee.findFirst({
        orderBy: { createdAt: 'desc' },
        select: { employeeId: true },
      });
      let newEmployeeId = 'EMP001';
      if (lastEmployee && lastEmployee.employeeId) {
        const lastIdNumber = parseInt(lastEmployee.employeeId.replace(/\D/g, ''), 10) || 0;
        newEmployeeId = `EMP${String(lastIdNumber + 1).padStart(3, '0')}`;
      }

      const existingWithId = await prisma.employee.findUnique({ where: { employeeId: newEmployeeId } });
      if (existingWithId) {
        const allEmployees = await prisma.employee.findMany({ select: { employeeId: true } });
        const usedNumbers = allEmployees
          .map((e) => parseInt((e.employeeId || '').replace(/\D/g, ''), 10) || 0)
          .sort((a, b) => a - b);
        let nextId = 1;
        for (const num of usedNumbers) {
          if (num === nextId) nextId++;
        }
        newEmployeeId = `EMP${String(nextId).padStart(3, '0')}`;
      }
      employeeId = newEmployeeId;
    }

    const isAttendanceOnly = cleanedBody.role === 'attendance_only';
    const hashedPassword = cleanedBody.password ? await bcrypt.hash(cleanedBody.password, 10) : null;

    const employeeData: any = {
      employeeId,
      role: cleanedBody.role || 'employee',
      password: hashedPassword,
      isCompliant: cleanedBody.isCompliant || false,
      isTDSApplicable: cleanedBody.isTDSApplicable || false,
      taxRegime: cleanedBody.taxRegime || 'new',
      workingHr: cleanedBody.workingHr ? parseFloat(cleanedBody.workingHr) : 9,
      otApplicable: cleanedBody.otApplicable || 'no',
      esicApplicable: cleanedBody.esicApplicable || 'no',
      pfApplicable: cleanedBody.pfApplicable || 'no',
      pfType: cleanedBody.pfType || 'restricted',
      probation: cleanedBody.probation || 'no',
      probationDuration: cleanedBody.probationDuration ? parseFloat(cleanedBody.probationDuration) : 0,
      isAttending: cleanedBody.isAttending || 'no',
      gratuityApplicable: cleanedBody.gratuityApplicable || 'no',
      createdBy: cleanedBody.createdBy || authUser.id,
      personalDetails: {
        ...cleanedBody.personalDetails,
        firstName: cleanedBody.personalDetails?.firstName || (isAttendanceOnly ? 'Attendance' : ''),
        lastName: cleanedBody.personalDetails?.lastName || (isAttendanceOnly ? 'User' : ''),
        email:
          cleanedBody.personalDetails?.email ||
          (isAttendanceOnly ? `${employeeId.toLowerCase()}@attendance.local` : ''),
        phone: cleanedBody.personalDetails?.phone || (isAttendanceOnly ? '0000000000' : ''),
        dateOfJoining:
          cleanedBody.personalDetails?.dateOfJoining ||
          (isAttendanceOnly ? new Date().toISOString().split('T')[0] : ''),
        gender: cleanedBody.personalDetails?.gender || (isAttendanceOnly ? 'Other' : undefined),
        bloodGroup: cleanedBody.personalDetails?.bloodGroup || '',
        address: cleanedBody.personalDetails?.currentAddress || cleanedBody.personalDetails?.address || {},
        permanentAddress: cleanedBody.personalDetails?.permanentAddress || {},
        temporaryAddress: cleanedBody.personalDetails?.temporaryAddress || {},
      },
      jobDetails: {
        ...cleanedBody.jobDetails,
        department: cleanedBody.jobDetails?.department || (isAttendanceOnly ? 'Attendance' : ''),
        designation: cleanedBody.jobDetails?.designation || (isAttendanceOnly ? 'Attendance Operator' : ''),
        departmentId: cleanedBody.jobDetails?.departmentId || null,
        organizationId: cleanedBody.jobDetails?.organizationId || null,
        reportingManager: cleanedBody.jobDetails?.reportingManager || null,
        employmentType: cleanedBody.jobDetails?.employmentType || 'Full-Time',
        teamLead: cleanedBody.jobDetails?.teamLead || null,
        supervisor: cleanedBody.jobDetails?.supervisor || null,
        workLocation: cleanedBody.jobDetails?.workLocation || '',
        employeeTypeId: cleanedBody.jobDetails?.employeeTypeId || null,
        categoryId: cleanedBody.jobDetails?.categoryId || null,
        businessUnitId: cleanedBody.jobDetails?.businessUnitId || null,
        teamId: cleanedBody.jobDetails?.teamId || null,
        costCenterId: cleanedBody.jobDetails?.costCenterId || null,
        assignedOfficeId: cleanedBody.jobDetails?.assignedOfficeId || null,
        biometricDeviceId: cleanedBody.jobDetails?.biometricDeviceId || '',
      },
      attendanceApproval: {
        required: cleanedBody.attendanceApproval?.required || 'no',
        shift1Supervisor: cleanedBody.attendanceApproval?.shift1Supervisor || null,
        shift2Supervisor: cleanedBody.attendanceApproval?.shift2Supervisor || null,
      },
      salaryDetails: {
        ...cleanedBody.salaryDetails,
        bankAccount: {
          accountNumber:
            cleanedBody.salaryDetails?.bankAccount?.accountNumber || (isAttendanceOnly ? '000000000' : ''),
          bankName: cleanedBody.salaryDetails?.bankAccount?.bankName || (isAttendanceOnly ? 'N/A' : ''),
          ifscCode:
            cleanedBody.salaryDetails?.bankAccount?.ifscCode || (isAttendanceOnly ? 'XXXX0000000' : ''),
          branch: cleanedBody.salaryDetails?.bankAccount?.branch || '',
          branchAddress: cleanedBody.salaryDetails?.bankAccount?.branchAddress || '',
        },
        panNumber: cleanedBody.salaryDetails?.panNumber || '',
        aadharNumber: cleanedBody.salaryDetails?.aadharNumber || '',
      },
      documents: cleanedBody.documents || [],
      status: cleanedBody.status || 'Active',
      payslipStructure: {
        templateId: cleanedBody.payslipStructure?.templateId || null,
        templateName: cleanedBody.payslipStructure?.templateName || '',
        salaryType: cleanedBody.payslipStructure?.salaryType || 'monthly',
        basicSalary: cleanedBody.payslipStructure?.basicSalary || 0,
        earnings: cleanedBody.payslipStructure?.earnings || [],
        deductions: cleanedBody.payslipStructure?.deductions || [],
        additionalFields: cleanedBody.payslipStructure?.additionalFields || [],
        grossSalary: cleanedBody.payslipStructure?.grossSalary || 0,
      },
    };

    employeeData.payslipStructure = await updateComputedSalary(employeeData);

    const createdEmployee = await prisma.employee.create({ data: employeeData });
    const employee = await populateEmployee(createdEmployee);

    checkDocumentRequirements(createdEmployee).catch((error) => {
      console.error('Error in document requirement check:', error);
    });

    let performer = null;
    if (body.createdBy) {
      performer = await prisma.user.findUnique({ where: { id: body.createdBy } });
    }

    await logActivity({
      action: 'created',
      entity: 'Employee',
      entityId: employee.employeeId,
      description: `Created new employee: ${(employee.personalDetails as any)?.firstName} ${(employee.personalDetails as any)?.lastName} (${employee.employeeId})`,
      performedBy: {
        userId: employee.createdBy,
        name: performer?.name || 'Admin/User',
        email: performer?.email,
        role: performer?.role,
      },
      details: { employeeId: employee.employeeId },
      req,
    });

    res.status(201).json({ success: true, data: employee });
  } catch (error) {
    const err = error as Error;
    console.error('Error in POST /api/v1/admin/payroll/employees:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/employees/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);

    let rawEmployee = await prisma.employee.findUnique({ where: { id } });
    if (!rawEmployee) {
      const user = await prisma.user.findUnique({ where: { id } });
      if (user && user.employeeId) {
        rawEmployee = await prisma.employee.findUnique({ where: { employeeId: user.employeeId } });
      }
    }

    if (!rawEmployee) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const employee = await populateEmployee(rawEmployee);
    res.json(employee);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/employees/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const existingEmployee = await prisma.employee.findUnique({ where: { id } });
    if (!existingEmployee) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const existingPd = (existingEmployee.personalDetails as any) || {};
    const existingJd = (existingEmployee.jobDetails as any) || {};
    const existingAa = (existingEmployee.attendanceApproval as any) || {};
    const existingSd = (existingEmployee.salaryDetails as any) || {};

    if (body.personalDetails?.email && body.personalDetails.email !== existingPd.email) {
      const existingEmail = await prisma.employee.findFirst({
        where: {
          personalDetails: { path: ['email'], equals: body.personalDetails.email },
          id: { not: id },
        },
      });
      if (existingEmail) {
        res.status(400).json({ error: 'Email already exists' });
        return;
      }
    }

    const cleanedBody = cleanEmployeeIdFields(body);
    const updateData: any = {
      role: cleanedBody.role || existingEmployee.role || 'employee',
      password: cleanedBody.password ? await bcrypt.hash(cleanedBody.password, 10) : existingEmployee.password,
      isCompliant:
        cleanedBody.isCompliant !== undefined ? cleanedBody.isCompliant : existingEmployee.isCompliant,
      isTDSApplicable:
        cleanedBody.isTDSApplicable !== undefined
          ? cleanedBody.isTDSApplicable
          : existingEmployee.isTDSApplicable || false,
      taxRegime: cleanedBody.taxRegime || existingEmployee.taxRegime || 'new',
      personalDetails: {
        ...existingPd,
        ...(cleanedBody.personalDetails || {}),
        bloodGroup: cleanedBody.personalDetails?.bloodGroup || existingPd.bloodGroup || '',
        address:
          cleanedBody.personalDetails?.currentAddress ||
          cleanedBody.personalDetails?.address ||
          existingPd.address ||
          {},
        permanentAddress: cleanedBody.personalDetails?.permanentAddress || existingPd.permanentAddress || {},
        temporaryAddress: cleanedBody.personalDetails?.temporaryAddress || existingPd.temporaryAddress || {},
      },
      workingHr:
        cleanedBody.workingHr !== undefined
          ? parseFloat(cleanedBody.workingHr)
          : existingEmployee.workingHr || 9,
      otApplicable: cleanedBody.otApplicable || existingEmployee.otApplicable || 'no',
      esicApplicable: cleanedBody.esicApplicable || existingEmployee.esicApplicable || 'no',
      pfApplicable: cleanedBody.pfApplicable || existingEmployee.pfApplicable || 'no',
      pfType: cleanedBody.pfType || existingEmployee.pfType || 'restricted',
      probation: cleanedBody.probation || existingEmployee.probation || 'no',
      probationDuration:
        cleanedBody.probationDuration !== undefined
          ? parseFloat(cleanedBody.probationDuration)
          : existingEmployee.probationDuration || 0,
      isAttending: cleanedBody.isAttending || existingEmployee.isAttending || 'no',
      gratuityApplicable: cleanedBody.gratuityApplicable || existingEmployee.gratuityApplicable || 'no',
      createdBy: existingEmployee.createdBy || cleanedBody.updatedBy || cleanedBody.createdBy || null,
      updatedBy: cleanedBody.updatedBy || existingEmployee.updatedBy || null,
      jobDetails: {
        ...existingJd,
        ...(cleanedBody.jobDetails || {}),
        departmentId: cleanedBody.jobDetails?.departmentId || existingJd.departmentId || null,
        organizationId: cleanedBody.jobDetails?.organizationId || existingJd.organizationId || null,
        reportingManager: cleanedBody.jobDetails?.reportingManager || existingJd.reportingManager || null,
        employmentType: cleanedBody.jobDetails?.employmentType || existingJd.employmentType || 'Full-Time',
        teamLead:
          cleanedBody.jobDetails?.teamLead !== undefined ? cleanedBody.jobDetails.teamLead : existingJd.teamLead,
        supervisor:
          cleanedBody.jobDetails?.supervisor !== undefined
            ? cleanedBody.jobDetails.supervisor
            : existingJd.supervisor,
        workLocation: cleanedBody.jobDetails?.workLocation || existingJd.workLocation || '',
        employeeTypeId: cleanedBody.jobDetails?.employeeTypeId || existingJd.employeeTypeId || null,
        categoryId: cleanedBody.jobDetails?.categoryId || existingJd.categoryId || null,
        businessUnitId: cleanedBody.jobDetails?.businessUnitId || existingJd.businessUnitId || null,
        teamId: cleanedBody.jobDetails?.teamId || existingJd.teamId || null,
        costCenterId: cleanedBody.jobDetails?.costCenterId || existingJd.costCenterId || null,
        assignedOfficeId: cleanedBody.jobDetails?.assignedOfficeId || existingJd.assignedOfficeId || null,
        biometricDeviceId: cleanedBody.jobDetails?.biometricDeviceId || existingJd.biometricDeviceId || '',
      },
      attendanceApproval: {
        required: cleanedBody.attendanceApproval?.required || existingAa.required || 'no',
        shift1Supervisor: cleanedBody.attendanceApproval?.shift1Supervisor || existingAa.shift1Supervisor || null,
        shift2Supervisor: cleanedBody.attendanceApproval?.shift2Supervisor || existingAa.shift2Supervisor || null,
      },
      salaryDetails: {
        ...existingSd,
        ...(cleanedBody.salaryDetails || {}),
        bankAccount: {
          ...(existingSd.bankAccount || {}),
          ...(cleanedBody.salaryDetails?.bankAccount || {}),
          branchAddress:
            cleanedBody.salaryDetails?.bankAccount?.branchAddress || existingSd.bankAccount?.branchAddress || '',
        },
      },
      documents: cleanedBody.documents || existingEmployee.documents || [],
      status: cleanedBody.status || existingEmployee.status || 'Active',
      payslipStructure: cleanedBody.payslipStructure
        ? { ...cleanedBody.payslipStructure }
        : existingEmployee.payslipStructure,
    };

    updateData.payslipStructure = await updateComputedSalary({ ...existingEmployee, ...updateData });

    const updated = await prisma.employee.update({
      where: { id },
      data: updateData,
    });

    const employee = await populateEmployee(updated);

    let performer = null;
    if (body.updatedBy) {
      performer = await prisma.user.findUnique({ where: { id: body.updatedBy } });
    }

    await logActivity({
      action: 'updated',
      entity: 'Employee',
      entityId: employee.employeeId,
      description: `Updated employee: ${(employee.personalDetails as any)?.firstName} ${(employee.personalDetails as any)?.lastName} (${employee.employeeId})`,
      performedBy: {
        userId: body.updatedBy,
        name: performer?.name || 'Admin/User',
        email: performer?.email,
        role: performer?.role,
      },
      details: { updates: Object.keys(updateData) },
      req,
    });

    res.json(employee);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.patch('/employees/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    if (!body.status) {
      res.status(400).json({ error: 'Status is required' });
      return;
    }

    const existing = await prisma.employee.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const employee = await prisma.employee.update({
      where: { id },
      data: { status: body.status },
    });

    const pd = (employee.personalDetails as any) || {};
    await logActivity({
      action: 'updated',
      entity: 'Employee',
      entityId: employee.employeeId,
      description: `Updated employee status to ${body.status}: ${pd.firstName} ${pd.lastName}`,
      performedBy: { userId: body.updatedBy },
      details: { status: body.status },
      req,
    });

    res.json({ ...employee, _id: employee.id });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/employees/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const isPermanent = req.query.permanent === 'true';

    const existing = await prisma.employee.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    if (isPermanent) {
      const employee = await prisma.employee.delete({ where: { id } });
      const pd = (employee.personalDetails as any) || {};
      await logActivity({
        action: 'deleted',
        entity: 'Employee',
        entityId: employee.employeeId,
        description: `Permanently deleted employee: ${pd.firstName} ${pd.lastName} (${employee.employeeId})`,
        req,
      });

      res.json({ message: 'Employee permanently deleted successfully', id: employee.id });
      return;
    }

    const employee = await prisma.employee.update({
      where: { id },
      data: { status: 'Inactive' },
    });
    const pd = (employee.personalDetails as any) || {};

    await logActivity({
      action: 'deleted',
      entity: 'Employee',
      entityId: employee.employeeId,
      description: `Soft deleted employee (Inactive): ${pd.firstName} ${pd.lastName} (${employee.employeeId})`,
      req,
    });

    res.json({
      message: 'Employee status changed to Inactive successfully',
      employeeId: employee.employeeId,
      name: `${pd.firstName} ${pd.lastName}`,
      status: employee.status,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/employees/:id/lifecycle', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { action, effectiveDate, reason, comments, updatedBy, ...details } = req.body;

    if (!action || !effectiveDate) {
      res.status(400).json({ error: 'Action and Effective Date are required' });
      return;
    }

    const employee = await prisma.employee.findUnique({ where: { id } });
    if (!employee) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const existingJd = (employee.jobDetails as any) || {};
    const existingPs = (employee.payslipStructure as any) || {};

    const previousDetails = {
      designation: existingJd.designation,
      departmentId: existingJd.departmentId,
      businessUnitId: existingJd.businessUnitId,
      reportingManager: existingJd.reportingManager,
      salary: existingPs.grossSalary,
    };

    const jobDetails = { ...existingJd };
    let payslipStructure = employee.payslipStructure;
    let statusUpdate = employee.status;

    switch (action) {
      case 'Promotion':
        if (details.designation) jobDetails.designation = details.designation;
        if (details.grossSalary) {
          payslipStructure = {
            ...existingPs,
            grossSalary: details.grossSalary,
          };
        }
        break;
      case 'Transfer':
        if (details.departmentId) jobDetails.departmentId = details.departmentId;
        if (details.businessUnitId) jobDetails.businessUnitId = details.businessUnitId;
        if (details.teamId) jobDetails.teamId = details.teamId;
        if (details.workLocation) jobDetails.workLocation = details.workLocation;
        if (details.reportingManager) jobDetails.reportingManager = details.reportingManager;
        break;
      case 'Exit':
        statusUpdate = 'Terminated';
        break;
      default:
        res.status(400).json({ error: 'Invalid lifecycle action' });
        return;
    }

    const updatedEmployee = await prisma.employee.update({
      where: { id },
      data: {
        jobDetails,
        payslipStructure: payslipStructure ?? undefined,
        status: statusUpdate,
        updatedBy: updatedBy || null,
      },
    });

    const updatedJd = (updatedEmployee.jobDetails as any) || {};
    const updatedPs = (updatedEmployee.payslipStructure as any) || {};

    const newDetails = {
      designation: updatedJd.designation,
      departmentId: updatedJd.departmentId,
      businessUnitId: updatedJd.businessUnitId,
      reportingManager: updatedJd.reportingManager,
      salary: updatedPs.grossSalary,
    };

    const history = await prisma.employmentHistory.create({
      data: {
        employeeId: id,
        action,
        effectiveDate: new Date(effectiveDate),
        previousDetails,
        newDetails,
        reason: reason || null,
        comments: comments || null,
        updatedBy: updatedBy || null,
      },
    });

    const pd = (employee.personalDetails as any) || {};
    await logActivity({
      action: 'lifecycle_event',
      entity: 'Employee',
      entityId: employee.employeeId,
      description: `${action} processed for employee: ${pd.firstName} ${pd.lastName} (${employee.employeeId})`,
      performedBy: { userId: updatedBy },
      details: { action, historyId: history.id },
      req,
    });

    res.json({
      message: `${action} processed successfully`,
      employee: { ...updatedEmployee, _id: updatedEmployee.id },
      history: { ...history, _id: history.id },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Lifecycle POST error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/employees/:id/lifecycle', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);

    const rawHistory = await prisma.employmentHistory.findMany({
      where: { employeeId: id },
      orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }],
    });

    const deptIds = new Set<string>();
    const userIds = new Set<string>();
    rawHistory.forEach((h) => {
      const prev = (h.previousDetails as any) || {};
      const next = (h.newDetails as any) || {};
      if (prev.departmentId) deptIds.add(prev.departmentId);
      if (next.departmentId) deptIds.add(next.departmentId);
      if (h.updatedBy) userIds.add(h.updatedBy);
    });

    const [depts, users] = await Promise.all([
      deptIds.size
        ? prisma.department.findMany({
            where: { id: { in: [...deptIds] } },
            select: { id: true, departmentName: true },
          })
        : [],
      userIds.size
        ? prisma.user.findMany({
            where: { id: { in: [...userIds] } },
            select: { id: true, name: true },
          })
        : [],
    ]);

    const deptMap = new Map(depts.map((d) => [d.id, { _id: d.id, id: d.id, departmentName: d.departmentName }]));
    const userMap = new Map(users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name }]));

    const history = rawHistory.map((h) => {
      const prev = (h.previousDetails as any) || null;
      const next = (h.newDetails as any) || null;
      return {
        ...h,
        _id: h.id,
        previousDetails: prev
          ? {
              ...prev,
              departmentId: deptMap.get(prev.departmentId) || prev.departmentId,
            }
          : prev,
        newDetails: next
          ? {
              ...next,
              departmentId: deptMap.get(next.departmentId) || next.departmentId,
            }
          : next,
        updatedBy: h.updatedBy ? userMap.get(h.updatedBy) || h.updatedBy : null,
      };
    });

    res.json(history);
  } catch (error) {
    const err = error as Error;
    console.error('Lifecycle GET error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// VARIABLE INPUT & INVESTMENTS
// ==========================================

router.get('/input/variable', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const runId = req.query.runId ? String(req.query.runId) : null;
    if (!runId) {
      res.status(400).json({ error: 'Run ID is required' });
      return;
    }

    const run = await prisma.payrollRun.findUnique({ where: { id: runId } });
    if (!run) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }

    const allOrgEmployees = await prisma.employee.findMany({
      where: {
        status: 'Active',
        jobDetails: { path: ['organizationId'], equals: run.organizationId },
      },
      select: {
        id: true,
        employeeId: true,
        personalDetails: true,
        variablePayStructure: true,
      },
    });

    const employees = allOrgEmployees.filter(
      (e) => Array.isArray(e.variablePayStructure) && e.variablePayStructure.length > 0
    );

    const [inputs, components] = await Promise.all([
      prisma.payrollVariableInput.findMany({
        where: { month: run.month, year: run.year },
      }),
      prisma.variablePayConfig.findMany(),
    ]);

    const inputMap: Record<string, Record<string, any>> = {};
    inputs.forEach((input) => {
      if (!inputMap[input.employeeId]) inputMap[input.employeeId] = {};
      inputMap[input.employeeId][input.componentId] = input;
    });

    const componentMap: Record<string, any> = {};
    components.forEach((c) => {
      componentMap[c.id] = c;
    });

    const data = employees.map((emp) => {
      const pd = (emp.personalDetails as any) || {};
      const vps = (emp.variablePayStructure as any[]) || [];
      const structure = vps.map((item) => {
        const component = componentMap[item.componentId];
        const existingInput = inputMap[emp.id]?.[item.componentId];
        return {
          componentId: item.componentId,
          componentName: component?.name || 'Unknown',
          targetAmount: item.targetAmount,
          frequency: item.frequency,
          achievementPercentage: existingInput ? existingInput.achievementPercentage : 100,
          payoutAmount: existingInput ? existingInput.payoutAmount : item.targetAmount,
        };
      });

      return {
        employeeId: emp.id,
        name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
        code: pd.employeeCode || emp.employeeId,
        structure,
      };
    });

    res.json(data);
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching variable pay inputs:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/input/variable', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { runId, inputs } = req.body;
    if (!runId || !Array.isArray(inputs)) {
      res.status(400).json({ error: 'Invalid data' });
      return;
    }

    const run = await prisma.payrollRun.findUnique({ where: { id: runId } });
    if (!run) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }

    if (inputs.length > 0) {
      await prisma.$transaction(
        inputs.map((input: any) =>
          prisma.payrollVariableInput.upsert({
            where: {
              employeeId_componentId_month_year: {
                employeeId: input.employeeId,
                componentId: input.componentId,
                month: run.month,
                year: run.year,
              },
            },
            update: {
              achievementPercentage: input.achievementPercentage,
              payoutAmount: input.payoutAmount,
            },
            create: {
              employeeId: input.employeeId,
              componentId: input.componentId,
              month: run.month,
              year: run.year,
              targetAmount: input.targetAmount || 0,
              achievementPercentage: input.achievementPercentage,
              payoutAmount: input.payoutAmount,
            },
          })
        )
      );
    }

    res.json({ message: 'Variable pay inputs saved successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Error saving variable pay inputs:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/investments', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const financialYear = req.query.financialYear ? String(req.query.financialYear) : '2025-26';
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : null;

    const where: any = { financialYear };
    let allowedEmpIds: string[] | null = null;

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId ?? undefined } },
        select: { id: true },
      });
      allowedEmpIds = orgEmployees.map((e) => e.id);
      where.employeeId = { in: allowedEmpIds };
    } else if (authUser.role === 'employee') {
      where.employeeId = authUser.id;
    } else if (authUser.role === 'super_admin' && organizationId) {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: organizationId } },
        select: { id: true },
      });
      allowedEmpIds = orgEmployees.map((e) => e.id);
      where.employeeId = { in: allowedEmpIds };
    }

    if (employeeId) {
      if (allowedEmpIds !== null) {
        where.employeeId = allowedEmpIds.includes(employeeId) ? employeeId : { in: [] };
      } else if (typeof where.employeeId === 'string' && where.employeeId !== employeeId) {
        where.employeeId = { in: [] };
      } else {
        where.employeeId = employeeId;
      }
    }

    if (!employeeId && authUser.role !== 'super_admin' && !authUser.organizationId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!employeeId && (authUser.role === 'admin' || authUser.role === 'super_admin')) {
      const rawDeclarations = await prisma.investmentDeclaration.findMany({ where });
      const empIds = [...new Set(rawDeclarations.map((d) => d.employeeId).filter(Boolean))] as string[];
      const emps = empIds.length
        ? await prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, employeeId: true, personalDetails: true },
          })
        : [];
      const empMap = new Map(
        emps.map((e) => {
          const pd = (e.personalDetails as any) || {};
          return [
            e.id,
            {
              _id: e.id,
              id: e.id,
              employeeId: e.employeeId,
              personalDetails: { firstName: pd.firstName, lastName: pd.lastName },
            },
          ];
        })
      );
      const declarations = rawDeclarations.map((d) => ({
        ...d,
        _id: d.id,
        employeeId: empMap.get(d.employeeId) || d.employeeId,
      }));
      res.json(declarations);
      return;
    }

    const declaration = await prisma.investmentDeclaration.findFirst({ where });

    if (!declaration && employeeId) {
      res.json({
        employeeId,
        financialYear,
        status: 'Draft',
        sections: {
          section80C: { ppf: 0, elss: 0, lic: 0, nsc: 0, others: 0, total: 0 },
          section80D: { mediclaimSelf: 0, mediclaimParents: 0, total: 0 },
          hra: { annualRent: 0, landlordPan: '', city: 'Non-Metro' },
          otherDeductions: { standardDeduction: 50000, professionalTax: 0, others: 0 },
        },
      });
      return;
    }

    res.json(declaration ? { ...declaration, _id: declaration.id } : null);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/investments', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;
    const { employeeId, financialYear, sections, actualSubmissions, status, remark, remarks } = body;

    if (!employeeId || !financialYear) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const jd = (employee.jobDetails as any) || {};
    if (authUser.role === 'admin' && jd.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    } else if (authUser.role === 'employee' && authUser.id !== employeeId.toString()) {
      res.status(403).json({ error: 'Forbidden: You can only submit your own declaration' });
      return;
    }

    if (sections) {
      if (sections.section80C) {
        const s = sections.section80C;
        sections.section80C.total =
          (s.ppf || 0) + (s.elss || 0) + (s.lic || 0) + (s.nsc || 0) + (s.others || 0);
      }
      if (sections.section80D) {
        const s = sections.section80D;
        sections.section80D.total = (s.mediclaimSelf || 0) + (s.mediclaimParents || 0);
      }
    }

    const updateData: any = {
      status: body.submit ? 'Pending' : status || 'Draft',
    };

    if (sections !== undefined) updateData.sections = sections;
    if (actualSubmissions !== undefined) updateData.actualSubmissions = actualSubmissions;
    if (remarks !== undefined || remark !== undefined) updateData.remarks = remarks ?? remark;

    const declaration = await prisma.investmentDeclaration.upsert({
      where: {
        employeeId_financialYear: { employeeId, financialYear },
      },
      update: updateData,
      create: {
        employeeId,
        financialYear,
        ...updateData,
      },
    });

    await logActivity({
      action: body.submit ? 'submitted' : 'saved_draft',
      entity: 'InvestmentDeclaration',
      entityId: declaration.id,
      description: `${body.submit ? 'Submitted' : 'Saved draft'} investment declaration for FY ${financialYear}`,
      performedBy: { userId: authUser.id },
      req,
    });

    res.status(201).json({ ...declaration, _id: declaration.id });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// LEAVE APPLICATIONS & LEAVES
// ==========================================

router.get('/leave-applications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const managerId = req.query.managerId ? String(req.query.managerId) : null;

    const where: any = {};
    let managerFilterCtx: { managerEmpId: string; managedSet: Set<string> } | null = null;

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId ?? undefined } },
        select: { id: true },
      });
      where.employee = { in: orgEmployees.map((e) => e.id) };
    } else if (managerId) {
      let managerEmployee = await prisma.employee.findUnique({ where: { id: managerId } });
      if (!managerEmployee) {
        const userRecord = await prisma.user.findUnique({ where: { id: managerId } });
        if (userRecord && userRecord.employeeId) {
          managerEmployee = await prisma.employee.findUnique({
            where: { employeeId: userRecord.employeeId },
          });
        }
      }

      if (managerEmployee) {
        const managedEmployees = await prisma.employee.findMany({
          where: { jobDetails: { path: ['reportingManager'], equals: managerEmployee.id } },
          select: { id: true },
        });
        managerFilterCtx = {
          managerEmpId: managerEmployee.id,
          managedSet: new Set(managedEmployees.map((e) => e.id)),
        };
      } else {
        res.json({ applications: [] });
        return;
      }
    } else if (authUser.role === 'employee') {
      where.employee = authUser.id;
    }

    if (employeeId && authUser.role !== 'employee') where.employee = employeeId;
    if (status) where.status = status;

    let rawApps = await prisma.leaveApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    if (managerFilterCtx) {
      const ctx = managerFilterCtx;
      rawApps = rawApps.filter(
        (a) =>
          ctx.managedSet.has(a.employee) ||
          a.finalApproverId === ctx.managerEmpId ||
          (Array.isArray(a.approvalChain) &&
            a.approvalChain.some((s: any) => s?.approverId === ctx.managerEmpId))
      );
    }

    const empIds = [...new Set(rawApps.map((a) => a.employee).filter(Boolean))] as string[];
    const approverIds = [...new Set(rawApps.map((a) => a.approvedBy).filter(Boolean))] as string[];

    const [emps, users] = await Promise.all([
      empIds.length
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, employeeId: true, personalDetails: true },
          })
        : [],
      approverIds.length
        ? prisma.user.findMany({
            where: { id: { in: approverIds } },
            select: { id: true, name: true, email: true },
          })
        : [],
    ]);

    const empMap = new Map(
      emps.map((e) => [e.id, { _id: e.id, id: e.id, employeeId: e.employeeId, personalDetails: e.personalDetails }])
    );
    const userMap = new Map(users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name, email: u.email }]));

    const applications = rawApps.map((a) => ({
      ...a,
      _id: a.id,
      employee: empMap.get(a.employee) || a.employee,
      approvedBy: a.approvedBy ? userMap.get(a.approvedBy) || a.approvedBy : null,
    }));

    res.json({ applications });
  } catch (error) {
    const err = error as Error;
    console.error('Error in GET /leave-applications:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/leave-applications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const {
      employeeId,
      leaveType,
      startDate,
      endDate,
      reason,
      contactNumber,
      addressDuringLeave,
      isAdvanceLeave,
      attachments,
    } = req.body;

    if (!employeeId || !leaveType || !startDate || !endDate || !reason) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const calcResult = await calculateEffectiveLeaveDays(employeeId, startDate, endDate);
    const actualLeaveDays = calcResult.totalEffectiveDays;

    const application = await prisma.leaveApplication.create({
      data: {
        employee: employeeId,
        leaveType,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        totalDays: actualLeaveDays,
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
    const jd = (employee?.jobDetails as any) || {};

    await logActivity({
      action: 'created',
      entity: 'LeaveApplication',
      entityId: application.id,
      description: `New leave application from ${pd.firstName || 'Employee'} (${actualLeaveDays} days)`,
      performedBy: { userId: authUser.id },
      req,
    });

    const emailPromises: Promise<any>[] = [];
    const hrAdmins = await prisma.user.findMany({ where: { role: 'admin', isActive: true } });
    const hrEmails = hrAdmins.map((admin) => admin.email).filter(Boolean);

    const emailContent = `
      <h2>New Leave Application Pending</h2>
      <p><strong>Employee:</strong> ${pd.firstName} ${pd.lastName}</p>
      <p><strong>Type:</strong> ${leaveType}</p>
      <p><strong>Dates:</strong> ${new Date(startDate).toDateString()} to ${new Date(endDate).toDateString()}</p>
      <p><strong>Deductible Days:</strong> ${actualLeaveDays}</p>
      <p><strong>Reason:</strong> ${reason}</p>
      <br/>
      <p>Please log in to the portal to review and approve.</p>
    `;

    if (hrEmails.length > 0) {
      emailPromises.push(
        sendEmail({
          to: hrEmails.join(','),
          subject: 'Leave Application Pending Approval',
          html: emailContent,
        })
      );
    }

    const reportingManagerId = jd.reportingManager;
    if (reportingManagerId) {
      const reportingManagerEmp = await prisma.employee.findUnique({
        where: { id: reportingManagerId },
        select: { employeeId: true },
      });
      const managerUser = await prisma.user.findFirst({
        where: {
          OR: [
            { employeeId: reportingManagerId },
            ...(reportingManagerEmp?.employeeId ? [{ employeeId: reportingManagerEmp.employeeId }] : []),
          ],
        },
      });
      if (managerUser && managerUser.email) {
        emailPromises.push(
          sendEmail({
            to: managerUser.email,
            subject: "Action Required: Your Team Member's Leave Request",
            html: emailContent,
          })
        );
      }
    }

    Promise.allSettled(emailPromises);

    res.status(201).json({ success: true, application: { ...application, _id: application.id } });
  } catch (error) {
    const err = error as Error;
    console.error('Error in POST /leave-applications:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/leave-applications/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const application = await prisma.leaveApplication.findUnique({ where: { id } });

    if (!application) {
      res.status(404).json({ error: 'Application not found' });
      return;
    }

    const [emp, approver] = await Promise.all([
      application.employee
        ? prisma.employee.findUnique({
            where: { id: application.employee },
            select: { id: true, employeeId: true, personalDetails: true },
          })
        : null,
      application.approvedBy
        ? prisma.user.findUnique({
            where: { id: application.approvedBy },
            select: { id: true, name: true, email: true },
          })
        : null,
    ]);

    res.json({
      ...application,
      _id: application.id,
      employee: emp
        ? { _id: emp.id, id: emp.id, employeeId: emp.employeeId, personalDetails: emp.personalDetails }
        : application.employee,
      approvedBy: approver
        ? { _id: approver.id, id: approver.id, name: approver.name, email: approver.email }
        : application.approvedBy,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/leave-applications/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { status, rejectionReason, approvedBy } = req.body;

    if (!status || !['Approved', 'Rejected'].includes(status)) {
      res.status(400).json({ error: 'Invalid status' });
      return;
    }

    const application = await prisma.leaveApplication.findUnique({ where: { id } });
    if (!application) {
      res.status(404).json({ error: 'Application not found' });
      return;
    }

    const emp = application.employee
      ? await prisma.employee.findUnique({
          where: { id: application.employee },
          select: { id: true, personalDetails: true },
        })
      : null;

    const approverUser = approvedBy ? await prisma.user.findUnique({ where: { id: approvedBy } }) : null;
    const approverEmployee = approvedBy
      ? await prisma.employee.findFirst({
          where: {
            OR: [
              { id: approvedBy },
              ...(approverUser?.employeeId ? [{ employeeId: approverUser.employeeId }] : []),
            ],
          },
        })
      : null;

    let isFinalAuthority = approverUser?.role === 'admin' || approverUser?.role === 'super_admin';
    const approvalChain = Array.isArray(application.approvalChain) ? [...application.approvalChain] : [];

    if (approvalChain.length > 0) {
      const stageIndex = approvalChain.findIndex(
        (stage: any) => stage?.approverId?.toString() === approverEmployee?.id?.toString()
      );

      if (stageIndex !== -1) {
        approvalChain[stageIndex] = {
          ...(approvalChain[stageIndex] as any),
          status,
          updatedAt: new Date(),
          remarks: rejectionReason || 'Action taken',
        };

        if (
          application.finalApproverId &&
          application.finalApproverId.toString() === approverEmployee?.id?.toString()
        ) {
          isFinalAuthority = true;
        }
      }
    } else {
      isFinalAuthority = true;
    }

    const updateData: any = { approvalChain };
    if (isFinalAuthority) {
      updateData.status = status;
      updateData.approvedBy = approvedBy || null;
      updateData.approvedAt = new Date();
      if (status === 'Rejected') {
        updateData.rejectionReason = rejectionReason || null;
      }
    }

    const updated = await prisma.leaveApplication.update({
      where: { id },
      data: updateData,
    });

    if (updated.status === 'Approved' && isFinalAuthority) {
      try {
        await syncLeaveApplicationToPayroll(updated.id);
      } catch (syncErr) {
        console.error('CRITICAL: Failed to sync approved leave to Payroll model:', syncErr);
      }
    }

    const pd = (emp?.personalDetails as any) || {};
    await logActivity({
      action: status.toLowerCase(),
      entity: 'LeaveApplication',
      entityId: updated.id,
      description: `Leave application for ${pd.firstName || 'Employee'} was ${status.toLowerCase()}`,
      performedBy: {
        userId: approvedBy,
        name: approverUser?.name || 'Admin',
      },
      details: { rejectionReason },
      req,
    });

    res.json({
      ...updated,
      _id: updated.id,
      employee: emp
        ? { _id: emp.id, id: emp.id, personalDetails: emp.personalDetails }
        : updated.employee,
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error in PUT /leave-applications/:id:', err);
    res.status(500).json({ error: err.message });
  }
});

// Leaves helpers
function calculateLeaveSummary(leaves: any[] = []) {
  let totalDays = 0;
  let paidLeaves = 0;
  let unpaidLeaves = 0;
  let halfDayPaidLeaves = 0;
  let halfDayUnpaidLeaves = 0;

  for (const leave of leaves) {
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
  }

  return { totalDays, paidLeaves, unpaidLeaves, halfDayPaidLeaves, halfDayUnpaidLeaves };
}

async function updateAnnualBalanceForEmployeeYear(employeeId: string, year: number) {
  const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
  const jd = (employee?.jobDetails as any) || {};
  const ps = (employee?.payslipStructure as any) || {};
  const orgId = jd.organizationId || null;
  let totalEntitled = 0;

  if (orgId) {
    const config = await prisma.payrollConfig.findFirst({ where: { company: orgId } });
    totalEntitled = config?.annualPaidLeaveQuota || ps.totalLeaveEntitled || 0;
  } else {
    totalEntitled = ps.totalLeaveEntitled || 0;
  }

  const allYearLeaves = await prisma.leave.findMany({ where: { employeeId, year } });
  for (const monthRecord of allYearLeaves) {
    const recSummary = (monthRecord.summary as any) || {};
    const thisMonthPaidUsed = (recSummary.paidLeaves || 0) + (recSummary.halfDayPaidLeaves || 0) * 0.5;
    await prisma.leave.update({
      where: { id: monthRecord.id },
      data: {
        annualLeaveBalance: {
          totalEntitled,
          used: thisMonthPaidUsed,
          remaining: totalEntitled - thisMonthPaidUsed,
          balanceAtMonthStart: totalEntitled,
          thisMonthUnpaid: (recSummary.unpaidLeaves || 0) + (recSummary.halfDayUnpaidLeaves || 0) * 0.5,
        },
      },
    });
  }
}

async function populateLeaves(rawLeaves: any[]) {
  if (!rawLeaves.length) return [];
  const empIds = [...new Set(rawLeaves.map((l) => l.employeeId).filter(Boolean))] as string[];
  const orgIds = [...new Set(rawLeaves.map((l) => l.organizationId).filter(Boolean))] as string[];

  const [emps, orgs] = await Promise.all([
    empIds.length
      ? prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, employeeId: true, personalDetails: true, status: true, jobDetails: true },
        })
      : [],
    orgIds.length
      ? prisma.organization.findMany({
          where: { id: { in: orgIds } },
          select: { id: true, name: true },
        })
      : [],
  ]);

  const empMap = new Map(
    emps.map((e) => [
      e.id,
      {
        _id: e.id,
        id: e.id,
        employeeId: e.employeeId,
        personalDetails: e.personalDetails,
        status: e.status,
        jobDetails: e.jobDetails,
      },
    ])
  );
  const orgMap = new Map(orgs.map((o) => [o.id, { _id: o.id, id: o.id, name: o.name }]));

  return rawLeaves.map((l) => ({
    ...l,
    _id: l.id,
    employeeId: empMap.get(l.employeeId) || l.employeeId,
    organizationId: l.organizationId ? orgMap.get(l.organizationId) || l.organizationId : null,
  }));
}

router.get('/leaves', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : null;
    const organizationType = req.query.organizationType ? String(req.query.organizationType) : null;
    const month = req.query.month ? String(req.query.month) : null;
    const year = req.query.year ? String(req.query.year) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const search = req.query.search ? String(req.query.search) : null;
    const supervisorUserId = req.query.supervisorUserId ? String(req.query.supervisorUserId) : null;
    const skip = (page - 1) * limit;

    const where: any = {};

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId ?? undefined } },
        select: { id: true },
      });
      where.employeeId = { in: orgEmployees.map((e) => e.id) };
    } else if (authUser.role === 'employee') {
      where.employeeId = authUser.id;
    }

    let supervisorAllowedIds: string[] | null = null;
    if (supervisorUserId && supervisorUserId !== 'undefined') {
      let supervisorEmployeeId: string | null = null;
      const supervisorUser = await prisma.user.findUnique({ where: { id: supervisorUserId } }).catch(() => null);
      if (supervisorUser?.employeeId) supervisorEmployeeId = supervisorUser.employeeId;

      let supervisorEmployee = null;
      if (supervisorEmployeeId) {
        supervisorEmployee = await prisma.employee.findUnique({
          where: { employeeId: supervisorEmployeeId },
        });
      } else {
        supervisorEmployee = await prisma.employee
          .findUnique({ where: { id: supervisorUserId } })
          .catch(() => null);
      }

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
        supervisorAllowedIds = supervisees.map((s) => s.id);
      } else {
        supervisorAllowedIds = [];
      }
    }

    if (employeeId) {
      if (supervisorAllowedIds !== null) {
        where.employeeId = supervisorAllowedIds.includes(employeeId) ? employeeId : { in: [] };
      } else {
        where.employeeId = employeeId;
      }
    } else if (supervisorAllowedIds !== null) {
      where.employeeId = { in: supervisorAllowedIds };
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

    let leaves = await populateLeaves(rawLeaves);

    if (leaves.length > 0) {
      if (req.query.employeeId || req.query.query) {
        const distinctEmployeeIds = [...new Set(rawLeaves.map((l) => l.employeeId).filter(Boolean))] as string[];
        for (const empId of distinctEmployeeIds) {
          const app = await prisma.leaveApplication.findFirst({
            where: { employee: empId, status: { equals: 'approved', mode: 'insensitive' } },
          });
          if (app) {
            await syncLeaveApplicationToPayroll(app.id);
          }
        }
        const refreshedRaw = await prisma.leave.findMany({ where });
        leaves = await populateLeaves(refreshedRaw);
        res.json({ leaves, total, page, limit });
        return;
      } else {
        const distinctEmployeeIds = [...new Set(rawLeaves.map((l) => l.employeeId).filter(Boolean))].slice(0, 5);
        distinctEmployeeIds.forEach((empId) => {
          prisma.leaveApplication
            .findFirst({ where: { employee: empId, status: { equals: 'approved', mode: 'insensitive' } } })
            .then((app) => {
              if (app) syncLeaveApplicationToPayroll(app.id).catch((e) => console.error('Sync Error:', e));
            });
        });
      }
    }

    res.json({
      leaves,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error in GET /leaves:', err);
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

    const jd = (employee.jobDetails as any) || {};
    const pd = (employee.personalDetails as any) || {};

    if (authUser.role === 'admin') {
      const empOrgId = jd.organizationId?.toString();
      if (empOrgId !== authUser.organizationId) {
        res.status(403).json({
          error: 'Forbidden: Cannot apply leave for employee in another organization',
        });
        return;
      }
    }

    const parsedMonth = parseInt(month, 10);
    const parsedYear = parseInt(year, 10);

    const existingLeave = await prisma.leave.findUnique({
      where: {
        employeeId_month_year: {
          employeeId,
          month: parsedMonth,
          year: parsedYear,
        },
      },
    });

    if (existingLeave) {
      res.status(409).json({
        error:
          'A leave record already exists for this employee in this month. Please use the edit function to modify it.',
        existingRecordId: existingLeave.id,
      });
      return;
    }

    const leavesList = leaves || [];
    const summary = calculateLeaveSummary(leavesList);

    const leaveRecord = await prisma.leave.create({
      data: {
        employeeId,
        employeeCode: employee.employeeId,
        employeeName: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
        organizationId: jd.organizationId || null,
        organizationType: 'Company',
        department: jd.departmentId?.toString() || 'Unknown',
        month: parsedMonth,
        year: parsedYear,
        leaves: leavesList,
        summary,
        notes: notes || '',
        status,
        createdBy: createdBy || null,
        updatedBy: updatedBy || null,
      },
    });

    const hasUnpaidLeaves = leavesList.some(
      (leave: any) => leave.leaveType === 'Unpaid' || leave.leaveType === 'Half-Day Unpaid'
    );

    if (hasUnpaidLeaves || status === 'Approved') {
      await updateAnnualBalanceForEmployeeYear(employeeId, parsedYear);
    }

    const refreshed = await prisma.leave.findUnique({ where: { id: leaveRecord.id } });
    const [populated] = await populateLeaves(refreshed ? [refreshed] : []);

    await logActivity({
      action: 'created',
      entity: 'Leave',
      entityId: leaveRecord.id,
      description: `Applied leave for ${leaveRecord.employeeName} (${getMonthName(parsedMonth)} ${parsedYear})`,
      performedBy: { userId: createdBy, name: 'Admin/User' },
      details: { employeeId, month: parsedMonth, year: parsedYear, totalDays: leavesList.length },
      req,
    });

    res.status(201).json(populated);
  } catch (error) {
    const err = error as Error;
    console.error('Error in POST /leaves:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/leaves/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawLeave = await prisma.leave.findUnique({ where: { id } });

    if (!rawLeave) {
      res.status(404).json({ error: 'Leave record not found' });
      return;
    }

    const [leave] = await populateLeaves([rawLeave]);
    res.json(leave);
  } catch (error) {
    const err = error as Error;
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

    const leavesList = body.leaves !== undefined ? body.leaves : (existing.leaves as any[]) || [];
    const summary = calculateLeaveSummary(leavesList);

    const updateData: any = {
      leaves: leavesList,
      summary,
    };
    if (body.notes !== undefined) updateData.notes = body.notes;
    if (body.status) updateData.status = body.status;
    if (body.updatedBy) updateData.updatedBy = body.updatedBy;

    await prisma.leave.update({
      where: { id },
      data: updateData,
    });

    const hasUnpaidLeaves =
      Array.isArray(leavesList) &&
      leavesList.some((l: any) => l.leaveType === 'Unpaid' || l.leaveType === 'Half-Day Unpaid');

    if (hasUnpaidLeaves || body.status === 'Approved') {
      await updateAnnualBalanceForEmployeeYear(existing.employeeId, existing.year);
    }

    const refreshed = await prisma.leave.findUnique({ where: { id } });
    const [leave] = await populateLeaves(refreshed ? [refreshed] : []);

    res.json(leave);
  } catch (error) {
    const err = error as Error;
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

    const { employeeId, year } = leave;
    await prisma.leave.delete({ where: { id } });
    await updateAnnualBalanceForEmployeeYear(employeeId, year);

    res.json({ message: 'Leave record deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// LOANS
// ==========================================

router.get('/loans', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const where: any = {};
    const status = req.query.status ? String(req.query.status) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;

    if (user.role === 'admin' || user.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: user.organizationId ?? undefined } },
        select: { id: true },
      });
      where.employee = { in: orgEmployees.map((e) => e.id) };
    } else if (user.role === 'employee') {
      where.employee = user.id;
    }

    if (status) where.status = status;
    if (employeeId && user.role !== 'employee') where.employee = employeeId;

    const rawLoans = await prisma.loan.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    const empIds = [...new Set(rawLoans.map((l) => l.employee).filter(Boolean))] as string[];
    const approverIds = [...new Set(rawLoans.map((l) => l.approvedBy).filter(Boolean))] as string[];
    const allUserIds = [...new Set([...empIds, ...approverIds])];

    const [emps, users] = await Promise.all([
      empIds.length
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true },
          })
        : [],
      allUserIds.length
        ? prisma.user.findMany({
            where: { id: { in: allUserIds } },
            select: { id: true, name: true, email: true },
          })
        : [],
    ]);

    const empMap = new Map(emps.map((e) => [e.id, e]));
    const userMap = new Map(users.map((u) => [u.id, u]));

    const formattedLoans = rawLoans.map((loan) => {
      const emp: any = empMap.get(loan.employee) || userMap.get(loan.employee);

      let employeeObj: any = { _id: null, name: 'Unknown', email: '' };
      if (emp) {
        if (emp.personalDetails) {
          const name =
            `${emp.personalDetails.firstName || ''} ${emp.personalDetails.lastName || ''}`.trim() || 'Unknown';
          employeeObj = {
            _id: emp.id,
            id: emp.id,
            name,
            email: emp.personalDetails.email || '',
          };
        } else {
          employeeObj = {
            _id: emp.id,
            id: emp.id,
            name: emp.name || 'Unknown',
            email: emp.email || '',
          };
        }
      }

      const approver = loan.approvedBy ? userMap.get(loan.approvedBy) : null;

      return {
        ...loan,
        _id: loan.id,
        employee: employeeObj,
        approvedBy: approver ? { _id: approver.id, id: approver.id, name: approver.name } : loan.approvedBy,
      };
    });

    res.json({ loans: formattedLoans });
  } catch (error) {
    console.error('Error fetching loans:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

router.post('/loans', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const { amount, reason, type, installments, employeeId } = req.body;

    if (!amount || !reason || amount <= 0) {
      res.status(400).json({ message: 'Invalid input' });
      return;
    }

    let targetEmployeeId = user.id;
    let onModel = user.role === 'employee' ? 'Employee' : 'User';

    if ((user.role === 'admin' || user.role === 'super_admin') && employeeId) {
      const targetEmployee = await prisma.employee.findUnique({ where: { id: employeeId } });
      if (!targetEmployee) {
        res.status(404).json({ message: 'Employee not found' });
        return;
      }
      const jd = (targetEmployee.jobDetails as any) || {};
      if (user.role === 'admin' && jd.organizationId?.toString() !== user.organizationId) {
        res.status(403).json({ message: 'Forbidden: Employee not in your organization' });
        return;
      }
      targetEmployeeId = employeeId;
      onModel = 'Employee';
    }

    const newLoan = await prisma.loan.create({
      data: {
        employee: targetEmployeeId,
        onModel,
        amount: parseFloat(amount),
        reason,
        type: type || 'Advance',
        installments: parseInt(installments, 10) || 1,
        status: 'Pending',
      },
    });

    res.json({ message: 'Loan requested successfully', loan: { ...newLoan, _id: newLoan.id } });
  } catch (error) {
    console.error('Error creating loan:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

router.put('/loans/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const { status, rejectionReason } = req.body;

    const existingLoan = await prisma.loan.findUnique({ where: { id } });
    if (!existingLoan) {
      res.status(404).json({ message: 'Loan not found' });
      return;
    }

    if (authUser.role === 'admin') {
      const emp = await prisma.employee.findUnique({
        where: { id: existingLoan.employee },
        select: { jobDetails: true },
      });
      if ((emp?.jobDetails as any)?.organizationId?.toString() !== authUser.organizationId) {
        res.status(403).json({ message: 'Forbidden' });
        return;
      }
    }

    const updateData: any = {};
    if (authUser.role === 'admin' || authUser.role === 'super_admin') {
      if (status) {
        updateData.status = status;
        if (status === 'Approved') {
          updateData.approvedBy = authUser.id;
          updateData.approvalDate = new Date();

          if (!Array.isArray(existingLoan.repaymentSchedule) || existingLoan.repaymentSchedule.length === 0) {
            const schedule: any[] = [];
            const instCount = existingLoan.installments || 1;
            const installmentAmount = Math.round(existingLoan.amount / instCount);
            const startDate = new Date();

            for (let i = 1; i <= instCount; i++) {
              const dueDate = new Date(startDate.getFullYear(), startDate.getMonth() + i, 10);
              schedule.push({
                dueDate,
                amount: i === instCount ? existingLoan.amount - installmentAmount * (i - 1) : installmentAmount,
                status: 'Pending',
              });
            }
            updateData.repaymentSchedule = schedule;
          }
        } else if (status === 'Rejected') {
          updateData.rejectionReason = rejectionReason;
        }
      }
    } else {
      res.status(403).json({ message: 'Unauthorized to update status' });
      return;
    }

    const loan = await prisma.loan.update({
      where: { id },
      data: updateData,
    });
    res.json({ message: 'Loan updated successfully', loan: { ...loan, _id: loan.id } });
  } catch (error) {
    console.error('Error updating loan:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

router.delete('/loans/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const loan = await prisma.loan.findUnique({ where: { id } });

    if (!loan) {
      res.status(404).json({ message: 'Loan not found' });
      return;
    }

    if (loan.status !== 'Pending') {
      res.status(400).json({ message: 'Cannot delete processed loan' });
      return;
    }

    if (authUser.role === 'admin') {
      const emp = await prisma.employee.findUnique({
        where: { id: loan.employee },
        select: { jobDetails: true },
      });
      if ((emp?.jobDetails as any)?.organizationId?.toString() !== authUser.organizationId) {
        res.status(403).json({ message: 'Forbidden' });
        return;
      }
    } else if (authUser.role === 'employee' && loan.employee.toString() !== authUser.id) {
      res.status(403).json({ message: 'Forbidden' });
      return;
    }

    await prisma.loan.delete({ where: { id } });
    res.json({ message: 'Loan request deleted' });
  } catch (error) {
    console.error('Error deleting loan:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

// ==========================================
// ACTIVITY LOGS
// ==========================================

router.get('/logs', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const action = req.query.action ? String(req.query.action) : null;
    const entity = req.query.entity ? String(req.query.entity) : null;
    const search = req.query.search ? String(req.query.search) : null;
    const dateFrom = req.query.dateFrom ? String(req.query.dateFrom) : null;
    const dateTo = req.query.dateTo ? String(req.query.dateTo) : null;
    const sortBy = req.query.sortBy ? String(req.query.sortBy) : 'newest';
    const skip = (page - 1) * limit;

    const where: any = {};

    if (action && action !== 'all') where.action = action;
    if (entity) where.entity = entity;

    if (search) {
      where.OR = [
        { description: { contains: search, mode: 'insensitive' } },
        { entityId: { contains: search, mode: 'insensitive' } },
        { performedBy: { path: ['name'], string_contains: search } },
        { performedBy: { path: ['email'], string_contains: search } },
      ];
    }

    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) where.createdAt.gte = new Date(dateFrom);
      if (dateTo) {
        const endDay = new Date(dateTo);
        endDay.setHours(23, 59, 59, 999);
        where.createdAt.lte = endDay;
      }
    }

    const orderBy = sortBy === 'oldest' ? { createdAt: 'asc' as const } : { createdAt: 'desc' as const };

    const [logs, total] = await Promise.all([
      prisma.activityLog.findMany({ where, orderBy, skip, take: limit }),
      prisma.activityLog.count({ where }),
    ]);

    res.json({
      logs,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching activity logs:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// OVERTIME
// ==========================================

router.get('/overtime', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const status = req.query.status ? String(req.query.status) : null;

    const query: any = {};

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId ?? undefined } },
        select: { id: true },
      });
      query.employee = { in: orgEmployees.map((e) => e.id) };
    } else if (authUser.role === 'employee') {
      query.employee = authUser.id;
    }

    if (employeeId && authUser.role !== 'employee') query.employee = employeeId;
    if (status) query.status = status;

    const rawRequests = await prisma.overtimeRequest.findMany({
      where: query,
      orderBy: { date: 'desc' },
    });

    const empIds = [...new Set(rawRequests.map((r) => r.employee).filter(Boolean))] as string[];
    const approverIds = [...new Set(rawRequests.map((r) => r.approvedBy).filter(Boolean))] as string[];

    const [employees, approvers] = await Promise.all([
      empIds.length > 0
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true, employeeId: true },
          })
        : [],
      approverIds.length > 0
        ? prisma.user.findMany({
            where: { id: { in: approverIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);

    const empMap = new Map(employees.map((e) => [e.id, { ...e, _id: e.id }]));
    const appMap = new Map(approvers.map((u) => [u.id, { ...u, _id: u.id }]));

    const requests = rawRequests.map((r) => ({
      ...r,
      _id: r.id,
      employee: empMap.get(r.employee) || r.employee,
      approvedBy: r.approvedBy ? appMap.get(r.approvedBy) || r.approvedBy : null,
    }));

    res.json({ success: true, requests });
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

router.put('/overtime/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { status, adminNotes, approvedBy } = req.body;

    if (!['Approved', 'Rejected'].includes(status)) {
      res.status(400).json({ success: false, error: 'Invalid status' });
      return;
    }

    const otRequest = await prisma.overtimeRequest.findUnique({ where: { id } });
    if (!otRequest) {
      res.status(404).json({ success: false, error: 'Request not found' });
      return;
    }

    if (status === 'Approved') {
      const startOfDay = new Date(otRequest.date);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(otRequest.date);
      endOfDay.setHours(23, 59, 59, 999);

      const attendance = await prisma.attendance.findFirst({
        where: {
          employee: otRequest.employee,
          date: { gte: startOfDay, lte: endOfDay },
        },
      });

      if (attendance) {
        await prisma.attendance.update({
          where: { id: attendance.id },
          data: {
            overtimeHours: (attendance.overtimeHours || 0) + otRequest.hours,
          },
        });
      } else {
        await prisma.attendance.create({
          data: {
            employee: otRequest.employee,
            date: otRequest.date,
            status: 'Present',
            overtimeHours: otRequest.hours,
            notes: `Overtime approved: ${otRequest.reason}`,
          },
        });
      }
    }

    const updatedRequest = await prisma.overtimeRequest.update({
      where: { id },
      data: {
        status,
        adminNotes,
        approvedBy,
        approvedAt: new Date(),
      },
    });

    res.json({ success: true, request: { ...updatedRequest, _id: updatedRequest.id } });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// ROSTER
// ==========================================

router.get('/roster', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const startDate = req.query.startDate ? String(req.query.startDate) : null;
    const endDate = req.query.endDate ? String(req.query.endDate) : null;

    const filter: any = {};

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      filter.organizationId = authUser.organizationId;
    } else if (authUser.role === 'employee') {
      filter.employeeId = authUser.id;
    } else if (authUser.role === 'super_admin' && organizationId) {
      filter.organizationId = organizationId;
    }

    if (employeeId && authUser.role !== 'employee') filter.employeeId = employeeId;

    if (startDate || endDate) {
      filter.date = {};
      if (startDate) filter.date.gte = new Date(startDate);
      if (endDate) filter.date.lte = new Date(endDate);
    }

    const rawRoster = await prisma.shiftRoster.findMany({
      where: filter,
      orderBy: { date: 'asc' },
    });

    const shiftIds = [...new Set(rawRoster.map((r) => r.shiftId).filter(Boolean))] as string[];
    const empIds = [...new Set(rawRoster.map((r) => r.employeeId).filter(Boolean))] as string[];

    const [shifts, employees] = await Promise.all([
      shiftIds.length > 0 ? prisma.workingShift.findMany({ where: { id: { in: shiftIds } } }) : [],
      empIds.length > 0
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true, employeeId: true },
          })
        : [],
    ]);

    const shiftMap = new Map(shifts.map((s) => [s.id, { ...s, _id: s.id }]));
    const empMap = new Map(employees.map((e) => [e.id, { ...e, _id: e.id }]));

    const roster = rawRoster.map((r) => ({
      ...r,
      _id: r.id,
      shiftId: shiftMap.get(r.shiftId) || r.shiftId,
      employeeId: empMap.get(r.employeeId) || r.employeeId,
    }));

    res.json({ success: true, roster });
  } catch (error) {
    const err = error as Error;
    console.error('GET Roster Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/roster', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { assignments, assignedBy } = req.body;
    let { organizationId } = req.body;

    if (authUser.role === 'admin') {
      organizationId = authUser.organizationId;
    }

    if (!assignments || !Array.isArray(assignments)) {
      res.status(400).json({ success: false, error: 'Assignments array is required' });
      return;
    }

    if (!organizationId) {
      res.status(400).json({ success: false, error: 'Organization ID is required' });
      return;
    }

    const results: any[] = [];
    for (const assignment of assignments) {
      const { employeeId, date, shiftId } = assignment;

      const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
      if (!employee || (employee.jobDetails as any)?.organizationId?.toString() !== organizationId.toString()) {
        continue;
      }

      const assignmentDate = new Date(date);
      const updated = await prisma.shiftRoster.upsert({
        where: {
          employeeId_date: { employeeId, date: assignmentDate },
        },
        update: {
          shiftId,
          organizationId,
          assignedBy: assignedBy || authUser.id,
          status: 'Published',
        },
        create: {
          employeeId,
          date: assignmentDate,
          shiftId,
          organizationId,
          assignedBy: assignedBy || authUser.id,
          status: 'Published',
        },
      });
      results.push({ ...updated, _id: updated.id });
    }

    res.json({ success: true, count: results.length, roster: results });
  } catch (error) {
    const err = error as Error;
    console.error('POST Roster Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/roster', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = req.query.id ? String(req.query.id) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const date = req.query.date ? String(req.query.date) : null;

    if (id) {
      const existing = await prisma.shiftRoster.findUnique({ where: { id } });
      if (existing && authUser.role === 'admin' && existing.organizationId?.toString() !== authUser.organizationId) {
        res.status(403).json({ success: false, error: 'Forbidden' });
        return;
      }
      if (existing) {
        await prisma.shiftRoster.delete({ where: { id } });
      }
    } else if (employeeId && date) {
      const filter: any = { employeeId, date: new Date(date) };
      if (authUser.role === 'admin') {
        filter.organizationId = authUser.organizationId;
      }
      await prisma.shiftRoster.deleteMany({ where: filter });
    } else {
      res.status(400).json({ success: false, error: 'ID or EmployeeId & Date required' });
      return;
    }

    res.json({ success: true, message: 'Assignment removed' });
  } catch (error) {
    const err = error as Error;
    console.error('DELETE Roster Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// TAXES
// ==========================================

async function hydrateTaxCalculations(records: any): Promise<any> {
  const list = Array.isArray(records) ? records : [records];
  const empIds = [...new Set(list.map((r) => r?.employee).filter(Boolean))] as string[];
  const userIds = [
    ...new Set(list.flatMap((r) => [r?.calculatedBy, r?.reviewedBy, r?.approvedBy]).filter(Boolean)),
  ] as string[];

  const [employees, users] = await Promise.all([
    empIds.length > 0
      ? prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, employeeId: true, personalDetails: true },
        })
      : [],
    userIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, email: true, phone: true },
        })
      : [],
  ]);

  const empMap = new Map(employees.map((e) => [e.id, { ...e, _id: e.id }]));
  const userMap = new Map(users.map((u) => [u.id, { ...u, _id: u.id }]));

  const mapped = list.map((r) =>
    r
      ? {
          ...r,
          _id: r.id,
          employee: empMap.get(r.employee) || r.employee,
          calculatedBy: r.calculatedBy ? userMap.get(r.calculatedBy) || r.calculatedBy : null,
          reviewedBy: r.reviewedBy ? userMap.get(r.reviewedBy) || r.reviewedBy : null,
          approvedBy: r.approvedBy ? userMap.get(r.approvedBy) || r.approvedBy : null,
        }
      : r
  );

  return Array.isArray(records) ? mapped : mapped[0];
}

router.get('/taxes', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const financialYear = req.query.financialYear ? String(req.query.financialYear) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const skip = (page - 1) * limit;

    const filter: any = {};
    let orgEmpIds: string[] | null = null;

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId ?? undefined } },
        select: { id: true },
      });
      orgEmpIds = orgEmployees.map((e) => e.id);
      filter.employee = { in: orgEmpIds };
    } else if (authUser.role === 'employee') {
      filter.employee = authUser.id;
    }

    if (financialYear) filter.financialYear = financialYear;
    if (status) filter.status = status;

    if (employeeId && authUser.role !== 'employee') {
      if (orgEmpIds) {
        const isAllowed = orgEmpIds.includes(employeeId);
        filter.employee = isAllowed ? employeeId : { in: [] };
      } else {
        filter.employee = employeeId;
      }
    }

    const [rawTaxCalculations, total] = await Promise.all([
      prisma.taxCalculation.findMany({
        where: filter,
        orderBy: [{ financialYear: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
      }),
      prisma.taxCalculation.count({ where: filter }),
    ]);

    const taxCalculations = await hydrateTaxCalculations(rawTaxCalculations);

    res.json({
      taxCalculations,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching tax calculations:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/taxes', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    if (authUser.role === 'admin') {
      const employee = await prisma.employee.findUnique({ where: { id: body.employee } });
      if (!employee || (employee.jobDetails as any)?.organizationId?.toString() !== authUser.organizationId) {
        res.status(403).json({ error: 'Forbidden: Employee not in your organization' });
        return;
      }
    }

    const calculationDetails = {
      taxRegime: body.taxRegime,
      age: body.age,
      salaryComponents: {
        basicSalary: body.basicSalary,
        hra: body.hra,
        specialAllowance: body.specialAllowance,
        otherAllowances: body.otherAllowances,
        lta: body.lta,
      },
      deductions: {
        section80C: body.section80C,
        section80D: body.section80D,
        section80CCD: body.section80CCD,
        section80E: body.section80E,
        section24: body.section24,
        otherDeductions: body.otherDeductions,
      },
      hraDetails: {
        rentPaid: body.rentPaid,
        cityType: body.cityType,
      },
      calculatedValues: body.calculatedValues,
    };

    const taxCalculationData = {
      employee: body.employee,
      financialYear: body.financialYear,
      totalEarnings:
        (body.basicSalary || 0) +
        (body.hra || 0) +
        (body.specialAllowance || 0) +
        (body.otherAllowances || 0) +
        (body.lta || 0),
      totalDeductions:
        (body.section80C || 0) +
        (body.section80D || 0) +
        (body.section80CCD || 0) +
        (body.section80E || 0) +
        (body.section24 || 0) +
        (body.otherDeductions || 0),
      taxableIncome: body.calculatedValues?.taxableIncome || 0,
      totalTax: body.calculatedValues?.finalTax || 0,
      taxDetails: body.taxDetails || [calculationDetails],
      status: body.status || 'Calculated',
      notes: body.notes ?? null,
      calculatedBy: authUser.id,
    };

    const created = await prisma.taxCalculation.create({ data: taxCalculationData });
    const taxCalculation = await hydrateTaxCalculations(created);

    res.status(201).json(taxCalculation);
  } catch (error) {
    const err = error as Error;
    console.error('Error creating tax calculation:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/taxes/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid ID format' });
      return;
    }

    const raw = await prisma.taxCalculation.findUnique({ where: { id } });
    if (!raw) {
      res.status(404).json({ error: 'Tax calculation not found' });
      return;
    }

    const taxCalculation = await hydrateTaxCalculations(raw);
    res.json(taxCalculation);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.patch('/taxes/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    if (!id) {
      res.status(400).json({ error: 'Invalid ID format' });
      return;
    }

    const existing = await prisma.taxCalculation.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Tax calculation not found' });
      return;
    }

    const allowedFields = [
      'financialYear',
      'totalEarnings',
      'totalDeductions',
      'taxableIncome',
      'taxDetails',
      'totalTax',
      'status',
      'reviewedBy',
      'approvedBy',
      'notes',
    ];
    const updates: Record<string, any> = {};
    for (const key of allowedFields) {
      if (key in body) {
        updates[key] = body[key];
      }
    }

    const updated = await prisma.taxCalculation.update({
      where: { id },
      data: updates,
    });

    const taxCalculation = await hydrateTaxCalculations(updated);
    res.json(taxCalculation);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/taxes/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid ID format' });
      return;
    }

    const existing = await prisma.taxCalculation.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Tax calculation not found' });
      return;
    }

    await prisma.taxCalculation.delete({ where: { id } });
    res.json({ message: 'Tax calculation deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// TEST SYNC
// ==========================================

router.get('/test-sync', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const lokeek = await prisma.employee.findFirst({
      where: { personalDetails: { path: ['firstName'], equals: 'Lokeek' } },
    });
    if (!lokeek) {
      res.json({ error: 'Lokeek not found' });
      return;
    }

    const apps = await prisma.leaveApplication.findMany({
      where: {
        employee: lokeek.id,
        status: { equals: 'approved', mode: 'insensitive' },
      },
    });

    let syncStatus = 'No apps found';
    if (apps.length > 0) {
      await syncLeaveApplicationToPayroll(apps[0].id);
      syncStatus = 'Sync triggered successfully';
    }

    const leaves = await prisma.leave.findMany({
      where: { employeeId: lokeek.id },
      orderBy: { month: 'asc' },
    });

    res.json({
      syncStatus,
      appsCount: apps.length,
      apps: apps.map((a) => ({
        start: a.startDate,
        end: a.endDate,
        type: a.leaveType,
        status: a.status,
      })),
      leaves: leaves.map((l) => ({
        month: l.month,
        status: l.status,
        summary: l.summary,
        used: (l.annualLeaveBalance as any)?.used || 0,
        remaining: (l.annualLeaveBalance as any)?.remaining || 0,
        leavesCount: Array.isArray(l.leaves) ? l.leaves.length : 0,
      })),
    });
  } catch (error) {
    const err = error as Error;
    res.json({ error: err.message, stack: err.stack });
  }
});

export default router;
