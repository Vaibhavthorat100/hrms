import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { sendEmail } from '../../utils/email/service.js';
import { getShoutOutTemplate, getSurveyTemplate } from '../../utils/email/templates/index.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

// ============================================================================
// Helpers
// ============================================================================

async function resolveEmployeeForUser(authUserId: string) {
  if (!authUserId) return null;
  let emp = await prisma.employee.findUnique({ where: { id: authUserId } });
  if (emp) return emp;

  const userRec = await prisma.user.findUnique({
    where: { id: authUserId },
    select: { employeeId: true, email: true },
  });
  if (userRec?.employeeId) {
    emp = await prisma.employee.findUnique({ where: { employeeId: userRec.employeeId } });
  }
  if (!emp && userRec?.email) {
    emp = await prisma.employee.findFirst({
      where: { personalDetails: { path: ['email'], equals: userRec.email } },
    });
  }
  return emp;
}

async function attachTicketRelations(tickets: any[]) {
  if (!tickets.length) return [];
  const empIds = [...new Set(tickets.map((t) => t.employee).filter(Boolean))] as string[];
  const userIds = [...new Set(tickets.map((t) => t.assignedTo).filter(Boolean))] as string[];

  const [employees, users] = await Promise.all([
    empIds.length
      ? prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, personalDetails: true } })
      : [],
    userIds.length
      ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
      : [],
  ]);
  const empMap = new Map(employees.map((e) => [e.id, e]));
  const userMap = new Map(users.map((u) => [u.id, u]));

  return tickets.map((t) => ({
    ...t,
    employee: empMap.get(t.employee) || t.employee,
    assignedTo: t.assignedTo ? userMap.get(t.assignedTo) || t.assignedTo : null,
  }));
}

// ============================================================================
// /exit & /exit/:id
// ============================================================================

router.get('/exit', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = req.query.employee ? String(req.query.employee) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;

    const where: Record<string, any> = {};
    if (employeeId) where.employee = employeeId;
    if (status) where.status = status;

    const rawRequests = await prisma.exitRequest.findMany({ where, orderBy: { createdAt: 'desc' } });
    const empIds = [...new Set(rawRequests.map((r) => r.employee).filter(Boolean))] as string[];
    const employees = empIds.length
      ? await prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: { id: true, personalDetails: true, jobDetails: true },
        })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, e]));

    const requests = rawRequests.map((r) => ({
      ...r,
      employee: empMap.get(r.employee) || r.employee,
    }));

    res.json(requests);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/exit', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    if (!body.employee || !body.resignationDate || !body.lastWorkingDate || !body.reason) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const existing = await prisma.exitRequest.findFirst({
      where: {
        employee: body.employee,
        status: { in: ['Pending', 'Manager_Approved', 'HR_Approved'] },
      },
    });
    if (existing) {
      res.status(400).json({ error: 'A pending resignation request already exists for this employee.' });
      return;
    }

    const exitRequest = await prisma.exitRequest.create({
      data: {
        ...body,
        resignationDate: new Date(body.resignationDate),
        lastWorkingDate: new Date(body.lastWorkingDate),
      },
    });
    res.status(201).json(exitRequest);
  } catch (error) {
    const err = error as Error;
    res.status(400).json({ error: err.message });
  }
});

