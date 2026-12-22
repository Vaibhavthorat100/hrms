import { Router } from 'express';
import employeeCoreRoutes from './employeeCore.routes.js';
import employeePayrollRoutes from './employeePayroll.routes.js';

const employeeRouter = Router();

employeeRouter.use('/', employeeCoreRoutes);
employeeRouter.use('/payroll', employeePayrollRoutes);

export { employeeRouter, employeeCoreRoutes, employeePayrollRoutes };
export default employeeRouter;
