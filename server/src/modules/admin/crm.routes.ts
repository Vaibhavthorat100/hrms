import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { logActivity } from '../../utils/logger.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

// ============================================================================
// Helpers
// ============================================================================

async function populateBank(bank: any) {
  if (!bank) return null;
  const [org, creator, updater] = await Promise.all([
    bank.organizationId ? prisma.organization.findUnique({ where: { id: bank.organizationId }, select: { id: true, name: true } }) : null,
    bank.createdBy ? prisma.user.findUnique({ where: { id: bank.createdBy }, select: { id: true, name: true, email: true, role: true } }) : null,
    bank.updatedBy ? prisma.user.findUnique({ where: { id: bank.updatedBy }, select: { id: true, name: true, email: true, role: true } }) : null,
  ]);
  return {
    ...bank,
    organizationId: org ? { _id: org.id, id: org.id, name: org.name } : bank.organizationId,
    createdBy: creator ? { _id: creator.id, id: creator.id, name: creator.name, email: creator.email, role: creator.role } : bank.createdBy,
    updatedBy: updater ? { _id: updater.id, id: updater.id, name: updater.name, email: updater.email, role: updater.role } : bank.updatedBy,
  };
}

async function populateBU(bu: any) {
  if (!bu) return null;
  const [org, head, creator, updater] = await Promise.all([
    bu.organizationId ? prisma.organization.findUnique({ where: { id: bu.organizationId }, select: { id: true, name: true } }) : null,
    bu.headOfUnit ? prisma.employee.findUnique({ where: { id: bu.headOfUnit }, select: { id: true, personalDetails: true } }) : null,
    bu.createdBy ? prisma.user.findUnique({ where: { id: bu.createdBy }, select: { id: true, name: true, email: true, role: true } }) : null,
    bu.updatedBy ? prisma.user.findUnique({ where: { id: bu.updatedBy }, select: { id: true, name: true, email: true, role: true } }) : null,
  ]);
  const headPd = head?.personalDetails as Record<string, any> | undefined;
  return {
    ...bu,
    organizationId: org ? { _id: org.id, id: org.id, name: org.name } : bu.organizationId,
    headOfUnit: head ? { _id: head.id, id: head.id, personalDetails: { firstName: headPd?.firstName, lastName: headPd?.lastName } } : bu.headOfUnit,
    createdBy: creator ? { _id: creator.id, id: creator.id, name: creator.name, email: creator.email, role: creator.role } : bu.createdBy,
    updatedBy: updater ? { _id: updater.id, id: updater.id, name: updater.name, email: updater.email, role: updater.role } : bu.updatedBy,
  };
}

async function populateDepartment(dept: any) {
  if (!dept) return null;
  const [org, creator, updater] = await Promise.all([
    dept.organizationId ? prisma.organization.findUnique({ where: { id: dept.organizationId }, select: { id: true, name: true } }) : null,
    dept.createdBy ? prisma.user.findUnique({ where: { id: dept.createdBy }, select: { id: true, name: true, email: true, role: true } }) : null,
    dept.updatedBy ? prisma.user.findUnique({ where: { id: dept.updatedBy }, select: { id: true, name: true, email: true, role: true } }) : null,
  ]);
  return {
    ...dept,
    organizationId: org ? { _id: org.id, id: org.id, name: org.name } : dept.organizationId,
    createdBy: creator ? { _id: creator.id, id: creator.id, name: creator.name, email: creator.email, role: creator.role } : dept.createdBy,
    updatedBy: updater ? { _id: updater.id, id: updater.id, name: updater.name, email: updater.email, role: updater.role } : dept.updatedBy,
  };
}

async function transformDepartment(dept: any) {
  if (!dept) return null;
  const [org, creator, updater] = await Promise.all([
    dept.organizationId ? prisma.organization.findUnique({ where: { id: dept.organizationId }, select: { id: true, name: true } }) : null,
    dept.createdBy ? prisma.user.findUnique({ where: { id: dept.createdBy }, select: { id: true, name: true } }) : null,
    dept.updatedBy ? prisma.user.findUnique({ where: { id: dept.updatedBy }, select: { id: true, name: true } }) : null,
  ]);
  return {
    _id: dept.id,
    id: dept.id,
    departmentName: dept.departmentName,
    status: dept.status,
    organizationId: org?.id || dept.organizationId,
    organizationName: org?.name,
    createdBy: creator?.name,
    updatedBy: updater?.name,
    permissions: dept.permissions,
    createdAt: dept.createdAt,
    updatedAt: dept.updatedAt,
  };
}

async function populateDesignation(designation: any) {
  if (!designation) return null;
  const [org, creator, updater] = await Promise.all([
    designation.organizationId ? prisma.organization.findUnique({ where: { id: designation.organizationId }, select: { id: true, name: true } }) : null,
    designation.createdBy ? prisma.user.findUnique({ where: { id: designation.createdBy }, select: { id: true, name: true, email: true, role: true } }) : null,
    designation.updatedBy ? prisma.user.findUnique({ where: { id: designation.updatedBy }, select: { id: true, name: true, email: true, role: true } }) : null,
  ]);
  return {
    ...designation,
    organizationId: org ? { _id: org.id, id: org.id, name: org.name } : designation.organizationId,
    createdBy: creator ? { _id: creator.id, id: creator.id, name: creator.name, email: creator.email, role: creator.role } : designation.createdBy,
    updatedBy: updater ? { _id: updater.id, id: updater.id, name: updater.name, email: updater.email, role: updater.role } : designation.updatedBy,
  };
}

async function populateCategory(cat: any, includeDocDescription = false) {
  if (!cat) return null;
  const docIds = Array.isArray(cat.supportedDocuments) ? cat.supportedDocuments.filter(Boolean) : [];
  const [org, dept, empType, docs, creator, updater] = await Promise.all([
    cat.organizationId ? prisma.organization.findUnique({ where: { id: cat.organizationId }, select: { id: true, name: true } }) : null,
    cat.departmentId ? prisma.department.findUnique({ where: { id: cat.departmentId }, select: { id: true, departmentName: true } }) : null,
    cat.employeeTypeId ? prisma.employeeType.findUnique({ where: { id: cat.employeeTypeId }, select: { id: true, employeeType: true } }) : null,
    docIds.length
      ? prisma.document.findMany({
          where: { id: { in: docIds } },
          select: includeDocDescription ? { id: true, name: true, description: true } : { id: true, name: true },
        })
      : [],
    cat.createdBy ? prisma.user.findUnique({ where: { id: cat.createdBy }, select: { id: true, name: true } }) : null,
    cat.updatedBy ? prisma.user.findUnique({ where: { id: cat.updatedBy }, select: { id: true, name: true } }) : null,
  ]);
  return {
    ...cat,
    organizationId: org ? { _id: org.id, id: org.id, name: org.name } : cat.organizationId,
    departmentId: dept ? { _id: dept.id, id: dept.id, departmentName: dept.departmentName } : cat.departmentId,
    employeeTypeId: empType ? { _id: empType.id, id: empType.id, employeeType: empType.employeeType } : cat.employeeTypeId,
    supportedDocuments: docs.map((d: any) => ({
      _id: d.id,
      id: d.id,
      name: d.name,
      ...(includeDocDescription ? { description: d.description } : {}),
    })),
    createdBy: creator ? { _id: creator.id, id: creator.id, name: creator.name } : cat.createdBy,
    updatedBy: updater ? { _id: updater.id, id: updater.id, name: updater.name } : cat.updatedBy,
  };
}

