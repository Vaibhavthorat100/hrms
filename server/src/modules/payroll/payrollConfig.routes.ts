import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import {
  authenticate,
  authorize,
  type AuthenticatedRequest,
} from '../../middlewares/auth.middleware.js';
import { logActivity } from '../../utils/logger.js';

const router = Router();
router.use(authenticate);

// ==========================================
// ATTENDANCE THRESHOLDS
// ==========================================

async function populateThresholds(thresholds: any[]) {
  if (!thresholds.length) return [];

  const orgIds = new Set<string>();
  const catIds = new Set<string>();
  const userIds = new Set<string>();

  thresholds.forEach((t) => {
    if (Array.isArray(t.criteria)) {
      t.criteria.forEach((c: any) => {
        if (c.organizationId) orgIds.add(c.organizationId);
        if (c.categoryId) catIds.add(c.categoryId);
      });
    }
    if (t.createdBy) userIds.add(t.createdBy);
    if (t.updatedBy) userIds.add(t.updatedBy);
  });

  const [orgs, categories, users] = await Promise.all([
    orgIds.size
      ? prisma.organization.findMany({
          where: { id: { in: [...orgIds] } },
          select: { id: true, name: true },
        })
      : [],
    catIds.size
      ? prisma.employeeCategory.findMany({
          where: { id: { in: [...catIds] } },
          select: { id: true, employeeCategory: true },
        })
      : [],
    userIds.size
      ? prisma.user.findMany({
          where: { id: { in: [...userIds] } },
          select: { id: true, name: true },
        })
      : [],
  ]);

  const orgMap = new Map(orgs.map((o) => [o.id, { _id: o.id, id: o.id, name: o.name }]));
  const catMap = new Map(
    categories.map((c) => [c.id, { _id: c.id, id: c.id, employeeCategory: c.employeeCategory }])
  );
  const userMap = new Map(users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name }]));

  return thresholds.map((t) => ({
    ...t,
    _id: t.id,
    createdBy: userMap.get(t.createdBy) || t.createdBy,
    updatedBy: userMap.get(t.updatedBy) || t.updatedBy,
    criteria: Array.isArray(t.criteria)
      ? t.criteria.map((c: any) => ({
          ...c,
          organizationId: orgMap.get(c.organizationId) || c.organizationId,
          categoryId: catMap.get(c.categoryId) || c.categoryId,
        }))
      : [],
  }));
}

