import { Router, type Response } from 'express';
import bcrypt from 'bcryptjs';
import prisma from '../../config/prisma.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';
import { sendEmail } from '../../utils/email/service.js';
import { getSystemNotificationTemplate } from '../../utils/email/templates/index.js';

const router = Router();
router.use(authenticate);

// ============================================================================
// Helpers
// ============================================================================

async function resolveEmployeeId(authUserId: string) {
  if (!authUserId) return authUserId;
  const emp = await prisma.employee.findUnique({ where: { id: authUserId }, select: { id: true } });
  if (emp) return emp.id;

  const userRec = await prisma.user.findUnique({
    where: { id: authUserId },
    select: { employeeId: true, email: true },
  });
  if (userRec) {
    let mappedEmp = null;
    if (userRec.employeeId) {
      mappedEmp = await prisma.employee.findUnique({
        where: { employeeId: userRec.employeeId },
        select: { id: true },
      });
    }
    if (!mappedEmp && userRec.email) {
      mappedEmp = await prisma.employee.findFirst({
        where: { personalDetails: { path: ['email'], equals: userRec.email } },
        select: { id: true },
      });
    }
    if (mappedEmp) return mappedEmp.id;
  }
  return authUserId;
}

// ============================================================================
// /organizations
// ============================================================================