async function populateSubCategory(sub: any) {
  if (!sub) return null;
  const [org, dept, empType, empCat, creator, updater] = await Promise.all([
    sub.organizationId ? prisma.organization.findUnique({ where: { id: sub.organizationId }, select: { id: true, name: true } }) : null,
    sub.departmentId ? prisma.department.findUnique({ where: { id: sub.departmentId }, select: { id: true, departmentName: true } }) : null,
    sub.employeeTypeId ? prisma.employeeType.findUnique({ where: { id: sub.employeeTypeId }, select: { id: true, employeeType: true } }) : null,
    sub.employeeCategoryId ? prisma.employeeCategory.findUnique({ where: { id: sub.employeeCategoryId }, select: { id: true, employeeCategory: true } }) : null,
    sub.createdBy ? prisma.user.findUnique({ where: { id: sub.createdBy }, select: { id: true, name: true } }) : null,
    sub.updatedBy ? prisma.user.findUnique({ where: { id: sub.updatedBy }, select: { id: true, name: true } }) : null,
  ]);
  return {
    ...sub,
    organizationId: org ? { _id: org.id, id: org.id, name: org.name } : sub.organizationId,
    departmentId: dept ? { _id: dept.id, id: dept.id, departmentName: dept.departmentName } : sub.departmentId,
    employeeTypeId: empType ? { _id: empType.id, id: empType.id, employeeType: empType.employeeType } : sub.employeeTypeId,
    employeeCategoryId: empCat ? { _id: empCat.id, id: empCat.id, employeeCategory: empCat.employeeCategory } : sub.employeeCategoryId,
    createdBy: creator ? { _id: creator.id, id: creator.id, name: creator.name } : sub.createdBy,
    updatedBy: updater ? { _id: updater.id, id: updater.id, name: updater.name } : sub.updatedBy,
  };
}

async function populateEmployeeType(et: any, includeEmail = false) {
  if (!et) return null;
  const userSelect = includeEmail ? { id: true, name: true, email: true } : { id: true, name: true };
  const [org, dept, creator, updater] = await Promise.all([
    et.organizationId ? prisma.organization.findUnique({ where: { id: et.organizationId }, select: { id: true, name: true } }) : null,
    et.departmentId ? prisma.department.findUnique({ where: { id: et.departmentId }, select: { id: true, departmentName: true } }) : null,
    et.createdBy ? prisma.user.findUnique({ where: { id: et.createdBy }, select: userSelect }) : null,
    et.updatedBy ? prisma.user.findUnique({ where: { id: et.updatedBy }, select: userSelect }) : null,
  ]);
  return {
    ...et,
    organizationId: org ? { _id: org.id, id: org.id, name: org.name } : et.organizationId,
    departmentId: dept ? { _id: dept.id, id: dept.id, departmentName: dept.departmentName } : et.departmentId,
    createdBy: creator ? { _id: creator.id, ...creator } : et.createdBy,
    updatedBy: updater ? { _id: updater.id, ...updater } : et.updatedBy,
  };
}

async function populateTeam(team: any) {
  if (!team) return null;
  const [dept, lead, creator, updater] = await Promise.all([
    team.departmentId ? prisma.department.findUnique({ where: { id: team.departmentId }, select: { id: true, departmentName: true, organizationId: true } }) : null,
    team.teamLead ? prisma.employee.findUnique({ where: { id: team.teamLead }, select: { id: true, personalDetails: true } }) : null,
    team.createdBy ? prisma.user.findUnique({ where: { id: team.createdBy }, select: { id: true, name: true, email: true, role: true } }) : null,
    team.updatedBy ? prisma.user.findUnique({ where: { id: team.updatedBy }, select: { id: true, name: true, email: true, role: true } }) : null,
  ]);
  const org = dept?.organizationId
    ? await prisma.organization.findUnique({ where: { id: dept.organizationId }, select: { id: true, name: true } })
    : null;
  const leadPd = lead?.personalDetails as Record<string, any> | undefined;

  return {
    ...team,
    departmentId: dept
      ? {
          _id: dept.id,
          id: dept.id,
          departmentName: dept.departmentName,
          organizationId: org ? { _id: org.id, id: org.id, name: org.name } : dept.organizationId,
        }
      : team.departmentId,
    teamLead: lead
      ? {
          _id: lead.id,
          id: lead.id,
          personalDetails: {
            firstName: leadPd?.firstName,
            lastName: leadPd?.lastName,
          },
        }
      : team.teamLead,
    createdBy: creator ? { _id: creator.id, id: creator.id, name: creator.name, email: creator.email, role: creator.role } : team.createdBy,
    updatedBy: updater ? { _id: updater.id, id: updater.id, name: updater.name, email: updater.email, role: updater.role } : team.updatedBy,
  };
}

// ============================================================================
// /banks
// ============================================================================