router.get('/attendance-thresholds', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const rawThresholds = await prisma.attendanceThreshold.findMany({
      orderBy: { createdAt: 'desc' },
    });
    const thresholds = await populateThresholds(rawThresholds);
    res.json({ success: true, thresholds });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching attendance thresholds:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/attendance-thresholds', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { criteria, threshold, isActive, createdBy, updatedBy } = req.body;

    if (!criteria || !Array.isArray(criteria) || criteria.length === 0 || !threshold) {
      res.status(400).json({
        success: false,
        error: 'At least one criteria group and threshold are required',
      });
      return;
    }

    for (const item of criteria) {
      if (!item.organizationId || !item.categoryId) {
        res.status(400).json({
          success: false,
          error: 'Organization and Category are required for all groups',
        });
        return;
      }
    }

    const created = await prisma.attendanceThreshold.create({
      data: {
        criteria,
        threshold: parseInt(threshold, 10),
        isActive: isActive !== undefined ? isActive : true,
        createdBy: createdBy || null,
        updatedBy: updatedBy || null,
      },
    });

    const [newThreshold] = await populateThresholds([created]);

    res.json({
      success: true,
      threshold: newThreshold,
      message: 'Attendance threshold created successfully',
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error creating attendance threshold:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/attendance-thresholds', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id, criteria, threshold, isActive, updatedBy } = req.body;

    if (!id || !criteria || !Array.isArray(criteria) || criteria.length === 0 || !threshold) {
      res.status(400).json({
        success: false,
        error: 'ID, criteria, and threshold are required',
      });
      return;
    }

    const existing = await prisma.attendanceThreshold.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Threshold not found' });
      return;
    }

    const updated = await prisma.attendanceThreshold.update({
      where: { id },
      data: {
        criteria,
        threshold: parseInt(threshold, 10),
        isActive: isActive !== undefined ? isActive : true,
        updatedBy: updatedBy || null,
      },
    });

    const [updatedThreshold] = await populateThresholds([updated]);

    res.json({
      success: true,
      threshold: updatedThreshold,
      message: 'Attendance threshold updated successfully',
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error updating attendance threshold:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/attendance-thresholds', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : null;

    if (!id) {
      res.status(400).json({ success: false, error: 'Threshold ID is required' });
      return;
    }

    const existing = await prisma.attendanceThreshold.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Threshold not found' });
      return;
    }

    await prisma.attendanceThreshold.delete({ where: { id } });

    res.json({
      success: true,
      message: 'Attendance threshold deleted successfully',
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error deleting attendance threshold:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/attendance-thresholds/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawThreshold = await prisma.attendanceThreshold.findUnique({ where: { id } });

    if (!rawThreshold) {
      res.status(404).json({ success: false, error: 'Threshold not found' });
      return;
    }

    const [threshold] = await populateThresholds([rawThreshold]);
    res.json({ success: true, threshold });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching attendance threshold:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/attendance-thresholds/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { criteria, threshold, isActive, updatedBy } = req.body;

    if (!criteria || !Array.isArray(criteria) || criteria.length === 0 || !threshold) {
      res.status(400).json({
        success: false,
        error: 'Criteria and threshold are required',
      });
      return;
    }

    const existingThreshold = await prisma.attendanceThreshold.findUnique({ where: { id } });
    if (!existingThreshold) {
      res.status(404).json({ success: false, error: 'Threshold not found' });
      return;
    }

    const updated = await prisma.attendanceThreshold.update({
      where: { id },
      data: {
        criteria,
        threshold: parseInt(threshold, 10),
        isActive: isActive !== undefined ? isActive : true,
        updatedBy: updatedBy || null,
      },
    });

    const [updatedThreshold] = await populateThresholds([updated]);

    res.json({
      success: true,
      threshold: updatedThreshold,
      message: 'Attendance threshold updated successfully',
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error updating attendance threshold:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/attendance-thresholds/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.attendanceThreshold.findUnique({ where: { id } });

    if (!existing) {
      res.status(404).json({ success: false, error: 'Threshold not found' });
      return;
    }

    await prisma.attendanceThreshold.delete({ where: { id } });
    res.json({
      success: true,
      message: 'Attendance threshold deleted successfully',
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error deleting attendance threshold:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// COMPLIANCE REPORTS
// ==========================================

router.get('/compliance', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const reportType = req.query.reportType ? String(req.query.reportType) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (reportType) where.reportType = reportType;
    if (status) where.overallStatus = status;

    const [complianceReports, total] = await Promise.all([
      prisma.complianceReport.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.complianceReport.count({ where }),
    ]);

    res.json({
      complianceReports,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/compliance', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    const uniqueSuffix =
      Date.now().toString().slice(-6) + Math.floor(Math.random() * 1000).toString().padStart(3, '0');
    const reportId = `COMP-${uniqueSuffix}`;

    const complianceReport = await prisma.complianceReport.create({
      data: {
        reportId,
        reportType: body.reportType,
        period: body.period || {},
        complianceItems: body.complianceItems || [],
        overallStatus: body.overallStatus || 'Partially Compliant',
        generatedBy: body.generatedBy || authUser.id,
        reviewedBy: body.reviewedBy || null,
        approvedBy: body.approvedBy || null,
        notes: body.notes || null,
        attachments: body.attachments || [],
      },
    });

    res.status(201).json(complianceReport);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.get('/compliance/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const complianceReport = await prisma.complianceReport.findUnique({ where: { id } });

    if (!complianceReport) {
      res.status(404).json({ error: 'Compliance report not found' });
      return;
    }

    res.json(complianceReport);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.patch('/compliance/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const allowedFields = [
      'reportType',
      'period',
      'complianceItems',
      'overallStatus',
      'reviewedBy',
      'approvedBy',
      'notes',
      'attachments',
    ];
    const updates: Record<string, any> = {};
    for (const key of allowedFields) {
      if (key in body) {
        updates[key] = body[key];
      }
    }

    const existing = await prisma.complianceReport.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Compliance report not found' });
      return;
    }

    const complianceReport = await prisma.complianceReport.update({
      where: { id },
      data: updates,
    });

    res.json(complianceReport);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/compliance/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.complianceReport.findUnique({ where: { id } });

    if (!existing) {
      res.status(404).json({ error: 'Compliance report not found' });
      return;
    }

    await prisma.complianceReport.delete({ where: { id } });
    res.json({ message: 'Compliance report deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// SALARY COMPONENTS
// ==========================================

router.get('/components', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const components = await prisma.salaryComponent.findMany({
      orderBy: { displayOrder: 'asc' },
    });
    res.json(components);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/components', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    const component = await prisma.salaryComponent.create({
      data: {
        name: body.name,
        type: body.type,
        calculationType: body.calculationType,
        percentageOf: body.percentageOf ?? 'Basic',
        defaultValue: body.defaultValue !== undefined ? Number(body.defaultValue) : 0,
        category: body.category ?? 'Standard',
        isTaxable: body.isTaxable ?? true,
        isStatutory: body.isStatutory ?? false,
        enabled: body.enabled ?? true,
        description: body.description ?? null,
        displayOrder: body.displayOrder !== undefined ? Number(body.displayOrder) : 0,
      },
    });

    await logActivity({
      action: 'created',
      entity: 'SalaryComponent',
      entityId: component.name,
      description: `Created salary component: ${component.name}`,
      performedBy: { userId: authUser.id },
      req,
    });

    res.status(201).json(component);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/components/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const allowedFields = [
      'name',
      'type',
      'calculationType',
      'percentageOf',
      'defaultValue',
      'category',
      'isTaxable',
      'isStatutory',
      'enabled',
      'description',
      'displayOrder',
    ];
    const data: Record<string, any> = {};
    for (const key of allowedFields) {
      if (body[key] !== undefined) {
        data[key] = body[key];
      }
    }

    const component = await prisma.salaryComponent.update({
      where: { id },
      data,
    });

    await logActivity({
      action: 'updated',
      entity: 'SalaryComponent',
      entityId: component.name,
      description: `Updated salary component: ${component.name}`,
      performedBy: { userId: body.updatedBy || req.user?.id },
      req,
    });

    res.json(component);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/components/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Missing ID parameter' });
      return;
    }

    const existing = await prisma.salaryComponent.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Component not found in database' });
      return;
    }

    const component = await prisma.salaryComponent.delete({ where: { id } });

    try {
      await logActivity({
        action: 'deleted',
        entity: 'SalaryComponent',
        entityId: component.name,
        description: `Deleted salary component: ${component.name}`,
        req,
      });
    } catch (logError) {
      console.error('Failed to log deletion activity:', logError);
    }

    res.json({ message: 'Component deleted successfully', deletedId: id });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// HOLIDAYS
// ==========================================

router.get('/holidays', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : null;
    const year = req.query.year ? String(req.query.year) : null;

    const where: any = { status: 'Active' };

    if (
      (authUser.role === 'admin' || authUser.role === 'employee' || authUser.role === 'supervisor') &&
      authUser.organizationId
    ) {
      where.organizationId = authUser.organizationId;
    } else if (organizationId) {
      where.organizationId = organizationId;
    }

    if (year) {
      const startOfYear = new Date(`${year}-01-01`);
      const endOfYear = new Date(`${year}-12-31T23:59:59.999Z`);
      where.date = { gte: startOfYear, lte: endOfYear };
    }

    const holidays = await prisma.holiday.findMany({
      where,
      orderBy: { date: 'asc' },
    });

    res.json({ success: true, holidays });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/holidays', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;
    const orgId = authUser.role === 'admin' ? authUser.organizationId : body.organizationId;

    const holiday = await prisma.holiday.create({
      data: {
        name: body.name,
        date: new Date(body.date),
        endDate: body.endDate ? new Date(body.endDate) : null,
        numberOfDays: body.numberOfDays !== undefined ? parseInt(body.numberOfDays, 10) : 1,
        type: body.type || 'Public',
        isRestricted: body.isRestricted ?? false,
        holidayListId: body.holidayListId || null,
        description: body.description || null,
        organizationId: orgId || '',
        status: body.status || 'Active',
        createdBy: authUser.id,
      },
    });

    res.status(201).json({ success: true, holiday });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/holidays/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const existing = await prisma.holiday.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Holiday not found' });
      return;
    }

    const allowedFields = [
      'name',
      'numberOfDays',
      'type',
      'isRestricted',
      'holidayListId',
      'description',
      'organizationId',
      'status',
      'updatedBy',
    ];
    const data: Record<string, any> = {};
    for (const key of allowedFields) {
      if (body[key] !== undefined) data[key] = body[key];
    }
    if (body.date !== undefined) data.date = new Date(body.date);
    if (body.endDate !== undefined) data.endDate = body.endDate ? new Date(body.endDate) : null;

    const holiday = await prisma.holiday.update({
      where: { id },
      data,
    });

    res.json({ success: true, holiday });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/holidays/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.holiday.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Holiday not found' });
      return;
    }

    await prisma.holiday.delete({ where: { id } });
    res.json({ success: true, message: 'Holiday deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// SETTINGS & STATUTORY & VARIABLE COMPONENTS
// ==========================================

router.get('/settings', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    let orgId = req.query.orgId ? String(req.query.orgId) : null;

    if (authUser.role === 'admin' || authUser.role === 'supervisor') {
      orgId = authUser.organizationId || null;
    }

    if (!orgId) {
      if (authUser.role === 'super_admin') {
        const firstOrg = await prisma.organization.findFirst();
        if (!firstOrg) {
          res.status(404).json({ error: 'No organizations found' });
          return;
        }
        orgId = firstOrg.id;
      } else {
        res.status(400).json({ error: 'Organization ID required' });
        return;
      }
    }

    let config = await prisma.payrollConfig.findFirst({ where: { company: orgId } });
    if (!config) {
      config = await prisma.payrollConfig.create({ data: { company: orgId } });
    }
    res.json({ ...config, _id: config.id });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/settings', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = { ...req.body };
    let { company } = body;

    if (authUser.role === 'admin') {
      company = authUser.organizationId;
      body.company = company;
    }

    if (!company) {
      res.status(400).json({ error: 'Company ID is required' });
      return;
    }

    const { _id, id, createdAt, updatedAt, ...cleanData } = body;
    cleanData.company = company;

    const existing = await prisma.payrollConfig.findFirst({ where: { company } });
    const config = existing
      ? await prisma.payrollConfig.update({ where: { id: existing.id }, data: cleanData })
      : await prisma.payrollConfig.create({ data: cleanData });

    res.json({ ...config, _id: config.id });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.get('/settings/statutory', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const state = req.query.state ? String(req.query.state) : null;
    const where: any = state ? { state: { contains: state, mode: 'insensitive' } } : {};

    const configs = await prisma.statutoryConfig.findMany({ where });
    res.json(configs.map((c) => ({ ...c, _id: c.id })));
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching statutory configs:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/settings/statutory', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { state, ptSlabs, lwfRules, isEnabled, ptApplicable, lwfApplicable } = req.body;

    if (!state) {
      res.status(400).json({ error: 'State is required' });
      return;
    }

    const existing = await prisma.statutoryConfig.findFirst({
      where: { state: { equals: state, mode: 'insensitive' } },
    });

    let config;
    if (existing) {
      config = await prisma.statutoryConfig.update({
        where: { id: existing.id },
        data: {
          ptSlabs: ptSlabs ?? existing.ptSlabs ?? undefined,
          lwfRules: lwfRules ?? existing.lwfRules ?? undefined,
          isEnabled: isEnabled !== undefined ? isEnabled : existing.isEnabled,
          ptApplicable: ptApplicable !== undefined ? ptApplicable : existing.ptApplicable,
          lwfApplicable: lwfApplicable !== undefined ? lwfApplicable : existing.lwfApplicable,
        },
      });
    } else {
      config = await prisma.statutoryConfig.create({
        data: {
          state,
          ptSlabs: ptSlabs ?? [],
          lwfRules: lwfRules ?? undefined,
          isEnabled: isEnabled !== undefined ? isEnabled : true,
          ptApplicable: ptApplicable !== undefined ? ptApplicable : true,
          lwfApplicable: lwfApplicable !== undefined ? lwfApplicable : false,
        },
      });
    }

    res.json({
      message: 'Configuration saved successfully',
      config: { ...config, _id: config.id },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error saving statutory config:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/settings/variable-components', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const configs = await prisma.variablePayConfig.findMany({
      orderBy: { createdAt: 'desc' },
    });
    res.json(configs.map((c) => ({ ...c, _id: c.id })));
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/settings/variable-components', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;

    if (!body.name || !body.code || !body.frequency) {
      res.status(400).json({ error: 'Name, Code, and Frequency are required.' });
      return;
    }

    const existing = await prisma.variablePayConfig.findFirst({
      where: {
        OR: [{ code: body.code }, { name: body.name }],
      },
    });

    if (existing) {
      res.status(400).json({ error: 'Component with this Code or Name already exists.' });
      return;
    }

    const { _id, id, createdAt, updatedAt, ...cleanData } = body;
    const newConfig = await prisma.variablePayConfig.create({ data: cleanData });
    res.status(201).json({ ...newConfig, _id: newConfig.id });
  } catch (error: any) {
    if (error.code === 'P2002') {
      res.status(400).json({ error: 'Duplicate entry found.' });
      return;
    }
    res.status(500).json({ error: error.message });
  }
});

router.put('/settings/variable-components/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const existing = await prisma.variablePayConfig.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Component not found' });
      return;
    }

    const { _id, id: _bodyId, createdAt: _ca, updatedAt: _ua, ...updateData } = body;
    const updated = await prisma.variablePayConfig.update({
      where: { id },
      data: updateData,
    });

    res.json({ ...updated, _id: updated.id });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/settings/variable-components/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);

    const existing = await prisma.variablePayConfig.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Component not found' });
      return;
    }

    await prisma.variablePayConfig.delete({ where: { id } });
    res.json({ message: 'Component deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// SHIFTS
// ==========================================

router.get('/shifts', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : null;
    const status = req.query.status ? String(req.query.status) : 'Active';

    const filter: any = { status };

    if (authUser.role === 'admin' || authUser.role === 'supervisor' || authUser.role === 'employee') {
      filter.organizationId = authUser.organizationId;
    } else if (authUser.role === 'super_admin' && organizationId) {
      filter.organizationId = organizationId;
    }

    const rawShifts = await prisma.workingShift.findMany({
      where: filter,
      orderBy: { createdAt: 'desc' },
    });

    const shifts = rawShifts.map((s) => ({ ...s, _id: s.id }));
    res.json({ success: true, shifts });
  } catch (error) {
    const err = error as Error;
    console.error('GET Shifts Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/shifts', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const data = { ...req.body };

    if (authUser.role === 'admin') {
      data.organizationId = authUser.organizationId;
    }

    if (!data.organizationId) {
      res.status(400).json({ success: false, error: 'Organization ID is required' });
      return;
    }

    if (data.isDefault) {
      await prisma.workingShift.updateMany({
        where: { organizationId: data.organizationId, isDefault: true },
        data: { isDefault: false },
      });
    }

    const { _id, id, createdAt, updatedAt, ...createData } = data;
    const shift = await prisma.workingShift.create({ data: createData });
    res.json({ success: true, shift: { ...shift, _id: shift.id } });
  } catch (error) {
    const err = error as Error;
    console.error('POST Shift Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/shifts', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const data = { ...req.body };
    const { _id, id, createdAt: _ca, updatedAt: _ua, ...updateData } = data;
    const shiftId = id || _id;

    if (!shiftId) {
      res.status(400).json({ success: false, error: 'Shift ID is required' });
      return;
    }

    const existing = await prisma.workingShift.findUnique({ where: { id: shiftId } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Shift not found' });
      return;
    }

    if (authUser.role === 'admin' && existing.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({
        success: false,
        error: "Forbidden: Cannot edit another organization's shift",
      });
      return;
    }

    if (updateData.isDefault) {
      await prisma.workingShift.updateMany({
        where: { organizationId: existing.organizationId, isDefault: true, id: { not: shiftId } },
        data: { isDefault: false },
      });
    }

    const shift = await prisma.workingShift.update({
      where: { id: shiftId },
      data: updateData,
    });
    res.json({ success: true, shift: { ...shift, _id: shift.id } });
  } catch (error) {
    const err = error as Error;
    console.error('PUT Shift Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/shifts', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = req.query.id ? String(req.query.id) : null;

    if (!id) {
      res.status(400).json({ success: false, error: 'Shift ID is required' });
      return;
    }

    const existing = await prisma.workingShift.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Shift not found' });
      return;
    }

    if (authUser.role === 'admin' && existing.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({ success: false, error: 'Forbidden' });
      return;
    }

    await prisma.workingShift.delete({ where: { id } });
    res.json({ success: true, message: 'Shift deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('DELETE Shift Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
