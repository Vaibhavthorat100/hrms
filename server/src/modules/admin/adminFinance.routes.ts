import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { logActivity } from '../../utils/logger.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

// ============================================================================
// Helpers
// ============================================================================

async function populateCostCenters(costCenters: any[]) {
  if (!costCenters.length) return [];
  const managerIds = [...new Set(costCenters.map((c) => c.manager).filter(Boolean))] as string[];
  const userIds = [...new Set(costCenters.flatMap((c) => [c.createdBy, c.updatedBy]).filter(Boolean))] as string[];

  const [managers, users] = await Promise.all([
    managerIds.length
      ? prisma.employee.findMany({ where: { id: { in: managerIds } }, select: { id: true, personalDetails: true } })
      : [],
    userIds.length
      ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true, role: true } })
      : [],
  ]);

  const managerMap = new Map(
    managers.map((m) => {
      const pd = m.personalDetails as Record<string, any> | undefined;
      return [
        m.id,
        { _id: m.id, id: m.id, personalDetails: { firstName: pd?.firstName, lastName: pd?.lastName } },
      ];
    })
  );
  const userMap = new Map(
    users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name, email: u.email, role: u.role }])
  );

  return costCenters.map((cc) => ({
    ...cc,
    manager: cc.manager ? managerMap.get(cc.manager) || cc.manager : null,
    createdBy: cc.createdBy ? userMap.get(cc.createdBy) || cc.createdBy : null,
    updatedBy: cc.updatedBy ? userMap.get(cc.updatedBy) || cc.updatedBy : null,
  }));
}

async function populateExpenses(expenses: any[]) {
  if (!expenses.length) return [];
  const empIds = [...new Set(expenses.map((e) => e.employee).filter(Boolean))] as string[];
  const ccIds = [...new Set(expenses.map((e) => e.costCenter).filter(Boolean))] as string[];

  const [employees, costCenters] = await Promise.all([
    empIds.length
      ? prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, personalDetails: true, employeeId: true },
        })
      : [],
    ccIds.length
      ? prisma.costCenter.findMany({ where: { id: { in: ccIds } }, select: { id: true, name: true, code: true } })
      : [],
  ]);

  const empMap = new Map(
    employees.map((e) => [e.id, { _id: e.id, id: e.id, personalDetails: e.personalDetails, employeeId: e.employeeId }])
  );
  const ccMap = new Map(costCenters.map((c) => [c.id, { _id: c.id, id: c.id, name: c.name, code: c.code }]));

  return expenses.map((exp) => ({
    ...exp,
    employee: exp.employee ? empMap.get(exp.employee) || exp.employee : null,
    costCenter: exp.costCenter ? ccMap.get(exp.costCenter) || exp.costCenter : null,
  }));
}

// ============================================================================
// /cost-centers
// ============================================================================

router.post('/cost-centers', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    if (!body.code || !body.name) {
      res.status(400).json({ error: 'Cost Center Code and Name are required' });
      return;
    }

    const existingCC = await prisma.costCenter.findUnique({ where: { code: body.code.trim() } });
    if (existingCC) {
      res.status(400).json({ error: 'Cost Center code already exists' });
      return;
    }

    const costCenter = await prisma.costCenter.create({
      data: {
        code: body.code.trim(),
        name: body.name,
        description: body.description ?? null,
        budget: body.budget !== undefined ? Number(body.budget) : 0,
        manager: body.manager || null,
        status: body.status || 'Active',
        ...(body.createdBy ? { createdBy: body.createdBy } : {}),
        ...(body.updatedBy ? { updatedBy: body.updatedBy } : {}),
      },
    });
    const [populatedCC] = await populateCostCenters([costCenter]);

    await logActivity({
      action: 'created',
      entity: 'CostCenter',
      entityId: costCenter.id,
      description: `Created cost center: ${costCenter.name} (${costCenter.code})`,
      performedBy: {
        userId: populatedCC.createdBy?._id,
        name: populatedCC.createdBy?.name || 'Admin/User',
        email: populatedCC.createdBy?.email,
        role: populatedCC.createdBy?.role,
      },
      req,
    });

    res.status(201).json({ message: 'Cost Center created successfully', costCenter: populatedCC });
  } catch (error) {
    const err = error as Error;
    console.error('Create Cost Center error:', err);
    res.status(400).json({ error: err.message });
  }
});

