import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth.middleware.js';
import payrollRunRoutes, { adminPayslipsRouter } from './payrollRun.routes.js';
import payrollOpsRoutes from './payrollOps.routes.js';
import payrollConfigRoutes from './payrollConfig.routes.js';

const adminPayrollRouter = Router();

adminPayrollRouter.use(authenticate, authorize(['admin', 'super_admin', 'hr', 'company_admin']));
adminPayrollRouter.use('/', payrollRunRoutes);
adminPayrollRouter.use('/', payrollOpsRoutes);
adminPayrollRouter.use('/', payrollConfigRoutes);

export {
  adminPayrollRouter,
  payrollRunRoutes,
  payrollOpsRoutes,
  payrollConfigRoutes,
  adminPayslipsRouter,
};

export default adminPayrollRouter;
