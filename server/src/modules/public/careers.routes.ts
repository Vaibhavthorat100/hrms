import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import fs from 'fs/promises';
import path from 'path';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { sendEmail } from '../../utils/email/service.js';
import { getApplicationReceivedTemplate } from '../../utils/email/templates/recruitment.js';
import { processCandidateResumeInBackground } from '../../utils/recruitment/resume-processing.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

// POST /apply
router.post('/apply', upload.single('resume'), async (req: Request, res: Response) => {
  try {
    const { name, email, phone, jobId } = req.body || {};

    if (!name || !email || !jobId) {
      res.status(400).json({ success: false, error: 'Name, email, and Job ID are required' });
      return;
    }

    const job = await prisma.jobRequisition.findUnique({ where: { id: String(jobId) } });
    if (!job) {
      res.status(404).json({ success: false, error: 'Job not found' });
      return;
    }

    const normalizedEmail = String(email).toLowerCase();
    const existing = await prisma.candidate.findFirst({
      where: {
        email: normalizedEmail,
        organizationId: job.organizationId,
        jobRequisition: String(jobId),
      },
    });
    if (existing) {
      res.status(400).json({ success: false, error: 'Email already exists for this position' });
      return;
    }

    let resumeUrl: string | null = null;
    if (req.file && req.file.buffer.length > 0) {
      const fileName = `resume_${Date.now()}_${String(name).replace(/\s+/g, '_').toLowerCase()}.pdf`;
      const uploadDir = path.join(process.cwd(), 'public', 'uploads', 'resumes');
      const filePath = path.join(uploadDir, fileName);

      try {
        await fs.mkdir(uploadDir, { recursive: true });
        await fs.writeFile(filePath, req.file.buffer);
        resumeUrl = `/uploads/resumes/${fileName}`;
      } catch (fsErr) {
        console.error('Failed to save resume locally:', fsErr);
      }
    }

    const candidate = await prisma.candidate.create({
      data: {
        name: String(name),
        email: normalizedEmail,
        phone: phone ? String(phone) : null,
        jobRequisition: String(jobId),
        organizationId: job.organizationId,
        source: 'Careers Portal',
        status: 'Applied',
        resumeUrl,
        resumeParseStatus: resumeUrl ? 'queued' : 'failed',
        resumeParseRequestedAt: resumeUrl ? new Date() : null,
        resumeParseError: resumeUrl ? null : 'Resume file missing or failed to save',
      },
    });

    const candidateId = String(candidate.id);

    if (resumeUrl) {
      setTimeout(() => {
        void processCandidateResumeInBackground(candidateId).catch((err: unknown) => {
          console.error('Resume background processing failed:', err);
        });
      }, 0);
    }

    setTimeout(() => {
      void sendEmail({
        to: email,
        subject: `Application Received — ${job.title || 'the open position'}`,
        html: getApplicationReceivedTemplate(String(name), job.title || 'the open position', env.clientUrl),
      }).catch((err: unknown) => {
        console.warn('Email skipping (SMTP not configured):', err);
      });
    }, 0);

    res.status(201).json({
      success: true,
      message: 'Application submitted successfully',
      candidateId,
      applicationId: candidateId,
    });
  } catch (error) {
    const err = error as Error;
    console.error('APPLY API ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /feed.xml
router.get('/feed.xml', async (req: Request, res: Response) => {
  try {
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : undefined;

    const where: Prisma.JobRequisitionWhereInput = { status: 'Open' };
    if (orgId) where.organizationId = orgId;

    const jobs = await prisma.jobRequisition.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    const orgIds = [...new Set(jobs.map((j) => j.organizationId).filter((id): id is string => Boolean(id)))];
    const orgs = orgIds.length
      ? await prisma.organization.findMany({
          where: { id: { in: orgIds } },
          select: { id: true, name: true, linkedinCompanyId: true },
        })
      : [];
    const orgMap = new Map(orgs.map((o) => [o.id, o]));

    const baseUrl = env.clientUrl || 'http://localhost:3000';

    let xml = `<?xml version="1.0" encoding="utf-8"?>\n`;
    xml += `<source>\n`;
    xml += `  <publisher>NewHRPAYROLL Master Ecosystem</publisher>\n`;
    xml += `  <publisherurl>${baseUrl}</publisherurl>\n`;
    xml += `  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>\n`;

    jobs.forEach((job) => {
      const org = job.organizationId ? orgMap.get(job.organizationId) : undefined;
      const linkedinId = org?.linkedinCompanyId || '';

      xml += `  <job>\n`;
      xml += `    <title><![CDATA[${job.title}]]></title>\n`;
      xml += `    <date><![CDATA[${new Date(job.createdAt).toUTCString()}]]></date>\n`;
      xml += `    <referencenumber><![CDATA[${job.id}]]></referencenumber>\n`;
      xml += `    <url><![CDATA[${baseUrl}/careers?jobId=${job.id}${orgId ? `&orgId=${orgId}` : ''}]]></url>\n`;
      xml += `    <company><![CDATA[${org?.name || 'Xpertance'}]]></company>\n`;

      if (linkedinId) {
        xml += `    <linkedin_company_id>${linkedinId}</linkedin_company_id>\n`;
      }

      const locationParts = job.location.split(',').map((s) => s.trim());
      xml += `    <city><![CDATA[${locationParts[0] || job.location}]]></city>\n`;
      xml += `    <country><![CDATA[IN]]></country>\n`;

      let workplaceTag = '#LI-onsite';
      if (job.workplaceType === 'Remote') workplaceTag = '#LI-remote';
      else if (job.workplaceType === 'Hybrid') workplaceTag = '#LI-hybrid';

      let descriptionBody = `<h3>Job Description</h3><p>${job.description.replace(/\n/g, '<br/>')}</p>`;
      if (job.requirements && job.requirements.length > 0) {
        descriptionBody += `<h3>Requirements</h3><ul>`;
        job.requirements.forEach((r) => {
          descriptionBody += `<li>${r}</li>`;
        });
        descriptionBody += `</ul>`;
      }
      descriptionBody += `<p>${workplaceTag}</p>`;

      xml += `    <description><![CDATA[${descriptionBody}]]></description>\n`;

      const normalizedType = job.type === 'Full-time' ? 'fulltime' : job.type === 'Part-time' ? 'parttime' : 'contract';
      xml += `    <jobtype><![CDATA[${normalizedType}]]></jobtype>\n`;

      const salaryRange = (job.salaryRange || {}) as Record<string, unknown>;
      if (salaryRange.min) {
        xml += `    <salary><![CDATA[${salaryRange.min} - ${salaryRange.max || salaryRange.min}]]></salary>\n`;
      }
      xml += `  </job>\n`;
    });
    xml += `</source>`;

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
    res.status(200).send(xml);
  } catch (error) {
    console.error('XML FEED GENERATION ERROR:', error);
    res.status(500).send('Internal Error Creating Feed');
  }
});

// GET /jobs
router.get('/jobs', async (req: Request, res: Response) => {
  try {
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : undefined;
    const where: Prisma.JobRequisitionWhereInput = { status: 'Open' };
    if (orgId) where.organizationId = orgId;

    const jobs = await prisma.jobRequisition.findMany({
      where,
      select: {
        id: true,
        title: true,
        department: true,
        location: true,
        type: true,
        description: true,
        requirements: true,
        skillsRequired: true,
        salaryRange: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, jobs });
  } catch (error) {
    console.error('PUBLIC GET JOBS ERROR:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
});

// POST /offer-response
router.post('/offer-response', async (req: Request, res: Response) => {
  try {
    const { candidateId, email, action } = req.body || {};

    if (!candidateId || !email || !action) {
      res.status(400).json({ success: false, error: 'Missing required fields' });
      return;
    }

    if (!['accept', 'decline'].includes(String(action))) {
      res.status(400).json({ success: false, error: "Invalid action. Must be 'accept' or 'decline'" });
      return;
    }

    const candidate = await prisma.candidate.findUnique({ where: { id: String(candidateId) } });
    if (!candidate) {
      res.status(404).json({ success: false, error: 'Application not found' });
      return;
    }

    if (candidate.email.toLowerCase() !== String(email).toLowerCase()) {
      res.status(403).json({ success: false, error: 'Email verification failed' });
      return;
    }

    if (!['Hired', 'Offer Sent'].includes(candidate.status)) {
      res.status(400).json({
        success: false,
        error: `Cannot ${action} offer — current status is "${candidate.status}". Offer acceptance is only available when status is "Hired" or "Offer Sent".`,
      });
      return;
    }

    if (action === 'accept') {
      await prisma.candidate.update({
        where: { id: String(candidateId) },
        data: { status: 'Confirmed' },
      });

      try {
        await sendEmail({
          to: process.env.HR_EMAIL || process.env.SMTP_USER || 'hr@company.com',
          subject: `🎉 Offer Accepted: ${candidate.name} — ${candidate.appliedRole || 'Position'}`,
          html: `
            <div style="font-family: 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; background: #f8fafc; border-radius: 16px; overflow: hidden;">
              <div style="background: linear-gradient(135deg, #059669, #10b981); padding: 32px; text-align: center;">
                <h1 style="color: white; margin: 0; font-size: 24px;">✅ Offer Accepted!</h1>
              </div>
              <div style="padding: 32px;">
                <p><strong>${candidate.name}</strong> (${candidate.email}) has accepted the offer for <strong>${candidate.appliedRole || 'open'}</strong>.</p>
              </div>
            </div>
          `,
        });
      } catch (emailErr) {
        console.warn('HR notification email skipped:', emailErr);
      }

      res.json({
        success: true,
        message: 'Congratulations! You have accepted the offer. Our HR team will reach out with onboarding details shortly.',
        newStatus: 'Confirmed',
      });
      return;
    }

    await prisma.candidate.update({
      where: { id: String(candidateId) },
      data: { status: 'Declined' },
    });

    try {
      await sendEmail({
        to: process.env.HR_EMAIL || process.env.SMTP_USER || 'hr@company.com',
        subject: `⚠️ Offer Declined: ${candidate.name} — ${candidate.appliedRole || 'Position'}`,
        html: `
          <div style="font-family: 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; background: #f8fafc; border-radius: 16px; overflow: hidden;">
            <div style="background: linear-gradient(135deg, #dc2626, #ef4444); padding: 32px; text-align: center;">
              <h1 style="color: white; margin: 0; font-size: 24px;">Offer Declined</h1>
            </div>
            <div style="padding: 32px;">
              <p><strong>${candidate.name}</strong> (${candidate.email}) has declined the offer for <strong>${candidate.appliedRole || 'open'}</strong>.</p>
            </div>
          </div>
        `,
      });
    } catch (emailErr) {
      console.warn('HR notification email skipped:', emailErr);
    }

    res.json({
      success: true,
      message: "We're sorry to see you go. Thank you for your time and we wish you the best.",
      newStatus: 'Declined',
    });
  } catch (error) {
    const err = error as Error;
    console.error('OFFER RESPONSE ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /status
router.get('/status', async (req: Request, res: Response) => {
  try {
    const email = typeof req.query.email === 'string' ? req.query.email : '';
    const id = typeof req.query.id === 'string' ? req.query.id : '';

    if (!email || !id) {
      res.status(400).json({ success: false, error: 'Email and Application ID required' });
      return;
    }

    const candidate = await prisma.candidate.findFirst({
      where: {
        id,
        email: { equals: email, mode: 'insensitive' },
      },
      select: {
        id: true,
        status: true,
        name: true,
        email: true,
        jobRequisition: true,
        createdAt: true,
        interviews: true,
        fitScore: true,
        parsedResume: true,
      },
    });

    if (!candidate) {
      res.status(404).json({ success: false, error: 'Application not found with provided credentials' });
      return;
    }

    const jobRequisition = candidate.jobRequisition
      ? await prisma.jobRequisition.findUnique({
          where: { id: candidate.jobRequisition },
          select: { id: true, title: true, department: true },
        })
      : null;

    res.json({
      success: true,
      application: {
        ...candidate,
        jobRequisition: jobRequisition || candidate.jobRequisition,
      },
    });
  } catch (error) {
    console.error('STATUS CHECK ERROR:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

export default router;