router.post('/banks', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = { ...req.body };

    if (authUser.role === 'admin') {
      body.organizationId = authUser.organizationId;
    }

    if (body.names && Array.isArray(body.names)) {
      if (!body.organizationId || body.names.length === 0) {
        res.status(400).json({ success: false, error: 'Organization ID and at least one Bank name are required' });
        return;
      }

      const organization = await prisma.organization.findUnique({ where: { id: body.organizationId } });
      if (!organization) {
        res.status(404).json({ success: false, error: 'Organization not found' });
        return;
      }

      const existingBanks = await prisma.bank.findMany({
        where: {
          name: { in: body.names.map((n: string) => n.trim()) },
          organizationId: body.organizationId,
        },
      });
      const existingNames = existingBanks.map((b) => b.name.toLowerCase());

      const userId = authUser.id;
      const toCreate = body.names
        .map((n: string) => n.trim())
        .filter((n: string) => n && !existingNames.includes(n.toLowerCase()))
        .map((name: string) => ({
          name,
          organizationId: body.organizationId,
          description: body.description,
          status: body.status || 'Active',
          createdBy: userId,
          updatedBy: userId,
        }));

      if (toCreate.length === 0) {
        res.status(400).json({ success: false, error: 'All provided banks already exist' });
        return;
      }

      const created = await Promise.all(toCreate.map((data: any) => prisma.bank.create({ data })));

      await logActivity({
        action: 'created',
        entity: 'Bank',
        entityId: created[0].id,
        description: `Created ${created.length} banks in ${organization.name}`,
        req,
      });

      res.status(201).json({ success: true, message: `Successfully created ${created.length} banks` });
      return;
    }

    if (!body.organizationId || !body.name) {
      res.status(400).json({ success: false, error: 'Organization ID and Bank name are required' });
      return;
    }

    const organization = await prisma.organization.findUnique({ where: { id: body.organizationId } });
    if (!organization) {
      res.status(404).json({ success: false, error: 'Organization not found' });
      return;
    }

    const existingBank = await prisma.bank.findFirst({
      where: { name: body.name.trim(), organizationId: body.organizationId },
    });

    if (existingBank) {
      res.status(400).json({ success: false, error: 'Bank name already exists in this organization' });
      return;
    }

    const userId = authUser.id;
    const bank = await prisma.bank.create({
      data: {
        name: body.name.trim(),
        organizationId: body.organizationId,
        description: body.description,
        status: body.status || 'Active',
        createdBy: userId,
        updatedBy: userId,
      },
    });
    const populatedBank = await populateBank(bank);

    await logActivity({
      action: 'created',
      entity: 'Bank',
      entityId: bank.id,
      description: `Created bank: ${bank.name} in ${populatedBank?.organizationId?.name}`,
      performedBy: {
        userId: populatedBank?.createdBy?.id,
        name: populatedBank?.createdBy?.name || 'Admin/User',
        email: populatedBank?.createdBy?.email,
        role: populatedBank?.createdBy?.role,
      },
      req,
    });

    res.status(201).json({ success: true, message: 'Bank created successfully', bank: populatedBank });
  } catch (error) {
    const err = error as Error;
    console.error('Create Bank error:', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/banks', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;
    const search = String(req.query.search || '');
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;

    const where: Record<string, any> = {};
    if (search) {
      where.name = { contains: search, mode: 'insensitive' };
    }
    if (authUser.role === 'admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    } else if (organizationId) {
      where.organizationId = organizationId;
    }
    if (status) {
      where.status = status;
    }

    const [rawBanks, total] = await Promise.all([
      prisma.bank.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.bank.count({ where }),
    ]);

    const orgIds = [...new Set(rawBanks.map((b) => b.organizationId).filter(Boolean))] as string[];
    const orgs = orgIds.length > 0
      ? await prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } })
      : [];
    const orgMap = new Map(orgs.map((o) => [o.id, { _id: o.id, id: o.id, name: o.name }]));

    const banks = rawBanks.map((b) => ({
      ...b,
      organizationId: (b.organizationId && orgMap.get(b.organizationId)) || b.organizationId,
    }));

    res.json({
      success: true,
      data: banks,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Get Banks error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/banks', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Bank ID is required' });
      return;
    }

    const body = req.body;
    const existingBank = await prisma.bank.findUnique({ where: { id } });
    if (!existingBank) {
      res.status(404).json({ success: false, error: 'Bank not found' });
      return;
    }

    if (body.name) {
      const duplicateBank = await prisma.bank.findFirst({
        where: {
          name: body.name.trim(),
          organizationId: body.organizationId || existingBank.organizationId,
          id: { not: id },
        },
      });
      if (duplicateBank) {
        res.status(400).json({ success: false, error: 'Bank name already exists in this organization' });
        return;
      }
    }

    const updatedRaw = await prisma.bank.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.organizationId !== undefined ? { organizationId: body.organizationId } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        updatedBy: authUser.id,
      },
    });
    const updatedBank = await populateBank(updatedRaw);

    await logActivity({
      action: 'updated',
      entity: 'Bank',
      entityId: id,
      description: `Updated bank: ${updatedBank?.name}`,
      performedBy: {
        userId: updatedBank?.updatedBy?.id,
        name: updatedBank?.updatedBy?.name || 'Admin/User',
        email: updatedBank?.updatedBy?.email,
        role: updatedBank?.updatedBy?.role,
      },
      req,
    });

    res.json({ success: true, message: 'Bank updated successfully', bank: updatedBank });
  } catch (error) {
    const err = error as Error;
    console.error('Update Bank error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/banks', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Bank ID is required' });
      return;
    }

    const bank = await prisma.bank.findUnique({ where: { id } });
    if (!bank) {
      res.status(404).json({ success: false, error: 'Bank not found' });
      return;
    }

    await prisma.bank.delete({ where: { id } });
    await logActivity({
      action: 'deleted',
      entity: 'Bank',
      entityId: id,
      description: `Deleted bank: ${bank.name}`,
      req,
    });

    res.json({ success: true, message: 'Bank deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete Bank error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /business-units
// ============================================================================

router.post('/business-units', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = { ...req.body };

    if (authUser.role === 'admin') {
      body.organizationId = authUser.organizationId;
    }

    if (!body.organizationId || !body.name) {
      res.status(400).json({ success: false, error: 'Organization ID and Business Unit name are required' });
      return;
    }

    const organization = await prisma.organization.findUnique({ where: { id: body.organizationId } });
    if (!organization) {
      res.status(404).json({ success: false, error: 'Organization not found' });
      return;
    }

    const existingBU = await prisma.businessUnit.findFirst({
      where: { name: body.name.trim(), organizationId: body.organizationId },
    });

    if (existingBU) {
      res.status(400).json({ success: false, error: 'Business Unit name already exists in this organization' });
      return;
    }

    const businessUnit = await prisma.businessUnit.create({
      data: {
        name: body.name.trim(),
        organizationId: body.organizationId,
        headOfUnit: body.headOfUnit || null,
        description: body.description,
        status: body.status || 'Active',
        createdBy: body.createdBy || authUser.id,
        updatedBy: body.updatedBy || authUser.id,
      },
    });
    const populatedBU = await populateBU(businessUnit);

    await logActivity({
      action: 'created',
      entity: 'BusinessUnit',
      entityId: businessUnit.id,
      description: `Created business unit: ${businessUnit.name} in ${populatedBU?.organizationId?.name}`,
      performedBy: {
        userId: populatedBU?.createdBy?.id,
        name: populatedBU?.createdBy?.name || 'Admin/User',
        email: populatedBU?.createdBy?.email,
        role: populatedBU?.createdBy?.role,
      },
      req,
    });

    res.status(201).json({ success: true, message: 'Business Unit created successfully', businessUnit: populatedBU });
  } catch (error) {
    const err = error as Error;
    console.error('Create Business Unit error:', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/business-units', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;
    const search = String(req.query.search || '');
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;

    const where: Record<string, any> = {};
    if (search) {
      where.name = { contains: search, mode: 'insensitive' };
    }
    if (authUser.role === 'admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    } else if (organizationId) {
      where.organizationId = organizationId;
    }

    const [rawBUs, total] = await Promise.all([
      prisma.businessUnit.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.businessUnit.count({ where }),
    ]);

    const orgIds = [...new Set(rawBUs.map((b) => b.organizationId).filter(Boolean))] as string[];
    const headIds = [...new Set(rawBUs.map((b) => b.headOfUnit).filter(Boolean))] as string[];
    const [orgs, heads] = await Promise.all([
      orgIds.length ? prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : [],
      headIds.length ? prisma.employee.findMany({ where: { id: { in: headIds } }, select: { id: true, personalDetails: true } }) : [],
    ]);
    const orgMap = new Map(orgs.map((o) => [o.id, { _id: o.id, id: o.id, name: o.name }]));
    const headMap = new Map(
      heads.map((h) => {
        const pd = h.personalDetails as Record<string, any> | undefined;
        return [h.id, { _id: h.id, id: h.id, personalDetails: { firstName: pd?.firstName, lastName: pd?.lastName } }];
      })
    );

    const businessUnits = rawBUs.map((b) => ({
      ...b,
      organizationId: (b.organizationId && orgMap.get(b.organizationId)) || b.organizationId,
      headOfUnit: b.headOfUnit ? headMap.get(b.headOfUnit) || b.headOfUnit : null,
    }));

    res.json({
      success: true,
      data: businessUnits,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Get Business Units error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/business-units', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Business Unit ID is required' });
      return;
    }

    const body = req.body;
    const existingBU = await prisma.businessUnit.findUnique({ where: { id } });
    if (!existingBU) {
      res.status(404).json({ success: false, error: 'Business Unit not found' });
      return;
    }

    if (body.name) {
      const duplicateBU = await prisma.businessUnit.findFirst({
        where: {
          name: body.name.trim(),
          organizationId: body.organizationId || existingBU.organizationId,
          id: { not: id },
        },
      });
      if (duplicateBU) {
        res.status(400).json({ success: false, error: 'Business Unit name already exists in this organization' });
        return;
      }
    }

    const updatedRaw = await prisma.businessUnit.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.organizationId !== undefined ? { organizationId: body.organizationId } : {}),
        ...(body.headOfUnit !== undefined ? { headOfUnit: body.headOfUnit || null } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        updatedBy: body.updatedBy || authUser.id,
      },
    });
    const updatedBU = await populateBU(updatedRaw);

    await logActivity({
      action: 'updated',
      entity: 'BusinessUnit',
      entityId: id,
      description: `Updated business unit: ${updatedBU?.name}`,
      performedBy: {
        userId: updatedBU?.updatedBy?.id,
        name: updatedBU?.updatedBy?.name || 'Admin/User',
        email: updatedBU?.updatedBy?.email,
        role: updatedBU?.updatedBy?.role,
      },
      req,
    });

    res.json({ success: true, message: 'Business Unit updated successfully', businessUnit: updatedBU });
  } catch (error) {
    const err = error as Error;
    console.error('Update Business Unit error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/business-units', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Business Unit ID is required' });
      return;
    }

    const bu = await prisma.businessUnit.findUnique({ where: { id } });
    if (!bu) {
      res.status(404).json({ success: false, error: 'Business Unit not found' });
      return;
    }

    await prisma.businessUnit.delete({ where: { id } });
    await logActivity({
      action: 'deleted',
      entity: 'BusinessUnit',
      entityId: id,
      description: `Deleted business unit: ${bu.name}`,
      req,
    });

    res.json({ success: true, message: 'Business Unit deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete Business Unit error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /departments & /departments/:id
// ============================================================================

router.post('/departments', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = { ...req.body };

    if (authUser.role === 'admin') {
      body.organizationId = authUser.organizationId;
    }

    if (!body.organizationId || !body.departmentName) {
      res.status(400).json({ error: 'Organization ID and department name are required' });
      return;
    }

    const organization = await prisma.organization.findUnique({ where: { id: body.organizationId } });
    if (!organization) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    const existingDepartment = await prisma.department.findFirst({
      where: {
        departmentName: body.departmentName.trim(),
        organizationId: body.organizationId,
      },
    });

    if (existingDepartment) {
      res.status(400).json({ error: 'Department name already exists in this organization' });
      return;
    }

    const department = await prisma.department.create({
      data: {
        organizationId: body.organizationId,
        businessUnitId: body.businessUnitId || null,
        departmentName: body.departmentName.trim(),
        status: body.status || 'Active',
        permissions: Array.isArray(body.permissions) ? body.permissions : [],
        createdBy: body.createdBy || authUser.id,
        updatedBy: body.updatedBy || authUser.id,
      },
    });

    const populatedDepartment = await populateDepartment(department);

    await logActivity({
      action: 'created',
      entity: 'Department',
      entityId: department.id,
      description: `Created department: ${department.departmentName} in ${populatedDepartment?.organizationId?.name}`,
      performedBy: {
        userId: populatedDepartment?.createdBy?.id,
        name: populatedDepartment?.createdBy?.name || 'Admin/User',
        email: populatedDepartment?.createdBy?.email,
        role: populatedDepartment?.createdBy?.role,
      },
      details: { organization: populatedDepartment?.organizationId?.name },
      req,
    });

    res.status(201).json({ message: 'Department created successfully', department: populatedDepartment });
  } catch (error) {
    const err = error as Error;
    console.error('Create department error:', err);
    res.status(400).json({ error: err.message });
  }
});

router.get('/departments', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 9;
    const search = String(req.query.search || '');
    const status = String(req.query.status || '');
    const organizationId = String(req.query.organizationId || '');

    const where: Record<string, any> = {};
    if (search) {
      where.departmentName = { contains: search, mode: 'insensitive' };
    }
    if (status && status !== 'all') {
      where.status = status;
    }
    if (authUser.role === 'admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    } else if (organizationId) {
      where.organizationId = organizationId;
    }

    const [departments, total] = await Promise.all([
      prisma.department.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.department.count({ where }),
    ]);

    const orgIds = [...new Set(departments.map((d) => d.organizationId).filter(Boolean))] as string[];
    const userIds = [
      ...new Set([
        ...departments.map((d) => d.createdBy).filter(Boolean),
        ...departments.map((d) => d.updatedBy).filter(Boolean),
      ]),
    ] as string[];

    const [orgs, users] = await Promise.all([
      orgIds.length ? prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : [],
      userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
    ]);
    const orgMap = new Map(orgs.map((o) => [o.id, o]));
    const userMap = new Map(users.map((u) => [u.id, u]));

    const transformedDepartments = departments.map((dept) => ({
      _id: dept.id,
      id: dept.id,
      departmentName: dept.departmentName,
      status: dept.status,
      organizationId: dept.organizationId,
      organizationName: dept.organizationId ? orgMap.get(dept.organizationId)?.name : undefined,
      createdBy: dept.createdBy ? userMap.get(dept.createdBy)?.name : undefined,
      updatedBy: dept.updatedBy ? userMap.get(dept.updatedBy)?.name : undefined,
      permissions: dept.permissions,
      createdAt: dept.createdAt,
      updatedAt: dept.updatedAt,
    }));

    res.json({
      data: transformedDepartments,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Get departments error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.put('/departments', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ error: 'Department ID is required' });
      return;
    }

    const body = req.body;
    if (!body.organizationId || !body.departmentName || !body.departmentName.trim()) {
      res.status(400).json({ error: 'Organization and department name are required' });
      return;
    }

    const existingDepartment = await prisma.department.findUnique({ where: { id } });
    if (!existingDepartment) {
      res.status(404).json({ error: 'Department not found' });
      return;
    }

    if (authUser.role === 'admin' && existingDepartment.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({ error: 'Forbidden: This department does not belong to your organization' });
      return;
    }

    const duplicateDepartment = await prisma.department.findFirst({
      where: {
        departmentName: body.departmentName.trim(),
        organizationId: body.organizationId,
        id: { not: id },
      },
    });

    if (duplicateDepartment) {
      res.status(400).json({ error: 'Department name already exists in this organization' });
      return;
    }

    const updatedRaw = await prisma.department.update({
      where: { id },
      data: {
        organizationId: body.organizationId,
        departmentName: body.departmentName.trim(),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.permissions !== undefined ? { permissions: body.permissions } : {}),
        updatedBy: body.updatedBy || authUser.id,
      },
    });
    const updatedDepartment = await populateDepartment(updatedRaw);

    await logActivity({
      action: 'updated',
      entity: 'Department',
      entityId: updatedDepartment?.id,
      description: `Updated department: ${updatedDepartment?.departmentName}`,
      performedBy: {
        userId: updatedDepartment?.updatedBy?.id,
        name: updatedDepartment?.updatedBy?.name || 'Admin/User',
        email: updatedDepartment?.updatedBy?.email,
        role: updatedDepartment?.updatedBy?.role,
      },
      req,
    });

    res.json({ message: 'Department updated successfully', department: updatedDepartment });
  } catch (error) {
    const err = error as Error;
    console.error('Update department error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/departments', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ error: 'Department ID is required' });
      return;
    }

    const department = await prisma.department.findUnique({ where: { id } });
    if (!department) {
      res.status(404).json({ error: 'Department not found' });
      return;
    }

    if (authUser.role === 'admin' && department.organizationId?.toString() !== authUser.organizationId) {
      res.status(403).json({ error: 'Forbidden: This department does not belong to your organization' });
      return;
    }

    await prisma.department.delete({ where: { id } });

    await logActivity({
      action: 'deleted',
      entity: 'Department',
      entityId: id,
      description: `Deleted department: ${department.departmentName}`,
      req,
    });

    res.json({ message: 'Department deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete department error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/departments/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const department = await prisma.department.findUnique({ where: { id } });
    if (!department) {
      res.status(404).json({ error: 'Department not found' });
      return;
    }
    const transformedDepartment = await transformDepartment(department);
    res.json(transformedDepartment);
  } catch (error) {
    const err = error as Error;
    console.error('Get department error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.put('/departments/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const existing = await prisma.department.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Department not found' });
      return;
    }

    if (body.organizationId) {
      const organization = await prisma.organization.findUnique({ where: { id: body.organizationId } });
      if (!organization) {
        res.status(404).json({ error: 'Organization not found' });
        return;
      }
    }

    if (body.departmentName) {
      const existingDepartment = await prisma.department.findFirst({
        where: { departmentName: body.departmentName.trim(), id: { not: id } },
      });
      if (existingDepartment) {
        res.status(400).json({ error: 'Department name already exists' });
        return;
      }
    }

    const department = await prisma.department.update({
      where: { id },
      data: {
        ...(body.organizationId !== undefined ? { organizationId: body.organizationId } : {}),
        ...(body.businessUnitId !== undefined ? { businessUnitId: body.businessUnitId } : {}),
        ...(body.departmentName !== undefined ? { departmentName: body.departmentName.trim() } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.permissions !== undefined ? { permissions: body.permissions } : {}),
        ...(body.updatedBy !== undefined ? { updatedBy: body.updatedBy } : {}),
      },
    });

    const transformedDepartment = await transformDepartment(department);
    res.status(200).json({ message: 'Department updated successfully', department: transformedDepartment });
  } catch (error) {
    const err = error as Error;
    console.error('Update department error:', err);
    res.status(400).json({ error: err.message });
  }
});

