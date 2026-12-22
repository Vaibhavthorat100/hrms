import { Router } from 'express';
import crmRoutes from './crm.routes.js';
import adminEmployeesRoutes from './adminEmployees.routes.js';
import adminCoreRoutes from './adminCore.routes.js';
import adminTimeOffRoutes from './adminTimeOff.routes.js';
import adminHrOpsRoutes from './adminHrOps.routes.js';
import adminFinanceRoutes from './adminFinance.routes.js';
import adminRecruitmentRoutes from './adminRecruitment.routes.js';
import adminTasksRoutes from './adminTasks.routes.js';

export const adminRouter = Router();

adminRouter.use('/crm', crmRoutes);
adminRouter.use('/employees', adminEmployeesRoutes);
adminRouter.use('/', adminCoreRoutes);
adminRouter.use('/', adminTimeOffRoutes);
adminRouter.use('/', adminHrOpsRoutes);
adminRouter.use('/finance', adminFinanceRoutes);
adminRouter.use('/recruitment', adminRecruitmentRoutes);
adminRouter.use('/tasks', adminTasksRoutes);

export default adminRouter;
