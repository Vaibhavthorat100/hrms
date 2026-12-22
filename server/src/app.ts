import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import prisma from './config/prisma.js';
import { errorHandler } from './middlewares/error.middleware.js';

import authRoutes from './modules/auth/auth.routes.js';
import usersRoutes from './modules/auth/users.routes.js';
import settingsRoutes from './modules/auth/settings.routes.js';
import uploadRoutes from './modules/upload/upload.routes.js';
import superAdminRoutes from './modules/super-admin/superAdmin.routes.js';
import adminRouter from './modules/admin/index.js';
import legacyAdminRoutes from './modules/admin/legacyAdmin.routes.js';
import { adminPayrollRouter, adminPayslipsRouter } from './modules/payroll/index.js';
import employeeRouter from './modules/employee/index.js';
import careersRoutes from './modules/public/careers.routes.js';
import talentRoutes from './modules/talent/talent.routes.js';
import cronRoutes from './modules/cron/cron.routes.js';

const app = express();
app.set('trust proxy', 1);

app.use(
  cors({
    origin: [env.clientUrl, 'http://localhost:5173', 'http://localhost:3000'],
    credentials: true,
  })
);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Health check
app.get('/api/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', has_db: true });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ status: 'error', has_db: false, message: err.message });
  }
});

// Auth & Core v1 + legacy routes
app.use('/api/v1', authRoutes);
app.use('/api', authRoutes); // supports /api/register, /api/demo-request, /api/auth/init-super-admin
app.use('/api/users', usersRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/v1/upload', uploadRoutes);

// Super Admin, Admin & Employee Portals
app.use('/api/v1/super-admin', superAdminRoutes);
app.use('/api/v1/admin/payroll', adminPayrollRouter);
app.use('/api/v1/admin/payslips', adminPayslipsRouter);
app.use('/api/v1/admin', adminRouter);
app.use('/api/admin', legacyAdminRoutes);
app.use('/api/v1/employee', employeeRouter);

// Public Careers, Talent & Cron
app.use('/api/v1/public/careers', careersRoutes);
app.use('/api/talent', talentRoutes);
app.use('/api/cron', cronRoutes);

app.use(errorHandler);

export default app;