router.delete('/departments/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.department.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Department not found' });
      return;
    }

    await prisma.department.delete({ where: { id } });
    res.status(200).json({ message: 'Department deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete department error:', err);
    res.status(400).json({ error: err.message });
  }
});

// ============================================================================
// /designations
// ============================================================================

router.post('/designations', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = { ...req.body };

    if (authUser.role === 'admin') {
      body.organizationId = authUser.organizationId;
    }

    if (body.names && Array.isArray(body.names)) {
      if (!body.organizationId || body.names.length === 0) {
        res.status(400).json({ success: false, error: 'Organization ID and at least one Designation name are required' });
        return;
      }

      const organization = await prisma.organization.findUnique({ where: { id: body.organizationId } });
      if (!organization) {
        res.status(404).json({ success: false, error: 'Organization not found' });
        return;
      }

      const existingDesignations = await prisma.designation.findMany({
        where: {
          name: { in: body.names.map((n: string) => n.trim()) },
          organizationId: body.organizationId,
        },
      });
      const existingNames = existingDesignations.map((d) => d.name.toLowerCase());

      const userId = authUser.id;
      const toCreate = body.names
        .map((n: string) => n.trim())
        .filter((n: string) => n && !existingNames.includes(n.toLowerCase()))
        .map((name: string) => ({
          name,
          organizationId: body.organizationId,
          description: body.description,
          status: body.status || 'Active',
          createdBy: userId,
          updatedBy: userId,
        }));

      if (toCreate.length === 0) {
        res.status(400).json({ success: false, error: 'All provided designations already exist' });
        return;
      }

      const created = await Promise.all(toCreate.map((data: any) => prisma.designation.create({ data })));

      await logActivity({
        action: 'created',
        entity: 'Designation',
        entityId: created[0].id,
        description: `Created ${created.length} designations in ${organization.name}`,
        req,
      });

      res.status(201).json({ success: true, message: `Successfully created ${created.length} designations` });
      return;
    }

    if (!body.organizationId || !body.name) {
      res.status(400).json({ success: false, error: 'Organization ID and Designation name are required' });
      return;
    }

    const organization = await prisma.organization.findUnique({ where: { id: body.organizationId } });
    if (!organization) {
      res.status(404).json({ success: false, error: 'Organization not found' });
      return;
    }

    const existingDesignation = await prisma.designation.findFirst({
      where: { name: body.name.trim(), organizationId: body.organizationId },
    });

    if (existingDesignation) {
      res.status(400).json({ success: false, error: 'Designation name already exists in this organization' });
      return;
    }

    const userId = authUser.id;
    const designation = await prisma.designation.create({
      data: {
        name: body.name.trim(),
        organizationId: body.organizationId,
        description: body.description,
        status: body.status || 'Active',
        createdBy: userId,
        updatedBy: userId,
      },
    });
    const populatedDesignation = await populateDesignation(designation);

    await logActivity({
      action: 'created',
      entity: 'Designation',
      entityId: designation.id,
      description: `Created designation: ${designation.name} in ${populatedDesignation?.organizationId?.name}`,
      performedBy: {
        userId: populatedDesignation?.createdBy?.id,
        name: populatedDesignation?.createdBy?.name || 'Admin/User',
        email: populatedDesignation?.createdBy?.email,
        role: populatedDesignation?.createdBy?.role,
      },
      req,
    });

    res.status(201).json({ success: true, message: 'Designation created successfully', designation: populatedDesignation });
  } catch (error) {
    const err = error as Error;
    console.error('Create Designation error:', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/designations', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;
    const search = String(req.query.search || '');
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;

    const where: Record<string, any> = {};
    if (search) {
      where.name = { contains: search, mode: 'insensitive' };
    }
    if (authUser.role === 'admin' && authUser.organizationId) {
      where.organizationId = authUser.organizationId;
    } else if (organizationId) {
      where.organizationId = organizationId;
    }
    if (status) {
      where.status = status;
    }

    const [rawDesignations, total] = await Promise.all([
      prisma.designation.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.designation.count({ where }),
    ]);

    const orgIds = [...new Set(rawDesignations.map((d) => d.organizationId).filter(Boolean))] as string[];
    const orgs = orgIds.length > 0
      ? await prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } })
      : [];
    const orgMap = new Map(orgs.map((o) => [o.id, { _id: o.id, id: o.id, name: o.name }]));

    const designations = rawDesignations.map((d) => ({
      ...d,
      organizationId: (d.organizationId && orgMap.get(d.organizationId)) || d.organizationId,
    }));

    res.json({
      success: true,
      data: designations,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Get Designations error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/designations', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Designation ID is required' });
      return;
    }

    const body = req.body;
    const existingDesignation = await prisma.designation.findUnique({ where: { id } });
    if (!existingDesignation) {
      res.status(404).json({ success: false, error: 'Designation not found' });
      return;
    }

    if (body.name) {
      const duplicateDesignation = await prisma.designation.findFirst({
        where: {
          name: body.name.trim(),
          organizationId: body.organizationId || existingDesignation.organizationId,
          id: { not: id },
        },
      });
      if (duplicateDesignation) {
        res.status(400).json({ success: false, error: 'Designation name already exists in this organization' });
        return;
      }
    }

    const updatedRaw = await prisma.designation.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.organizationId !== undefined ? { organizationId: body.organizationId } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        updatedBy: authUser.id,
      },
    });
    const updatedDesignation = await populateDesignation(updatedRaw);

    await logActivity({
      action: 'updated',
      entity: 'Designation',
      entityId: id,
      description: `Updated designation: ${updatedDesignation?.name}`,
      performedBy: {
        userId: updatedDesignation?.updatedBy?.id,
        name: updatedDesignation?.updatedBy?.name || 'Admin/User',
        email: updatedDesignation?.updatedBy?.email,
        role: updatedDesignation?.updatedBy?.role,
      },
      req,
    });

    res.json({ success: true, message: 'Designation updated successfully', designation: updatedDesignation });
  } catch (error) {
    const err = error as Error;
    console.error('Update Designation error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/designations', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Designation ID is required' });
      return;
    }

    const designation = await prisma.designation.findUnique({ where: { id } });
    if (!designation) {
      res.status(404).json({ success: false, error: 'Designation not found' });
      return;
    }

    await prisma.designation.delete({ where: { id } });
    await logActivity({
      action: 'deleted',
      entity: 'Designation',
      entityId: id,
      description: `Deleted designation: ${designation.name}`,
      req,
    });

    res.json({ success: true, message: 'Designation deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete Designation error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /documents
// ============================================================================

router.get('/documents', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const limit = parseInt(String(req.query.limit || ''), 10) || 1000;
    const documents = await prisma.document.findMany({
      select: { id: true, name: true, description: true },
      take: limit,
      orderBy: { name: 'asc' },
    });
    res.status(200).json({ data: documents });
  } catch (error) {
    console.error('Error fetching documents:', error);
    res.status(500).json({ error: 'Failed to fetch documents' });
  }
});

router.post('/documents', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { name, description, documentCategory } = req.body;

    if (!name || typeof name !== 'string' || name.trim().length < 2) {
      res.status(400).json({ error: 'Document name is required and must be at least 2 characters' });
      return;
    }

    const existingDocument = await prisma.document.findUnique({ where: { name: name.trim() } });
    if (existingDocument) {
      res.status(409).json({ error: 'A document with this name already exists' });
      return;
    }

    const document = await prisma.document.create({
      data: {
        name: name.trim(),
        description: description?.trim() || '',
        documentCategory,
      },
    });

    res.status(201).json({
      _id: document.id,
      id: document.id,
      name: document.name,
      description: document.description,
      documentCategory: document.documentCategory,
    });
  } catch (error) {
    console.error('Error creating document:', error);
    res.status(500).json({ error: 'Failed to create document' });
  }
});

