import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

router.get('/runs', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const orgId = req.user?.organizationId;
    const where = orgId ? { organizationId: orgId } : {};

    const runs = await prisma.payrollRun.findMany({
      where,
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
      take: 24,
    });

    res.json({ success: true, runs });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/payslips', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const isEmployeeOnly = req.user?.role === 'employee';
    const where = isEmployeeOnly
      ? { employee: req.user?.id }
      : req.user?.organizationId
        ? { organizationId: req.user.organizationId }
        : {};

    const payslips = await prisma.payslip.findMany({
      where,
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
      take: 100,
    });

    res.json({ success: true, payslips });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
