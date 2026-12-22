import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';
import { sendEmail } from '../../utils/email/service.js';

const router = Router();
router.use(authenticate);

// GET /notifications
router.get('/notifications', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const notifications = await prisma.notification.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const orgIds = [...new Set(notifications.map((n) => n.organization).filter((id): id is string => Boolean(id)))];
    const orgs = orgIds.length
      ? await prisma.organization.findMany({
          where: { id: { in: orgIds } },
          select: { id: true, name: true },
        })
      : [];
    const orgMap = new Map(orgs.map((o) => [o.id, o]));

    const formattedNotifications = notifications.map((notification) => ({
      _id: notification.id,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      priority: notification.priority,
      read: (notification.readBy?.length || 0) > 0,
      createdAt: notification.createdAt,
      organization: notification.organization ? orgMap.get(notification.organization)?.name || null : null,
      details: notification.details,
    }));

    res.json({ success: true, notifications: formattedNotifications });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching notifications:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /notifications (mark notification as read)
router.put('/notifications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { notificationId } = req.body || {};

    if (!notificationId) {
      res.status(400).json({ success: false, error: 'notificationId is required' });
      return;
    }

    const existing = await prisma.notification.findUnique({ where: { id: String(notificationId) } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Notification not found' });
      return;
    }

    if (!existing.readBy?.includes('admin')) {
      await prisma.notification.update({
        where: { id: String(notificationId) },
        data: { readBy: { push: 'admin' } },
      });
    }

    res.json({ success: true, message: 'Notification marked as read' });
  } catch (error) {
    const err = error as Error;
    console.error('Error updating notification:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /notifications/:id/read
router.put('/notifications/:id/read', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.notification.findUnique({ where: { id } });
    if (existing && !existing.readBy?.includes('admin')) {
      await prisma.notification.update({
        where: { id },
        data: { readBy: { push: 'admin' } },
      });
    }

    res.json({
      success: true,
      message: 'Notification marked as read',
      notificationId: id,
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error marking notification as read:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /notification-settings
router.get('/notification-settings', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const settings = {
      attendanceReportEmail: process.env.ATTENDANCE_REPORT_EMAIL || '',
      attendanceThresholdEmail: process.env.ATTENDANCE_THRESHOLD_EMAIL || '',
      documentReminderEmail: process.env.DOCUMENT_REMINDER_EMAIL || '',
      cronSecret: process.env.CRON_SECRET || '',
      enableCron: process.env.ENABLE_CRON !== 'false',
      smtpHost: process.env.SMTP_HOST || '',
      smtpPort: process.env.SMTP_PORT || '',
      smtpUser: process.env.SMTP_USER || '',
      smtpPass: process.env.SMTP_PASS || '',
    };

    res.json({ success: true, settings });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /notification-settings
router.put('/notification-settings', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      attendanceReportEmail,
      attendanceThresholdEmail,
      documentReminderEmail,
      cronSecret,
      enableCron,
      smtpHost,
      smtpPort,
      smtpUser,
      smtpPass,
    } = req.body || {};

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (attendanceReportEmail && !emailRegex.test(attendanceReportEmail)) {
      res.status(400).json({ success: false, error: 'Invalid attendance report email format' });
      return;
    }
    if (attendanceThresholdEmail && !emailRegex.test(attendanceThresholdEmail)) {
      res.status(400).json({ success: false, error: 'Invalid threshold alert email format' });
      return;
    }
    if (documentReminderEmail && !emailRegex.test(documentReminderEmail)) {
      res.status(400).json({ success: false, error: 'Invalid document reminder email format' });
      return;
    }

    res.json({
      success: true,
      message:
        'Notification settings updated successfully. Note: Environment variables may need to be updated manually.',
      settings: {
        attendanceReportEmail,
        attendanceThresholdEmail,
        documentReminderEmail,
        cronSecret,
        enableCron,
        smtpHost,
        smtpPort,
        smtpUser,
        smtpPass: smtpPass ? '***' : '',
      },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /test-email
router.post('/test-email', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { emailType } = req.body || {};

    if (!emailType) {
      res.status(400).json({ success: false, error: 'Email type is required' });
      return;
    }

    let subject = '';
    let htmlContent = '';
    let recipientEmail = '';

    switch (emailType) {
      case 'attendance-report':
        subject = 'Test: Daily Attendance Report';
        recipientEmail = process.env.ATTENDANCE_REPORT_EMAIL || process.env.EMAIL_USER || '';
        htmlContent = `<div style="font-family: Arial, sans-serif; padding: 20px;"><h2>📊 Test Attendance Report</h2><p>This is a test email for the attendance report notification system.</p><p>Sent at ${new Date().toLocaleString()}</p></div>`;
        break;
      case 'threshold-alert':
        subject = 'Test: Attendance Threshold Alert';
        recipientEmail = process.env.ATTENDANCE_THRESHOLD_EMAIL || process.env.EMAIL_USER || '';
        htmlContent = `<div style="font-family: Arial, sans-serif; padding: 20px;"><h2>🚨 Test Threshold Alert</h2><p>This is a test email for the attendance threshold alert notification system.</p><p>Sent at ${new Date().toLocaleString()}</p></div>`;
        break;
      case 'document-reminder':
        subject = 'Test: Document Reminder';
        recipientEmail = process.env.DOCUMENT_REMINDER_EMAIL || process.env.EMAIL_USER || '';
        htmlContent = `<div style="font-family: Arial, sans-serif; padding: 20px;"><h2>📋 Test Document Reminder</h2><p>This is a test email for the document reminder notification system.</p><p>Sent at ${new Date().toLocaleString()}</p></div>`;
        break;
      default:
        res.status(400).json({ success: false, error: 'Invalid email type' });
        return;
    }

    const result = await sendEmail({ to: recipientEmail, subject, html: htmlContent });
    if (!result.success) {
      res.status(500).json({ success: false, error: result.error || 'Failed to send test email' });
      return;
    }

    res.json({
      success: true,
      message: `Test email sent successfully to ${recipientEmail}`,
      messageId: result.messageId,
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error sending test email:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
