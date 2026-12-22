import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

router.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const isEmployeeOnly = req.user?.role === 'employee';
    const where = isEmployeeOnly ? { employee: req.user?.id } : {};

    const records = await prisma.attendance.findMany({
      where,
      orderBy: { date: 'desc' },
      take: 100,
    });

    const empIds = [...new Set(records.map((r) => r.employee))];
    const emps = empIds.length
      ? await prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, employeeId: true, personalDetails: true, jobDetails: true },
        })
      : [];
    const empMap = new Map(emps.map((e) => [e.id, e]));

    const attendance = records.map((r) => ({
      ...r,
      employeeDetails: empMap.get(r.employee) || null,
    }));

    res.json({ success: true, attendance });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
