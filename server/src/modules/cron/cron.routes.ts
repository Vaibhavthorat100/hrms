import { Router, type Request, type Response } from 'express';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/prisma.js';
import { sendEmail } from '../../utils/email/service.js';
import { triggerAttendanceReportNow, getCronStatus } from '../../utils/cron/attendance-cron.js';

const router = Router();

interface BreakdownBucket {
  present: number;
  absent: number;
  onLeave: number;
  total: number;
}

function generateAttendanceReportHTML(reportData: {
  date: Date;
  summary: {
    present: number;
    absent: number;
    onLeave: number;
    presentPercentage: string | number;
    absentPercentage: string | number;
    leavePercentage: string | number;
  };
  employeeTypeBreakdown: Record<string, BreakdownBucket>;
  organizationBreakdown: Record<string, BreakdownBucket>;
  totalEmployees: number;
}) {
  const { date, summary, employeeTypeBreakdown, organizationBreakdown, totalEmployees } = reportData;

  const renderRows = (breakdown: Record<string, BreakdownBucket>) =>
    Object.entries(breakdown)
      .map(([label, data]) => {
        const rate = data.total > 0 ? ((data.present / data.total) * 100).toFixed(1) : 0;
        return `
          <tr>
            <td><strong>${label}</strong></td>
            <td style="color:#28a745;font-weight:600;">${data.present}</td>
            <td style="color:#dc3545;font-weight:600;">${data.absent}</td>
            <td style="color:#ffc107;">${data.onLeave}</td>
            <td>${data.total}</td>
            <td><span style="color:#28a745;font-weight:600;">${rate}%</span></td>
          </tr>
        `;
      })
      .join('');

  return `
    <!DOCTYPE html>
    <html>
    <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 800px; margin: 0 auto; padding: 20px;">
      <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; border-radius: 10px; text-align: center; margin-bottom: 30px;">
        <h1 style="margin:0;">📊 Daily Attendance Report</h1>
        <p style="margin:10px 0 0 0;">${new Date(date).toLocaleDateString('en-US', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })}</p>
      </div>
      <p><strong>Total Employees:</strong> ${totalEmployees} | <strong>Present:</strong> ${summary.present} (${summary.presentPercentage}%) | <strong>Absent:</strong> ${summary.absent} (${summary.absentPercentage}%) | <strong>On Leave:</strong> ${summary.onLeave} (${summary.leavePercentage}%)</p>
      <h3>Attendance by Employee Type</h3>
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr style="background:#667eea;color:white;"><th style="padding:8px;text-align:left;">Employee Type</th><th>Present</th><th>Absent</th><th>On Leave</th><th>Total</th><th>Rate</th></tr></thead>
        <tbody>${renderRows(employeeTypeBreakdown)}</tbody>
      </table>
      ${
        Object.keys(organizationBreakdown).length > 0
          ? `<h3>Attendance by Organization</h3>
             <table style="width:100%;border-collapse:collapse;">
               <thead><tr style="background:#667eea;color:white;"><th style="padding:8px;text-align:left;">Organization</th><th>Present</th><th>Absent</th><th>On Leave</th><th>Total</th><th>Rate</th></tr></thead>
               <tbody>${renderRows(organizationBreakdown)}</tbody>
             </table>`
          : ''
      }
    </body>
    </html>
  `;
}

async function generateAndSendAttendanceReport() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const allEmployees = await prisma.employee.findMany({ where: { status: 'Active' } });
  const totalEmployees = allEmployees.length;

  const todayAttendance = await prisma.attendance.findMany({
    where: { date: { gte: today, lt: tomorrow } },
  });

  const summary = {
    present: 0,
    absent: 0,
    onLeave: 0,
    presentPercentage: '0' as string | number,
    absentPercentage: '0' as string | number,
    leavePercentage: '0' as string | number,
  };

  const employeeTypeBreakdown: Record<string, BreakdownBucket> = {};
  const organizationBreakdown: Record<string, BreakdownBucket> = {};

  const attendanceMap = new Map<string, (typeof todayAttendance)[number]>();
  todayAttendance.forEach((record) => {
    if (record.employee) attendanceMap.set(record.employee, record);
  });

  allEmployees.forEach((employee) => {
    const jd = (employee.jobDetails || {}) as Record<string, unknown>;
    const employeeType = (jd.employeeType as string) || 'Unknown';
    const orgObj = jd.organizationId as Record<string, unknown> | string | undefined;
    const organization =
      (typeof orgObj === 'object' && orgObj ? (orgObj.name as string) : undefined) ||
      (jd.organization as string) ||
      'Unknown';

    if (!employeeTypeBreakdown[employeeType]) {
      employeeTypeBreakdown[employeeType] = { present: 0, absent: 0, onLeave: 0, total: 0 };
    }
    if (!organizationBreakdown[organization]) {
      organizationBreakdown[organization] = { present: 0, absent: 0, onLeave: 0, total: 0 };
    }

    employeeTypeBreakdown[employeeType].total++;
    organizationBreakdown[organization].total++;

    const attendanceRecord = attendanceMap.get(employee.id);
    if (attendanceRecord?.status === 'Present') {
      summary.present++;
      employeeTypeBreakdown[employeeType].present++;
      organizationBreakdown[organization].present++;
    } else if (attendanceRecord?.status === 'On Leave') {
      summary.onLeave++;
      employeeTypeBreakdown[employeeType].onLeave++;
      organizationBreakdown[organization].onLeave++;
    } else {
      summary.absent++;
      employeeTypeBreakdown[employeeType].absent++;
      organizationBreakdown[organization].absent++;
    }
  });

  if (totalEmployees > 0) {
    summary.presentPercentage = ((summary.present / totalEmployees) * 100).toFixed(1);
    summary.absentPercentage = ((summary.absent / totalEmployees) * 100).toFixed(1);
    summary.leavePercentage = ((summary.onLeave / totalEmployees) * 100).toFixed(1);
  }

  const reportData = { date: today, summary, employeeTypeBreakdown, organizationBreakdown, totalEmployees };
  const emailHTML = generateAttendanceReportHTML(reportData);
  const recipientEmail = process.env.ATTENDANCE_REPORT_EMAIL || process.env.EMAIL_USER || '';

  const emailResult = await sendEmail({
    to: recipientEmail,
    subject: `Daily Attendance Report - ${today.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })}`,
    html: emailHTML,
  });

  return {
    success: emailResult.success,
    messageId: emailResult.messageId,
    reportData,
  };
}

