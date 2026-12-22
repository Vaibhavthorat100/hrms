import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();

router.use(authenticate, authorize(['admin', 'super_admin', 'hr', 'company_admin', 'employee']));

router.get('/employees', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const orgId = req.user?.organizationId;
    const where =
      req.user?.role !== 'super_admin' && orgId
        ? { jobDetails: { path: ['organizationId'], equals: orgId } }
        : {};

    const employees = await prisma.employee.findMany({
      where,
      omit: { password: true },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, employees, total: employees.length });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/dashboard/stats', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const orgId = req.user?.organizationId;
    const orgFilter = orgId ? { organizationId: orgId } : {};

    const [totalEmployees, activeProjects, pendingTasks, pendingLeaves] = await Promise.all([
      prisma.employee.count({
        where: orgId ? { jobDetails: { path: ['organizationId'], equals: orgId } } : {},
      }),
      prisma.project.count({ where: { ...orgFilter, status: 'Active' } }),
      prisma.task.count({ where: { ...orgFilter, status: { in: ['Pending', 'In Progress'] } } }),
      prisma.leaveApplication.count({ where: { status: 'Pending' } }),
    ]);

    res.json({
      success: true,
      stats: { totalEmployees, activeProjects, pendingTasks, pendingLeaves },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
