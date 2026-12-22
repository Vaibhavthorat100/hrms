import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

router.get('/applications', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const isEmployeeOnly = req.user?.role === 'employee';
    const where = isEmployeeOnly ? { employee: req.user?.id } : {};

    const applications = await prisma.leaveApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    const empIds = [...new Set(applications.map((a) => a.employee))];
    const emps = empIds.length
      ? await prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
        })
      : [];
    const empMap = new Map(emps.map((e) => [e.id, e]));

    res.json({
      success: true,
      applications: applications.map((a) => ({
        ...a,
        employeeDetails: empMap.get(a.employee) || null,
      })),
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