router.get('/cost-centers', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 100;
    const search = String(req.query.search || '');

    const where = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { code: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const [rawCostCenters, total, postedEntries] = await Promise.all([
      prisma.costCenter.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { code: 'asc' },
      }),
      prisma.costCenter.count({ where }),
      prisma.journalEntry.findMany({ where: { status: 'Posted' }, select: { lines: true } }),
    ]);

    const costCenters = await populateCostCenters(rawCostCenters);

    const spentMap: Record<string, number> = {};
    for (const entry of postedEntries) {
      if (!Array.isArray(entry.lines)) continue;
      for (const line of entry.lines as any[]) {
        if (line?.costCenter) {
          const ccId = String(line.costCenter);
          spentMap[ccId] = (spentMap[ccId] || 0) + (Number(line.debit) || 0);
        }
      }
    }

    const enrichedData = costCenters.map((cc) => ({
      ...cc,
      spent: spentMap[cc.id] || 0,
    }));

    res.json({
      data: enrichedData,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Get Cost Centers error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.put('/cost-centers', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ error: 'Cost Center ID is required' });
      return;
    }

    const body = req.body;
    const existingCC = await prisma.costCenter.findUnique({ where: { id } });
    if (!existingCC) {
      res.status(404).json({ error: 'Cost Center not found' });
      return;
    }

    if (body.code && body.code.trim() !== existingCC.code) {
      const duplicateCC = await prisma.costCenter.findUnique({ where: { code: body.code.trim() } });
      if (duplicateCC) {
        res.status(400).json({ error: 'Cost Center code already exists' });
        return;
      }
    }

    const updateData: Record<string, any> = {};
    if (body.code !== undefined) updateData.code = body.code.trim();
    if (body.name !== undefined) updateData.name = body.name;
    if (body.description !== undefined) updateData.description = body.description;
    if (body.budget !== undefined) updateData.budget = Number(body.budget);
    if (body.manager !== undefined) updateData.manager = body.manager || null;
    if (body.status !== undefined) updateData.status = body.status;
    if (body.updatedBy !== undefined) updateData.updatedBy = body.updatedBy;

    const updatedRaw = await prisma.costCenter.update({ where: { id }, data: updateData });
    const [updatedCC] = await populateCostCenters([updatedRaw]);

    await logActivity({
      action: 'updated',
      entity: 'CostCenter',
      entityId: id,
      description: `Updated cost center: ${updatedCC.name}`,
      performedBy: {
        userId: updatedCC.updatedBy?._id,
        name: updatedCC.updatedBy?.name || 'Admin/User',
        email: updatedCC.updatedBy?.email,
        role: updatedCC.updatedBy?.role,
      },
      req,
    });

    res.json({ message: 'Cost Center updated successfully', costCenter: updatedCC });
  } catch (error) {
    const err = error as Error;
    console.error('Update Cost Center error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/cost-centers', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ error: 'Cost Center ID is required' });
      return;
    }

    const cc = await prisma.costCenter.findUnique({ where: { id } });
    if (!cc) {
      res.status(404).json({ error: 'Cost Center not found' });
      return;
    }

    await prisma.costCenter.delete({ where: { id } });
    await logActivity({
      action: 'deleted',
      entity: 'CostCenter',
      entityId: id,
      description: `Deleted cost center: ${cc.name}`,
      req,
    });

    res.json({ message: 'Cost Center deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete Cost Center error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /expenses
// ============================================================================

const EXPENSE_CATEGORIES = ['Travel', 'Food', 'Accommodation', 'Equipment', 'Software', 'Utilities', 'Other'];
const CLAIM_TYPES = ['Personal', 'Team', 'Department'];
const EXPENSE_STATUSES = ['Draft', 'Pending', 'Approved', 'Rejected', 'Paid'];

router.get('/expenses', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const search = req.query.search ? String(req.query.search) : undefined;
    const claimType = req.query.claimType ? String(req.query.claimType) : undefined;
    const pageParam = req.query.page ? String(req.query.page) : undefined;
    const limitParam = req.query.limit ? String(req.query.limit) : undefined;
    const andConditions: any[] = [];

    let myOrgEmployeeIds: string[] | null = null;
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      const myOrgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId } },
        select: { id: true },
      });
      myOrgEmployeeIds = myOrgEmployees.map((e) => e.id);
      andConditions.push({ employee: { in: myOrgEmployeeIds } });
    }

    if (employeeId) {
      if (myOrgEmployeeIds && !myOrgEmployeeIds.includes(employeeId)) {
        res.status(403).json({ error: 'Forbidden: Access is denied' });
        return;
      }
      const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
      if (employee) {
        const jd = (employee.jobDetails || {}) as Record<string, any>;
        const deptId = jd.departmentId;
        const teamId = jd.teamId;
        const [dept, team] = await Promise.all([
          deptId ? prisma.department.findUnique({ where: { id: deptId }, select: { departmentName: true } }) : null,
          teamId ? prisma.team.findUnique({ where: { id: teamId }, select: { name: true } }) : null,
        ]);
        const deptName = dept?.departmentName || jd.department;
        const teamName = team?.name;

        const visibilityOr: any[] = [{ employee: employeeId }];
        if (deptName) visibilityOr.push({ status: 'Draft', claimType: 'Department', teamMembers: deptName });
        if (teamName) visibilityOr.push({ status: 'Draft', claimType: 'Team', teamMembers: teamName });
        andConditions.push({ OR: visibilityOr });
      } else {
        andConditions.push({ employee: employeeId });
      }
    }

    if (status && status !== 'all') andConditions.push({ status });
    if (claimType && claimType !== 'all') andConditions.push({ claimType });

    if (search) {
      const lowerSearch = search.toLowerCase();
      const allEmployees = await prisma.employee.findMany({ select: { id: true, personalDetails: true } });
      const employeeIds = allEmployees
        .filter((e) => {
          const pd = (e.personalDetails || {}) as Record<string, any>;
          const first = String(pd.firstName || '').toLowerCase();
          const last = String(pd.lastName || '').toLowerCase();
          return first.includes(lowerSearch) || last.includes(lowerSearch);
        })
        .map((e) => e.id);

      const searchOr: any[] = [
        { title: { contains: search, mode: 'insensitive' } },
        { category: { contains: search, mode: 'insensitive' } },
      ];
      if (employeeIds.length) searchOr.push({ employee: { in: employeeIds } });
      andConditions.push({ OR: searchOr });
    }

    if (startDate || endDate) {
      const dateFilter: Record<string, any> = {};
      if (startDate) dateFilter.gte = new Date(startDate);
      if (endDate) dateFilter.lte = new Date(endDate);
      andConditions.push({ date: dateFilter });
    }

    const where = andConditions.length ? { AND: andConditions } : {};

    if (pageParam || limitParam) {
      const page = parseInt(pageParam || '1', 10) || 1;
      const limit = parseInt(limitParam || '10', 10) || 10;
      const skip = (page - 1) * limit;

      const [total, rawExpenses] = await Promise.all([
        prisma.expense.count({ where }),
        prisma.expense.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
      ]);
      const expenses = await populateExpenses(rawExpenses);
      res.json({ expenses, pagination: { total, page, limit, pages: Math.ceil(total / limit) } });
      return;
    }

    const rawExpenses = await prisma.expense.findMany({ where, orderBy: { createdAt: 'desc' } });
    const expenses = await populateExpenses(rawExpenses);
    res.json({ expenses });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/expenses', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    if (!body.title || typeof body.title !== 'string' || !body.title.trim()) {
      res.status(400).json({ error: 'Title is required' });
      return;
    }
    if (!EXPENSE_CATEGORIES.includes(body.category)) {
      res.status(400).json({ error: 'Invalid expense category' });
      return;
    }

    const amount = body.amount === '' || body.amount == null ? 0 : Number(body.amount);
    const maxAmount = body.maxAmount === '' || body.maxAmount == null ? 0 : Number(body.maxAmount);
    if (Number.isNaN(amount) || amount < 0 || Number.isNaN(maxAmount) || maxAmount < 0) {
      res.status(400).json({ error: 'Amount must be a non-negative number' });
      return;
    }

    const expense = await prisma.expense.create({
      data: {
        employee: body.employee ?? null,
        title: body.title.trim(),
        category: body.category,
        amount,
        maxAmount,
        date: body.date ? new Date(body.date) : undefined,
        description: body.description,
        receiptUrl: body.receiptUrl,
        claimType: CLAIM_TYPES.includes(body.claimType) ? body.claimType : 'Personal',
        teamMembers: body.teamMembers,
        status: EXPENSE_STATUSES.includes(body.status) ? body.status : 'Pending',
        costCenter: body.costCenter ?? null,
        gstDetails: body.gstDetails ?? null,
      },
    });
    res.status(201).json({ expense, message: 'Expense claim submitted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/expenses', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id, ...rawUpdate } = req.body;
    if (!id) {
      res.status(400).json({ error: 'Expense ID is required' });
      return;
    }

    const existingExpense = await prisma.expense.findUnique({ where: { id } });
    if (!existingExpense) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }

    const isOnlyStatusUpdate = Object.keys(rawUpdate).every((k) => ['status', 'paymentDetails', 'adminComments'].includes(k));
    if (!['Pending', 'Draft'].includes(existingExpense.status) && !isOnlyStatusUpdate) {
      res.status(403).json({ error: 'Cannot edit expense after it is approved or paid' });
      return;
    }

    const updateData: Record<string, any> = {};
    for (const key of [
      'employee', 'title', 'category', 'currency', 'description', 'receiptUrl',
      'claimType', 'teamMembers', 'status', 'costCenter', 'approvedBy',
      'rejectionReason', 'adminComments', 'paymentDetails', 'gstDetails',
    ]) {
      if (rawUpdate[key] !== undefined) updateData[key] = rawUpdate[key];
    }
    if (rawUpdate.amount !== undefined) updateData.amount = Number(rawUpdate.amount);
    if (rawUpdate.maxAmount !== undefined) updateData.maxAmount = Number(rawUpdate.maxAmount);
    if (rawUpdate.date !== undefined) updateData.date = new Date(rawUpdate.date);
    if (rawUpdate.approvedAt !== undefined) updateData.approvedAt = rawUpdate.approvedAt ? new Date(rawUpdate.approvedAt) : null;

    const expense = await prisma.expense.update({ where: { id }, data: updateData });
    res.json({ expense, message: 'Expense updated successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/expenses', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ error: 'Expense ID is required' });
      return;
    }

    const expense = await prisma.expense.findUnique({ where: { id } });
    if (!expense) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    if (expense.status !== 'Pending' && expense.status !== 'Draft') {
      res.status(403).json({ error: 'Only Pending or Draft expenses can be deleted' });
      return;
    }

    await prisma.expense.delete({ where: { id } });
    res.status(200).json({ message: 'Expense deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /ledger
// ============================================================================

router.get('/ledger', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const source = req.query.source ? String(req.query.source) : undefined;
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;

    const where: Record<string, any> = {};
    if (source) where.source = source;
    if (startDate && endDate) {
      where.date = { gte: new Date(startDate), lte: new Date(endDate) };
    }

    const rawEntries = await prisma.journalEntry.findMany({ where, orderBy: { date: 'desc' } });
    const ccIds = [
      ...new Set(
        rawEntries.flatMap((e) => (Array.isArray(e.lines) ? (e.lines as any[]).map((l) => l?.costCenter).filter(Boolean) : []))
      ),
    ] as string[];

    const costCenters = ccIds.length
      ? await prisma.costCenter.findMany({ where: { id: { in: ccIds } }, select: { id: true, name: true, code: true } })
      : [];
    const ccMap = new Map(costCenters.map((c) => [c.id, { _id: c.id, id: c.id, name: c.name, code: c.code }]));

    const entries = rawEntries.map((entry) => ({
      ...entry,
      lines: Array.isArray(entry.lines)
        ? (entry.lines as any[]).map((line) => ({
            ...line,
            costCenter: line?.costCenter ? ccMap.get(String(line.costCenter)) || line.costCenter : null,
          }))
        : [],
    }));

    res.json({ entries });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/ledger', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    const entry = await prisma.journalEntry.create({
      data: {
        date: body.date ? new Date(body.date) : new Date(),
        referenceNumber: body.referenceNumber,
        description: body.description,
        source: body.source,
        sourceId: body.sourceId ?? null,
        status: body.status || 'Posted',
        lines: body.lines ?? [],
        totalDebit: Number(body.totalDebit ?? 0),
        totalCredit: Number(body.totalCredit ?? 0),
        createdBy: body.createdBy ?? null,
      },
    });
    res.status(201).json({ entry, message: 'Journal entry posted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /stats
// ============================================================================

router.get('/stats', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const [
      payrollData,
      expenseData,
      pendingReimbursements,
      paidAmount,
      pendingApprovalsCount,
      pendingPaymentsCount,
      payrollPendingCount,
      recentExpenses,
      recentPayroll,
    ] = await Promise.all([
      prisma.payrollRun.aggregate({
        where: { status: { in: ['Completed', 'Approved', 'Locked', 'Published', 'Paid'] } },
        _sum: { totalGrossSalary: true },
      }),
      prisma.expense.aggregate({ where: { status: { notIn: ['Draft', 'Rejected'] } }, _sum: { amount: true } }),
      prisma.expense.aggregate({ where: { status: 'Pending' }, _sum: { amount: true } }),
      prisma.expense.aggregate({ where: { status: 'Paid' }, _sum: { amount: true } }),
      prisma.expense.count({ where: { status: 'Pending' } }),
      prisma.expense.count({ where: { status: 'Approved' } }),
      prisma.payrollRun.count({ where: { status: { in: ['Draft', 'Processing'] } } }),
      prisma.expense.findMany({ orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, title: true, status: true, amount: true, createdAt: true } }),
      prisma.payrollRun.findMany({ orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, month: true, year: true, status: true, createdAt: true } }),
    ]);

    let activities: Array<{ id: string; type: string; action: string; title: string; timestamp: Date }> = [];

    recentExpenses.forEach((exp) => {
      let actionType = 'Expense submitted';
      if (exp.status === 'Approved') actionType = 'Approved';
      if (exp.status === 'Paid') actionType = 'Paid';
      if (exp.status === 'Rejected') actionType = 'Rejected';
      activities.push({ id: exp.id, type: 'expense', action: actionType, title: exp.title, timestamp: exp.createdAt });
    });

    recentPayroll.forEach((pr) => {
      let actionType = 'Payroll processed';
      if (pr.status === 'Draft') actionType = 'Payroll drafted';
      activities.push({ id: pr.id, type: 'payroll', action: actionType, title: `Run for ${pr.month}/${pr.year}`, timestamp: pr.createdAt });
    });

    activities.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    activities = activities.slice(0, 5);

    res.json({
      stats: {
        totalPayroll: payrollData._sum.totalGrossSalary || 0,
        totalExpenses: expenseData._sum.amount || 0,
        pendingReimbursements: pendingReimbursements._sum.amount || 0,
        paidAmount: paidAmount._sum.amount || 0,
      },
      alerts: {
        pendingApprovals: pendingApprovalsCount,
        pendingPayments: pendingPaymentsCount,
        payrollPending: payrollPendingCount,
      },
      recentActivity: activities,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /vendors, /vendors/invoices, /vendors/stats
// ============================================================================

router.get('/vendors', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const vendors = await prisma.vendor.findMany({ orderBy: { createdAt: 'desc' } });
    res.json({ vendors });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/vendors', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    if (!body.name) {
      res.status(400).json({ error: 'Vendor name is required' });
      return;
    }

    const vendor = await prisma.vendor.create({
      data: {
        name: body.name,
        companyName: body.companyName ?? null,
        email: body.email ?? null,
        phone: body.phone ?? null,
        address: body.address ?? null,
        gstin: body.gstin ?? null,
        pan: body.pan ?? null,
        category: body.category || 'Other',
        bankDetails: body.bankDetails ?? null,
        status: body.status || 'Active',
      },
    });
    res.status(201).json({ vendor, message: 'Vendor added successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/vendors', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    const body = req.body;
    if (!id) {
      res.status(400).json({ error: 'Vendor ID is required' });
      return;
    }

    const updateData: Record<string, any> = {};
    for (const key of ['name', 'companyName', 'email', 'phone', 'address', 'gstin', 'pan', 'category', 'bankDetails', 'status']) {
      if (body[key] !== undefined) updateData[key] = body[key];
    }

    const vendor = await prisma.vendor.update({ where: { id }, data: updateData });
    res.json({ vendor, message: 'Vendor updated successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/vendors', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ error: 'Vendor ID is required' });
      return;
    }
    await prisma.vendor.delete({ where: { id } });
    res.json({ message: 'Vendor deleted successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.get('/vendors/invoices', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const vendorId = req.query.vendorId ? String(req.query.vendorId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;

    const where: Record<string, any> = {};
    if (vendorId) where.vendor = vendorId;
    if (status) where.status = status;

    const rawInvoices = await prisma.vendorInvoice.findMany({ where, orderBy: { invoiceDate: 'desc' } });
    const vendorIds = [...new Set(rawInvoices.map((inv) => inv.vendor).filter(Boolean))] as string[];
    const vendors = vendorIds.length
      ? await prisma.vendor.findMany({ where: { id: { in: vendorIds } }, select: { id: true, name: true, companyName: true } })
      : [];
    const vendorMap = new Map(vendors.map((v) => [v.id, { _id: v.id, id: v.id, name: v.name, companyName: v.companyName }]));

    const invoices = rawInvoices.map((inv) => ({
      ...inv,
      vendor: inv.vendor ? vendorMap.get(inv.vendor) || inv.vendor : null,
    }));

    res.json({ invoices });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/vendors/invoices', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    if (!body.vendor || !body.totalAmount || !body.invoiceNumber) {
      res.status(400).json({ error: 'Vendor, Amount, and Invoice Number are required' });
      return;
    }

    const invoice = await prisma.vendorInvoice.create({
      data: {
        vendor: body.vendor,
        invoiceNumber: body.invoiceNumber,
        invoiceDate: body.invoiceDate ? new Date(body.invoiceDate) : new Date(),
        dueDate: body.dueDate ? new Date(body.dueDate) : null,
        title: body.title ?? null,
        items: body.items ?? [],
        category: body.category || 'Other',
        description: body.description ?? null,
        subTotal: body.subTotal != null ? Number(body.subTotal) : null,
        totalTax: body.totalTax != null ? Number(body.totalTax) : null,
        totalAmount: Number(body.totalAmount),
        currency: body.currency || 'INR',
        status: body.status || 'Pending',
        costCenter: body.costCenter ?? null,
        paymentDetails: body.paymentDetails ?? null,
      },
    });
    res.status(201).json({ invoice, message: 'Invoice recorded successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/vendors/invoices', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id, ...rawUpdate } = req.body;
    if (!id) {
      res.status(400).json({ error: 'Invoice ID is required' });
      return;
    }

    const updateData: Record<string, any> = {};
    for (const key of ['vendor', 'invoiceNumber', 'title', 'items', 'category', 'description', 'currency', 'status', 'costCenter', 'paymentDetails']) {
      if (rawUpdate[key] !== undefined) updateData[key] = rawUpdate[key];
    }
    if (rawUpdate.invoiceDate !== undefined) updateData.invoiceDate = new Date(rawUpdate.invoiceDate);
    if (rawUpdate.dueDate !== undefined) updateData.dueDate = rawUpdate.dueDate ? new Date(rawUpdate.dueDate) : null;
    if (rawUpdate.subTotal !== undefined) updateData.subTotal = rawUpdate.subTotal != null ? Number(rawUpdate.subTotal) : null;
    if (rawUpdate.totalTax !== undefined) updateData.totalTax = rawUpdate.totalTax != null ? Number(rawUpdate.totalTax) : null;
    if (rawUpdate.totalAmount !== undefined) updateData.totalAmount = Number(rawUpdate.totalAmount);

    const invoice = await prisma.vendorInvoice.update({ where: { id }, data: updateData });
    res.json({ invoice, message: 'Invoice updated successfully' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.get('/vendors/stats', authorize(['admin', 'super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const [totalVendors, invoices] = await Promise.all([
      prisma.vendor.count(),
      prisma.vendorInvoice.findMany({ where: { status: { not: 'Cancelled' } }, select: { totalAmount: true, status: true } }),
    ]);

    const stats = invoices.reduce(
      (acc, inv) => {
        acc.totalExpenses += inv.totalAmount || 0;
        if (inv.status === 'Paid') acc.paidAmount += inv.totalAmount || 0;
        else if (inv.status === 'Approved' || inv.status === 'Pending') acc.pendingPayments += inv.totalAmount || 0;
        return acc;
      },
      { totalExpenses: 0, paidAmount: 0, pendingPayments: 0 }
    );

    res.json({ totalVendors, ...stats });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

export default router;
