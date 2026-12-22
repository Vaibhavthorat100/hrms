import { Router } from 'express';
import payrollRunRoutes, { adminPayslipsRouter } from './payrollRun.routes.js';
import payrollOpsRoutes from './payrollOps.routes.js';
import payrollConfigRoutes from './payrollConfig.routes.js';

const adminPayrollRouter = Router();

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
