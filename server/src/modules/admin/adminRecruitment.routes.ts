import { Router, type Response } from 'express';
import crypto from 'crypto';
import prisma from '../../config/prisma.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';
import { sendEmail } from '../../utils/email/service.js';
import {
  getApplicationReceivedTemplate,
  getOnboardingWelcomeTemplate,
  getManualCommunicationTemplate,
  getInterviewInviteTemplate,
  getRejectionEmailTemplate,
  getOfferLetterEmailTemplate,
} from '../../utils/email/templates/recruitment.js';
import { getCandidateStatusChangeTemplate } from '../../utils/email/templates/index.js';
import {
  calculateFitScore,
  generateJD,
  generateOfferLetter as generateAIOfferLetter,
  generateInterviewQuestions,
  parseResume,
  summarizeFeedback,
  generateOnboardingTasks,
} from '../../utils/ai/gemini.js';
import { generateOfferLetter as generateOfferLetterPdf } from '../../utils/pdf/offer-generator.js';

const router = Router();
router.use(authenticate, authorize(['admin', 'hr', 'company_admin', 'super_admin']));

// ============================================================================
// /ai/*
// ============================================================================

router.post('/ai/fit-score', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { candidateId, jobId } = req.body;
    if (!candidateId) {
      res.status(400).json({ success: false, error: 'Candidate ID is required' });
      return;
    }

    const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
    if (!candidate) {
      res.status(404).json({ success: false, error: 'Candidate not found' });
      return;
    }

    let jobRequirements: Record<string, any> = {};
    const targetJobId = jobId || candidate.jobRequisition;
    if (targetJobId) {
      const job = await prisma.jobRequisition.findUnique({ where: { id: targetJobId } });
      if (job) {
        jobRequirements = {
          title: job.title,
          department: job.department,
          description: job.description,
          requirements: job.requirements,
          skillsRequired: job.skillsRequired,
        };
      }
    }

    const pr = (candidate.parsedResume || {}) as Record<string, any>;
    const candidateProfile = {
      skills: pr.skills || [],
      totalExperienceYears: pr.totalExperienceYears || 0,
      currentRole: pr.currentRole || candidate.appliedRole || '',
      education: pr.education || [],
      summary: pr.summary || candidate.notes || '',
    };

    const result = await calculateFitScore(candidateProfile, jobRequirements);

    await prisma.candidate.update({
      where: { id: candidateId },
      data: {
        fitScore: result.fitScore,
        fitAnalysis: result.analysis,
        fitRecommendation: result.recommendation,
        fitStrengths: result.strengths || [],
        fitGaps: result.gaps || [],
      },
    });

    res.json({ success: true, data: result, message: `Fit score calculated: ${result.fitScore}/100` });
  } catch (error) {
    const err = error as Error;
    console.error('AI FIT SCORE ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/generate-jd', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { title, department, type, location, seniority } = req.body;
    if (!title || !department) {
      res.status(400).json({ success: false, error: 'Title and department are required' });
      return;
    }
    const result = await generateJD({ title, department, type, location, seniority });
    res.json({ success: true, data: result, message: 'AI-generated job description ready' });
  } catch (error) {
    const err = error as Error;
    console.error('AI GENERATE JD ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/generate-offer', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { candidateName, jobTitle, department, salary, joiningDate, companyName } = req.body;
    if (!candidateName || !jobTitle || !joiningDate) {
      res.status(400).json({ success: false, error: 'candidateName, jobTitle, and joiningDate are required' });
      return;
    }
    const result = await generateAIOfferLetter({ candidateName, jobTitle, department, salary, joiningDate, companyName });
    res.json({ success: true, data: result, message: 'AI offer letter generated' });
  } catch (error) {
    const err = error as Error;
    console.error('AI GENERATE OFFER ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/generate-questions', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { jobId, jobTitle, requirements, round, candidateSummary } = req.body;
    let finalTitle = jobTitle;
    let finalRequirements = requirements || [];

    if (jobId) {
      const job = await prisma.jobRequisition.findUnique({ where: { id: jobId } });
      if (job) {
        finalTitle = job.title;
        finalRequirements = [...(job.requirements || []), ...(job.skillsRequired || [])];
      }
    }

    if (!finalTitle) {
      res.status(400).json({ success: false, error: 'Job title or Job ID is required' });
      return;
    }

    const result = await generateInterviewQuestions({
      jobTitle: finalTitle,
      requirements: finalRequirements,
      round: round || 'Technical Interview',
      candidateSummary,
    });
    res.json({ success: true, data: result, message: `Generated ${result.questions?.length || 0} interview questions` });
  } catch (error) {
    const err = error as Error;
    console.error('AI GENERATE QUESTIONS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/parse-resume', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { resumeText } = req.body;
    if (!resumeText || resumeText.trim().length < 50) {
      res.status(400).json({ success: false, error: 'Resume text is required (minimum 50 characters)' });
      return;
    }
    const result = await parseResume(resumeText);
    res.json({ success: true, data: result, message: 'Resume parsed successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('AI PARSE RESUME ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ai/summarize-feedback', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { candidateId, interviewId, rawNotes, round, candidateName, interviewerName, organizationId } = req.body;

    if (!rawNotes || rawNotes.trim().length < 10) {
      res.status(400).json({ success: false, error: 'Feedback notes are required (minimum 10 characters)' });
      return;
    }
    if (!candidateId) {
      res.status(400).json({ success: false, error: 'Candidate ID is required' });
      return;
    }

    const structured = await summarizeFeedback(rawNotes, candidateName, round);
    const orgId = authUser.role !== 'super_admin' ? authUser.organizationId : organizationId;

    const feedback = await prisma.interviewFeedback.create({
      data: {
        candidate: candidateId,
        interviewId: interviewId || `feedback-${Date.now()}`,
        round: round || 'Technical Interview',
        interviewerName: interviewerName || 'Anonymous',
        rawNotes,
        structuredFeedback: structured,
        aiProcessed: true,
        organizationId: orgId || null,
      },
    });

    res.json({ success: true, data: { feedback, structured }, message: 'Feedback processed by AI' });
  } catch (error) {
    const err = error as Error;
    console.error('AI SUMMARIZE FEEDBACK ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/ai/summarize-feedback', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const candidateId = req.query.candidateId ? String(req.query.candidateId) : undefined;

    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }
    if (candidateId) where.candidate = candidateId;

    const rawFeedbacks = await prisma.interviewFeedback.findMany({ where, orderBy: { createdAt: 'desc' } });
    const candIds = [...new Set(rawFeedbacks.map((f) => f.candidate).filter(Boolean))] as string[];
    const candidates = candIds.length
      ? await prisma.candidate.findMany({ where: { id: { in: candIds } }, select: { id: true, name: true, email: true } })
      : [];
    const candMap = new Map(candidates.map((c) => [c.id, { ...c, _id: c.id }]));

    const feedbacks = rawFeedbacks.map((f) => ({
      ...f,
      candidate: candMap.get(f.candidate) || f.candidate,
    }));

    res.json({ success: true, feedbacks });
  } catch (error) {
    const err = error as Error;
    console.error('GET FEEDBACKS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /analytics
// ============================================================================

router.get('/analytics', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }

    const [candidates, jobs] = await Promise.all([
      prisma.candidate.findMany({ where }),
      prisma.jobRequisition.findMany({ where }),
    ]);

    const stages = ['Applied', 'Screening', 'Technical Interview', 'Managerial Interview', 'HR Interview', 'Offer Sent', 'Hired', 'Rejected'];
    const funnelData = stages.map((stage) => ({
      stage,
      count: candidates.filter((c) => c.status === stage).length,
    }));

    const sources = ['LinkedIn', 'Indeed', 'Referral', 'Website', 'Other'];
    const sourceData = sources.map((source) => {
      const fromSource = candidates.filter((c) => c.source === source);
      const hired = fromSource.filter((c) => c.status === 'Hired');
      return {
        source,
        total: fromSource.length,
        hired: hired.length,
        conversionRate: fromSource.length > 0 ? Math.round((hired.length / fromSource.length) * 100) : 0,
      };
    });

    const hiredCandidates = candidates.filter((c) => c.status === 'Hired');
    const timeToHire = hiredCandidates.map((c) => {
      const appliedDate = new Date(c.appliedDate || c.createdAt);
      const hiredDate = new Date(c.updatedAt);
      return Math.ceil((hiredDate.getTime() - appliedDate.getTime()) / (1000 * 60 * 60 * 24));
    });
    const avgTimeToHire = timeToHire.length > 0 ? Math.round(timeToHire.reduce((a, b) => a + b, 0) / timeToHire.length) : 0;

    const jobStats = {
      total: jobs.length,
      open: jobs.filter((j) => j.status === 'Open').length,
      closed: jobs.filter((j) => j.status === 'Closed').length,
      onHold: jobs.filter((j) => j.status === 'On Hold').length,
    };

    const now = new Date();
    const monthlyHires: Array<{ month: string; hires: number }> = [];
    for (let i = 5; i >= 0; i--) {
      const monthStart = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthEnd = new Date(now.getFullYear(), now.getMonth() - i + 1, 0);
      const monthLabel = monthStart.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
      const hiredInMonth = hiredCandidates.filter((c) => {
        const hDate = new Date(c.updatedAt);
        return hDate >= monthStart && hDate <= monthEnd;
      });
      monthlyHires.push({ month: monthLabel, hires: hiredInMonth.length });
    }

    const withFitScore = candidates.filter((c) => c.fitScore != null);
    const fitDistribution = {
      excellent: withFitScore.filter((c) => (c.fitScore ?? 0) >= 90).length,
      strong: withFitScore.filter((c) => (c.fitScore ?? 0) >= 75 && (c.fitScore ?? 0) < 90).length,
      decent: withFitScore.filter((c) => (c.fitScore ?? 0) >= 60 && (c.fitScore ?? 0) < 75).length,
      weak: withFitScore.filter((c) => (c.fitScore ?? 0) < 60).length,
      unscored: candidates.length - withFitScore.length,
    };

    const overallStats = {
      totalCandidates: candidates.length,
      activePipeline: candidates.filter((c) => !['Hired', 'Rejected', 'Withdrawn'].includes(c.status)).length,
      totalHired: hiredCandidates.length,
      totalRejected: candidates.filter((c) => c.status === 'Rejected').length,
      avgTimeToHire,
      averageFitScore:
        withFitScore.length > 0 ? Math.round(withFitScore.reduce((a, c) => a + (c.fitScore ?? 0), 0) / withFitScore.length) : null,
    };

    res.json({
      success: true,
      analytics: { funnelData, sourceData, jobStats, monthlyHires, fitDistribution, overallStats },
    });
  } catch (error) {
    const err = error as Error;
    console.error('ANALYTICS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /candidates
// ============================================================================

const CANDIDATE_SOURCES = ['LinkedIn', 'Indeed', 'Referral', 'Website', 'Careers Portal', 'Other'];

router.get('/candidates', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const jobId = req.query.jobId ? String(req.query.jobId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;

    const where: Record<string, any> = {};
    if (authUser.role === 'admin') {
      where.organizationId = authUser.organizationId;
    } else if (authUser.role === 'super_admin') {
      const orgId = req.query.organizationId ? String(req.query.organizationId) : undefined;
      if (orgId) where.organizationId = orgId;
    }

    if (jobId) where.jobRequisition = jobId;
    if (status) where.status = status;

    const rawCandidates = await prisma.candidate.findMany({
      where,
      orderBy: [{ fitScore: 'desc' }, { createdAt: 'desc' }],
    });

    const jobIds = [...new Set(rawCandidates.map((c) => c.jobRequisition).filter(Boolean))] as string[];
    const jobs = jobIds.length
      ? await prisma.jobRequisition.findMany({ where: { id: { in: jobIds } }, select: { id: true, title: true, department: true } })
      : [];
    const jobMap = new Map(jobs.map((j) => [j.id, { _id: j.id, id: j.id, title: j.title, department: j.department }]));

    const candidates = rawCandidates.map((c) => ({
      ...c,
      jobRequisition: c.jobRequisition ? jobMap.get(c.jobRequisition) || c.jobRequisition : null,
    }));

    res.json({ success: true, candidates });
  } catch (error) {
    const err = error as Error;
    console.error('GET CANDIDATES ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/candidates', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
      res.status(400).json({ success: false, error: 'Validation failed: name is required' });
      return;
    }
    if (!body.email || typeof body.email !== 'string' || !body.email.includes('@')) {
      res.status(400).json({ success: false, error: 'Validation failed: valid email is required' });
      return;
    }

    const orgId = authUser.role === 'admin' ? authUser.organizationId : body.organizationId;
    const normalizedEmail = body.email.toLowerCase();

    const existingCandidate = await prisma.candidate.findFirst({
      where: { email: normalizedEmail, organizationId: orgId ?? null },
    });
    if (existingCandidate) {
      res.status(409).json({
        success: false,
        error: `Candidate with email ${body.email} already exists in the pipeline (Status: ${existingCandidate.status})`,
        existingCandidate: { id: existingCandidate.id, status: existingCandidate.status, name: existingCandidate.name },
      });
      return;
    }

    const candidate = await prisma.candidate.create({
      data: {
        name: body.name.trim(),
        email: normalizedEmail,
        phone: body.phone,
        resumeUrl: body.resumeUrl,
        jobRequisition: body.jobRequisition,
        appliedRole: body.appliedRole,
        source: CANDIDATE_SOURCES.includes(body.source) ? body.source : 'Website',
        notes: body.notes,
        parsedResume: body.parsedResume,
        organizationId: orgId ?? null,
      },
    });

    try {
      const jobTitle = body.appliedRole || 'the open position';
      await sendEmail({
        to: candidate.email,
        subject: `Application Received — ${jobTitle}`,
        html: getApplicationReceivedTemplate(candidate.name, jobTitle),
      });
    } catch (emailErr: any) {
      console.log('Email send skipped (no SMTP configured):', emailErr.message);
    }

    res.status(201).json({ success: true, candidate, message: 'Candidate application received' });
  } catch (error: any) {
    console.error('POST CANDIDATE ERROR:', error);
    if (error.code === 'P2002') {
      res.status(409).json({ success: false, error: 'A candidate with this email already exists in your organization' });
      return;
    }
    res.status(500).json({ success: false, error: error.message });
  }
});

router.put('/candidates', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id, ...rawUpdate } = req.body;
    if (!id) {
      res.status(400).json({ error: 'Candidate ID is required' });
      return;
    }

    const existingCandidate = await prisma.candidate.findUnique({ where: { id } });
    if (!existingCandidate) {
      res.status(404).json({ error: 'Candidate not found' });
      return;
    }

    const jobReq = existingCandidate.jobRequisition
      ? await prisma.jobRequisition.findUnique({ where: { id: existingCandidate.jobRequisition } })
      : null;

    const prevStatus = existingCandidate.status;
    const newStatus = rawUpdate.status;

    const updateData: Record<string, any> = {};
    for (const key of [
      'name', 'email', 'phone', 'resumeUrl', 'resumeText', 'resumeParseStatus',
      'resumeParseError', 'jobRequisition', 'appliedRole', 'status', 'interviews',
      'source', 'notes', 'parsedResume', 'fitAnalysis', 'fitRecommendation',
      'fitStrengths', 'fitGaps', 'organizationId',
    ]) {
      if (rawUpdate[key] !== undefined) updateData[key] = rawUpdate[key];
    }
    if (rawUpdate.fitScore !== undefined) updateData.fitScore = rawUpdate.fitScore != null ? Number(rawUpdate.fitScore) : null;
    if (rawUpdate.resumeParseAttempts !== undefined) updateData.resumeParseAttempts = Number(rawUpdate.resumeParseAttempts);
    if (rawUpdate.appliedDate !== undefined) updateData.appliedDate = new Date(rawUpdate.appliedDate);

    const candidate = await prisma.candidate.update({ where: { id }, data: updateData });

    if (newStatus && newStatus !== prevStatus) {
      try {
        const jobTitle = candidate.appliedRole || jobReq?.title || 'the position';
        const template = getCandidateStatusChangeTemplate({ candidateName: candidate.name, jobTitle, newStatus });
        if (template) {
          await sendEmail({ to: candidate.email, subject: template.subject, html: template.html });
        }
      } catch (emailErr: any) {
        console.log(`Status email (${newStatus}) skipped:`, emailErr.message);
      }
    }

    if (newStatus === 'Hired' && prevStatus !== 'Hired') {
      try {
        let employee = await prisma.employee.findFirst({
          where: { personalDetails: { path: ['email'], equals: candidate.email } },
        });

        if (!employee) {
          const nameParts = candidate.name.split(' ');
          const firstName = nameParts[0];
          const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : 'Hired';
          const department = jobReq?.department || 'General';
          const designation = candidate.appliedRole || jobReq?.title || 'New Joiner';

          employee = await prisma.employee.create({
            data: {
              employeeId: `EMP-${Date.now().toString().slice(-6)}`,
              password: 'welcome_to_team',
              personalDetails: {
                firstName,
                lastName,
                email: candidate.email,
                phone: candidate.phone || 'N/A',
                dateOfJoining: new Date(),
              },
              jobDetails: { department, designation, workLocation: 'Remote / Office' },
              payslipStructure: { salaryType: 'monthly', basicSalary: 30000, earnings: [], deductions: [] },
              workingHr: 9,
              status: 'Active',
            },
          });
        }

        const existingChecklist = await prisma.onboardingChecklist.findFirst({ where: { employee: employee.id } });
        if (!existingChecklist) {
          let onboardingTasks: any[];
          try {
            const aiResult = await generateOnboardingTasks({
              department: jobReq?.department || 'General',
              role: candidate.appliedRole || jobReq?.title || 'New Joiner',
              location: jobReq?.location || 'Office',
            });
            onboardingTasks = (aiResult.tasks || []).map((t: any) => ({
              category: t.category || 'Documentation',
              task: t.task,
              status: 'Pending',
            }));
          } catch {
            onboardingTasks = [
              { category: 'Documentation', task: 'Submit Personal Documents (ID/Address Proof)', status: 'Pending' },
              { category: 'Documentation', task: 'Sign Employment Agreement & Policies', status: 'Pending' },
              { category: 'IT Setup', task: 'Set up System & Corporate Email', status: 'Pending' },
              { category: 'IT Setup', task: 'Configure Access to Project Tools (GitHub/Jira)', status: 'Pending' },
              { category: 'Orientation', task: 'Company Culture & Values Introduction', status: 'Pending' },
              { category: 'Orientation', task: 'Team Introduction & Department Briefing', status: 'Pending' },
              { category: 'Finance', task: 'Submit Bank Details & Tax Declaration', status: 'Pending' },
            ];
          }

          await prisma.onboardingChecklist.create({
            data: {
              employee: employee.id,
              tasks: onboardingTasks,
              status: 'Not Started',
              organizationId: candidate.organizationId ?? null,
            },
          });
        }

        try {
          const joiningDate = new Date().toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' });
          await sendEmail({
            to: candidate.email,
            subject: `🚀 Welcome Aboard — ${candidate.appliedRole || 'New Role'}`,
            html: getOnboardingWelcomeTemplate(candidate.name, joiningDate, candidate.appliedRole || 'New Role'),
          });
        } catch (emailErr: any) {
          console.log('Welcome email skipped:', emailErr.message);
        }
      } catch (triggerError) {
        console.error('Auto-onboarding trigger failed:', triggerError);
      }
    }

    res.json({
      success: true,
      candidate: {
        ...candidate,
        jobRequisition: jobReq
          ? { _id: jobReq.id, id: jobReq.id, title: jobReq.title, department: jobReq.department }
          : candidate.jobRequisition,
      },
      message: newStatus === 'Hired' ? 'Candidate Hired & AI Onboarding Initiated!' : 'Candidate updated successfully',
    });
  } catch (error) {
    const err = error as Error;
    console.error('PUT CANDIDATE ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /email
// ============================================================================

router.post('/email', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { candidateId, subject, message } = req.body;
    if (!candidateId || !subject || !message) {
      res.status(400).json({ success: false, error: 'Missing required fields' });
      return;
    }

    const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
    if (!candidate) {
      res.status(404).json({ success: false, error: 'Candidate not found' });
      return;
    }

    const result = await sendEmail({
      to: candidate.email,
      subject,
      html: getManualCommunicationTemplate(candidate.name, subject, message),
    });

    if (!result.success) throw new Error(result.error || 'Failed to send email');

    res.status(200).json({ success: true, message: `Email successfully sent to ${candidate.name}` });
  } catch (error) {
    const err = error as Error;
    console.error('MANUAL EMAIL API ERROR:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to send email' });
  }
});

// ============================================================================
// /interviews
// ============================================================================

router.get('/interviews', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }

    const interviewerWhere: Record<string, any> = { status: 'Active' };
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      interviewerWhere.jobDetails = { path: ['organizationId'], equals: authUser.organizationId };
    }

    const [candidates, interviewers] = await Promise.all([
      prisma.candidate.findMany({ where }),
      prisma.employee.findMany({ where: interviewerWhere, select: { id: true, personalDetails: true, jobDetails: true } }),
    ]);

    const jobIds = [...new Set(candidates.map((c) => c.jobRequisition).filter(Boolean))] as string[];
    const interviewerIds = [
      ...new Set(
        candidates.flatMap((c) =>
          Array.isArray(c.interviews)
            ? (c.interviews as any[]).map((i) => (typeof i?.interviewer === 'string' ? i.interviewer : null)).filter(Boolean)
            : []
        )
      ),
    ] as string[];

    const [jobs, interviewEmployees] = await Promise.all([
      jobIds.length ? prisma.jobRequisition.findMany({ where: { id: { in: jobIds } }, select: { id: true, title: true, department: true } }) : [],
      interviewerIds.length ? prisma.employee.findMany({ where: { id: { in: interviewerIds } }, select: { id: true, personalDetails: true, jobDetails: true } }) : [],
    ]);

    const jobMap = new Map(jobs.map((j) => [j.id, j]));
    const empMap = new Map(interviewEmployees.map((e) => [e.id, e]));

    const allInterviews = candidates
      .flatMap((candidate) =>
        (Array.isArray(candidate.interviews) ? (candidate.interviews as any[]) : []).map((interview) => {
          const rawInterviewer = typeof interview.interviewer === 'string' ? empMap.get(interview.interviewer) || interview.interviewer : interview.interviewer;
          let interviewerData: any = rawInterviewer;
          if (interviewerData && typeof interviewerData === 'object' && interviewerData.personalDetails) {
            const pd = interviewerData.personalDetails as Record<string, any>;
            interviewerData = {
              _id: interviewerData.id,
              id: interviewerData.id,
              personalDetails: interviewerData.personalDetails,
              jobDetails: interviewerData.jobDetails,
              name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
            };
          }

          const jobObj = candidate.jobRequisition ? jobMap.get(candidate.jobRequisition) : null;
          return {
            ...interview,
            interviewer: interviewerData,
            candidateId: candidate.id,
            candidateName: candidate.name,
            candidateEmail: candidate.email,
            role: candidate.appliedRole || jobObj?.title || 'N/A',
            interviewId: interview._id || interview.id,
          };
        })
      )
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    res.json({
      success: true,
      interviews: allInterviews,
      interviewers: interviewers.map((emp) => {
        const pd = (emp.personalDetails || {}) as Record<string, any>;
        const jd = (emp.jobDetails || {}) as Record<string, any>;
        return {
          _id: emp.id,
          name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
          designation: jd.designation,
          department: jd.department,
        };
      }),
    });
  } catch (error) {
    const err = error as Error;
    console.error('GET INTERVIEWS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/interviews', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { candidateId, interview } = req.body;
    if (!candidateId || !interview) {
      res.status(400).json({ error: 'Candidate ID and interview details are required' });
      return;
    }

    const existingCandidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
    if (!existingCandidate) {
      res.status(404).json({ error: 'Candidate not found' });
      return;
    }

    const roundToStageMap: Record<string, string> = {
      Screening: 'Screening',
      'Technical Interview': 'Technical Interview',
      'Managerial Interview': 'Managerial Interview',
      'HR Interview': 'HR Interview',
    };

    const nextStatus = roundToStageMap[interview.round] || existingCandidate.status;
    const currentInterviews = Array.isArray(existingCandidate.interviews) ? [...(existingCandidate.interviews as any[])] : [];
    currentInterviews.push({ _id: interview._id || interview.id || crypto.randomUUID(), ...interview });

    const candidate = await prisma.candidate.update({
      where: { id: candidateId },
      data: { status: nextStatus, interviews: currentInterviews },
    });

    try {
      const interviewer = interview.interviewer ? await prisma.employee.findUnique({ where: { id: interview.interviewer } }) : null;
      const pd = interviewer?.personalDetails as Record<string, any> | undefined;
      const interviewerName = interviewer ? `${pd?.firstName || ''} ${pd?.lastName || ''}`.trim() : 'an HR Representative';
      const formattedDate = new Date(interview.date).toLocaleString('en-IN', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });

      await sendEmail({
        to: candidate.email,
        subject: `Interview Invitation: ${interview.round} — ${candidate.appliedRole || 'the position'}`,
        html: getInterviewInviteTemplate(
          candidate.name,
          interview.round,
          formattedDate,
          interview.meetingLink,
          interviewerName,
          interview.mode,
          interview.location
        ),
      });
    } catch (emailErr: any) {
      console.warn('Interview email skipped:', emailErr.message);
    }

    res.json({ success: true, message: 'Interview scheduled successfully', candidate });
  } catch (error) {
    const err = error as Error;
    console.error('POST INTERVIEW ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/interviews', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { candidateId, interviewId, updateData } = req.body;
    if (!candidateId || !interviewId) {
      res.status(400).json({ error: 'Missing required identifiers' });
      return;
    }

    const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
    if (!candidate) {
      res.status(404).json({ error: 'Candidate not found' });
      return;
    }

    const interviews = Array.isArray(candidate.interviews) ? [...(candidate.interviews as any[])] : [];
    const interviewIndex = interviews.findIndex((i) => String(i._id || i.id) === String(interviewId));
    if (interviewIndex === -1) {
      res.status(404).json({ error: 'Interview not found' });
      return;
    }

    interviews[interviewIndex] = { ...interviews[interviewIndex], ...updateData };
    let nextStatus = candidate.status;

    if (updateData.decision === 'Promoted') {
      const rounds = ['Applied', 'Screening', 'Technical Interview', 'Managerial Interview', 'HR Interview', 'Offer Sent', 'Hired'];
      const currentIndex = rounds.indexOf(candidate.status);
      if (currentIndex !== -1 && currentIndex < rounds.length - 1) nextStatus = rounds[currentIndex + 1];
    }

    if (updateData.decision === 'Rejected') {
      nextStatus = 'Rejected';
      try {
        await sendEmail({
          to: candidate.email,
          subject: `Update regarding your application - ${candidate.appliedRole || 'Team Member'}`,
          html: getRejectionEmailTemplate(candidate.name || 'Candidate', candidate.appliedRole || 'Team Member'),
        });
      } catch (err) {
        console.error('Auto-rejection email failed:', err);
      }
    }

    if (updateData.decision === 'Hired' || updateData.decision === 'Offer Sent') {
      nextStatus = updateData.decision;
      try {
        const pdfDataUri = generateOfferLetterPdf({
          candidateName: candidate.name || 'Candidate',
          jobTitle: candidate.appliedRole || 'Team Member',
          salary: 'As per Discussion',
          joiningDate: 'Immediate',
        });

        const attachments: any[] = [];
        if (pdfDataUri && pdfDataUri.includes('base64,')) {
          attachments.push({
            filename: `Offer_Letter_${(candidate.name || 'Candidate').replace(/\s+/g, '_')}.pdf`,
            content: pdfDataUri.split('base64,')[1],
            encoding: 'base64',
          });
        }

        await sendEmail({
          to: candidate.email,
          subject: `Offer Letter: ${candidate.appliedRole || 'Team Member'} position at Bizmate Technologies`,
          html: getOfferLetterEmailTemplate(
            candidate.name || 'Candidate',
            candidate.appliedRole || 'Team Member',
            null,
            candidateId,
            candidate.email
          ),
          attachments: attachments as never[],
        });
      } catch (err) {
        console.error('CRITICAL OFFER ERROR:', err);
      }
    } else if (updateData.decision === 'On Hold') {
      nextStatus = 'On Hold';
    }

    await prisma.candidate.update({
      where: { id: candidateId },
      data: { interviews, status: nextStatus },
    });

    res.json({ success: true, message: `Decision '${updateData.decision}' processed successfully`, newStatus: nextStatus });
  } catch (error) {
    const err = error as Error;
    console.error('PUT INTERVIEW ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /jobs
// ============================================================================

router.get('/jobs', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const status = req.query.status ? String(req.query.status) : undefined;
    const department = req.query.department ? String(req.query.department) : undefined;

    const where: Record<string, any> = {};
    if (authUser.role === 'admin') {
      where.organizationId = authUser.organizationId;
    } else if (authUser.role === 'super_admin') {
      const orgId = req.query.organizationId ? String(req.query.organizationId) : undefined;
      if (orgId) where.organizationId = orgId;
    }
    if (status) where.status = status;
    if (department) where.department = department;

    const jobs = await prisma.jobRequisition.findMany({ where, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, jobs });
  } catch (error) {
    const err = error as Error;
    console.error('GET JOBS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/jobs', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = { ...req.body };

    if (!body.title || !body.department || !body.location || !body.type || !body.priority) {
      res.status(400).json({ success: false, error: 'Missing required fields: title, department, location, type, priority' });
      return;
    }
    if (!body.description || String(body.description).length < 10) {
      res.status(400).json({ success: false, error: 'Description must be at least 10 characters' });
      return;
    }

    const orgId = authUser.role === 'admin' ? authUser.organizationId : body.organizationId;
    const job = await prisma.jobRequisition.create({
      data: {
        title: body.title,
        department: body.department,
        location: body.location,
        type: body.type,
        priority: body.priority,
        workplaceType: body.workplaceType || 'On-site',
        headcount: body.headcount ? Number(body.headcount) : 1,
        experienceLevel: body.experienceLevel || null,
        hiringManagerName: body.hiringManagerName,
        description: body.description,
        requirements: Array.isArray(body.requirements) ? body.requirements : [],
        salaryRange: body.salaryRange,
        targetDate: body.targetDate ? new Date(body.targetDate) : undefined,
        status: 'Pending Approval',
        approvalChain: [
          { role: 'HR Admin', status: 'Pending' },
          { role: 'Department Head', status: 'Pending' },
        ],
        organizationId: orgId ?? null,
        createdBy: authUser.id,
      },
    });
    res.status(201).json({ success: true, job, message: 'Job requisition created successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('POST JOB ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/jobs', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;
    const { jobId, status, approvalRole, approvalStatus, remarks } = body;
    const orgId = authUser.role === 'admin' ? authUser.organizationId : body.organizationId;

    const job = await prisma.jobRequisition.findFirst({
      where: { id: jobId, ...(orgId ? { organizationId: orgId } : {}) },
    });
    if (!job) {
      res.status(404).json({ success: false, error: 'Job not found' });
      return;
    }

    if (approvalRole && approvalStatus) {
      const chain = Array.isArray(job.approvalChain) ? [...(job.approvalChain as any[])] : [];
      const levelIndex = chain.findIndex((c) => c.role === approvalRole);
      let nextStatus = job.status;
      if (levelIndex > -1) {
        chain[levelIndex] = {
          ...chain[levelIndex],
          status: approvalStatus,
          approvedBy: authUser.id,
          approvedAt: new Date(),
          remarks: remarks || '',
        };
        if (chain.some((c) => c.status === 'Rejected')) nextStatus = 'Rejected';
        else if (chain.every((c) => c.status === 'Approved')) nextStatus = 'Open';
      }
      const updatedJob = await prisma.jobRequisition.update({
        where: { id: job.id },
        data: { approvalChain: chain, status: nextStatus },
      });
      res.json({ success: true, job: updatedJob });
      return;
    }

    const editableFields = [
      'title', 'department', 'location', 'type', 'priority', 'workplaceType',
      'headcount', 'experienceLevel', 'hiringManagerName', 'description',
      'requirements', 'salaryRange', 'targetDate',
    ];
    if (editableFields.some((f) => body[f] !== undefined)) {
      const updateData: Record<string, any> = {};
      editableFields.forEach((field) => {
        if (body[field] !== undefined) {
          updateData[field] = field === 'targetDate' && body[field] ? new Date(body[field]) : body[field];
        }
      });
      if (status) updateData.status = status;
      const updatedJob = await prisma.jobRequisition.update({ where: { id: job.id }, data: updateData });
      res.json({ success: true, job: updatedJob });
      return;
    }

    if (status) {
      const updatedJob = await prisma.jobRequisition.update({ where: { id: job.id }, data: { status } });
      res.json({ success: true, job: updatedJob });
      return;
    }

    res.status(400).json({ success: false, error: 'Invalid update payload' });
  } catch (error) {
    const err = error as Error;
    console.error('PUT JOB ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/jobs', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const jobId = req.query.id ? String(req.query.id) : '';
    if (!jobId) {
      res.status(400).json({ success: false, error: 'Job ID is required' });
      return;
    }

    const orgId = authUser.organizationId;
    const job = await prisma.jobRequisition.findFirst({
      where: { id: jobId, ...(orgId ? { organizationId: orgId } : {}) },
    });
    if (!job) {
      res.status(404).json({ success: false, error: 'Job not found' });
      return;
    }

    await prisma.jobRequisition.delete({ where: { id: job.id } });
    res.json({ success: true, message: 'Job deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('DELETE JOB ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /offers
// ============================================================================

router.get('/offers', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const candidateId = req.query.candidateId ? String(req.query.candidateId) : undefined;

    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }
    if (candidateId) where.candidate = candidateId;

    const rawOffers = await prisma.offerLetter.findMany({ where });
    const candIds = [...new Set(rawOffers.map((o) => o.candidate).filter(Boolean))] as string[];
    const candidates = candIds.length
      ? await prisma.candidate.findMany({ where: { id: { in: candIds } }, select: { id: true, name: true, email: true } })
      : [];
    const candMap = new Map(candidates.map((c) => [c.id, { _id: c.id, id: c.id, name: c.name, email: c.email }]));

    const offers = rawOffers.map((o) => ({
      ...o,
      candidate: o.candidate ? candMap.get(o.candidate) || o.candidate : null,
    }));

    res.json({ success: true, offers });
  } catch (error) {
    const err = error as Error;
    console.error('GET OFFERS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/offers', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;
    const orgId = authUser.role !== 'super_admin' ? authUser.organizationId : body.organizationId;

    const offer = await prisma.offerLetter.create({
      data: {
        candidate: body.candidate,
        jobTitle: body.jobTitle,
        salary: body.salary ?? null,
        joiningDate: body.joiningDate ? new Date(body.joiningDate) : new Date(),
        status: 'Pending Internal Approval',
        expiryDate: body.expiryDate ? new Date(body.expiryDate) : null,
        terms: Array.isArray(body.terms) ? body.terms : [],
        documentUrl: body.documentUrl ?? null,
        content: body.content ?? null,
        sentBy: authUser.id,
        aiGenerated: Boolean(body.aiGenerated),
        organizationId: orgId ?? null,
        approvalChain: [
          { role: 'HR Admin', status: 'Pending' },
          { role: 'Finance', status: 'Pending' },
        ],
      },
    });

    res.status(201).json({ success: true, offer, message: 'Offer letter generated successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('POST OFFER ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/offers', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { id, approvalRole, approvalStatus, remarks, ...rawUpdate } = req.body;

    const offer = await prisma.offerLetter.findUnique({ where: { id } });
    if (!offer) {
      res.status(404).json({ success: false, error: 'Offer not found' });
      return;
    }

    if (approvalRole && approvalStatus) {
      const chain = Array.isArray(offer.approvalChain) ? [...(offer.approvalChain as any[])] : [];
      const levelIndex = chain.findIndex((c) => c.role === approvalRole);
      let nextStatus = offer.status;
      if (levelIndex > -1) {
        chain[levelIndex] = {
          ...chain[levelIndex],
          status: approvalStatus,
          approvedBy: authUser.id,
          approvedAt: new Date(),
          remarks: remarks || '',
        };
        if (chain.some((c) => c.status === 'Rejected')) nextStatus = 'Rejected';
        else if (chain.every((c) => c.status === 'Approved')) nextStatus = 'Approved';
      }
      const updatedOffer = await prisma.offerLetter.update({
        where: { id },
        data: { approvalChain: chain, status: nextStatus },
      });
      res.json({ success: true, offer: updatedOffer, message: 'Approval status updated' });
      return;
    }

    if (Object.keys(rawUpdate).length > 0) {
      const updateData: Record<string, any> = {};
      for (const key of ['candidate', 'jobTitle', 'salary', 'status', 'terms', 'documentUrl', 'content', 'sentBy', 'aiGenerated', 'organizationId', 'approvalChain']) {
        if (rawUpdate[key] !== undefined) updateData[key] = rawUpdate[key];
      }
      if (rawUpdate.joiningDate !== undefined) updateData.joiningDate = new Date(rawUpdate.joiningDate);
      if (rawUpdate.expiryDate !== undefined) updateData.expiryDate = rawUpdate.expiryDate ? new Date(rawUpdate.expiryDate) : null;
      if (rawUpdate.signedAt !== undefined) updateData.signedAt = rawUpdate.signedAt ? new Date(rawUpdate.signedAt) : null;

      const updatedOffer = await prisma.offerLetter.update({ where: { id }, data: updateData });
      res.json({ success: true, offer: updatedOffer, message: 'Offer updated successfully' });
      return;
    }

    res.json({ success: true, offer, message: 'Offer updated successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('PUT OFFER ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /onboarding
// ============================================================================

router.get('/onboarding', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : undefined;

    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }
    if (employeeId) where.employee = employeeId;

    const rawChecklists = await prisma.onboardingChecklist.findMany({ where });
    const empIds = [...new Set(rawChecklists.map((c) => c.employee).filter(Boolean))] as string[];
    const employees = empIds.length
      ? await prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, personalDetails: true, jobDetails: true } })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, { _id: e.id, id: e.id, personalDetails: e.personalDetails, jobDetails: e.jobDetails }]));

    const checklists = rawChecklists.map((c) => ({
      ...c,
      employee: c.employee ? empMap.get(c.employee) || c.employee : null,
    }));

    res.json({ success: true, checklists });
  } catch (error) {
    const err = error as Error;
    console.error('GET ONBOARDING ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/onboarding', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;
    const orgId = authUser.role !== 'super_admin' ? authUser.organizationId : body.organizationId;

    const checklist = await prisma.onboardingChecklist.create({
      data: {
        employee: body.employee,
        tasks: body.tasks ?? [],
        status: body.status || 'Not Started',
        startedAt: body.startedAt ? new Date(body.startedAt) : new Date(),
        completedAt: body.completedAt ? new Date(body.completedAt) : null,
        organizationId: orgId ?? null,
      },
    });
    res.status(201).json({ success: true, checklist, message: 'Onboarding checklist created' });
  } catch (error) {
    const err = error as Error;
    console.error('POST ONBOARDING ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/onboarding', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id, ...rawUpdate } = req.body;
    const updateData: Record<string, any> = {};
    for (const key of ['employee', 'tasks', 'status', 'organizationId']) {
      if (rawUpdate[key] !== undefined) updateData[key] = rawUpdate[key];
    }
    if (rawUpdate.startedAt !== undefined) updateData.startedAt = new Date(rawUpdate.startedAt);
    if (rawUpdate.completedAt !== undefined) updateData.completedAt = rawUpdate.completedAt ? new Date(rawUpdate.completedAt) : null;

    const checklist = await prisma.onboardingChecklist.update({ where: { id }, data: updateData });
    res.json({ success: true, checklist, message: 'Checklist updated' });
  } catch (error) {
    const err = error as Error;
    console.error('PUT ONBOARDING ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /pipeline
// ============================================================================

router.get('/pipeline', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const jobId = req.query.jobId ? String(req.query.jobId) : undefined;

    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }
    if (jobId) where.jobRequisition = jobId;

    const rawCandidates = await prisma.candidate.findMany({ where, orderBy: { createdAt: 'desc' } });
    const jobIds = [...new Set(rawCandidates.map((c) => c.jobRequisition).filter(Boolean))] as string[];
    const jobs = jobIds.length
      ? await prisma.jobRequisition.findMany({ where: { id: { in: jobIds } }, select: { id: true, title: true, department: true } })
      : [];
    const jobMap = new Map(jobs.map((j) => [j.id, { _id: j.id, id: j.id, title: j.title, department: j.department }]));

    const candidates = rawCandidates.map((c) => ({
      ...c,
      jobRequisition: c.jobRequisition ? jobMap.get(c.jobRequisition) || c.jobRequisition : null,
    }));

    const pipeline = candidates.reduce((acc: Record<string, any[]>, candidate) => {
      const status = candidate.status || 'Applied';
      if (!acc[status]) acc[status] = [];
      acc[status].push(candidate);
      return acc;
    }, {});

    res.json({ success: true, pipeline, candidates, totalCandidates: candidates.length });
  } catch (error) {
    const err = error as Error;
    console.error('PIPELINE API ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
