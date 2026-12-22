import { Router, type Response } from 'express';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';
import { logActivity } from '../../utils/logger.js';

const router = Router();
router.use(authenticate);

// ─── APPRAISALS ───────────────────────────────────────────────────────────────

router.get('/appraisals', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;

    const where: Prisma.AppraisalWhereInput = {};
    if (employeeId) where.employee = employeeId;
    if (status) where.status = status;

    const appraisals = await prisma.appraisal.findMany({ where, orderBy: { createdAt: 'desc' } });

    const empIds = [...new Set(appraisals.map((a) => a.employee).filter(Boolean))];
    const mgrIds = [...new Set(appraisals.map((a) => a.manager).filter(Boolean))];
    const [employees, managers] = await Promise.all([
      empIds.length
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true, employeeId: true },
          })
        : [],
      mgrIds.length
        ? prisma.user.findMany({
            where: { id: { in: mgrIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);

    const empMap = new Map(employees.map((e) => [e.id, e]));
    const mgrMap = new Map(managers.map((m) => [m.id, m]));

    const populatedAppraisals = appraisals.map((a) => ({
      ...a,
      employee: empMap.get(a.employee) || a.employee,
      manager: mgrMap.get(a.manager) || a.manager,
    }));

    res.json({ appraisals: populatedAppraisals });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/appraisals', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { employeeId, managerId, period, startDate, endDate } = req.body || {};

    if (!employeeId || !managerId || !period) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const appraisal = await prisma.appraisal.create({
      data: {
        employee: String(employeeId),
        manager: String(managerId),
        period: String(period),
        startDate: startDate ? new Date(startDate) : undefined,
        endDate: endDate ? new Date(endDate) : undefined,
        status: 'Self-Appraisal',
      },
    });

    await logActivity({
      action: 'created',
      entity: 'Appraisal',
      entityId: appraisal.id,
      description: `New appraisal cycle '${period}' started for employee`,
      performedBy: { userId: managerId, name: 'Admin' },
      req,
    });

    res.status(201).json(appraisal);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.get('/appraisals/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const appraisal = await prisma.appraisal.findUnique({ where: { id } });

    if (!appraisal) {
      res.status(404).json({ error: 'Appraisal not found' });
      return;
    }

    const [employee, manager] = await Promise.all([
      appraisal.employee
        ? prisma.employee.findUnique({
            where: { id: appraisal.employee },
            select: { id: true, personalDetails: true, employeeId: true },
          })
        : null,
      appraisal.manager
        ? prisma.user.findUnique({
            where: { id: appraisal.manager },
            select: { id: true, name: true, email: true },
          })
        : null,
    ]);

    res.json({
      ...appraisal,
      employee: employee || appraisal.employee,
      manager: manager || appraisal.manager,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/appraisals/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body || {};

    const existing = await prisma.appraisal.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Appraisal not found' });
      return;
    }

    const updateData: Prisma.AppraisalUpdateInput = {};
    if (body.status) updateData.status = body.status;
    if (body.selfRatings) updateData.selfRatings = body.selfRatings;
    if (body.managerRatings) updateData.managerRatings = body.managerRatings;
    if (body.peerRatings) updateData.peerRatings = body.peerRatings;
    if (body.overallScore !== undefined) updateData.overallScore = body.overallScore;
    if (body.employeeStrengths) updateData.employeeStrengths = body.employeeStrengths;
    if (body.improvementAreas) updateData.improvementAreas = body.improvementAreas;
    if (body.employeeComments) updateData.employeeComments = body.employeeComments;
    if (body.managerComments) updateData.managerComments = body.managerComments;
    if (body.finalReviewDate) updateData.finalReviewDate = new Date(body.finalReviewDate);

    const appraisal = await prisma.appraisal.update({ where: { id }, data: updateData });

    const employee = appraisal.employee
      ? await prisma.employee.findUnique({
          where: { id: appraisal.employee },
          select: { id: true, personalDetails: true },
        })
      : null;

    const pd = (employee?.personalDetails || {}) as Record<string, unknown>;
    await logActivity({
      action: 'updated',
      entity: 'Appraisal',
      entityId: appraisal.id,
      description: `Appraisal for ${pd.firstName || 'Employee'} updated to ${appraisal.status}`,
      performedBy: { userId: body.performedBy || appraisal.manager, name: 'Admin' },
      req,
    });

    res.json({ ...appraisal, employee: employee || appraisal.employee });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ─── CAREER PATH ──────────────────────────────────────────────────────────────

router.get('/career-path', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId : '';
    if (!employeeId) {
      res.status(400).json({ error: 'Employee ID is required' });
      return;
    }

    const careerPath = await prisma.careerPath.findFirst({ where: { employee: employeeId } });
    res.json({ careerPath });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/career-path', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { employeeId, currentDesignation, targetDesignation, milestones } = req.body || {};

    if (
      typeof employeeId !== 'string' ||
      typeof currentDesignation !== 'string' ||
      typeof targetDesignation !== 'string' ||
      !Array.isArray(milestones)
    ) {
      res.status(400).json({ error: 'Invalid career path payload' });
      return;
    }

    const validStatuses = new Set(['Planned', 'In Progress', 'Achieved']);
    for (const m of milestones) {
      if (!m || typeof m.title !== 'string' || !validStatuses.has(m.status) || typeof m.date !== 'string') {
        res.status(400).json({ error: 'Invalid milestone entry' });
        return;
      }
    }

    const existing = await prisma.careerPath.findFirst({ where: { employee: employeeId } });
    const careerPath = existing
      ? await prisma.careerPath.update({
          where: { id: existing.id },
          data: {
            currentDesignation,
            targetDesignation,
            milestones: milestones as Prisma.InputJsonValue,
          },
        })
      : await prisma.careerPath.create({
          data: {
            employee: employeeId,
            currentDesignation,
            targetDesignation,
            milestones: milestones as Prisma.InputJsonValue,
          },
        });

    res.json({ careerPath, message: 'Career path updated successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ─── PERFORMANCE GOALS ────────────────────────────────────────────────────────

router.get('/goals', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;

    const where: Prisma.PerformanceGoalWhereInput = {};
    if (employeeId) where.employee = employeeId;
    if (status) where.status = status;

    const goals = await prisma.performanceGoal.findMany({ where, orderBy: { createdAt: 'desc' } });

    const empIds = [...new Set(goals.map((g) => g.employee).filter(Boolean))];
    const employees = empIds.length
      ? await prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, personalDetails: true, employeeId: true },
        })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, e]));

    const populatedGoals = goals.map((g) => ({
      ...g,
      employee: empMap.get(g.employee) || g.employee,
    }));

    res.json({ goals: populatedGoals });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/goals', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { employeeId, title, description, category, startDate, endDate, priority, keyResults, performedBy } =
      req.body || {};

    if (!employeeId || !title || !startDate || !endDate) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const goal = await prisma.performanceGoal.create({
      data: {
        employee: String(employeeId),
        title: String(title),
        description,
        category: category || 'Performance',
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        priority: priority || 'Medium',
        keyResults: keyResults || [],
      },
    });

    const employee = await prisma.employee.findUnique({ where: { id: String(employeeId) } });
    const pd = (employee?.personalDetails || {}) as Record<string, unknown>;

    await logActivity({
      action: 'created',
      entity: 'PerformanceGoal',
      entityId: goal.id,
      description: `New performance goal '${title}' set for ${pd.firstName || 'Employee'}`,
      performedBy: { userId: performedBy || employeeId, name: 'Sync System' },
      req,
    });

    res.status(201).json(goal);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.get('/goals/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const goal = await prisma.performanceGoal.findUnique({ where: { id } });

    if (!goal) {
      res.status(404).json({ error: 'Goal not found' });
      return;
    }

    const employee = goal.employee
      ? await prisma.employee.findUnique({
          where: { id: goal.employee },
          select: { id: true, personalDetails: true, employeeId: true },
        })
      : null;

    res.json({ ...goal, employee: employee || goal.employee });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/goals/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body || {};

    const existing = await prisma.performanceGoal.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Goal not found' });
      return;
    }

    const updateData: Prisma.PerformanceGoalUpdateInput = {};
    if (body.status) updateData.status = body.status;
    if (body.progress !== undefined) updateData.progress = body.progress;
    if (body.keyResults) updateData.keyResults = body.keyResults;
    if (body.feedback) {
      const currentFeedback = Array.isArray(existing.feedback) ? existing.feedback : [];
      updateData.feedback = [...currentFeedback, body.feedback] as Prisma.InputJsonValue;
    }

    const goal = await prisma.performanceGoal.update({ where: { id }, data: updateData });

    const employee = goal.employee
      ? await prisma.employee.findUnique({
          where: { id: goal.employee },
          select: { id: true, personalDetails: true },
        })
      : null;
    const pd = (employee?.personalDetails || {}) as Record<string, unknown>;

    await logActivity({
      action: 'updated',
      entity: 'PerformanceGoal',
      entityId: goal.id,
      description: `Performance goal '${goal.title}' updated for ${pd.firstName || 'Employee'} (${goal.progress}%)`,
      performedBy: { userId: body.performedBy || goal.employee, name: 'Sync System' },
      req,
    });

    res.json({ ...goal, employee: employee || goal.employee });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/goals/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.performanceGoal.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Goal not found' });
      return;
    }

    await prisma.performanceGoal.delete({ where: { id } });
    res.json({ message: 'Goal deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ─── SKILLS ───────────────────────────────────────────────────────────────────

router.get('/skills', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;

    const where: Prisma.SkillWhereInput = {};
    if (employeeId) where.employee = employeeId;
    if (category) where.category = category;

    const skills = await prisma.skill.findMany({ where, orderBy: { proficiency: 'desc' } });

    const empIds = [...new Set(skills.map((s) => s.employee).filter(Boolean))];
    const employees = empIds.length
      ? await prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, personalDetails: true, employeeId: true },
        })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, e]));

    const populatedSkills = skills.map((s) => ({
      ...s,
      employee: empMap.get(s.employee) || s.employee,
    }));

    res.json({ skills: populatedSkills });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/skills', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { employeeId, name, category, proficiency } = req.body || {};

    if (!employeeId || !name || !proficiency) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const existing = await prisma.skill.findFirst({
      where: { employee: String(employeeId), name: String(name) },
    });

    const skill = existing
      ? await prisma.skill.update({
          where: { id: existing.id },
          data: {
            ...(category !== undefined ? { category: String(category) } : {}),
            proficiency: Number(proficiency),
            lastAssessed: new Date(),
          },
        })
      : await prisma.skill.create({
          data: {
            employee: String(employeeId),
            name: String(name),
            category: category ? String(category) : 'Technical',
            proficiency: Number(proficiency),
            lastAssessed: new Date(),
          },
        });

    await logActivity({
      action: 'updated',
      entity: 'Skill',
      entityId: skill.id,
      description: `Skill '${name}' proficiency set to ${proficiency}/5 for employee`,
      performedBy: { userId: employeeId, name: 'Sync System' },
      req,
    });

    res.json(skill);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

export default router;