// ============================================================================
// /employeecategory & /employeecategory/:id
// ============================================================================

router.post('/employeecategory', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { organizationName, departmentName, employeeType, employeeCategory, supportedDocuments, createdBy } = req.body;

    if (!organizationName || !departmentName || !employeeType || !employeeCategory) {
      res.status(400).json({ error: 'Organization, department, employee type, and category are required' });
      return;
    }

    let validDocumentIds: string[] = [];
    if (supportedDocuments && supportedDocuments.length > 0) {
      validDocumentIds = supportedDocuments.map((docId: unknown) => (typeof docId === 'string' ? docId.trim() : '')).filter(Boolean);
      const existingDocuments = await prisma.document.findMany({
        where: { id: { in: validDocumentIds } },
        select: { id: true },
      });
      if (existingDocuments.length !== validDocumentIds.length) {
        res.status(400).json({ error: 'One or more document IDs are invalid' });
        return;
      }
    }

    const organization = await prisma.organization.findFirst({ where: { name: organizationName } });
    if (!organization) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    const department = await prisma.department.findFirst({
      where: { departmentName, organizationId: organization.id },
    });
    if (!department) {
      res.status(404).json({ error: 'Department not found in the specified organization' });
      return;
    }

    const employeeTypeDoc = await prisma.employeeType.findFirst({
      where: { organizationId: organization.id, departmentId: department.id, employeeType: employeeType.trim() },
    });
    if (!employeeTypeDoc) {
      res.status(404).json({ error: 'Employee type not found for this organization and department' });
      return;
    }

    const existingCategory = await prisma.employeeCategory.findFirst({
      where: {
        organizationId: organization.id,
        departmentId: department.id,
        employeeTypeId: employeeTypeDoc.id,
        employeeCategory: employeeCategory.trim(),
      },
    });
    if (existingCategory) {
      res.status(409).json({ error: 'Employee category already exists for this employee type' });
      return;
    }

    const newCategory = await prisma.employeeCategory.create({
      data: {
        organizationId: organization.id,
        departmentId: department.id,
        employeeTypeId: employeeTypeDoc.id,
        employeeCategory: employeeCategory.trim(),
        createdBy: createdBy || req.user?.id || '66e2f79f3b8d2e1f1a9d9c33',
        supportedDocuments: validDocumentIds,
      },
    });
    const populatedCategory = await populateCategory(newCategory);

    res.status(201).json({ message: 'Employee Category created successfully', category: populatedCategory });
  } catch (error: any) {
    console.error('Error creating employee category:', error);
    if (error.code === 'P2002') {
      res.status(409).json({ error: 'Employee category already exists' });
      return;
    }
    res.status(400).json({ error: error.message });
  }
});