function isAuthorizedCron(req: Request): boolean {
  const authHeader = req.headers.authorization;
  const cronSecret = process.env.CRON_SECRET || 'your-secret-key';
  return authHeader === `Bearer ${cronSecret}`;
}

// POST /attendance-report
router.post('/attendance-report', async (_req: Request, res: Response) => {
  try {
    const result = await generateAndSendAttendanceReport();
    res.json({ success: true, message: 'Attendance report sent successfully', data: result });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /attendance-report
router.get('/attendance-report', async (req: Request, res: Response) => {
  try {
    if (!isAuthorizedCron(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const result = await generateAndSendAttendanceReport();
    res.json({
      success: true,
      message: 'Attendance report sent successfully',
      timestamp: new Date().toISOString(),
      data: result,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message, timestamp: new Date().toISOString() });
  }
});

interface MissingDocItem {
  documentType?: string;
  reminderSent?: boolean;
  nextReminderDate?: string;
  reminderDate?: string;
}

async function processDocumentReminders() {
  const pendingReminders = await prisma.documentReminder.findMany({ where: { status: 'pending' } });
  const now = new Date();

  const dueReminders = pendingReminders.filter((r) => {
    const docs = Array.isArray(r.missingDocuments) ? (r.missingDocuments as MissingDocItem[]) : [];
    return docs.some((doc) => !doc.reminderSent && doc.nextReminderDate && new Date(doc.nextReminderDate) <= now);
  });

  const empIds = [...new Set(dueReminders.map((r) => r.employeeId).filter(Boolean))];
  const employees = empIds.length
    ? await prisma.employee.findMany({
        where: { id: { in: empIds } },
        select: { id: true, personalDetails: true, employeeId: true, jobDetails: true },
      })
    : [];
  const empMap = new Map(employees.map((e) => [e.id, e]));

  for (const reminder of dueReminders) {
    const employee = empMap.get(reminder.employeeId);
    if (!employee) continue;

    const missingDocs = Array.isArray(reminder.missingDocuments) ? (reminder.missingDocuments as MissingDocItem[]) : [];
    const unsentReminders = missingDocs.filter((doc) => !doc.reminderSent);

    if (unsentReminders.length === 0) {
      await prisma.documentReminder.update({ where: { id: reminder.id }, data: { status: 'completed' } });
      continue;
    }

    const pd = (employee.personalDetails || {}) as Record<string, unknown>;
    const jd = (employee.jobDetails || {}) as Record<string, unknown>;
    const recipientEmail =
      process.env.DOCUMENT_REMINDER_EMAIL || (pd.email as string) || process.env.EMAIL_USER || '';

    try {
      await sendEmail({
        to: recipientEmail,
        subject: `📄 Document Reminder - ${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2>📋 Document Submission Reminder</h2>
            <p>Employee <strong>${pd.firstName || ''} ${pd.lastName || ''}</strong> (${employee.employeeId}) in ${jd.department || 'N/A'} has missing required documents:</p>
            <ul>${unsentReminders.map((d) => `<li><strong>${d.documentType || 'Document'}</strong></li>`).join('')}</ul>
          </div>
        `,
      });

      const reminderDate = new Date().toISOString();
      const nextReminderDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const updatedDocs = missingDocs.map((doc) => ({
        ...doc,
        reminderSent: true,
        reminderDate,
        nextReminderDate,
      }));

      await prisma.documentReminder.update({
        where: { id: reminder.id },
        data: { missingDocuments: updatedDocs as Prisma.InputJsonValue },
      });
    } catch (err) {
      console.error(`Failed to send reminder for employee ${employee.employeeId}:`, err);
    }
  }

  return { processed: dueReminders.length };
}

// POST /document-reminders
router.post('/document-reminders', async (_req: Request, res: Response) => {
  try {
    const result = await processDocumentReminders();
    res.json({
      success: true,
      message: `Document reminders processed: ${result.processed} reminders sent`,
      data: result,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /document-reminders
router.get('/document-reminders', async (req: Request, res: Response) => {
  try {
    if (!isAuthorizedCron(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const result = await processDocumentReminders();
    res.json({
      success: true,
      message: `Document reminders processed: ${result.processed} reminders sent`,
      timestamp: new Date().toISOString(),
      data: result,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message, timestamp: new Date().toISOString() });
  }
});

// POST /trigger
router.post('/trigger', async (_req: Request, res: Response) => {
  try {
    await triggerAttendanceReportNow();
    res.json({
      success: true,
      message: 'Attendance report triggered successfully',
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /trigger
router.get('/trigger', async (_req: Request, res: Response) => {
  try {
    const status = getCronStatus();
    res.json({
      success: true,
      status,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