router.get('/exit/:id', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const exitRequest = await prisma.exitRequest.findUnique({ where: { id } });
    if (!exitRequest) {
      res.status(404).json({ error: 'Exit request not found' });
      return;
    }

    const emp = exitRequest.employee
      ? await prisma.employee.findUnique({
          where: { id: exitRequest.employee },
          select: { id: true, personalDetails: true, jobDetails: true },
        })
      : null;

    res.json({ ...exitRequest, employee: emp || exitRequest.employee });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/exit/:id', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const existing = await prisma.exitRequest.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Exit request not found' });
      return;
    }

    const updateData: Record<string, any> = {};

    if (body.outcome === 'ManagerApprove') {
      updateData.managerApproval = {
        status: 'Approved',
        approvedBy: body.approvedBy,
        approvalDate: new Date(),
        comments: body.comments,
      };
      updateData.status = 'Manager_Approved';
    } else if (body.outcome === 'ManagerReject') {
      updateData.managerApproval = {
        status: 'Rejected',
        approvedBy: body.approvedBy,
        approvalDate: new Date(),
        comments: body.comments,
      };
      updateData.status = 'Rejected';
    }

    if (body.outcome === 'HRApprove') {
      updateData.hrApproval = {
        status: 'Approved',
        approvedBy: body.approvedBy,
        approvalDate: new Date(),
        comments: body.comments,
      };
      updateData.status = 'HR_Approved';
    }

    if (body.clearanceType) {
      const currentClearance =
        existing.clearanceStatus && typeof existing.clearanceStatus === 'object' ? (existing.clearanceStatus as Record<string, any>) : {};
      updateData.clearanceStatus = {
        ...currentClearance,
        [body.clearanceType]: {
          status: body.status,
          remarks: body.remarks,
          clearedBy: body.clearedBy,
          clearedDate: new Date(),
        },
      };
    }

    if (body.status && !body.outcome && !body.clearanceType) updateData.status = body.status;
    if (body.lastWorkingDate) updateData.lastWorkingDate = new Date(body.lastWorkingDate);
    if (body.fnfStatus) updateData.fnfStatus = body.fnfStatus;

    const exitRequest = await prisma.exitRequest.update({ where: { id }, data: updateData });
    res.json(exitRequest);
  } catch (error) {
    const err = error as Error;
    res.status(400).json({ error: err.message });
  }
});

// ============================================================================
// /assets & /assets/:id
// ============================================================================

router.get('/assets', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const assignedTo = req.query.assignedTo ? String(req.query.assignedTo) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;

    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }
    if (assignedTo) where.assignedTo = assignedTo;
    if (status) where.status = status;

    const rawAssets = await prisma.asset.findMany({ where, orderBy: { createdAt: 'desc' } });
    const empIds = [...new Set(rawAssets.map((a) => a.assignedTo).filter(Boolean))] as string[];
    const catIds = [...new Set(rawAssets.map((a) => a.productCatalogId).filter(Boolean))] as string[];

    const [employees, catalogs] = await Promise.all([
      empIds.length
        ? prisma.employee.findMany({
            where: { id: { in: empIds } },
            select: { id: true, personalDetails: true, employeeId: true },
          })
        : [],
      catIds.length
        ? prisma.productCatalog.findMany({
            where: { id: { in: catIds } },
            select: { id: true, name: true, category: true, totalQuantity: true },
          })
        : [],
    ]);
    const empMap = new Map(employees.map((e) => [e.id, e]));
    const catMap = new Map(catalogs.map((c) => [c.id, c]));

    const assets = rawAssets.map((a) => ({
      ...a,
      assignedTo: a.assignedTo ? empMap.get(a.assignedTo) || a.assignedTo : null,
      productCatalogId: a.productCatalogId ? catMap.get(a.productCatalogId) || a.productCatalogId : null,
    }));

    res.json({ success: true, data: assets });
  } catch (error) {
    const err = error as Error;
    console.error('GET ASSETS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/assets', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    if (!body.name || !body.assetId || !body.category) {
      res.status(400).json({ success: false, error: 'Missing required fields: name, assetId, and category' });
      return;
    }

    const orgId = authUser.role !== 'super_admin' ? authUser.organizationId : body.organizationId;

    if (body.productCatalogId) {
      const catalog = await prisma.productCatalog.findUnique({ where: { id: body.productCatalogId } });
      if (!catalog) {
        res.status(400).json({ success: false, error: 'Invalid vault product selected' });
        return;
      }
      const deployedCount = await prisma.asset.count({
        where: { productCatalogId: catalog.id, organizationId: orgId || undefined, status: { not: 'Retired' } },
      });
      if (deployedCount >= catalog.totalQuantity) {
        res.status(400).json({ success: false, error: 'Insufficient stock in the vault for this product' });
        return;
      }
    }

    const asset = await prisma.asset.create({
      data: {
        ...body,
        purchaseDate: body.purchaseDate ? new Date(body.purchaseDate) : undefined,
        warrantyExpiry: body.warrantyExpiry ? new Date(body.warrantyExpiry) : undefined,
        value: body.value !== undefined && body.value !== '' ? Number(body.value) : undefined,
        organizationId: orgId,
        createdBy: authUser.id,
      },
    });
    res.status(201).json({ success: true, data: asset, message: 'Asset registered successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('POST ASSET ERROR:', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.put('/assets/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = { ...req.body };

    const asset = await prisma.asset.findUnique({ where: { id } });
    if (!asset) {
      res.status(404).json({ error: 'Asset not found' });
      return;
    }

    const history = Array.isArray(asset.history) ? [...(asset.history as any[])] : [];

    if (body.assignedTo && body.assignedTo !== asset.assignedTo) {
      history.push({ action: 'Assigned', date: new Date(), details: `Assigned to employee ID: ${body.assignedTo}` });
      if (!body.status) body.status = 'Assigned';
    } else if (!body.assignedTo && asset.assignedTo) {
      history.push({ action: 'Unassigned', date: new Date(), details: `Unassigned from employee ID: ${asset.assignedTo}` });
      if (!body.status) body.status = 'Available';
    }

    if (body.status && body.status !== asset.status) {
      history.push({ action: 'Status Change', date: new Date(), details: `Status changed from ${asset.status} to ${body.status}` });
    }

    const updateData: Record<string, any> = { ...body, history };
    if (body.purchaseDate !== undefined) updateData.purchaseDate = body.purchaseDate ? new Date(body.purchaseDate) : null;
    if (body.warrantyExpiry !== undefined) updateData.warrantyExpiry = body.warrantyExpiry ? new Date(body.warrantyExpiry) : null;
    if (body.value !== undefined) updateData.value = body.value !== '' && body.value !== null ? Number(body.value) : null;

    const updatedAsset = await prisma.asset.update({ where: { id }, data: updateData });
    res.json(updatedAsset);
  } catch (error) {
    const err = error as Error;
    res.status(400).json({ error: err.message });
  }
});

router.delete('/assets/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.asset.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Asset not found' });
      return;
    }

    const asset = await prisma.asset.delete({ where: { id } });
    res.json({ message: 'Asset deleted successfully', asset });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /asset-products & /asset-products/:id