router.get('/employeecategory', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const departmentId = req.query.departmentId ? String(req.query.departmentId) : undefined;
    const employeeTypeId = req.query.employeeTypeId ? String(req.query.employeeTypeId) : undefined;

    const where: Record<string, any> = {};
    if (organizationId) where.organizationId = organizationId;
    if (departmentId) where.departmentId = departmentId;
    if (employeeTypeId) where.employeeTypeId = employeeTypeId;

    const [rawData, total] = await Promise.all([
      prisma.employeeCategory.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.employeeCategory.count({ where }),
    ]);

    const data = await Promise.all(rawData.map((c) => populateCategory(c)));
    res.json({
      data,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching employee categories:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/employeecategory/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawCategory = await prisma.employeeCategory.findUnique({ where: { id } });
    if (!rawCategory) {
      res.status(404).json({ error: 'Employee category not found' });
      return;
    }
    const category = await populateCategory(rawCategory, true);
    res.json({ message: 'Employee category retrieved successfully', category });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching employee category:', err);
    res.status(500).json({ error: err.message });
  }
});

router.put('/employeecategory/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const { organizationName, departmentName, employeeType, employeeCategory, supportedDocuments, updatedBy } = req.body;

    if (!organizationName || !departmentName || !employeeType || !employeeCategory) {
      res.status(400).json({ error: 'Organization, department, employee type, and category are required' });
      return;
    }

    const existing = await prisma.employeeCategory.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Employee category not found' });
      return;
    }

    const organization = await prisma.organization.findFirst({ where: { name: organizationName } });
    if (!organization) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    const department = await prisma.department.findFirst({
      where: { departmentName, organizationId: organization.id },
    });
    if (!department) {
      res.status(404).json({ error: 'Department not found in the specified organization' });
      return;
    }

    const employeeTypeDoc = await prisma.employeeType.findFirst({
      where: { organizationId: organization.id, departmentId: department.id, employeeType: employeeType.trim() },
    });
    if (!employeeTypeDoc) {
      res.status(404).json({ error: 'Employee type not found for this organization and department' });
      return;
    }

    const existingCategory = await prisma.employeeCategory.findFirst({
      where: {
        id: { not: id },
        organizationId: organization.id,
        departmentId: department.id,
        employeeTypeId: employeeTypeDoc.id,
        employeeCategory: employeeCategory.trim(),
      },
    });
    if (existingCategory) {
      res.status(409).json({ error: 'Employee category already exists for this employee type' });
      return;
    }

    const updatePayload: Record<string, any> = {
      organizationId: organization.id,
      departmentId: department.id,
      employeeTypeId: employeeTypeDoc.id,
      employeeCategory: employeeCategory.trim(),
      updatedBy: updatedBy || req.user?.id || '66e2f79f3b8d2e1f1a9d9c33',
    };

    if (supportedDocuments && supportedDocuments.length > 0) {
      const validDocumentIds = supportedDocuments.filter((docId: unknown) => typeof docId === 'string' && docId.trim().length > 0);
      if (validDocumentIds.length > 0) {
        const existingDocuments = await prisma.document.findMany({
          where: { id: { in: validDocumentIds } },
          select: { id: true },
        });
        if (existingDocuments.length !== validDocumentIds.length) {
          res.status(400).json({ error: 'One or more document IDs are invalid' });
          return;
        }
        updatePayload.supportedDocuments = validDocumentIds;
      }
    }

    const updatedCategory = await prisma.employeeCategory.update({ where: { id }, data: updatePayload });
    const populatedCategory = await populateCategory(updatedCategory, true);

    res.status(200).json({ message: 'Employee Category updated successfully', category: populatedCategory });
  } catch (error: any) {
    console.error('Error updating employee category:', error);
    if (error.code === 'P2002') {
      res.status(409).json({ error: 'Employee category already exists' });
      return;
    }
    res.status(400).json({ error: error.message });
  }
});

// ============================================================================
// /employeesubcategory
// ============================================================================

router.post('/employeesubcategory', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { organizationName, departmentName, employeeType, employeeCategory, employeeSubCategory, createdBy } = req.body;

    if (!organizationName || !departmentName || !employeeType || !employeeCategory || !employeeSubCategory) {
      res.status(400).json({ error: 'All fields are required' });
      return;
    }

    const organization = await prisma.organization.findFirst({ where: { name: organizationName } });
    if (!organization) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    const department = await prisma.department.findFirst({
      where: { departmentName, organizationId: organization.id },
    });
    if (!department) {
      res.status(404).json({ error: 'Department not found in the specified organization' });
      return;
    }

    const employeeTypeDoc = await prisma.employeeType.findFirst({
      where: { organizationId: organization.id, departmentId: department.id, employeeType: employeeType.trim() },
    });
    if (!employeeTypeDoc) {
      res.status(404).json({ error: 'Employee type not found' });
      return;
    }

    const employeeCategoryDoc = await prisma.employeeCategory.findFirst({
      where: {
        organizationId: organization.id,
        departmentId: department.id,
        employeeTypeId: employeeTypeDoc.id,
        employeeCategory: employeeCategory.trim(),
      },
    });
    if (!employeeCategoryDoc) {
      res.status(404).json({ error: 'Employee category not found' });
      return;
    }

    const existingSubCategory = await prisma.employeeSubCategory.findFirst({
      where: {
        organizationId: organization.id,
        departmentId: department.id,
        employeeTypeId: employeeTypeDoc.id,
        employeeCategoryId: employeeCategoryDoc.id,
        employeeSubCategory: employeeSubCategory.trim(),
      },
    });
    if (existingSubCategory) {
      res.status(409).json({ error: 'Employee sub-category already exists for this category' });
      return;
    }

    const newSubCategory = await prisma.employeeSubCategory.create({
      data: {
        organizationId: organization.id,
        departmentId: department.id,
        employeeTypeId: employeeTypeDoc.id,
        employeeCategoryId: employeeCategoryDoc.id,
        employeeSubCategory: employeeSubCategory.trim(),
        createdBy: createdBy || req.user?.id || '66e2f79f3b8d2e1f1a9d9c33',
      },
    });
    const populatedSubCategory = await populateSubCategory(newSubCategory);

    res.status(201).json({ message: 'Employee Sub-Category created successfully', subCategory: populatedSubCategory });
  } catch (error: any) {
    console.error('Error creating employee sub-category:', error);
    if (error.code === 'P2002') {
      res.status(409).json({ error: 'Employee sub-category already exists' });
      return;
    }
    res.status(400).json({ error: error.message });
  }
});

