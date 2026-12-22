import { Router, type Response } from 'express';
import multer from 'multer';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/prisma.js';
import { uploadFileToSupabase } from '../../config/supabaseStorage.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';
import { logActivity } from '../../utils/logger.js';
import { sendEmail } from '../../utils/email/service.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

router.use(authenticate);

// GET /stats
router.get('/stats', authorize(['super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const [totalOrganizations, activeOrganizations, totalUsers, pendingApprovals, totalEmployees] =
      await Promise.all([
        prisma.organization.count(),
        prisma.organization.count({ where: { status: 'Active' } }),
        prisma.user.count({ where: { role: { not: 'super_admin' } } }),
        prisma.user.count({ where: { status: 'pending' } }),
        prisma.employee.count(),
      ]);

    res.json({
      success: true,
      data: { totalOrganizations, activeOrganizations, totalEmployees: totalUsers, pendingApprovals },
      stats: { totalOrganizations, activeOrganizations, totalUsers, pendingApprovals, totalEmployees },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /organizations
router.get('/organizations', authorize(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const skip = (page - 1) * limit;

    const where: Prisma.OrganizationWhereInput = {};
    if (status && status !== 'all') where.status = status;

    if (req.user?.role === 'admin' && req.user.organizationId) {
      where.id = req.user.organizationId;
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [organizations, total] = await Promise.all([
      prisma.organization.findMany({ where, skip, take: limit, orderBy: { createdAt: 'desc' } }),
      prisma.organization.count({ where }),
    ]);

    res.json({
      success: true,
      organizations,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /organizations
router.post(
  '/organizations',
  authorize(['super_admin']),
  upload.single('logo'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { name, email, description, phone, address: addressRaw, memberCount, website, established: establishedRaw, status, createdBy } =
        req.body || {};

      let address: Prisma.InputJsonValue | undefined = undefined;
      if (typeof addressRaw === 'string' && addressRaw.trim()) {
        try {
          address = JSON.parse(addressRaw) as Prisma.InputJsonValue;
        } catch {
          address = addressRaw;
        }
      } else if (addressRaw && typeof addressRaw === 'object') {
        address = addressRaw as Prisma.InputJsonValue;
      }

      const established = establishedRaw ? new Date(String(establishedRaw)) : null;

      const lastOrg = await prisma.organization.findFirst({ orderBy: { createdAt: 'desc' } });
      let newOrgId = 'ORG001';
      if (lastOrg?.orgId) {
        const num = (parseInt(lastOrg.orgId.replace('ORG', ''), 10) || 0) + 1;
        newOrgId = `ORG${String(num).padStart(3, '0')}`;
      }

      let logoUrl: string | null = null;
      if (req.file && req.file.size > 0) {
        const uploaded = await uploadFileToSupabase(req.file.buffer, {
          folder: 'organizations',
          fileName: req.file.originalname || 'org-logo',
          contentType: req.file.mimetype || 'image/png',
        });
        logoUrl = uploaded.url;
      }

      const organization = await prisma.organization.create({
        data: {
          orgId: newOrgId,
          name: String(name || ''),
          email: email ? String(email) : '',
          description: description ? String(description) : null,
          phone: phone ? String(phone) : null,
          address,
          memberCount: Number(memberCount || 0),
          website: website ? String(website) : null,
          established: established && !isNaN(established.getTime()) ? established : null,
          status: status ? String(status) : 'Active',
          logo: logoUrl,
        },
      });

      const performer = createdBy ? await prisma.user.findUnique({ where: { id: String(createdBy) } }) : null;
      await logActivity({
        action: 'created',
        entity: 'Organization',
        entityId: organization.id,
        description: `Created organization: ${name} (${newOrgId})`,
        performedBy: {
          userId: createdBy || req.user?.id,
          name: performer?.name || 'Admin/User',
          email: performer?.email,
          role: performer?.role || req.user?.role,
        },
        details: { email, phone, website },
        req,
      });

      res.status(201).json(organization);
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ error: err.message });
    }
  }
);

// GET /organizations/:id
router.get('/organizations/:id', authorize(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (req.user?.role === 'admin' && req.user.organizationId !== id) {
      res.status(403).json({ error: 'Forbidden: Access denied to this organization' });
      return;
    }

    const organization = await prisma.organization.findUnique({ where: { id } });
    if (!organization) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    res.json(organization);
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// PUT /organizations/:id
router.put(
  '/organizations/:id',
  authorize(['super_admin', 'admin']),
  upload.single('logo'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      if (req.user?.role === 'admin' && req.user.organizationId !== id) {
        res.status(403).json({ error: 'Forbidden: You can only update your own organization' });
        return;
      }

      const existingOrg = await prisma.organization.findUnique({ where: { id } });
      if (!existingOrg) {
        res.status(404).json({ error: 'Organization not found' });
        return;
      }

      const allowedFields = new Set([
        'name',
        'description',
        'email',
        'phone',
        'address',
        'status',
        'website',
        'memberCount',
        'established',
        'linkedinCompanyId',
        'updatedBy',
      ]);

      const updates: Record<string, unknown> = {};
      const body = (req.body || {}) as Record<string, unknown>;
      for (const [key, value] of Object.entries(body)) {
        if (key === 'logo' || !allowedFields.has(key)) continue;
        if (key === 'memberCount') {
          updates.memberCount = Number(value) || 0;
        } else if (key === 'established') {
          updates.established = value ? new Date(String(value)) : null;
        } else if (key === 'address') {
          if (typeof value === 'string' && value.trim()) {
            try {
              updates.address = JSON.parse(value);
            } catch {
              updates.address = value;
            }
          } else {
            updates.address = value || null;
          }
        } else {
          updates[key] = value;
        }
      }

      if (req.file && req.file.size > 0) {
        const uploaded = await uploadFileToSupabase(req.file.buffer, {
          folder: 'organizations',
          fileName: req.file.originalname || 'org-logo',
          contentType: req.file.mimetype || 'image/png',
        });
        updates.logo = uploaded.url;
      }

      const updated = await prisma.organization.update({
        where: { id },
        data: updates as Prisma.OrganizationUpdateInput,
      });

      res.json(updated);
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ error: err.message });
    }
  }
);

// DELETE /organizations/:id
router.delete('/organizations/:id', authorize(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const org = await prisma.organization.findUnique({ where: { id } });
    if (!org) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    await prisma.organization.delete({ where: { id } });
    res.json({ message: 'Organization deleted' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// GET /organization/chart
router.get('/organization/chart', authorize(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    let orgId = typeof req.query.orgId === 'string' ? req.query.orgId : undefined;
    const org = orgId
      ? await prisma.organization.findUnique({ where: { id: orgId } })
      : await prisma.organization.findFirst();

    if (!org) {
      res.status(404).json({ error: orgId ? 'Organization not found' : 'No organizations found' });
      return;
    }
    orgId = org.id;

    const [bus, depts, teams, employees] = await Promise.all([
      prisma.businessUnit.findMany({ where: { organizationId: orgId } }),
      prisma.department.findMany({ where: { organizationId: orgId } }),
      prisma.team.findMany(),
      prisma.employee.findMany({
        where: {
          status: 'Active',
          jobDetails: { path: ['organizationId'], equals: orgId },
        },
        select: {
          id: true,
          employeeId: true,
          personalDetails: true,
          jobDetails: true,
        },
      }),
    ]);

    const headMap = new Map<string, { id: string; personalDetails: unknown }>();
    employees.forEach((e) => headMap.set(e.id, e));
    const missingHeadIds = [...new Set(bus.map((bu) => bu.headOfUnit).filter((id): id is string => Boolean(id && !headMap.has(id))))];
    if (missingHeadIds.length > 0) {
      const extraHeads = await prisma.employee.findMany({
        where: { id: { in: missingHeadIds } },
        select: { id: true, personalDetails: true },
      });
      extraHeads.forEach((e) => headMap.set(e.id, e));
    }

    const empName = (pd: unknown) => {
      const p = (pd || {}) as Record<string, unknown>;
      return `${p.firstName || ''} ${p.lastName || ''}`.trim();
    };

    const tree = {
      name: org.name,
      type: 'organization',
      id: org.id,
      children: [] as Record<string, unknown>[],
    };

    bus.forEach((bu) => {
      const headEmp = bu.headOfUnit ? headMap.get(bu.headOfUnit) : null;
      const buNode = {
        name: bu.name,
        type: 'businessUnit',
        id: bu.id,
        head: headEmp?.personalDetails ? { name: empName(headEmp.personalDetails) } : null,
        children: [] as Record<string, unknown>[],
      };

      const buDepts = depts.filter((d) => d.businessUnitId === bu.id);
      buDepts.forEach((dept) => {
        const deptNode = {
          name: dept.departmentName,
          type: 'department',
          id: dept.id,
          children: [] as Record<string, unknown>[],
        };

        const deptTeams = teams.filter((t) => t.departmentId === dept.id);
        deptTeams.forEach((team) => {
          const teamNode = {
            name: team.name,
            type: 'team',
            id: team.id,
            children: [] as Record<string, unknown>[],
          };

          const teamEmps = employees.filter((e) => ((e.jobDetails || {}) as Record<string, unknown>).teamId === team.id);
          teamEmps.forEach((emp) => {
            const jd = (emp.jobDetails || {}) as Record<string, unknown>;
            teamNode.children.push({
              name: empName(emp.personalDetails),
              type: 'employee',
              id: emp.id,
              designation: jd.designation,
              employeeId: emp.employeeId,
            });
          });

          deptNode.children.push(teamNode);
        });

        const directDeptEmps = employees.filter((e) => {
          const jd = (e.jobDetails || {}) as Record<string, unknown>;
          return jd.departmentId === dept.id && !jd.teamId;
        });
        directDeptEmps.forEach((emp) => {
          const jd = (emp.jobDetails || {}) as Record<string, unknown>;
          deptNode.children.push({
            name: empName(emp.personalDetails),
            type: 'employee',
            id: emp.id,
            designation: jd.designation,
            employeeId: emp.employeeId,
          });
        });

        buNode.children.push(deptNode);
      });

      const directBuEmps = employees.filter((e) => {
        const jd = (e.jobDetails || {}) as Record<string, unknown>;
        return jd.businessUnitId === bu.id && !jd.departmentId;
      });
      directBuEmps.forEach((emp) => {
        const jd = (emp.jobDetails || {}) as Record<string, unknown>;
        buNode.children.push({
          name: empName(emp.personalDetails),
          type: 'employee',
          id: emp.id,
          designation: jd.designation,
          employeeId: emp.employeeId,
        });
      });

      tree.children.push(buNode);
    });

    const directDepts = depts.filter((d) => !d.businessUnitId);
    directDepts.forEach((dept) => {
      tree.children.push({
        name: dept.departmentName,
        type: 'Department',
        id: dept.id,
        children: [],
      });
    });

    res.json({ data: [tree] });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ error: err.message });
  }
});

// GET /approvals & /approvals/pending-requests
const getPendingApprovals = async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const pendingUsers = await prisma.user.findMany({
      where: { status: 'pending' },
      omit: { password: true },
      orderBy: { createdAt: 'desc' },
    });
    res.json({
      success: true,
      count: pendingUsers.length,
      requests: pendingUsers,
      pendingUsers,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
};

router.get('/approvals', authorize(['super_admin']), getPendingApprovals);
router.get('/approvals/pending-requests', authorize(['super_admin']), getPendingApprovals);

// POST /approvals/approve-request
router.post('/approvals/approve-request', authorize(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { userId, action } = req.body || {};
    if (!userId || !action) {
      res.status(400).json({ message: 'User ID and action are required' });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: String(userId) } });
    if (!user) {
      res.status(404).json({ message: 'User not found' });
      return;
    }

    if (action === 'reject') {
      await prisma.user.update({
        where: { id: user.id },
        data: { status: 'rejected', isActive: false },
      });
      res.json({ success: true, message: 'Request rejected' });
      return;
    }

    if (action === 'approve') {
      const lastOrg = await prisma.organization.findFirst({ orderBy: { createdAt: 'desc' } });
      let newOrgId = 'ORG001';
      if (lastOrg?.orgId) {
        const lastNum = parseInt(lastOrg.orgId.replace(/\D/g, ''), 10) || 0;
        newOrgId = `ORG${String(lastNum + 1).padStart(3, '0')}`;
      }

      const organization = await prisma.organization.create({
        data: {
          orgId: newOrgId,
          name: user.companyName || `${user.name}'s Organization`,
          email: user.email,
          phone: user.phone || '',
          status: 'Active',
          createdBy: user.id,
        },
      });

      await prisma.user.update({
        where: { id: user.id },
        data: {
          organizationId: organization.id,
          isActive: true,
          status: 'active',
        },
      });

      await logActivity({
        action: 'approved_registration',
        entity: 'User',
        entityId: user.id,
        description: `Super Admin approved registration for ${user.name} (${user.companyName})`,
        performedBy: { userId: req.user?.id, name: 'Super Admin', role: 'super_admin' },
        req,
      });

      res.json({
        success: true,
        message: 'Request approved and Organization created!',
        organization: {
          id: organization.id,
          orgId: organization.orgId,
          name: organization.name,
        },
      });
      return;
    }

    res.status(400).json({ message: 'Invalid action' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ message: `Server error: ${err.message}` });
  }
});

// GET /demo-requests
router.get('/demo-requests', authorize(['super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const requests = await prisma.demoRequest.findMany({ orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: requests });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /demo-requests (resend demo credentials)
router.post('/demo-requests', authorize(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.body || {};
    if (!id) {
      res.status(400).json({ success: false, message: 'Demo Request ID is required' });
      return;
    }

    const demoRequest = await prisma.demoRequest.findUnique({ where: { id: String(id) } });
    if (!demoRequest) {
      res.status(404).json({ success: false, message: 'Demo request not found' });
      return;
    }

    const { name, email, loginPassword } = demoRequest;
    if (!loginPassword) {
      res.status(400).json({ success: false, message: 'No credentials recorded for this request' });
      return;
    }

    const emailHtml = `
      <div style="font-family: 'Plus Jakarta Sans', -apple-system, sans-serif; background-color: #f8fafc; padding: 40px 20px; color: #0f172a; max-width: 600px; margin: 0 auto; border-radius: 16px; border: 1px solid #e2e8f0;">
        <div style="background-color: #ffffff; padding: 32px; border-radius: 12px;">
          <h2 style="font-size: 20px; font-weight: 700; margin-top: 0;">Hello ${name},</h2>
          <p style="font-size: 15px; color: #475569;">Here are your login credentials for the <strong>EverPeople</strong> sandbox environment as requested.</p>
          <div style="background: #eff6ff; padding: 24px; border-radius: 10px; border: 1px solid #bfdbfe; margin: 20px 0;">
            <p style="margin: 0 0 8px 0;"><strong>LOGIN EMAIL:</strong> <code>${email}</code></p>
            <p style="margin: 0;"><strong>TEMPORARY PASSWORD:</strong> <code>${loginPassword}</code></p>
          </div>
          <p style="font-size: 13px; color: #64748b;">This trial sandbox environment is active for <strong>14 days</strong> from the initial request date.</p>
        </div>
      </div>
    `;

    const emailResult = await sendEmail({
      to: email,
      subject: 'Your EverPeople Sandbox Access Credentials (Resend)',
      html: emailHtml,
    });

    if (emailResult.success) {
      await prisma.demoRequest.update({
        where: { id: String(id) },
        data: { status: 'credentials_sent', error: null },
      });
      res.json({ success: true, message: 'Credentials resent successfully!' });
    } else {
      await prisma.demoRequest.update({
        where: { id: String(id) },
        data: { status: 'failed', error: emailResult.error || 'Email delivery failed during resend' },
      });
      res.status(500).json({ success: false, message: `Resend failed: ${emailResult.error}` });
    }
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /demo-requests
router.delete('/demo-requests', authorize(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!id) {
      res.status(400).json({ success: false, message: 'Demo Request ID is required' });
      return;
    }

    const demoRequest = await prisma.demoRequest.findUnique({ where: { id } });
    if (!demoRequest) {
      res.status(404).json({ success: false, message: 'Demo request not found' });
      return;
    }

    if (demoRequest.loginEmail) {
      await prisma.user.updateMany({
        where: { email: demoRequest.loginEmail.toLowerCase() },
        data: { isActive: false, status: 'suspended', sessionToken: null },
      });
    }

    await prisma.demoRequest.delete({ where: { id } });
    res.json({
      success: true,
      message: 'Demo request deleted and user account deactivated successfully.',
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /logs
router.get('/logs', authorize(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const action = typeof req.query.action === 'string' ? req.query.action : undefined;
    const entity = typeof req.query.entity === 'string' ? req.query.entity : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined;
    const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined;
    const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'newest';
    const skip = (page - 1) * limit;

    const where: Prisma.ActivityLogWhereInput = {};
    if (action && action !== 'all') where.action = action;
    if (entity) where.entity = entity;

    if (search) {
      where.OR = [
        { description: { contains: search, mode: 'insensitive' } },
        { performedBy: { path: ['name'], string_contains: search } },
        { performedBy: { path: ['email'], string_contains: search } },
        { entityId: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) where.createdAt.gte = new Date(dateFrom);
      if (dateTo) {
        const endDay = new Date(dateTo);
        endDay.setHours(23, 59, 59, 999);
        where.createdAt.lte = endDay;
      }
    }

    const orderBy: Prisma.ActivityLogOrderByWithRelationInput =
      sortBy === 'oldest' ? { createdAt: 'asc' } : { createdAt: 'desc' };

    const [logs, total] = await Promise.all([
      prisma.activityLog.findMany({ where, orderBy, skip, take: limit }),
      prisma.activityLog.count({ where }),
    ]);

    res.json({
      success: true,
      logs,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