router.get('/organizations', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const status = req.query.status ? String(req.query.status) : undefined;
    const search = req.query.search ? String(req.query.search) : undefined;

    const skip = (page - 1) * limit;
    const where: Record<string, any> = {};

    if (status && status !== 'all') where.status = status;
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.id = authUser.organizationId;
    }
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [organizations, total] = await Promise.all([
      prisma.organization.findMany({ where, skip, take: limit, orderBy: { createdAt: 'desc' } }),
      prisma.organization.count({ where }),
    ]);

    res.json({
      success: true,
      organizations,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('GET ORGANIZATIONS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/organizations', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { id, _id, ...updates } = req.body;
    const orgId = id || _id;

    if (!orgId) {
      res.status(400).json({ success: false, error: 'Organization ID is required' });
      return;
    }
    if (authUser.role !== 'super_admin' && authUser.organizationId !== orgId) {
      res.status(403).json({ success: false, error: 'Unauthorized to update this organization' });
      return;
    }

    const existing = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Organization not found' });
      return;
    }

    const updatedOrg = await prisma.organization.update({
      where: { id: orgId },
      data: { ...updates, updatedBy: authUser.id },
    });

    res.json({ success: true, message: 'Organization updated successfully', organization: updatedOrg });
  } catch (error) {
    const err = error as Error;
    console.error('PUT ORGANIZATIONS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /dashboard/stats
// ============================================================================

router.get('/dashboard/stats', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const organizationId = req.user?.organizationId || undefined;
    const orgWhere = organizationId ? { organizationId } : {};

    const [totalProjects, activeProjects, totalTasks, completedTasks, totalEmployees, pendingTimesheets, tasks] = await Promise.all([
      prisma.project.count({ where: orgWhere }),
      prisma.project.count({ where: { ...orgWhere, status: { not: 'Completed' } } }),
      prisma.task.count({ where: orgWhere }),
      prisma.task.count({ where: { ...orgWhere, status: 'Completed' } }),
      prisma.employee.count({
        where: {
          status: 'Active',
          ...(organizationId ? { jobDetails: { path: ['organizationId'], equals: organizationId } } : {}),
        },
      }),
      prisma.timesheet.count({ where: { ...orgWhere, status: 'Submitted' } }),
      prisma.task.findMany({ where: orgWhere, select: { progress: true } }),
    ]);

    const averageProgress = tasks.length > 0
      ? Math.round(tasks.reduce((acc, t) => acc + (t.progress || 0), 0) / tasks.length)
      : 0;

    const topProjects = await prisma.project.findMany({
      where: { ...orgWhere, status: { not: 'Completed' } },
      take: 5,
    });

    const managerIds = [...new Set(topProjects.map((p) => p.projectManager).filter(Boolean))] as string[];
    const managers = managerIds.length > 0
      ? await prisma.employee.findMany({ where: { id: { in: managerIds } }, select: { id: true, personalDetails: true } })
      : [];
    const managerMap = new Map(managers.map((m) => [m.id, m]));

    const projectDetails = await Promise.all(
      topProjects.map(async (p) => {
        const projectTasks = await prisma.task.findMany({ where: { project: p.id }, select: { progress: true } });
        const progress = projectTasks.length > 0
          ? Math.round(projectTasks.reduce((acc, t) => acc + (t.progress || 0), 0) / projectTasks.length)
          : 0;
        const pm = p.projectManager ? managerMap.get(p.projectManager) : null;
        const pmPd = pm?.personalDetails as Record<string, any> | undefined;
        return {
          ...p,
          projectManager: pm
            ? {
                _id: pm.id,
                id: pm.id,
                personalDetails: { firstName: pmPd?.firstName, lastName: pmPd?.lastName },
              }
            : p.projectManager,
          progress,
          taskCount: projectTasks.length,
        };
      })
    );

    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const contributors = await prisma.timesheetEntry.groupBy({
      by: ['employee'],
      where: { date: { gte: thirtyDaysAgo } },
      _sum: { hours: true },
      orderBy: { _sum: { hours: 'desc' } },
      take: 5,
    });

    const contributorEmpIds = contributors.map((c) => c.employee).filter(Boolean) as string[];
    const contributorEmps = contributorEmpIds.length > 0
      ? await prisma.employee.findMany({ where: { id: { in: contributorEmpIds } }, select: { id: true, personalDetails: true } })
      : [];
    const contributorMap = new Map(contributorEmps.map((e) => [e.id, e]));

    const recentActivity = await prisma.activityLog.findMany({ orderBy: { createdAt: 'desc' }, take: 5 });

    res.json({
      success: true,
      stats: {
        totalProjects,
        activeProjects,
        totalTasks,
        completedTasks,
        totalEmployees,
        pendingTimesheets,
        averageProgress,
        topProjects: projectDetails,
        topContributors: contributors.map((c) => {
          const emp = c.employee ? contributorMap.get(c.employee) : null;
          const pd = emp?.personalDetails as Record<string, any> | undefined;
          return {
            name: emp ? `${pd?.firstName || ''} ${pd?.lastName || ''}`.trim() : 'Unknown',
            hours: c._sum?.hours || 0,
          };
        }),
        recentActivity,
      },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /profile
// ============================================================================

router.get('/profile', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      omit: { password: true },
    });
    res.json({ success: true, data: user });
  } catch (error) {
    const err = error as Error;
    console.error('GET PROFILE ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/profile', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const updatedUser = await prisma.user.update({
      where: { id: req.user!.id },
      data: { name: req.body.name },
      omit: { password: true },
    });
    res.json({ success: true, data: updatedUser, message: 'Profile updated successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('PUT PROFILE ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /change-password
// ============================================================================

router.post('/change-password', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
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
      res.status(400).json({ success: false, error: 'New password must be at least 8 characters long' });
      return;
    }

    const dbUser = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!dbUser) {
      res.status(404).json({ success: false, error: 'Admin not found' });
      return;
    }

    const isMatch = await bcrypt.compare(currentPassword, dbUser.password);
    if (!isMatch) {
      res.status(401).json({ success: false, error: 'Invalid current password' });
      return;
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({ where: { id: req.user!.id }, data: { password: hashedPassword } });

    res.status(200).json({ success: true, message: 'Password updated successfully' });
  } catch (error) {
    console.error('Change Password Error:', error);
    res.status(500).json({ success: false, error: 'An internal server error occurred' });
  }
});

// ============================================================================
// /notifications
// ============================================================================

router.get('/notifications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const where = user.role === 'admin' ? {} : { employee: user.id };

    const notifications = await prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const orgIds = [...new Set(notifications.map((n) => n.organization).filter(Boolean))] as string[];
    const deptIds = [...new Set(notifications.map((n) => n.department).filter(Boolean))] as string[];
    const empIds = [
      ...new Set([
        ...notifications.map((n) => n.employee).filter(Boolean),
        ...notifications.flatMap((n) => n.employees || []).filter(Boolean),
      ]),
    ] as string[];

    const [orgs, depts, emps] = await Promise.all([
      orgIds.length > 0 ? prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : [],
      deptIds.length > 0 ? prisma.department.findMany({ where: { id: { in: deptIds } }, select: { id: true, departmentName: true } }) : [],
      empIds.length > 0 ? prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, personalDetails: true, employeeId: true } }) : [],
    ]);

    const orgMap = new Map(orgs.map((o) => [o.id, o]));
    const deptMap = new Map(depts.map((d) => [d.id, d]));
    const empMap = new Map(emps.map((e) => [e.id, e]));

    const formattedNotifications = notifications.map((notification) => {
      const org = notification.organization ? orgMap.get(notification.organization) : null;
      const dept = notification.department ? deptMap.get(notification.department) : null;
      const emp = notification.employee ? empMap.get(notification.employee) : null;
      const empList = (notification.employees || []).map((id) => empMap.get(id)).filter(Boolean);
      const empPd = emp?.personalDetails as Record<string, any> | undefined;

      return {
        _id: notification.id,
        id: notification.id,
        type: notification.type,
        title: notification.title,
        message: notification.message,
        priority: notification.priority,
        read: notification.readBy?.includes(user.id) || false,
        createdAt: notification.createdAt,
        organization: org?.name || null,
        details: notification.details,
        audienceType: notification.audienceType || 'individual',
        department: dept?.departmentName || null,
        employee: emp ? `${empPd?.firstName || ''} ${empPd?.lastName || ''}`.trim() : null,
        employees:
          empList.length > 0
            ? empList.map((e: any) => {
                const pd = e.personalDetails as Record<string, any> | undefined;
                return `${pd?.firstName || ''} ${pd?.lastName || ''}`.trim();
              })
            : null,
      };
    });

    res.json({ success: true, notifications: formattedNotifications });
  } catch (error) {
    console.error('Error fetching notifications:', error);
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

    if (user.role !== 'admin' && notification.employee?.toString() !== user.id) {
      res.status(403).json({ message: 'Unauthorized' });
      return;
    }

    const currentReadBy = notification.readBy || [];
    if (!currentReadBy.includes(user.id)) {
      await prisma.notification.update({
        where: { id: notificationId },
        data: { readBy: [...currentReadBy, user.id] },
      });
    }

    res.json({ success: true, message: 'Notification marked as read' });
  } catch (error) {
    console.error('Error updating notification:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

router.post('/notifications', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    const { title, message, priority, type, audienceType, targetId, employees } = req.body;

    if (!title || !message) {
      res.status(400).json({ message: 'Title and message are required' });
      return;
    }

    const data: Record<string, any> = {
      type: type || 'system',
      title,
      message,
      priority: priority || 'medium',
      audienceType: audienceType || 'individual',
      organization: user.organizationId || null,
    };

    if (audienceType === 'team') {
      data.department = targetId;
    } else if (audienceType === 'individual') {
      if (employees && Array.isArray(employees) && employees.length > 0) {
        data.employees = employees;
      } else if (targetId) {
        data.employee = targetId;
      }
    }

    const newNotification = await prisma.notification.create({ data: data as any });

    try {
      let targetEmails: string[] = [];
      const extractEmail = (e: any) => e.personalDetails?.workEmail || e.personalDetails?.email || e.jobDetails?.workEmail;

      if (audienceType === 'individual' && employees && employees.length > 0) {
        const emps = await prisma.employee.findMany({ where: { id: { in: employees } }, select: { personalDetails: true, jobDetails: true } });
        targetEmails = emps.map(extractEmail).filter(Boolean);
      } else if (audienceType === 'team' && targetId) {
        const emps = await prisma.employee.findMany({
          where: { status: 'Active', jobDetails: { path: ['departmentId'], equals: targetId } },
          select: { personalDetails: true, jobDetails: true },
        });
        targetEmails = emps.map(extractEmail).filter(Boolean);
      } else if (audienceType === 'organization' && user.organizationId) {
        const emps = await prisma.employee.findMany({
          where: { status: 'Active', jobDetails: { path: ['organizationId'], equals: user.organizationId } },
          select: { personalDetails: true, jobDetails: true },
        });
        targetEmails = emps.map(extractEmail).filter(Boolean);
      }

      if (targetEmails.length > 0) {
        const origin = req.headers.origin || 'http://localhost:3000';
        const { subject, html } = getSystemNotificationTemplate({
          title: newNotification.title,
          message: newNotification.message,
          priority: newNotification.priority,
          dashboardUrl: origin,
        });

        targetEmails.forEach((email) => {
          sendEmail({ to: email, subject, html }).catch((err: unknown) =>
            console.error('Failed to send notification email to', email, err)
          );
        });
      }
    } catch (emailError) {
      console.error('Error sending notification emails:', emailError);
    }

    res.json({ success: true, message: 'Notification sent successfully', notification: newNotification });
  } catch (error) {
    console.error('Error creating notification:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
});

// ============================================================================
// /approvals/attendance
// ============================================================================

router.get('/approvals/attendance', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const currentEmployeeId = await resolveEmployeeId(authUser.id);
    const status = String(req.query.status || 'Pending');

    const where: Record<string, any> = { status };
    if (authUser.role !== 'admin' && authUser.role !== 'super_admin') {
      where.approver = currentEmployeeId;
    }

    const rawRequests = await prisma.attendanceRegularization.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    const empIds = [...new Set(rawRequests.map((r) => r.employee).filter(Boolean))] as string[];
    const employees = empIds.length
      ? await prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, employeeId: true, personalDetails: true },
        })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, e]));

    const requests = rawRequests.map((r) => ({
      ...r,
      employee: (r.employee && empMap.get(r.employee)) || r.employee,
    }));

    res.json({ success: true, requests });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching attendance approvals:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/approvals/attendance', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const currentEmployeeId = await resolveEmployeeId(authUser.id);
    const { requestId, status, remarks } = req.body;

    if (!requestId || !status) {
      res.status(400).json({ success: false, error: 'ID and Status are required' });
      return;
    }

    const existingReg = await prisma.attendanceRegularization.findUnique({ where: { id: requestId } });
    if (!existingReg) {
      res.status(404).json({ success: false, error: 'Request not found' });
      return;
    }

    const emp = existingReg.employee ? await prisma.employee.findUnique({ where: { id: existingReg.employee } }) : null;

    if (existingReg.approver !== currentEmployeeId && authUser.role !== 'super_admin' && authUser.role !== 'admin') {
      res.status(403).json({ success: false, error: 'Forbidden: You are not the assigned approver' });
      return;
    }

    const reg = await prisma.attendanceRegularization.update({
      where: { id: requestId },
      data: { status, remarks, approvedBy: currentEmployeeId, approvedAt: new Date() },
    });

    const empPd = emp?.personalDetails as Record<string, any> | undefined;

    if (status === 'Approved') {
      const attendanceDate = new Date(reg.date);
      const startOfDay = new Date(attendanceDate);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(attendanceDate);
      endOfDay.setHours(23, 59, 59, 999);

      const targetStatus = reg.type === 'Half-Day' ? 'Half-day' : 'Present';
      const notes = `Approved ${reg.type}: ${reg.reason}${remarks ? ` | Manager Comment: ${remarks}` : ''}`;

      const existingAtt = await prisma.attendance.findFirst({
        where: { employee: reg.employee, date: { gte: startOfDay, lte: endOfDay } },
      });

      if (existingAtt) {
        await prisma.attendance.update({
          where: { id: existingAtt.id },
          data: { status: targetStatus, notes, attendanceMethod: 'Manual' },
        });
      } else {
        await prisma.attendance.create({
          data: { employee: reg.employee, date: startOfDay, status: targetStatus, notes, attendanceMethod: 'Manual' },
        });
      }

      try {
        const month = attendanceDate.getMonth() + 1;
        const year = attendanceDate.getFullYear();
        const orgId = reg.organizationId;

        if (orgId) {
          const activeRun = await prisma.payrollRun.findFirst({
            where: { organizationId: orgId, month, year, status: { in: ['Draft', 'Processing'] } },
          });
          if (activeRun) {
            const existingLogs = Array.isArray(activeRun.logs) ? activeRun.logs : [];
            await prisma.payrollRun.update({
              where: { id: activeRun.id },
              data: {
                needsRecalculation: true,
                recalculationReason: `Approved Regularization for ${empPd?.firstName || ''} on ${attendanceDate.toDateString()}`,
                logs: [
                  ...existingLogs,
                  {
                    message: `Attendance updated via approval for ${empPd?.firstName || ''}. Recalculation advised.`,
                    level: 'warning',
                    employeeId: emp?.id,
                  },
                ],
              },
            });
          }
        }
      } catch (payrollErr) {
        console.error('Non-critical error updating payroll run for approval:', payrollErr);
      }
    }

    if (empPd?.email) {
      const isApproved = reg.status === 'Approved';
      const color = isApproved ? '#10b981' : '#ef4444';
      const subject = `📢 Attendance Request ${reg.status}: ${new Date(reg.date).toDateString()}`;
      const html = `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#334155;"><div style="max-width:600px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;"><div style="background:${color};color:white;padding:20px;text-align:center;"><h2 style="margin:0;">Request ${reg.status}</h2></div><div style="padding:30px;"><p>Your request for <strong>${reg.type}</strong> on <strong>${new Date(reg.date).toDateString()}</strong> has been ${reg.status.toLowerCase()}.</p>${reg.remarks ? `<div style="background:#f1f5f9;padding:15px;border-radius:8px;border-top:2px solid ${color};margin-top:20px;"><strong>Manager Remarks:</strong><br/>${reg.remarks}</div>` : ''}<p style="margin-top:20px;">The attendance records have been updated accordingly.</p></div></div></body></html>`;
      sendEmail({ to: empPd.email, subject, html }).catch((emailErr: unknown) =>
        console.error('Non-critical error sending status update email:', emailErr)
      );
    }

    res.json({ success: true, message: `Request ${status.toLowerCase()} successfully` });
  } catch (error) {
    const err = error as Error;
    console.error('Error processing attendance approval:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