router.get('/employeesubcategory', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const departmentId = req.query.departmentId ? String(req.query.departmentId) : undefined;
    const employeeTypeId = req.query.employeeTypeId ? String(req.query.employeeTypeId) : undefined;
    const employeeCategoryId = req.query.employeeCategoryId ? String(req.query.employeeCategoryId) : undefined;

    const where: Record<string, any> = {};
    if (organizationId) where.organizationId = organizationId;
    if (departmentId) where.departmentId = departmentId;
    if (employeeTypeId) where.employeeTypeId = employeeTypeId;
    if (employeeCategoryId) where.employeeCategoryId = employeeCategoryId;

    const [rawData, total] = await Promise.all([
      prisma.employeeSubCategory.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.employeeSubCategory.count({ where }),
    ]);

    const data = await Promise.all(rawData.map(populateSubCategory));
    res.json({
      data,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching employee sub-categories:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// /employeetype & /employeetype/:id
// ============================================================================

router.post('/employeetype', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { organizationName, departmentName, employeeType, createdBy } = req.body;

    if (!organizationName || !departmentName || !employeeType) {
      res.status(400).json({ error: 'Organization, department, and employee type are required' });
      return;
    }

    const organization = await prisma.organization.findFirst({ where: { name: organizationName } });
    if (!organization) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    const department = await prisma.department.findFirst({
      where: { departmentName, organizationId: organization.id },
    });
    if (!department) {
      res.status(404).json({ error: 'Department not found in the specified organization' });
      return;
    }

    const existingEmployeeType = await prisma.employeeType.findFirst({
      where: { organizationId: organization.id, departmentId: department.id, employeeType: employeeType.trim() },
    });
    if (existingEmployeeType) {
      res.status(409).json({ error: 'Employee type already exists for this department' });
      return;
    }

    const newEmployeeType = await prisma.employeeType.create({
      data: {
        organizationId: organization.id,
        departmentId: department.id,
        employeeType: employeeType.trim(),
        createdBy: createdBy || req.user?.id || '66e2f79f3b8d2e1f1a9d9c33',
      },
    });
    const populatedEmployeeType = await populateEmployeeType(newEmployeeType);

    res.status(201).json({ message: 'Employee Type created successfully', employeeType: populatedEmployeeType });
  } catch (error: any) {
    console.error('Error creating employee type:', error);
    if (error.code === 'P2002') {
      res.status(409).json({ error: 'Employee type already exists for this department' });
      return;
    }
    res.status(400).json({ error: error.message });
  }
});

router.get('/employeetype', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const departmentId = req.query.departmentId ? String(req.query.departmentId) : undefined;

    const where: Record<string, any> = {};
    if (organizationId) where.organizationId = organizationId;
    if (departmentId) where.departmentId = departmentId;

    const [rawData, total] = await Promise.all([
      prisma.employeeType.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.employeeType.count({ where }),
    ]);

    const data = await Promise.all(rawData.map((et) => populateEmployeeType(et)));
    res.json({
      data,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching employee types:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/employeetype/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawItem = await prisma.employeeType.findUnique({ where: { id } });
    if (!rawItem) {
      res.status(404).json({ error: 'Employee Type not found' });
      return;
    }
    const item = await populateEmployeeType(rawItem, true);
    res.json(item);
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching employee type:', err);
    res.status(400).json({ error: err.message });
  }
});

router.put('/employeetype/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.employeeType.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Employee Type not found' });
      return;
    }

    const { employeeType, organizationName, departmentName } = req.body;
    const updateData: Record<string, any> = {};

    if (employeeType) {
      updateData.employeeType = employeeType.trim();
    }
    if (organizationName) {
      const organization = await prisma.organization.findFirst({ where: { name: organizationName } });
      if (!organization) {
        res.status(404).json({ error: 'Organization not found' });
        return;
      }
      updateData.organizationId = organization.id;
    }
    if (departmentName) {
      const department = await prisma.department.findFirst({ where: { departmentName } });
      if (!department) {
        res.status(404).json({ error: 'Department not found' });
        return;
      }
      updateData.departmentId = department.id;
    }
    updateData.updatedBy = req.user?.id || '66e2f79f3b8d2e1f1a9d9c33';

    const updatedRaw = await prisma.employeeType.update({ where: { id }, data: updateData });
    const updated = await populateEmployeeType(updatedRaw, true);

    res.json({ message: 'Employee Type updated successfully', employeeType: updated });
  } catch (error: any) {
    console.error('Error updating employee type:', error);
    if (error.code === 'P2002') {
      res.status(409).json({ error: 'Employee type already exists for this department' });
      return;
    }
    res.status(400).json({ error: error.message });
  }
});

router.delete('/employeetype/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.employeeType.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Employee Type not found' });
      return;
    }
    await prisma.employeeType.delete({ where: { id } });
    res.json({ message: 'Employee Type deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Error deleting employee type:', err);
    res.status(400).json({ error: err.message });
  }
});

// ============================================================================
// /organizations
// ============================================================================

router.get('/organizations', authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const status = req.query.status ? String(req.query.status) : undefined;
    const search = req.query.search ? String(req.query.search) : undefined;

    const where: Record<string, any> = {};
    if (status && status !== 'all') where.status = status;

    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      where.id = authUser.organizationId;
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }

    const organizations = await prisma.organization.findMany({
      where,
      orderBy: { name: 'asc' },
    });

    res.json({ success: true, data: organizations });
  } catch (error) {
    const err = error as Error;
    console.error('CRM GET ORGANIZATIONS ERROR:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /permissions & /permissions/:id
// ============================================================================

router.post('/permissions', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    if (!body.name || !body.slug || !body.module) {
      res.status(400).json({ error: 'Name, slug, and module are required' });
      return;
    }

    const existingPermission = await prisma.permission.findUnique({ where: { slug: body.slug } });
    if (existingPermission) {
      res.status(400).json({ error: 'Permission with this slug already exists' });
      return;
    }

    const permission = await prisma.permission.create({
      data: {
        name: body.name,
        slug: body.slug,
        module: body.module,
        description: body.description,
        createdBy: body.createdBy,
        updatedBy: body.updatedBy,
      },
    });

    let performer = null;
    if (body.createdBy) {
      performer = await prisma.user.findUnique({ where: { id: body.createdBy } });
    }

    await logActivity({
      action: 'created',
      entity: 'Permission',
      entityId: permission.id,
      description: `Created permission: ${permission.name} (${permission.slug})`,
      performedBy: {
        userId: body.createdBy || permission.id,
        name: performer?.name || 'Admin/User',
        email: performer?.email,
        role: performer?.role,
      },
      details: { module: permission.module },
      req,
    });

    res.status(201).json({ message: 'Permission created successfully', permission });
  } catch (error) {
    const err = error as Error;
    console.error('Create permission error:', err);
    res.status(400).json({ error: err.message });
  }
});

router.get('/permissions', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const search = String(req.query.search || '');
    const moduleFilter = String(req.query.module || '');

    const where: Record<string, any> = {};
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { slug: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (moduleFilter && moduleFilter !== 'all') {
      where.module = moduleFilter;
    }

    if (limit === -1) {
      const permissions = await prisma.permission.findMany({
        where,
        orderBy: [{ module: 'asc' }, { name: 'asc' }],
      });
      res.json({ data: permissions });
      return;
    }

    const [permissions, total] = await Promise.all([
      prisma.permission.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.permission.count({ where }),
    ]);

    res.json({
      data: permissions,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Get permissions error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/permissions/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const permission = await prisma.permission.findUnique({ where: { id } });
    if (!permission) {
      res.status(404).json({ error: 'Permission not found' });
      return;
    }
    res.json(permission);
  } catch (error) {
    const err = error as Error;
    console.error('Get permission error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.put('/permissions/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;

    const existing = await prisma.permission.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Permission not found' });
      return;
    }

    if (body.slug) {
      const existingPermission = await prisma.permission.findFirst({
        where: { slug: body.slug, id: { not: id } },
      });
      if (existingPermission) {
        res.status(400).json({ error: 'Permission with this slug already exists' });
        return;
      }
    }

    const permission = await prisma.permission.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.slug !== undefined ? { slug: body.slug } : {}),
        ...(body.module !== undefined ? { module: body.module } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.updatedBy !== undefined ? { updatedBy: body.updatedBy } : {}),
      },
    });

    let performer = null;
    if (body.updatedBy) {
      performer = await prisma.user.findUnique({ where: { id: body.updatedBy } });
    }

    await logActivity({
      action: 'updated',
      entity: 'Permission',
      entityId: id,
      description: `Updated permission: ${permission.name}`,
      performedBy: {
        userId: body.updatedBy || 'System',
        name: performer?.name || 'Admin/User',
        email: performer?.email,
        role: performer?.role,
      },
      req,
    });

    res.status(200).json({ message: 'Permission updated successfully', permission });
  } catch (error) {
    const err = error as Error;
    console.error('Update permission error:', err);
    res.status(400).json({ error: err.message });
  }
});

router.delete('/permissions/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const permission = await prisma.permission.findUnique({ where: { id } });
    if (!permission) {
      res.status(404).json({ error: 'Permission not found' });
      return;
    }

    await prisma.permission.delete({ where: { id } });
    await logActivity({
      action: 'deleted',
      entity: 'Permission',
      entityId: id,
      description: `Deleted permission: ${permission.name}`,
      req,
    });

    res.status(200).json({ message: 'Permission deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete permission error:', err);
    res.status(400).json({ error: err.message });
  }
});