// ============================================================================

router.get('/asset-products', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const where: Record<string, any> = {};
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }
    const products = await prisma.productCatalog.findMany({ where, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: products });
  } catch (error) {
    const err = error as Error;
    console.error('GET ASSET PRODUCTS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/asset-products', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;
    if (!body.name || !body.category || !body.totalQuantity) {
      res.status(400).json({ success: false, error: 'Missing required fields' });
      return;
    }

    const orgId = authUser.role !== 'super_admin' ? authUser.organizationId : body.organizationId;
    const product = await prisma.productCatalog.create({
      data: {
        ...body,
        totalQuantity: Number(body.totalQuantity),
        value: body.value !== undefined && body.value !== '' ? Number(body.value) : undefined,
        organizationId: orgId,
        createdBy: authUser.id,
      },
    });
    res.status(201).json({ success: true, data: product, message: 'Product added to vault' });
  } catch (error) {
    const err = error as Error;
    console.error('POST ASSET PRODUCT ERROR:', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.put('/asset-products/:id', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const body = req.body;

    const where: Record<string, any> = { id };
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }

    const existing = await prisma.productCatalog.findFirst({ where });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Product not found' });
      return;
    }

    const data: Record<string, any> = { ...body };
    if (body.totalQuantity !== undefined) data.totalQuantity = Number(body.totalQuantity);
    if (body.value !== undefined) data.value = body.value !== '' && body.value !== null ? Number(body.value) : null;

    const product = await prisma.productCatalog.update({ where: { id }, data });
    res.json({ success: true, data: product, message: 'Product updated successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('PUT ASSET PRODUCT ERROR:', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.delete('/asset-products/:id', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);

    const where: Record<string, any> = { id };
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    }

    const existing = await prisma.productCatalog.findFirst({ where });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Product not found' });
      return;
    }

    await prisma.productCatalog.delete({ where: { id } });
    res.json({ success: true, message: 'Product deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('DELETE ASSET PRODUCT ERROR:', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /helpdesk & /helpdesk/:id
// ============================================================================

router.get('/helpdesk', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const pageParam = req.query.page ? String(req.query.page) : undefined;
    const limitParam = req.query.limit ? String(req.query.limit) : undefined;

    const where: Record<string, any> = {};

    if (authUser.role === 'employee' || authUser.role === 'attendance_only') {
      const emp = await resolveEmployeeForUser(authUser.id);
      if (!emp) {
        res.status(200).json([]);
        return;
      }
      where.employee = emp.id;
    } else if (authUser.role !== 'super_admin' && authUser.organizationId) {
      const myOrgEmployees = await prisma.employee.findMany({
        where: { jobDetails: { path: ['organizationId'], equals: authUser.organizationId } },
        select: { id: true },
      });
      where.employee = { in: myOrgEmployees.map((e) => e.id) };
    }

    if (employeeId) {
      const emp = await prisma.employee.findFirst({
        where: { OR: [{ id: employeeId }, { employeeId }] },
        select: { id: true },
      });
      const targetEmpId = emp ? emp.id : employeeId;

      if (where.employee) {
        if (typeof where.employee === 'object' && Array.isArray(where.employee.in)) {
          if (where.employee.in.includes(targetEmpId)) {
            where.employee = targetEmpId;
          } else {
            res.status(403).json({ error: 'Forbidden: Access is denied' });
            return;
          }
        } else if (where.employee !== targetEmpId) {
          res.status(403).json({ error: 'Forbidden: Access is denied' });
          return;
        }
      } else {
        where.employee = targetEmpId;
      }
    }

    if (status) where.status = status;

    if (pageParam || limitParam) {
      const page = parseInt(pageParam || '1', 10) || 1;
      const limit = parseInt(limitParam || '10', 10) || 10;
      const skip = (page - 1) * limit;

      const [total, rawTickets] = await Promise.all([
        prisma.helpdeskTicket.count({ where }),
        prisma.helpdeskTicket.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
      ]);
      const tickets = await attachTicketRelations(rawTickets);

      res.json({ tickets, pagination: { total, page, limit, pages: Math.ceil(total / limit) } });
      return;
    }

    const rawTickets = await prisma.helpdeskTicket.findMany({ where, orderBy: { createdAt: 'desc' } });
    const tickets = await attachTicketRelations(rawTickets);
    res.json(tickets);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/helpdesk', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    if (!body.subject || !body.description || !body.employee) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const emp = await prisma.employee.findFirst({
      where: { OR: [{ id: body.employee }, { employeeId: body.employee }] },
    });
    if (!emp) {
      res.status(404).json({ error: 'Employee record not found. Please ensure you have an active Employee profile.' });
      return;
    }

    const jd = (emp.jobDetails || {}) as Record<string, any>;
    if (authUser.role === 'employee' || authUser.role === 'attendance_only') {
      const userEmp = await resolveEmployeeForUser(authUser.id);
      if (!userEmp || userEmp.id !== emp.id) {
        res.status(403).json({ error: 'Forbidden: You can only create tickets for yourself' });
        return;
      }
    } else if (authUser.role !== 'super_admin') {
      if (jd.organizationId?.toString() !== authUser.organizationId) {
        res.status(403).json({ error: 'Forbidden: Employee belongs to another organization' });
        return;
      }
    }

    const newTicket = await prisma.helpdeskTicket.create({
      data: { ...body, employee: emp.id },
    });
    res.status(201).json(newTicket);
  } catch (error) {
    const err = error as Error;
    console.error('Helpdesk Create Error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/helpdesk/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const ticket = await prisma.helpdeskTicket.findUnique({ where: { id } });
    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }

    const rawComments = Array.isArray(ticket.comments) ? (ticket.comments as any[]) : [];
    const commentUserIds = [...new Set(rawComments.map((c) => c?.user).filter(Boolean))] as string[];

    const [emp, commentUsers] = await Promise.all([
      ticket.employee
        ? prisma.employee.findUnique({ where: { id: ticket.employee }, select: { id: true, personalDetails: true } })
        : null,
      commentUserIds.length
        ? prisma.user.findMany({ where: { id: { in: commentUserIds } }, select: { id: true, name: true } })
        : [],
    ]);
    const userMap = new Map(commentUsers.map((u) => [u.id, u]));

    res.json({
      ...ticket,
      employee: emp || ticket.employee,
      comments: rawComments.map((c) => ({
        ...c,
        user: c?.user ? userMap.get(c.user) || c.user : c?.user,
      })),
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.put('/helpdesk/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const existing = await prisma.helpdeskTicket.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }

    const updateData: Record<string, any> = {};
    if (body.newComment) {
      const comments = Array.isArray(existing.comments) ? [...(existing.comments as any[])] : [];
      comments.push({
        user: body.newComment.userId,
        userName: body.newComment.userName,
        message: body.newComment.message,
        date: new Date(),
      });
      updateData.comments = comments;
    }
    if (body.status) updateData.status = body.status;
    if (body.priority) updateData.priority = body.priority;
    if (body.assignedTo) updateData.assignedTo = body.assignedTo;

    const ticket = await prisma.helpdeskTicket.update({ where: { id }, data: updateData });
    res.json(ticket);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /handbook
// ============================================================================

router.get('/handbook', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const docs = await prisma.handbookDocument.findMany({ orderBy: { createdAt: 'desc' } });
    res.json(docs);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.post('/handbook', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    if (!body.title || !body.fileUrl) {
      res.status(400).json({ error: 'Title and File URL are required' });
      return;
    }
    const newDoc = await prisma.handbookDocument.create({ data: body });
    res.status(201).json(newDoc);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

router.delete('/handbook', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ error: 'ID is required' });
      return;
    }
    await prisma.handbookDocument.delete({ where: { id } });
    res.json({ message: 'Document deleted' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /engagement/**
// ============================================================================

router.get('/engagement/enps', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const enpsSurveys = await prisma.pulseSurvey.findMany({ where: { isEnps: true }, select: { id: true } });
    const surveyIds = enpsSurveys.map((s) => s.id);

    if (surveyIds.length === 0) {
      res.json({
        success: true,
        enps: 0,
        totalResponses: 0,
        breakdown: { promoters: 0, detractors: 0, passives: 0, promoterPct: 0, detractorPct: 0, passivePct: 0 },
      });
      return;
    }

    const responses = await prisma.pulseResponse.findMany({ where: { surveyId: { in: surveyIds } } });
    if (responses.length === 0) {
      res.json({
        success: true,
        enps: 0,
        totalResponses: 0,
        breakdown: { promoters: 0, detractors: 0, passives: 0, promoterPct: 0, detractorPct: 0, passivePct: 0 },
      });
      return;
    }

    let promoters = 0;
    let detractors = 0;
    let passives = 0;

    responses.forEach((resp) => {
      const score = resp.engagementScore ?? 0;
      if (score >= 9) promoters++;
      else if (score <= 6) detractors++;
      else passives++;
    });

    const total = responses.length;
    const promoterPct = (promoters / total) * 100;
    const detractorPct = (detractors / total) * 100;
    const passivePct = (passives / total) * 100;

    res.json({
      success: true,
      enps: Math.round(promoterPct - detractorPct),
      totalResponses: total,
      breakdown: {
        promoters,
        detractors,
        passives,
        promoterPct: Math.round(promoterPct),
        detractorPct: Math.round(detractorPct),
        passivePct: Math.round(passivePct),
      },
    });
  } catch (error) {
    const err = error as Error;
    console.error('eNPS calculation error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

router.get('/engagement/responses', authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const surveyId = req.query.surveyId ? String(req.query.surveyId) : undefined;

    if (authUser.role !== 'employee') {
      const where = surveyId ? { surveyId } : {};
      const rawResponses = await prisma.pulseResponse.findMany({ where });
      const empIds = [...new Set(rawResponses.map((r) => r.employeeId).filter(Boolean))] as string[];
      const employees = empIds.length
        ? await prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, personalDetails: true } })
        : [];
      const empMap = new Map(employees.map((e) => [e.id, e]));
      const responses = rawResponses.map((r) => ({
        ...r,
        employeeId: empMap.get(r.employeeId) || r.employeeId,
      }));
      res.json({ success: true, responses });
    } else {
      const where: Record<string, any> = { employeeId: authUser.id };
      if (surveyId) where.surveyId = surveyId;
      const responses = await prisma.pulseResponse.findMany({ where });
      res.json({ success: true, responses });
    }
  } catch (error) {
    const err = error as Error;
    console.error('Fetch responses error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

router.post('/engagement/responses', authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    const existing = await prisma.pulseResponse.findFirst({
      where: { surveyId: body.surveyId, employeeId: authUser.id },
    });
    if (existing) {
      res.status(400).json({ success: false, message: 'You have already submitted a response for this survey' });
      return;
    }

    const response = await prisma.pulseResponse.create({
      data: { ...body, employeeId: authUser.id },
    });
    res.status(201).json({ success: true, response });
  } catch (error) {
    const err = error as Error;
    console.error('Submit response error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

router.get('/engagement/scores', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const grouped = await prisma.pulseResponse.groupBy({
      by: ['surveyId'],
      _avg: { engagementScore: true },
      _count: { _all: true },
    });

    const surveyIds = grouped.map((g) => g.surveyId).filter(Boolean) as string[];
    const surveys = surveyIds.length ? await prisma.pulseSurvey.findMany({ where: { id: { in: surveyIds } } }) : [];
    const surveyMap = new Map(surveys.map((s) => [s.id, s]));

    const stats = grouped
      .filter((g) => surveyMap.has(g.surveyId))
      .map((g) => ({
        _id: g.surveyId,
        averageScore: g._avg.engagementScore,
        totalResponses: g._count._all,
        survey: surveyMap.get(g.surveyId),
      }));

    res.json({ success: true, stats });
  } catch (error) {
    const err = error as Error;
    console.error('Engagement stats error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

router.get('/engagement/shout-outs', authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const rawPosts = await prisma.shoutOut.findMany({ orderBy: { createdAt: 'desc' } });

    const empIds = new Set<string>();
    for (const p of rawPosts) {
      if (p.author) empIds.add(p.author);
      if (p.shoutoutTo) empIds.add(p.shoutoutTo);
      const comments = Array.isArray(p.comments) ? (p.comments as any[]) : [];
      for (const c of comments) {
        if (c?.author) empIds.add(c.author);
      }
    }

    const employees = empIds.size
      ? await prisma.employee.findMany({ where: { id: { in: [...empIds] } }, select: { id: true, personalDetails: true } })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, e]));

    const posts = rawPosts.map((p) => {
      const comments = Array.isArray(p.comments) ? (p.comments as any[]) : [];
      return {
        ...p,
        author: empMap.get(p.author) || p.author,
        shoutoutTo: p.shoutoutTo ? empMap.get(p.shoutoutTo) || p.shoutoutTo : null,
        comments: comments.map((c) => ({
          ...c,
          author: c?.author ? empMap.get(c.author) || c.author : c?.author,
        })),
      };
    });

    res.json({ success: true, posts });
  } catch (error) {
    const err = error as Error;
    console.error('Fetch shoutouts error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

router.post('/engagement/shout-outs', authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    const post = await prisma.shoutOut.create({
      data: {
        ...body,
        author: authUser.id,
        announcementByAdmin: ['admin', 'hr', 'company_admin', 'super_admin'].includes(authUser.role) && body.type === 'announcement',
      },
    });

    if (post.type === 'shoutout' && post.shoutoutTo) {
      const dashboardUrl = req.headers.origin || process.env.NEXT_PUBLIC_APP_URL || '';
      const [recipient, authorEmp, authorUser] = await Promise.all([
        prisma.employee.findUnique({ where: { id: post.shoutoutTo }, select: { personalDetails: true } }),
        prisma.employee.findUnique({ where: { id: authUser.id }, select: { personalDetails: true } }),
        prisma.user.findUnique({ where: { id: authUser.id }, select: { name: true } }),
      ]);

      const recPd = recipient?.personalDetails as Record<string, any> | undefined;
      if (recPd?.email) {
        let authorName = 'A colleague';
        if (authorEmp) {
          const authPd = authorEmp.personalDetails as Record<string, any> | undefined;
          authorName = `${authPd?.firstName || ''} ${authPd?.lastName || ''}`.trim();
        } else if (authorUser) {
          authorName = authorUser.name;
        }

        const emailHtml = getShoutOutTemplate(authorName, post.content, dashboardUrl);
        await sendEmail({
          to: recPd.email,
          subject: `You received a Shout-Out from ${authorName}!`,
          html: emailHtml,
        });
      }
    }

    res.status(201).json({ success: true, post });
  } catch (error) {
    const err = error as Error;
    console.error('Create shoutout error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

router.post('/engagement/shout-outs/:id/comment', authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { text } = req.body;

    const existing = await prisma.shoutOut.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ message: 'Post not found' });
      return;
    }

    const comments = Array.isArray(existing.comments) ? [...(existing.comments as any[])] : [];
    comments.push({ author: req.user!.id, text, createdAt: new Date() });

    const post = await prisma.shoutOut.update({ where: { id }, data: { comments } });
    res.json({ success: true, post });
  } catch (error) {
    console.error('Comment error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/engagement/shout-outs/:id/like', authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const authUser = req.user!;

    const existing = await prisma.shoutOut.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ message: 'Post not found' });
      return;
    }

    const likes = Array.isArray(existing.likes) ? [...existing.likes] : [];
    const likedIndex = likes.indexOf(authUser.id);
    if (likedIndex > -1) likes.splice(likedIndex, 1);
    else likes.push(authUser.id);

    const post = await prisma.shoutOut.update({ where: { id }, data: { likes } });
    res.json({ success: true, likesCount: post.likes.length });
  } catch (error) {
    console.error('Like error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/engagement/surveys', authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const where: Record<string, any> = {};
    if (req.user!.role === 'employee') where.status = 'Published';

    const surveys = await prisma.pulseSurvey.findMany({ where, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, surveys });
  } catch (error) {
    const err = error as Error;
    console.error('Fetch surveys error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

router.post('/engagement/surveys', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    const survey = await prisma.pulseSurvey.create({
      data: {
        ...body,
        activeUntil: body.activeUntil ? new Date(body.activeUntil) : undefined,
        createdBy: authUser.id,
      },
    });

    if (survey.status === 'Published') {
      const dashboardUrl = req.headers.origin || process.env.NEXT_PUBLIC_APP_URL || '';
      const employees = await prisma.employee.findMany({ select: { personalDetails: true } });
      const emails = employees.map((emp) => (emp.personalDetails as any)?.email).filter(Boolean);

      if (emails.length > 0) {
        const emailHtml = getSurveyTemplate(survey.title, dashboardUrl);
        await sendEmail({ to: emails, subject: `New Pulse Survey: ${survey.title}`, html: emailHtml });
      }
    }

    res.status(201).json({ success: true, survey });
  } catch (error) {
    const err = error as Error;
    console.error('Create survey error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

router.delete('/engagement/surveys/:id', authorize(['admin', 'company_admin', 'super_admin', 'hr']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!id) {
      res.status(400).json({ success: false, message: 'Survey ID is required' });
      return;
    }

    const existing = await prisma.pulseSurvey.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Survey not found' });
      return;
    }

    await prisma.pulseSurvey.delete({ where: { id } });
    await prisma.pulseResponse.deleteMany({ where: { surveyId: id } });

    res.json({ success: true, message: 'Survey deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete survey error:', err);
    res.status(500).json({ success: false, message: 'Server error: ' + err.message });
  }
});

export default router;
