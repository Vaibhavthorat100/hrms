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
import { calculateEffectiveLeaveDays } from '../../utils/leave-calculator.js';
import { sendEmail } from '../../utils/email/service.js';
import { syncLeaveApplicationToPayroll } from '../../utils/payroll/leave-sync-engine.js';
import {
  sendAttendanceRegularizationRequestEmail,
  sendAttendanceThresholdNotification,
} from '../../utils/notifications.js';

const router = Router();
router.use(authenticate);

async function resolveEmployee(authId: string) {
  if (!authId) return null;
  let emp = await prisma.employee.findUnique({ where: { id: authId } });
  if (!emp) {
    const userRecord = await prisma.user.findUnique({ where: { id: authId } });
    if (userRecord && userRecord.employeeId) {
      emp = await prisma.employee.findUnique({ where: { employeeId: userRecord.employeeId } });
    }
  }
  return emp;
}

// ==========================================
// ATTENDANCE (EMPLOYEE)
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
    const thresholds = await prisma.attendanceThreshold.findMany({ where: { isActive: true } });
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

    let isPastDate = false;
    if (date) {
      const queryDate = new Date(date);
      const today = new Date();
      isPastDate = new Date(queryDate.toDateString()) < new Date(today.toDateString());
    }

    const buildOrgEmployeeWhere = (onlyActive = false) => {
      const where: any = onlyActive ? { status: 'Active' } : {};
      if (authUser.role === 'admin' || authUser.role === 'supervisor') {
        where.jobDetails = { path: ['organizationId'], equals: authUser.organizationId };
      } else if (authUser.role === 'employee' || authUser.role === 'attendance_only') {
        where.id = authUser.id;
      } else if (authUser.role === 'super_admin' && organizationId) {
        where.jobDetails = { path: ['organizationId'], equals: organizationId };
      }
      return where;
    };

    if (date && isPastDate) {
      const queryDate = new Date(date);
      const startOfQueryDay = new Date(queryDate);
      startOfQueryDay.setHours(0, 0, 0, 0);
      const endOfQueryDay = new Date(queryDate);
      endOfQueryDay.setHours(23, 59, 59, 999);

      const activeEmployees = await prisma.employee.findMany({
        where: buildOrgEmployeeWhere(true),
      });

      const existingRecords = await prisma.attendance.findMany({
        where: { date: { gte: startOfQueryDay, lte: endOfQueryDay } },
        select: { employee: true },
      });
      const existingEmployeeIds = new Set(existingRecords.map((r) => r.employee.toString()));

      const targetOrgId = authUser.organizationId || (authUser.role === 'super_admin' ? organizationId : null);
      const holiday = targetOrgId
        ? await prisma.holiday.findFirst({
            where: {
              organizationId: targetOrgId,
              date: { gte: startOfQueryDay, lte: endOfQueryDay },
              status: 'Active',
            },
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
              data: {
                employee: emp.id,
                date: queryDate,
                status: defaultStatus,
                checkIn: null,
                checkOut: null,
                totalHours: 0,
                notes,
              },
            });
          } catch (err) {
            console.error(`Failed to self-heal attendance for employee ${emp.id}:`, err);
          }
        }
      }
    }

    const filter: any = {};
    let allowedEmployeeIds: string[] | null = null;

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId ?? undefined } },
        select: { id: true },
      });
      allowedEmployeeIds = orgEmployees.map((e) => e.id);
      filter.employee = { in: allowedEmployeeIds };
    } else if (authUser.role === 'employee' || authUser.role === 'attendance_only') {
      filter.employee = authUser.id;
    } else if (authUser.role === 'super_admin' && organizationId) {
      const orgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: organizationId } },
        select: { id: true },
      });
      allowedEmployeeIds = orgEmployees.map((e) => e.id);
      filter.employee = { in: allowedEmployeeIds };
    }

    if (date) {
      const startOfDay = new Date(date);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(date);
      endOfDay.setHours(23, 59, 59, 999);
      filter.date = { gte: startOfDay, lte: endOfDay };
    } else if (startDate && endDate) {
      filter.date = { gte: new Date(startDate), lte: new Date(endDate) };
    } else if (startDate) {
      filter.date = { gte: new Date(startDate) };
    } else if (endDate) {
      filter.date = { lte: new Date(endDate) };
    }

    if (employeeId) {
      if (allowedEmployeeIds !== null) {
        filter.employee = allowedEmployeeIds.includes(employeeId) ? employeeId : { in: [] };
      } else if (typeof filter.employee === 'string' && filter.employee !== employeeId) {
        filter.employee = { in: [] };
      } else {
        filter.employee = employeeId;
      }
    }

    if (status) filter.status = status;

    const [rawAttendance, total] = await Promise.all([
      prisma.attendance.findMany({
        where: filter,
        orderBy: { date: 'desc' },
        skip,
        take: limit,
      }),
      prisma.attendance.count({ where: filter }),
    ]);

    const attendance = await populateAttendanceRecords(rawAttendance);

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
      where: { employee, date: { gte: startOfDay, lte: endOfDay } },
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
      const office = await prisma.officeLocation.findUnique({ where: { id: jd.assignedOfficeId } });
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
      const diffMs = new Date(checkOut).getTime() - new Date(checkIn).getTime();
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
    checkAttendanceThresholds(attendanceDate).catch((err) => console.error('Threshold check error:', err));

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
      where: { employee, date: { gte: startOfDay, lte: endOfDay } },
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
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/attendance/export', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user;
    const startDate = req.query.startDate ? String(req.query.startDate) : null;
    const endDate = req.query.endDate ? String(req.query.endDate) : null;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : null;

    const query: any = {};
    if (startDate && endDate) {
      query.date = { gte: new Date(startDate), lte: new Date(endDate) };
    }

    const employeeQuery: any = {};
    if (authUser && (authUser.role === 'Supervisor' || authUser.role === 'supervisor') && authUser.department) {
      employeeQuery.jobDetails = { path: ['department'], equals: authUser.department };
    }

    const employees = await prisma.employee.findMany({
      where: employeeQuery,
      select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
    });
    const employeeIds = employees.map((emp) => emp.id);
    const empMap = Object.fromEntries(employees.map((emp) => [emp.id, emp]));

    if (employeeId) {
      query.employee = employeeId;
    } else if (employeeIds.length > 0) {
      query.employee = { in: employeeIds };
    }

    const attendance = await prisma.attendance.findMany({
      where: query,
      orderBy: { date: 'desc' },
    });

    const transformedAttendance = attendance.map((record: any) => {
      const emp = empMap[record.employee];
      return {
        _id: record.id,
        date: record.date,
        status: record.status,
        checkIn: record.checkIn,
        checkOut: record.checkOut,
        lateHours: record.lateHours,
        overtime: record.overtimeHours,
        remarks: record.notes,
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

        const employee = await prisma.employee.findUnique({ where: { employeeId: employeeCode } });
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
          const diffMs = new Date(checkOut).getTime() - new Date(checkIn).getTime();
          totalHours = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));
          if (employee.otApplicable === 'yes' && employee.workingHr && totalHours > employee.workingHr) {
            overtimeHours = parseFloat((totalHours - employee.workingHr).toFixed(2));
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

    if (failed > 0 && errors.length > 0) {
      try {
        await mailTransporter.sendMail({
          from: process.env.EMAIL_USER,
          to: 'gaikwadsameer422@gmail.com',
          subject: `Attendance Import Alert: ${failed} Failed Records`,
          html: `<p>Import failed for ${failed} of ${attendanceRecords.length} records:</p><ul>${errors.map((e) => `<li>${e}</li>`).join('')}</ul>`,
        });
      } catch (emailErr) {
        console.error('Failed to send mismatch email:', emailErr);
      }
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

router.post('/attendance/regularize', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { date, type, reason, approverId, halfDaySlot, requestedTime } = req.body;

    if (!date || !type || !reason || !approverId) {
      res.status(400).json({
        success: false,
        error: 'Date, type, reason, and approver are required',
      });
      return;
    }

    const employee = await prisma.employee.findUnique({ where: { id: authUser.id } });
    if (!employee) {
      res.status(404).json({ success: false, error: 'Employee not found' });
      return;
    }

    const approver = await prisma.employee.findUnique({
      where: { id: approverId },
      select: { id: true, personalDetails: true },
    });
    if (!approver) {
      res.status(404).json({ success: false, error: 'Selected approver not found' });
      return;
    }

    const empPd = (employee.personalDetails as any) || {};
    const empJd = (employee.jobDetails as any) || {};
    const appPd = (approver.personalDetails as any) || {};

    const regularization = await prisma.attendanceRegularization.create({
      data: {
        employee: authUser.id,
        date: new Date(date),
        type,
        reason,
        approver: approverId,
        halfDaySlot: halfDaySlot || 'None',
        requestedTime: requestedTime || null,
        status: 'Pending',
        organizationId: empJd.organizationId || authUser.organizationId,
      },
    });

    try {
      await sendAttendanceRegularizationRequestEmail({
        employeeName: `${empPd.firstName} ${empPd.lastName}`,
        date: regularization.date,
        type: regularization.type,
        reason: regularization.reason,
        approverEmail: appPd.email,
      });
    } catch (emailErr) {
      console.error('Non-critical error sending regularization email:', emailErr);
    }

    res.json({
      success: true,
      data: regularization,
      message: 'Request submitted successfully',
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error creating attendance regularization:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/attendance/regularize', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const status = req.query.status ? String(req.query.status) : null;

    const filter: any = { employee: authUser.id };
    if (status) filter.status = status;

    const requests = await prisma.attendanceRegularization.findMany({
      where: filter,
      orderBy: { date: 'desc' },
    });

    const approverIds = [...new Set(requests.map((r) => r.approver).filter(Boolean))] as string[];
    const approvers =
      approverIds.length > 0
        ? await prisma.employee.findMany({
            where: { id: { in: approverIds } },
            select: { id: true, personalDetails: true },
          })
        : [];
    const approverMap = Object.fromEntries(
      approvers.map((a) => {
        const pd = (a.personalDetails as any) || {};
        return [
          a.id,
          {
            _id: a.id,
            id: a.id,
            personalDetails: { firstName: pd.firstName, lastName: pd.lastName },
          },
        ];
      })
    );

    const populatedRequests = requests.map((r) => ({
      ...r,
      approver: r.approver ? approverMap[r.approver] || r.approver : null,
    }));

    res.json({ success: true, requests: populatedRequests });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching attendance regularizations:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// CHANGE PASSWORD
// ==========================================

router.post('/change-password', authorize(['employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const { currentPassword, newPassword, confirmPassword } = req.body;

    if (!currentPassword || !newPassword || !confirmPassword) {
      res.status(400).json({ success: false, error: 'All fields are required' });
      return;
    }

    if (newPassword !== confirmPassword) {
      res.status(400).json({ success: false, error: 'New passwords do not match' });
      return;
    }

    if (newPassword.length < 8) {
      res.status(400).json({
        success: false,
        error: 'New password must be at least 8 characters long',
      });
      return;
    }

    const dbUser = await prisma.employee.findUnique({
      where: { id: user.id },
      select: { id: true, password: true },
    });
    if (!dbUser) {
      res.status(404).json({ success: false, error: 'Employee not found' });
      return;
    }

    const isMatch = await bcrypt.compare(currentPassword, dbUser.password || '');
    if (!isMatch) {
      res.status(401).json({ success: false, error: 'Invalid current password' });
      return;
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await prisma.employee.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    res.status(200).json({ success: true, message: 'Password updated successfully' });
  } catch (error) {
    console.error('Change Password Error:', error);
    res.status(500).json({ success: false, error: 'An internal server error occurred' });
  }
});

// ==========================================
// EXIT REQUESTS
// ==========================================

router.get('/exit', authorize(['employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const status = req.query.status ? String(req.query.status) : null;

    const where: any = { employee: authUser.id };
    if (status) where.status = status;

    const [requests, emp] = await Promise.all([
      prisma.exitRequest.findMany({ where, orderBy: { createdAt: 'desc' } }),
      prisma.employee.findUnique({
        where: { id: authUser.id },
        select: { id: true, personalDetails: true, jobDetails: true },
      }),
    ]);

    const pd = (emp?.personalDetails as any) || {};
    const jd = (emp?.jobDetails as any) || {};
    const populatedEmployee = emp
      ? {
          _id: emp.id,
          id: emp.id,
          personalDetails: { firstName: pd.firstName, lastName: pd.lastName, email: pd.email },
          jobDetails: { department: jd.department, designation: jd.designation },
        }
      : null;

    const populated = requests.map((r) => ({ ...r, employee: populatedEmployee }));
    res.json(populated);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/exit', authorize(['employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    if (!body.resignationDate || !body.lastWorkingDate || !body.reason) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const existing = await prisma.exitRequest.findFirst({
      where: {
        employee: authUser.id,
        status: { in: ['Pending', 'Manager_Approved', 'HR_Approved'] },
      },
    });

    if (existing) {
      res.status(400).json({ error: 'A pending resignation request already exists for this employee.' });
      return;
    }

    const exitRequest = await prisma.exitRequest.create({
      data: {
        employee: authUser.id,
        resignationDate: new Date(body.resignationDate),
        lastWorkingDate: new Date(body.lastWorkingDate),
        reason: body.reason,
        comments: body.comments || null,
      },
    });
    res.status(201).json(exitRequest);
  } catch (error) {
    const err = error as Error;
    res.status(400).json({ error: err.message });
  }
});

router.get('/exit/:id', authorize(['employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);

    const exitRequest = await prisma.exitRequest.findFirst({
      where: { id, employee: authUser.id },
    });

    if (!exitRequest) {
      res.status(404).json({ error: 'Exit request not found' });
      return;
    }

    const emp = await prisma.employee.findUnique({
      where: { id: authUser.id },
      select: { id: true, personalDetails: true, jobDetails: true },
    });

    res.json({ ...exitRequest, employee: emp || exitRequest.employee });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// HOLIDAYS & CLAIMS
// ==========================================

router.get(
  '/holidays',
  authorize(['employee', 'attendance_only', 'supervisor', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const year = req.query.year ? String(req.query.year) : String(new Date().getFullYear());
      let employeeId = authUser.id;

      if ((authUser.role === 'admin' || authUser.role === 'supervisor') && req.query.employeeId) {
        employeeId = String(req.query.employeeId);
      }

      const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
      if (!employee) {
        res.status(404).json({ success: false, error: 'Employee record not found' });
        return;
      }

      const jd = (employee.jobDetails as any) || {};
      const empOrgId = jd.organizationId;
      const empOfficeId = jd.assignedOfficeId;
      let empHolidayListId = jd.holidayListId;

      if (!empHolidayListId && empOfficeId) {
        const listForOffice = await prisma.holidayList.findFirst({
          where: {
            applicableLocations: { has: empOfficeId },
            year: Number(year),
            status: 'Active',
          },
        });
        if (listForOffice) empHolidayListId = listForOffice.id;
      }

      if (!empHolidayListId && empOrgId) {
        const defaultList = await prisma.holidayList.findFirst({
          where: {
            organizationId: empOrgId,
            year: Number(year),
            isDefault: true,
            status: 'Active',
          },
        });
        if (defaultList) empHolidayListId = defaultList.id;
      }

      if (!empHolidayListId) {
        res.json({
          success: true,
          holidayList: null,
          mandatoryHolidays: [],
          restrictedHolidays: [],
          claims: [],
        });
        return;
      }

      const holidayList = await prisma.holidayList.findUnique({ where: { id: empHolidayListId } });
      const holidays = await prisma.holiday.findMany({
        where: { holidayListId: empHolidayListId, status: 'Active' },
        orderBy: { date: 'asc' },
      });

      const mandatoryHolidays = holidays.filter((h) => !h.isRestricted);
      const restrictedHolidays = holidays.filter((h) => h.isRestricted);

      const claims = await prisma.restrictedHolidayClaim.findMany({
        where: { employeeId, year: Number(year) },
      });

      res.json({
        success: true,
        holidayList,
        mandatoryHolidays,
        restrictedHolidays,
        claims,
        quota: holidayList?.restrictedHolidayCount || 0,
      });
    } catch (error) {
      const err = error as Error;
      console.error('Employee Holidays fetch error:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

router.post(
  '/holidays/claim',
  authorize(['employee', 'attendance_only', 'supervisor', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const { holidayId, employeeId: requestedEmployeeId } = req.body;

      if (!holidayId) {
        res.status(400).json({ success: false, error: 'Holiday ID is required' });
        return;
      }

      let employeeId = authUser.id;
      if ((authUser.role === 'admin' || authUser.role === 'supervisor') && requestedEmployeeId) {
        employeeId = requestedEmployeeId;
      }

      const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
      if (!employee) {
        res.status(404).json({ success: false, error: 'Employee record not found' });
        return;
      }

      const holiday = await prisma.holiday.findUnique({ where: { id: holidayId } });
      if (!holiday || !holiday.isRestricted) {
        res.status(400).json({ success: false, error: 'Invalid or non-restricted holiday' });
        return;
      }

      const holidayList = holiday.holidayListId
        ? await prisma.holidayList.findUnique({ where: { id: holiday.holidayListId } })
        : null;

      if (!holidayList) {
        res.status(404).json({ success: false, error: 'Holiday list not found' });
        return;
      }

      const quota = holidayList.restrictedHolidayCount || 0;
      const year = holidayList.year || new Date(holiday.date).getFullYear();

      const existingClaim = await prisma.restrictedHolidayClaim.findFirst({
        where: { employeeId: employee.id, holidayId: holiday.id },
      });

      if (existingClaim) {
        res.status(400).json({ success: false, error: 'You have already claimed this holiday' });
        return;
      }

      const currentClaimsCount = await prisma.restrictedHolidayClaim.count({
        where: { employeeId: employee.id, year, status: { not: 'Rejected' } },
      });

      if (currentClaimsCount >= quota) {
        res.status(400).json({
          success: false,
          error: `Quota exceeded. You can only claim ${quota} optional holiday(s) this year.`,
        });
        return;
      }

      const jd = (employee.jobDetails as any) || {};
      const newClaim = await prisma.restrictedHolidayClaim.create({
        data: {
          employeeId: employee.id,
          organizationId: jd.organizationId || holiday.organizationId,
          holidayId: holiday.id,
          holidayListId: holidayList.id,
          date: holiday.date,
          year,
          status: 'Approved',
        },
      });

      res.json({ success: true, claim: newClaim, message: 'Holiday successfully claimed' });
    } catch (error) {
      const err = error as Error;
      console.error('Employee Holiday claim POST error:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

router.delete(
  '/holidays/claim',
  authorize(['employee', 'attendance_only', 'supervisor', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const claimId = req.query.id ? String(req.query.id) : null;

      if (!claimId) {
        res.status(400).json({ success: false, error: 'Claim ID is required' });
        return;
      }

      const claim = await prisma.restrictedHolidayClaim.findUnique({ where: { id: claimId } });
      if (!claim) {
        res.status(404).json({ success: false, error: 'Claim not found' });
        return;
      }

      if (
        authUser.role !== 'admin' &&
        authUser.role !== 'supervisor' &&
        claim.employeeId.toString() !== authUser.id.toString()
      ) {
        res.status(403).json({ success: false, error: 'Unauthorized to delete this claim' });
        return;
      }

      const holidayDate = new Date(claim.date);
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      if (holidayDate < today && authUser.role !== 'admin') {
        res.status(400).json({ success: false, error: 'Cannot un-claim past holidays' });
        return;
      }

      await prisma.restrictedHolidayClaim.delete({ where: { id: claimId } });
      res.json({ success: true, message: 'Holiday claim cancelled' });
    } catch (error) {
      const err = error as Error;
      console.error('Employee Holiday claim DELETE error:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

// ==========================================
// LEAVES (EMPLOYEE SELF-SERVICE & TEAM)
// ==========================================

router.get('/leaves/applications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeDoc = await resolveEmployee(authUser.id);

    if (!employeeDoc) {
      res.json({ applications: [], message: 'No employee profile found' });
      return;
    }

    const status = req.query.status ? String(req.query.status) : null;
    const filter: any = { employee: employeeDoc.id };
    if (status) filter.status = status;

    const rawApplications = await prisma.leaveApplication.findMany({
      where: filter,
      orderBy: { createdAt: 'desc' },
    });

    const approverIds = [...new Set(rawApplications.map((a) => a.approvedBy).filter(Boolean))] as string[];
    const [approverUsers, approverEmps] = await Promise.all([
      approverIds.length > 0
        ? prisma.user.findMany({
            where: { id: { in: approverIds } },
            select: { id: true, name: true, email: true },
          })
        : [],
      approverIds.length > 0
        ? prisma.employee.findMany({
            where: { id: { in: approverIds } },
            select: { id: true, personalDetails: true },
          })
        : [],
    ]);

    const approverMap: Record<string, any> = {};
    approverEmps.forEach((e) => {
      const pd = (e.personalDetails as any) || {};
      approverMap[e.id] = {
        _id: e.id,
        id: e.id,
        name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
        email: pd.email,
      };
    });
    approverUsers.forEach((u) => {
      approverMap[u.id] = { _id: u.id, id: u.id, name: u.name, email: u.email };
    });

    const empSummary = {
      _id: employeeDoc.id,
      id: employeeDoc.id,
      personalDetails: employeeDoc.personalDetails,
      employeeId: employeeDoc.employeeId,
    };

    const applications = rawApplications.map((app) => ({
      ...app,
      employee: empSummary,
      approvedBy: app.approvedBy ? approverMap[app.approvedBy] || app.approvedBy : null,
    }));

    res.json({ applications });
  } catch (error) {
    const err = error as Error;
    console.error('Error in GET /employee/leaves/applications:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/leaves/applications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const {
      leaveType,
      startDate,
      endDate,
      reason,
      contactNumber,
      addressDuringLeave,
      isAdvanceLeave,
      attachments,
      selectedApproverIds = [],
    } = req.body;

    const employee = await resolveEmployee(authUser.id);
    if (!employee) {
      res.status(404).json({ error: 'Employee profile not found. Please contact HR.' });
      return;
    }

    const calcResult = await calculateEffectiveLeaveDays(employee.id, startDate, endDate);
    const actualLeaveDays = calcResult.totalEffectiveDays;

    const approvalChain: any[] = [];
    let finalApproverId: string | null = null;

    const jd = (employee.jobDetails as any) || {};
    const pd = (employee.personalDetails as any) || {};
    const rawManager = jd.reportingManager;
    const rawTeamLead = jd.teamLead;
    const managerId =
      typeof rawManager === 'string' ? rawManager : (rawManager?._id || rawManager?.id)?.toString();
    const teamLeadId =
      typeof rawTeamLead === 'string' ? rawTeamLead : (rawTeamLead?._id || rawTeamLead?.id)?.toString();

    if (teamLeadId && selectedApproverIds.includes(teamLeadId)) {
      approvalChain.push({ level: 'Team Lead', approverId: teamLeadId, status: 'Pending' });
      finalApproverId = teamLeadId;
    }

    if (managerId && selectedApproverIds.includes(managerId)) {
      approvalChain.push({ level: 'Manager', approverId: managerId, status: 'Pending' });
      finalApproverId = managerId;
    }

    for (const id of selectedApproverIds) {
      if (id === managerId || id === teamLeadId) continue;
      if (!id || typeof id !== 'string') continue;

      approvalChain.push({ level: 'Selected Approver', approverId: id, status: 'Pending' });
      if (!finalApproverId || finalApproverId === teamLeadId) {
        finalApproverId = id;
      }
    }

    if (managerId && selectedApproverIds.includes(managerId)) {
      finalApproverId = managerId;
    }

    const application = await prisma.leaveApplication.create({
      data: {
        employee: employee.id,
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
        approvalChain,
        finalApproverId,
      },
    });

    await logActivity({
      action: 'created',
      entity: 'LeaveApplication',
      entityId: application.id,
      description: `Employee ${pd.firstName} submitted a leave application (${actualLeaveDays} days)`,
      performedBy: { userId: authUser.id },
      req,
    });

    const emailPromises: Promise<any>[] = [];
    const hrAdmins = authUser.organizationId
      ? await prisma.user.findMany({
          where: { organizationId: authUser.organizationId, role: 'admin', isActive: true },
        })
      : [];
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

    if (selectedApproverIds.length > 0) {
      const approvers = await prisma.employee.findMany({
        where: { id: { in: selectedApproverIds } },
      });
      for (const approver of approvers) {
        const approverEmail = (approver.personalDetails as any)?.email;
        if (approverEmail) {
          emailPromises.push(
            sendEmail({
              to: approverEmail,
              subject: "Action Required: Your Team Member's Leave Request",
              html: emailContent,
            })
          );
        }
      }
    }

    Promise.allSettled(emailPromises);

    res.status(201).json({ success: true, application: { ...application, _id: application.id } });
  } catch (error) {
    const err = error as Error;
    console.error('Error in POST /employee/leaves/applications:', err);
    res.status(500).json({ error: err.message });
  }
});

const LEADERSHIP_REGEX = /Manager|HR|Lead|Admin|Director|Head|Supervisor|CTO|CEO|COO|VP/i;

function formatApprover(emp: any) {
  const pd = (emp.personalDetails as any) || {};
  const jd = (emp.jobDetails as any) || {};
  return {
    _id: emp.id,
    id: emp.id,
    employeeId: emp.employeeId,
    personalDetails: {
      firstName: pd.firstName,
      lastName: pd.lastName,
      thumbnail: pd.thumbnail,
    },
    jobDetails: {
      designation: jd.designation,
      department: jd.department,
    },
  };
}

router.get('/leaves/approvers', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const search = (req.query.search ? String(req.query.search) : '').trim();
    const mode = req.query.mode ? String(req.query.mode) : 'managers';

    const activeEmployees = await prisma.employee.findMany({
      where: { id: { not: authUser.id }, status: 'Active' },
      select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
    });

    if (mode === 'managers' || (!search && mode !== 'search')) {
      const managers = activeEmployees
        .filter((emp) => LEADERSHIP_REGEX.test((emp.jobDetails as any)?.designation || ''))
        .sort((a, b) =>
          ((a.personalDetails as any)?.firstName || '').localeCompare(
            (b.personalDetails as any)?.firstName || ''
          )
        )
        .slice(0, 50)
        .map(formatApprover);

      res.json({ success: true, data: managers });
      return;
    }

    if (search && search.length >= 2) {
      const searchParts = search.split(/\s+/);
      const searchRegexes = searchParts.map((p) => new RegExp(p, 'i'));
      const searchRegex = new RegExp(search, 'i');

      const employees = activeEmployees
        .filter((emp) => {
          const jd = (emp.jobDetails as any) || {};
          const pd = (emp.personalDetails as any) || {};
          if (searchRegex.test(emp.employeeId || '')) return true;
          if (searchRegex.test(jd.designation || '')) return true;
          if (searchRegex.test(jd.department || '')) return true;
          const firstName = pd.firstName || '';
          const lastName = pd.lastName || '';
          return searchRegexes.every((regex) => regex.test(firstName) || regex.test(lastName));
        })
        .sort((a, b) =>
          ((a.personalDetails as any)?.firstName || '').localeCompare(
            (b.personalDetails as any)?.firstName || ''
          )
        )
        .slice(0, 20)
        .map(formatApprover);

      res.json({ success: true, data: employees });
      return;
    }

    res.json({ success: true, data: [] });
  } catch (error) {
    console.error('Error searching approvers:', error);
    res.status(500).json({ success: false, error: 'Failed to search employees' });
  }
});

router.post('/leaves/calculate', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { employeeId, startDate, endDate } = req.body;

    if (!employeeId || !startDate || !endDate) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    let resolvedEmployeeId = employeeId;
    const employeeCheck = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employeeCheck) {
      const user = await prisma.user.findUnique({ where: { id: employeeId } });
      if (user && user.employeeId) {
        const actualEmp = await prisma.employee.findUnique({ where: { employeeId: user.employeeId } });
        if (actualEmp) resolvedEmployeeId = actualEmp.id;
      }
    }

    const result = await calculateEffectiveLeaveDays(resolvedEmployeeId, startDate, endDate);
    res.json({ success: true, ...result });
  } catch (error) {
    const err = error as Error;
    console.error('Error calculating leave duration:', err);
    res.status(err.message === 'Employee not found' ? 404 : 500).json({ error: err.message });
  }
});

router.get(
  '/leaves/team-approvals',
  authorize(['employee', 'admin', 'hr', 'company_admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const currentEmployee = await resolveEmployee(authUser.id);

      if (!currentEmployee) {
        res.json({ success: true, data: [] });
        return;
      }

      const pendingApps = await prisma.leaveApplication.findMany({
        where: { status: 'Pending' },
        orderBy: { createdAt: 'desc' },
      });

      const applications = pendingApps.filter(
        (app) =>
          Array.isArray(app.approvalChain) &&
          app.approvalChain.some(
            (s: any) => s.approverId?.toString() === currentEmployee.id && s.status === 'Pending'
          )
      );

      const empIds = [...new Set(applications.map((a) => a.employee).filter(Boolean))] as string[];
      const employees =
        empIds.length > 0
          ? await prisma.employee.findMany({
              where: { id: { in: empIds } },
              select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
            })
          : [];

      const empMap = Object.fromEntries(
        employees.map((e) => {
          const pd = (e.personalDetails as any) || {};
          const jd = (e.jobDetails as any) || {};
          return [
            e.id,
            {
              _id: e.id,
              id: e.id,
              employeeId: e.employeeId,
              personalDetails: {
                firstName: pd.firstName,
                lastName: pd.lastName,
                thumbnail: pd.thumbnail,
              },
              jobDetails: { designation: jd.designation },
            },
          ];
        })
      );

      const formattedData = applications.map((app) => {
        const chain = (app.approvalChain as any[]) || [];
        const step = chain.find((s) => s.approverId?.toString() === currentEmployee.id);
        return {
          _id: app.id,
          id: app.id,
          employee: empMap[app.employee] || null,
          leaveType: app.leaveType,
          startDate: app.startDate,
          endDate: app.endDate,
          totalDays: app.totalDays,
          reason: app.reason,
          createdAt: app.createdAt,
          attachments: app.attachments,
          myApprovalRole: step?.level,
          isFinalApprover: app.finalApproverId?.toString() === currentEmployee.id,
        };
      });

      res.json({ success: true, data: formattedData });
    } catch (error) {
      console.error('Error fetching team approvals:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
);

router.post(
  '/leaves/team-approvals/:id/action',
  authorize(['employee', 'admin', 'hr', 'company_admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const authUser = req.user!;
      const { action, remarks } = req.body;

      if (!['approve', 'reject'].includes(action)) {
        res.status(400).json({ error: 'Invalid action' });
        return;
      }

      const currentEmployee = await resolveEmployee(authUser.id);
      if (!currentEmployee) {
        res.status(404).json({ error: 'Employee profile not found' });
        return;
      }

      const application = await prisma.leaveApplication.findUnique({ where: { id } });
      if (!application) {
        res.status(404).json({ error: 'Application not found' });
        return;
      }

      const appEmployee = await prisma.employee.findUnique({
        where: { id: application.employee },
        select: { id: true, personalDetails: true },
      });

      const approvalChain = Array.isArray(application.approvalChain) ? [...application.approvalChain] : [];
      const stepIndex = approvalChain.findIndex(
        (step: any) => step.approverId?.toString() === currentEmployee.id
      );

      if (stepIndex === -1) {
        res.status(403).json({ error: 'You are not authorized to approve this request' });
        return;
      }

      if ((approvalChain[stepIndex] as any).status !== 'Pending') {
        res.status(400).json({ error: 'You have already actioned this request' });
        return;
      }

      const updateData: any = {};
      const currPd = (currentEmployee.personalDetails as any) || {};
      const appPd = (appEmployee?.personalDetails as any) || {};

      if (action === 'reject') {
        approvalChain[stepIndex] = {
          ...(approvalChain[stepIndex] as any),
          status: 'Rejected',
          remarks,
          updatedAt: new Date().toISOString(),
        };
        updateData.approvalChain = approvalChain;
        updateData.status = 'Rejected';
        updateData.rejectionReason = remarks || `Rejected by ${currPd.firstName}`;
      } else if (action === 'approve') {
        approvalChain[stepIndex] = {
          ...(approvalChain[stepIndex] as any),
          status: 'Approved',
          remarks,
          updatedAt: new Date().toISOString(),
        };
        updateData.approvalChain = approvalChain;

        if (application.finalApproverId?.toString() === currentEmployee.id) {
          updateData.status = 'Approved';
          updateData.approvedBy = currentEmployee.id;
          updateData.approvedAt = new Date();
        }
      }

      const updatedApplication = await prisma.leaveApplication.update({
        where: { id },
        data: updateData,
      });

      if (updatedApplication.status === 'Approved') {
        try {
          await syncLeaveApplicationToPayroll(updatedApplication.id);
        } catch (syncError) {
          console.error('Failed to sync leave to payroll:', syncError);
        }
      }

      await logActivity({
        action: action === 'approve' ? 'approved' : 'rejected',
        entity: 'LeaveApplication',
        entityId: updatedApplication.id,
        description: `${currPd.firstName} ${action}d leave request for ${appPd.firstName}`,
        performedBy: { userId: authUser.id },
        req,
      });

      res.json({
        success: true,
        application: {
          ...updatedApplication,
          employee: appEmployee
            ? {
                _id: appEmployee.id,
                id: appEmployee.id,
                personalDetails: { firstName: appPd.firstName, lastName: appPd.lastName },
              }
            : updatedApplication.employee,
        },
      });
    } catch (error) {
      console.error('Error actioning leave request:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

router.get(
  '/leaves/team-availability',
  authorize(['employee', 'admin', 'hr', 'company_admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const currentEmployee = await resolveEmployee(authUser.id);

      if (!currentEmployee) {
        res.json({ success: true, data: [] });
        return;
      }

      const { reportingManager, teamId } = (currentEmployee.jobDetails as any) || {};
      if (!reportingManager && !teamId) {
        res.json({ success: true, data: [], message: 'No team context found' });
        return;
      }

      const activeOthers = await prisma.employee.findMany({
        where: { id: { not: currentEmployee.id }, status: 'Active' },
        select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
      });

      const teammates = activeOthers.filter((e) => {
        const jd = (e.jobDetails as any) || {};
        return (reportingManager && jd.reportingManager === reportingManager) || (teamId && jd.teamId === teamId);
      });
      const teammateIds = teammates.map((t) => t.id);
      const teammateMap = Object.fromEntries(teammates.map((t) => [t.id, t]));

      if (teammateIds.length === 0) {
        res.json({ success: true, data: [] });
        return;
      }

      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const fourteenDaysLater = new Date();
      fourteenDaysLater.setDate(today.getDate() + 14);
      fourteenDaysLater.setHours(23, 59, 59, 999);

      const activeLeaves = await prisma.leaveApplication.findMany({
        where: {
          employee: { in: teammateIds },
          status: 'Approved',
          OR: [
            { startDate: { lte: new Date() }, endDate: { gte: today } },
            { startDate: { gte: today, lte: fourteenDaysLater } },
          ],
        },
        orderBy: { startDate: 'asc' },
      });

      const formattedData = activeLeaves.map((leave) => {
        const emp = teammateMap[leave.employee];
        const pd = (emp?.personalDetails as any) || {};
        const jd = (emp?.jobDetails as any) || {};
        return {
          _id: leave.id,
          id: leave.id,
          employeeName: emp ? `${pd.firstName || ''} ${pd.lastName || ''}`.trim() : 'Unknown',
          designation: jd.designation,
          startDate: leave.startDate,
          endDate: leave.endDate,
          totalDays: leave.totalDays,
          isToday: new Date(leave.startDate) <= new Date() && new Date(leave.endDate) >= today,
          leaveType: leave.leaveType,
        };
      });

      res.json({ success: true, data: formattedData });
    } catch (error) {
      console.error('Error fetching team availability:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
);

// ==========================================
// NOTIFICATIONS
// ==========================================

router.get('/notifications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const employeeData = await prisma.employee.findUnique({
      where: { id: user.id },
      select: { id: true, jobDetails: true },
    });

    const jd = (employeeData?.jobDetails as any) || {};
    const orgId = jd.organizationId;
    const deptId = jd.departmentId;

    const orConditions: any[] = [
      {
        audienceType: 'individual',
        OR: [{ employee: user.id }, { employees: { has: user.id } }],
      },
    ];

    if (orgId) orConditions.push({ audienceType: 'organization', organization: orgId });
    if (deptId) orConditions.push({ audienceType: 'team', department: deptId });

    const notifications = await prisma.notification.findMany({
      where: { OR: orConditions },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const orgIds = [...new Set(notifications.map((n) => n.organization).filter(Boolean))] as string[];
    const orgs =
      orgIds.length > 0
        ? await prisma.organization.findMany({
            where: { id: { in: orgIds } },
            select: { id: true, name: true },
          })
        : [];
    const orgMap = Object.fromEntries(orgs.map((o) => [o.id, o.name]));

    const formattedNotifications = notifications.map((notification) => ({
      _id: notification.id,
      id: notification.id,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      priority: notification.priority,
      read: notification.readBy?.includes(user.id) || false,
      createdAt: notification.createdAt,
      organization: notification.organization ? orgMap[notification.organization] || null : null,
      details: notification.details,
    }));

    res.json({ success: true, notifications: formattedNotifications });
  } catch (error) {
    console.error('Error fetching employee notifications:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

router.put('/notifications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const { notificationId } = req.body;

    const notification = await prisma.notification.findUnique({ where: { id: notificationId } });
    if (!notification) {
      res.status(404).json({ message: 'Notification not found' });
      return;
    }

    if (!notification.readBy?.includes(user.id)) {
      await prisma.notification.update({
        where: { id: notificationId },
        data: { readBy: { push: user.id } },
      });
    }

    res.json({ success: true, message: 'Notification marked as read' });
  } catch (error) {
    console.error('Error updating notification:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

// ==========================================
// TASKS, PROJECTS, TIMESHEETS
// ==========================================

router.get(
  '/tasks',
  authorize(['admin', 'super_admin', 'employee', 'supervisor']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const where: any = { organizationId: authUser.organizationId };
      if (authUser.role === 'employee') {
        where.assignedTo = authUser.id;
      }

      const tasksDocs = await prisma.task.findMany({ where });

      const assignedToIds = [...new Set(tasksDocs.map((t) => t.assignedTo).filter(Boolean))] as string[];
      const assignedByIds = [...new Set(tasksDocs.map((t) => t.assignedBy).filter(Boolean))] as string[];
      const projectIds = [...new Set(tasksDocs.map((t) => t.project).filter(Boolean))] as string[];
      const depIds = [...new Set(tasksDocs.flatMap((t) => t.dependencies || []).filter(Boolean))] as string[];

      const [assigneeUsers, assigneeEmps, assigners, projects, depTasks] = await Promise.all([
        assignedToIds.length > 0
          ? prisma.user.findMany({
              where: { id: { in: assignedToIds } },
              select: { id: true, name: true, email: true },
            })
          : [],
        assignedToIds.length > 0
          ? prisma.employee.findMany({
              where: { id: { in: assignedToIds } },
              select: { id: true, personalDetails: true },
            })
          : [],
        assignedByIds.length > 0
          ? prisma.user.findMany({
              where: { id: { in: assignedByIds } },
              select: { id: true, name: true, email: true },
            })
          : [],
        projectIds.length > 0
          ? prisma.project.findMany({
              where: { id: { in: projectIds } },
              select: { id: true, name: true },
            })
          : [],
        depIds.length > 0 ? prisma.task.findMany({ where: { id: { in: depIds } } }) : [],
      ]);

      const assigneeMap: Record<string, any> = {};
      assigneeUsers.forEach((u) => {
        assigneeMap[u.id] = { _id: u.id, id: u.id, name: u.name, email: u.email };
      });
      assigneeEmps.forEach((e) => {
        const pd = (e.personalDetails as any) || {};
        assigneeMap[e.id] = { _id: e.id, id: e.id, personalDetails: pd, email: pd.email };
      });
      const assignerMap = Object.fromEntries(
        assigners.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name, email: u.email }])
      );
      const projectMap = Object.fromEntries(projects.map((p) => [p.id, { _id: p.id, id: p.id, name: p.name }]));
      const depMap = Object.fromEntries(depTasks.map((d) => [d.id, d]));

      const tasks = tasksDocs.map((task) => {
        const assignedToObj = task.assignedTo ? assigneeMap[task.assignedTo] || null : null;
        let displayName = 'Unassigned';

        if (assignedToObj) {
          if (assignedToObj.personalDetails) {
            const { firstName = '', lastName = '' } = assignedToObj.personalDetails;
            displayName = `${firstName} ${lastName}`.trim() || assignedToObj.name || 'Unknown';
          } else {
            displayName = assignedToObj.name || 'Unknown';
          }
        }

        return {
          ...task,
          assignedTo: assignedToObj ? { ...assignedToObj, name: displayName } : null,
          assignedBy: task.assignedBy ? assignerMap[task.assignedBy] || task.assignedBy : null,
          project: task.project ? projectMap[task.project] || task.project : null,
          dependencies: (task.dependencies || []).map((depId) => depMap[depId] || depId),
        };
      });

      res.status(200).json({ success: true, data: tasks, count: tasks.length });
    } catch (error) {
      const err = error as Error;
      console.error('Error in tasks API:', err);
      res.status(500).json({
        success: false,
        error: err.message,
        details: 'Check server logs for more information',
      });
    }
  }
);

router.post(
  '/tasks',
  authorize(['admin', 'super_admin', 'employee', 'supervisor']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const { _id, id: _bodyId, assignedBy, ...cleanBody } = req.body;

      if (authUser.role === 'admin' && authUser.organizationId) {
        cleanBody.organizationId = authUser.organizationId;
      }

      const taskData = {
        ...cleanBody,
        assignedBy: assignedBy || authUser.id,
        assignedByModel: 'User',
        dueDate: cleanBody.dueDate ? new Date(cleanBody.dueDate) : new Date(),
        startDate: cleanBody.startDate ? new Date(cleanBody.startDate) : new Date(),
        completedAt: cleanBody.completedAt ? new Date(cleanBody.completedAt) : null,
        nextRecurrenceDate: cleanBody.nextRecurrenceDate ? new Date(cleanBody.nextRecurrenceDate) : null,
      };

      const newTask = await prisma.task.create({ data: taskData });

      const transformedTask = {
        ...newTask,
        _id: newTask.id,
        dueDate: newTask.dueDate ? new Date(newTask.dueDate).toISOString() : null,
        startDate: newTask.startDate ? new Date(newTask.startDate).toISOString() : null,
        createdAt: newTask.createdAt.toISOString(),
        updatedAt: newTask.updatedAt.toISOString(),
        completedAt: newTask.completedAt ? new Date(newTask.completedAt).toISOString() : null,
      };

      const performer = newTask.assignedBy
        ? await prisma.user.findUnique({ where: { id: newTask.assignedBy } })
        : null;

      await logActivity({
        action: 'created',
        entity: 'Task',
        entityId: newTask.id,
        description: `Created task: ${newTask.title}`,
        performedBy: {
          userId: newTask.assignedBy,
          name: performer?.name || 'Admin/User',
          email: performer?.email,
          role: performer?.role,
        },
        details: {
          assignedTo: newTask.assignedTo,
          project: newTask.project,
          priority: newTask.priority,
        },
        req,
      });

      res.json({ success: true, task: transformedTask });
    } catch (error: any) {
      if (error.code === 'P2002') {
        res.status(409).json({
          success: false,
          error: 'A task with this ID already exists. Please use a different ID or update the existing task.',
          code: 'P2002',
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to create task',
        details: 'Check server logs for more information',
      });
    }
  }
);

router.get(
  '/tasks/projects',
  authorize(['admin', 'super_admin', 'employee', 'supervisor']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const status = req.query.status ? String(req.query.status) : null;
      const memberId = req.query.memberId ? String(req.query.memberId) : null;

      const where: any = {};
      if (authUser.organizationId) where.organizationId = authUser.organizationId;

      if (authUser.role === 'employee' && memberId) {
        where.members = { hasEvery: [authUser.id, memberId] };
      } else if (authUser.role === 'employee') {
        where.members = { has: authUser.id };
      } else if (memberId) {
        where.members = { has: memberId };
      }

      if (status) where.status = status;

      const rawProjects = await prisma.project.findMany({ where, orderBy: { createdAt: 'desc' } });

      const empIds = [
        ...new Set([
          ...rawProjects.map((p) => p.projectManager).filter(Boolean),
          ...rawProjects.flatMap((p) => p.members || []).filter(Boolean),
        ]),
      ] as string[];

      const employees =
        empIds.length > 0
          ? await prisma.employee.findMany({
              where: { id: { in: empIds } },
              select: { id: true, personalDetails: true },
            })
          : [];
      const empMap = Object.fromEntries(
        employees.map((e) => {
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

      const projects = rawProjects.map((p) => ({
        ...p,
        projectManager: p.projectManager ? empMap[p.projectManager] || p.projectManager : null,
        members: (p.members || []).map((mId) => empMap[mId] || mId),
      }));

      res.json({ success: true, projects });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

router.post(
  '/tasks/projects',
  authorize(['admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      const body = { ...req.body };

      if (authUser.role === 'admin' && authUser.organizationId) {
        body.organizationId = authUser.organizationId;
      }

      const { _id, id: _bodyId, ...cleanBody } = body;
      const project = await prisma.project.create({
        data: {
          ...cleanBody,
          startDate: cleanBody.startDate ? new Date(cleanBody.startDate) : new Date(),
          endDate: cleanBody.endDate ? new Date(cleanBody.endDate) : null,
        },
      });

      await logActivity({
        action: 'created',
        entity: 'Project',
        entityId: project.id,
        description: `Created project: ${project.name}`,
        details: project,
        req,
      });

      res.status(201).json({ success: true, project });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

router.get('/tasks/projects/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawProject = await prisma.project.findUnique({ where: { id } });

    if (!rawProject) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    const empIds = [
      ...new Set([...(rawProject.projectManager ? [rawProject.projectManager] : []), ...(rawProject.members || [])]),
    ] as string[];
    const employees =
      empIds.length > 0
        ? await prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true },
          })
        : [];
    const empMap = Object.fromEntries(
      employees.map((e) => {
        const pd = (e.personalDetails as any) || {};
        return [
          e.id,
          { _id: e.id, id: e.id, personalDetails: { firstName: pd.firstName, lastName: pd.lastName } },
        ];
      })
    );

    const project = {
      ...rawProject,
      projectManager: rawProject.projectManager ? empMap[rawProject.projectManager] || rawProject.projectManager : null,
      members: (rawProject.members || []).map((mId) => empMap[mId] || mId),
    };

    res.json({ success: true, project });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/tasks/projects/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.project.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    const { id: _id, _id: _mongoId, ...updateData } = req.body;
    if (updateData.startDate) updateData.startDate = new Date(updateData.startDate);
    if (updateData.endDate) updateData.endDate = new Date(updateData.endDate);

    const project = await prisma.project.update({ where: { id }, data: updateData });

    await logActivity({
      action: 'updated',
      entity: 'Project',
      entityId: project.id,
      description: `Updated project: ${project.name}`,
      details: req.body,
      req,
    });

    res.json({ success: true, project });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/tasks/projects/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.project.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    const project = await prisma.project.delete({ where: { id } });

    await logActivity({
      action: 'deleted',
      entity: 'Project',
      entityId: project.id,
      description: `Deleted project: ${project.name}`,
      req,
    });

    res.json({ success: true, message: 'Project deleted' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/tasks/timesheets', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    let employeeId = req.query.employeeId ? String(req.query.employeeId) : null;
    const weekStartDate = req.query.weekStartDate ? String(req.query.weekStartDate) : null;
    const status = req.query.status ? String(req.query.status) : null;

    if (authUser.role === 'employee') employeeId = authUser.id;

    const where: any = { organizationId: authUser.organizationId };
    if (employeeId) where.employee = employeeId;
    if (weekStartDate) where.weekStartDate = new Date(weekStartDate);
    if (status) where.status = status;

    const rawTimesheets = await prisma.timesheet.findMany({
      where,
      orderBy: { weekStartDate: 'desc' },
    });

    const empIds = [...new Set(rawTimesheets.map((t) => t.employee).filter(Boolean))] as string[];
    const employees =
      empIds.length > 0
        ? await prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true },
          })
        : [];
    const empMap = Object.fromEntries(
      employees.map((e) => {
        const pd = (e.personalDetails as any) || {};
        return [
          e.id,
          { _id: e.id, id: e.id, personalDetails: { firstName: pd.firstName, lastName: pd.lastName } },
        ];
      })
    );

    const timesheets = rawTimesheets.map((t) => ({
      ...t,
      employee: t.employee ? empMap[t.employee] || t.employee : null,
    }));

    if (employeeId && weekStartDate && timesheets.length > 0) {
      const rawEntries = await prisma.timesheetEntry.findMany({
        where: { timesheet: timesheets[0].id },
      });

      const projectIds = [...new Set(rawEntries.map((e) => e.project).filter(Boolean))] as string[];
      const taskIds = [...new Set(rawEntries.map((e) => e.task).filter(Boolean))] as string[];
      const [projects, tasks] = await Promise.all([
        projectIds.length > 0
          ? prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } })
          : [],
        taskIds.length > 0
          ? prisma.task.findMany({ where: { id: { in: taskIds } }, select: { id: true, title: true } })
          : [],
      ]);
      const projectMap = Object.fromEntries(projects.map((p) => [p.id, { _id: p.id, id: p.id, name: p.name }]));
      const taskMap = Object.fromEntries(tasks.map((t) => [t.id, { _id: t.id, id: t.id, title: t.title }]));

      const entries = rawEntries.map((e) => ({
        ...e,
        project: e.project ? projectMap[e.project] || e.project : null,
        task: e.task ? taskMap[e.task] || e.task : null,
      }));

      res.json({ success: true, timesheet: timesheets[0], entries });
      return;
    }

    res.json({ success: true, timesheets });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/tasks/timesheets', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { employee, weekStartDate, entries, status = 'Draft' } = req.body;

    if (authUser.role === 'employee' && employee !== authUser.id) {
      res.status(403).json({ success: false, error: 'Unauthorized: Cannot log hours for other employees' });
      return;
    }

    if (!employee || !weekStartDate) {
      res.status(400).json({ success: false, error: 'Employee and weekStartDate are required' });
      return;
    }

    const parsedWeekStart = new Date(weekStartDate);
    let timesheet = await prisma.timesheet.findFirst({
      where: { employee, weekStartDate: parsedWeekStart },
    });

    if (timesheet && timesheet.status === 'Approved') {
      res.status(400).json({ success: false, error: 'Cannot edit an approved timesheet' });
      return;
    }

    const totalHours = Array.isArray(entries)
      ? entries.reduce((acc: number, entry: any) => acc + (parseFloat(entry.hours) || 0), 0)
      : timesheet?.totalHours || 0;

    if (!timesheet) {
      timesheet = await prisma.timesheet.create({
        data: {
          employee,
          weekStartDate: parsedWeekStart,
          status,
          organizationId: authUser.organizationId || '',
          totalHours,
          submittedAt: status === 'Submitted' ? new Date() : null,
        },
      });
    } else {
      timesheet = await prisma.timesheet.update({
        where: { id: timesheet.id },
        data: {
          status,
          totalHours: Array.isArray(entries) ? totalHours : timesheet.totalHours,
          submittedAt: Array.isArray(entries) && status === 'Submitted' ? new Date() : timesheet.submittedAt,
        },
      });
    }

    if (entries && Array.isArray(entries)) {
      await prisma.timesheetEntry.deleteMany({ where: { timesheet: timesheet.id } });
      if (entries.length > 0) {
        const entriesToCreate = entries.map((entry: any) => ({
          timesheet: timesheet!.id,
          employee,
          project: entry.project,
          task: entry.task && entry.task !== '' ? entry.task : null,
          date: new Date(entry.date),
          hours: parseFloat(entry.hours) || 0,
          description: entry.description || null,
          isBillable: entry.isBillable !== undefined ? Boolean(entry.isBillable) : true,
        }));
        await prisma.timesheetEntry.createMany({ data: entriesToCreate });
      }
    }

    await logActivity({
      action: status === 'Submitted' ? 'submitted' : 'saved',
      entity: 'Timesheet',
      entityId: timesheet.id,
      description: `${status === 'Submitted' ? 'Submitted' : 'Saved Draft'} timesheet for week starting ${weekStartDate}`,
      req,
    });

    res.json({ success: true, timesheet });
  } catch (error) {
    const err = error as Error;
    console.error('Timesheet POST Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/tasks/timesheets/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawTimesheet = await prisma.timesheet.findUnique({ where: { id } });

    if (!rawTimesheet) {
      res.status(404).json({ success: false, error: 'Timesheet not found' });
      return;
    }

    const emp = rawTimesheet.employee
      ? await prisma.employee.findUnique({
          where: { id: rawTimesheet.employee },
          select: { id: true, employeeId: true, personalDetails: true },
        })
      : null;

    const pd = (emp?.personalDetails as any) || {};
    const timesheet = {
      ...rawTimesheet,
      employee: emp
        ? {
            _id: emp.id,
            id: emp.id,
            employeeId: emp.employeeId,
            personalDetails: { firstName: pd.firstName, lastName: pd.lastName },
          }
        : rawTimesheet.employee,
    };

    res.json({ success: true, timesheet });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/tasks/timesheets/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { status, adminNotes, approvedBy } = req.body;

    const existing = await prisma.timesheet.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Timesheet not found' });
      return;
    }

    const updateData: any = {};
    if (status) updateData.status = status;
    if (adminNotes !== undefined) updateData.adminNotes = adminNotes;
    if (status === 'Approved') {
      updateData.approvedBy = approvedBy;
      updateData.approvedAt = new Date();
    }

    const timesheet = await prisma.timesheet.update({ where: { id }, data: updateData });

    await logActivity({
      action: status ? status.toLowerCase() : 'updated',
      entity: 'Timesheet',
      entityId: timesheet.id,
      description: `${status || 'Updated'} timesheet for week starting ${timesheet.weekStartDate}`,
      req,
    });

    res.json({ success: true, timesheet });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

async function populateAndTransformTask(task: any) {
  if (!task) return null;

  const [assigneeUser, assigneeEmp, assignerUser] = await Promise.all([
    task.assignedTo
      ? prisma.user.findUnique({ where: { id: task.assignedTo }, select: { id: true, name: true, email: true } })
      : null,
    task.assignedTo
      ? prisma.employee.findUnique({ where: { id: task.assignedTo }, select: { id: true, personalDetails: true } })
      : null,
    task.assignedBy
      ? prisma.user.findUnique({ where: { id: task.assignedBy }, select: { id: true, name: true } })
      : null,
  ]);

  let assignedTo = task.assignedTo || null;
  if (assigneeUser) {
    assignedTo = { _id: assigneeUser.id, name: assigneeUser.name, email: assigneeUser.email };
  } else if (assigneeEmp) {
    const pd = (assigneeEmp.personalDetails as any) || {};
    const fullName = `${pd.firstName || ''} ${pd.lastName || ''}`.trim();
    assignedTo = { _id: assigneeEmp.id, name: fullName || 'Unknown', email: pd.email || null };
  }

  return {
    ...task,
    _id: task.id,
    dueDate: task.dueDate ? new Date(task.dueDate).toISOString() : null,
    startDate: task.startDate ? new Date(task.startDate).toISOString() : null,
    createdAt: task.createdAt ? new Date(task.createdAt).toISOString() : null,
    updatedAt: task.updatedAt ? new Date(task.updatedAt).toISOString() : null,
    completedAt: task.completedAt ? new Date(task.completedAt).toISOString() : null,
    assignedTo,
    assignedBy: assignerUser ? { _id: assignerUser.id, name: assignerUser.name } : task.assignedBy || null,
    dependencies: task.dependencies || [],
  };
}

router.get('/tasks/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!id) {
      res.status(400).json({ success: false, error: 'Invalid task ID format' });
      return;
    }

    const task = await prisma.task.findUnique({ where: { id } });
    if (!task) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    const transformedTask = await populateAndTransformTask(task);
    res.json({ success: true, task: transformedTask });
  } catch (error) {
    console.error('Error in task GET API:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch task' });
  }
});

router.put('/tasks/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!id) {
      res.status(400).json({ success: false, error: 'Invalid task ID format' });
      return;
    }

    const existingTask = await prisma.task.findUnique({ where: { id } });
    if (!existingTask) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    const { id: _id, _id: _mongoId, updatedBy, ...updateData } = req.body;
    const finalUpdate: any = { ...updateData };
    if (finalUpdate.dueDate) finalUpdate.dueDate = new Date(finalUpdate.dueDate);
    if (finalUpdate.startDate) finalUpdate.startDate = new Date(finalUpdate.startDate);
    if (finalUpdate.completedAt) finalUpdate.completedAt = new Date(finalUpdate.completedAt);
    if (finalUpdate.nextRecurrenceDate) finalUpdate.nextRecurrenceDate = new Date(finalUpdate.nextRecurrenceDate);

    if (updateData.status === 'Completed' && !updateData.completedAt) {
      finalUpdate.completedAt = new Date();
    }
    if (updateData.status && updateData.status !== 'Completed' && existingTask.status === 'Completed') {
      finalUpdate.completedAt = null;
    }

    const updatedTask = await prisma.task.update({ where: { id }, data: finalUpdate });
    const transformedTask = await populateAndTransformTask(updatedTask);

    let performer = null;
    if (updatedBy) {
      performer = await prisma.user.findUnique({ where: { id: updatedBy } });
    }

    await logActivity({
      action: 'updated',
      entity: 'Task',
      entityId: updatedTask.id,
      description: `Updated task: ${updatedTask.title}`,
      performedBy: {
        userId: updatedBy || 'System',
        name: performer?.name || 'Admin/User',
        email: performer?.email,
        role: performer?.role,
      },
      details: { status: updatedTask.status, priority: updatedTask.priority },
      req,
    });

    res.json({ success: true, task: transformedTask });
  } catch (error) {
    console.error('Error in task PUT API:', error);
    res.status(500).json({ success: false, error: 'Failed to update task' });
  }
});

router.delete('/tasks/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!id) {
      res.status(400).json({ success: false, error: 'Invalid task ID format' });
      return;
    }

    const existingTask = await prisma.task.findUnique({ where: { id } });
    if (!existingTask) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    await prisma.task.delete({ where: { id } });

    await logActivity({
      action: 'deleted',
      entity: 'Task',
      entityId: id,
      description: `Deleted task: ${id}`,
      req,
    });

    res.json({ success: true, message: 'Task deleted successfully' });
  } catch (error) {
    console.error('Error in task DELETE API:', error);
    res.status(500).json({ success: false, error: 'Failed to delete task' });
  }
});

export default router;