// ============================================================================
// /teams
// ============================================================================

router.post('/teams', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body;
    if (!body.departmentId || !body.name) {
      res.status(400).json({ success: false, error: 'Department ID and Team name are required' });
      return;
    }

    const department = await prisma.department.findUnique({ where: { id: body.departmentId } });
    if (!department) {
      res.status(404).json({ success: false, error: 'Department not found' });
      return;
    }

    const existingTeam = await prisma.team.findFirst({
      where: { name: body.name.trim(), departmentId: body.departmentId },
    });
    if (existingTeam) {
      res.status(400).json({ success: false, error: 'Team name already exists in this department' });
      return;
    }

    const team = await prisma.team.create({
      data: {
        name: body.name.trim(),
        departmentId: body.departmentId,
        teamLead: body.teamLead || null,
        description: body.description,
        status: body.status || 'Active',
        createdBy: body.createdBy || req.user?.id || '66e2f79f3b8d2e1f1a9d9c33',
        updatedBy: body.updatedBy || req.user?.id || '66e2f79f3b8d2e1f1a9d9c33',
      },
    });
    const populatedTeam = await populateTeam(team);

    await logActivity({
      action: 'created',
      entity: 'Team',
      entityId: team.id,
      description: `Created team: ${team.name} in ${populatedTeam?.departmentId?.departmentName}`,
      performedBy: {
        userId: populatedTeam?.createdBy?.id,
        name: populatedTeam?.createdBy?.name || 'Admin/User',
        email: populatedTeam?.createdBy?.email,
        role: populatedTeam?.createdBy?.role,
      },
      req,
    });

    res.status(201).json({ success: true, message: 'Team created successfully', team: populatedTeam });
  } catch (error) {
    const err = error as Error;
    console.error('Create Team error:', err);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/teams', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;
    const search = String(req.query.search || '');
    const departmentId = req.query.departmentId ? String(req.query.departmentId) : undefined;

    const where: Record<string, any> = {};
    if (search) {
      where.name = { contains: search, mode: 'insensitive' };
    }
    if (departmentId) {
      where.departmentId = departmentId;
    }

    const [rawTeams, total] = await Promise.all([
      prisma.team.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.team.count({ where }),
    ]);

    const teams = await Promise.all(rawTeams.map(populateTeam));
    res.json({
      success: true,
      data: teams,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Get Teams error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/teams', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Team ID is required' });
      return;
    }

    const body = req.body;
    const existingTeam = await prisma.team.findUnique({ where: { id } });
    if (!existingTeam) {
      res.status(404).json({ success: false, error: 'Team not found' });
      return;
    }

    if (body.name) {
      const duplicateTeam = await prisma.team.findFirst({
        where: {
          name: body.name.trim(),
          departmentId: body.departmentId || existingTeam.departmentId,
          id: { not: id },
        },
      });
      if (duplicateTeam) {
        res.status(400).json({ success: false, error: 'Team name already exists in this department' });
        return;
      }
    }

    const updatedRaw = await prisma.team.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.departmentId !== undefined ? { departmentId: body.departmentId } : {}),
        ...(body.teamLead !== undefined ? { teamLead: body.teamLead || null } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.updatedBy !== undefined ? { updatedBy: body.updatedBy } : {}),
      },
    });
    const updatedTeam = await populateTeam(updatedRaw);

    await logActivity({
      action: 'updated',
      entity: 'Team',
      entityId: id,
      description: `Updated team: ${updatedTeam?.name}`,
      performedBy: {
        userId: updatedTeam?.updatedBy?.id,
        name: updatedTeam?.updatedBy?.name || 'Admin/User',
        email: updatedTeam?.updatedBy?.email,
        role: updatedTeam?.updatedBy?.role,
      },
      req,
    });

    res.json({ success: true, message: 'Team updated successfully', team: updatedTeam });
  } catch (error) {
    const err = error as Error;
    console.error('Update Team error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/teams', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = req.query.id ? String(req.query.id) : '';
    if (!id) {
      res.status(400).json({ success: false, error: 'Team ID is required' });
      return;
    }

    const team = await prisma.team.findUnique({ where: { id } });
    if (!team) {
      res.status(404).json({ success: false, error: 'Team not found' });
      return;
    }

    await prisma.team.delete({ where: { id } });
    await logActivity({
      action: 'deleted',
      entity: 'Team',
      entityId: id,
      description: `Deleted team: ${team.name}`,
      req,
    });

    res.json({ success: true, message: 'Team deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Delete Team error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// /template & /template/:id
// ============================================================================

router.get('/template', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const templates = await prisma.template.findMany();
    res.status(200).json({ success: true, data: templates });
  } catch (error) {
    console.error('Get templates error:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
});

router.post('/template', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const templateData = req.body;
    const createdBy = templateData.createdBy || req.user?.id || '6923fc13158ac11b5f1d88e3';

    if (templateData.isDefault) {
      await prisma.template.updateMany({
        where: { createdBy, isDefault: true },
        data: { isDefault: false },
      });
    }

    const template = await prisma.template.create({
      data: {
        name: templateData.name,
        organizationName: templateData.organizationName,
        organizationLogo: templateData.organizationLogo ?? '',
        address: templateData.address,
        contact: templateData.contact,
        isDefault: Boolean(templateData.isDefault),
        salaryType: templateData.salaryType || 'monthly',
        earnings: templateData.earnings ?? [],
        deductions: templateData.deductions ?? [],
        additionalFields: templateData.additionalFields ?? [],
        styling: templateData.styling ?? {},
        isActive: true,
        createdBy,
      },
    });

    const performer = await prisma.user.findUnique({ where: { id: createdBy } });

    await logActivity({
      action: 'created',
      entity: 'Template',
      entityId: template.id,
      description: `Created payslip template: ${template.name}`,
      performedBy: {
        userId: createdBy,
        name: performer?.name || 'Admin/User',
        email: performer?.email,
        role: performer?.role,
      },
      req,
    });

    res.status(201).json(template);
  } catch (error) {
    console.error('Create template error:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
});

router.get('/template/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const template = await prisma.template.findUnique({ where: { id } });
    if (!template) {
      res.status(404).json({ message: 'Template not found' });
      return;
    }
    res.status(200).json(template);
  } catch (error) {
    console.error('Get template error:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
});

router.put('/template/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const updateData = req.body;

    const existing = await prisma.template.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ message: 'Template not found' });
      return;
    }

    const createdBy = updateData.createdBy || existing.createdBy || 'placeholder-user-id';

    if (updateData.isDefault) {
      await prisma.template.updateMany({
        where: { id: { not: id }, createdBy, isDefault: true },
        data: { isDefault: false },
      });
    }

    const allowedFields = [
      'name', 'organizationName', 'organizationLogo', 'address', 'contact',
      'isDefault', 'salaryType', 'earnings', 'deductions', 'additionalFields',
      'styling', 'isActive', 'createdBy',
    ];
    const data: Record<string, any> = {};
    for (const key of allowedFields) {
      if (updateData[key] !== undefined) {
        data[key] = updateData[key];
      }
    }

    const template = await prisma.template.update({ where: { id }, data });
    res.status(200).json(template);
  } catch (error) {
    console.error('Update template error:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
});

router.delete('/template/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const template = await prisma.template.findUnique({ where: { id } });
    if (!template) {
      res.status(404).json({ message: 'Template not found' });
      return;
    }

    if (template.isDefault) {
      const templateCount = await prisma.template.count({ where: { createdBy: template.createdBy } });
      if (templateCount <= 1) {
        res.status(400).json({ message: 'Cannot delete the only template' });
        return;
      }

      const anotherTemplate = await prisma.template.findFirst({
        where: { id: { not: id }, createdBy: template.createdBy },
      });
      if (anotherTemplate) {
        await prisma.template.update({ where: { id: anotherTemplate.id }, data: { isDefault: true } });
      }
    }

    await prisma.template.delete({ where: { id } });
    res.status(200).json({ message: 'Template deleted successfully' });
  } catch (error) {
    console.error('Delete template error:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
});

export default router;
