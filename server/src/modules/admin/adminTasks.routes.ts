import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { logActivity } from '../../utils/logger.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

// ============================================================================
// Helpers
// ============================================================================

function transformTaskListItem(task: any) {
  let displayName = 'Unassigned';
  if (task.assignedTo) {
    if (task.assignedTo.personalDetails) {
      const { firstName = '', lastName = '' } = task.assignedTo.personalDetails;
      displayName = `${firstName} ${lastName}`.trim() || task.assignedTo.name || 'Unknown';
    } else {
      displayName = task.assignedTo.name || 'Unknown';
    }
  }
  return {
    ...task,
    assignedTo: task.assignedTo ? { ...task.assignedTo, name: displayName } : null,
  };
}

async function populateTasks(tasks: any[]) {
  if (!tasks.length) return [];
  const empIds = new Set<string>();
  const userIds = new Set<string>();
  const projectIds = new Set<string>();
  const depIds = new Set<string>();

  for (const t of tasks) {
    if (t.assignedTo) empIds.add(t.assignedTo);
    if (t.assignedBy) userIds.add(t.assignedBy);
    if (t.project) projectIds.add(t.project);
    if (Array.isArray(t.dependencies)) t.dependencies.forEach((d: string) => d && depIds.add(d));
    if (Array.isArray(t.comments)) {
      t.comments.forEach((c: any) => {
        if (typeof c?.user === 'string') {
          userIds.add(c.user);
          empIds.add(c.user);
        }
      });
    }
  }

  const [employees, users, projects, deps] = await Promise.all([
    empIds.size ? prisma.employee.findMany({ where: { id: { in: [...empIds] } }, select: { id: true, personalDetails: true } }) : [],
    userIds.size ? prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true, email: true } }) : [],
    projectIds.size ? prisma.project.findMany({ where: { id: { in: [...projectIds] } }, select: { id: true, name: true, prefix: true } }) : [],
    depIds.size ? prisma.task.findMany({ where: { id: { in: [...depIds] } } }) : [],
  ]);

  const empMap = new Map(
    employees.map((e) => {
      const pd = e.personalDetails as Record<string, any> | undefined;
      return [e.id, { _id: e.id, id: e.id, personalDetails: e.personalDetails, email: pd?.email }];
    })
  );
  const userMap = new Map(users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name, email: u.email }]));
  const projectMap = new Map(projects.map((p) => [p.id, { _id: p.id, id: p.id, name: p.name, prefix: p.prefix }]));
  const depMap = new Map(deps.map((d) => [d.id, d]));

  return tasks.map((t) => ({
    ...t,
    assignedTo: t.assignedTo ? empMap.get(t.assignedTo) || userMap.get(t.assignedTo) || t.assignedTo : null,
    assignedBy: t.assignedBy ? userMap.get(t.assignedBy) || empMap.get(t.assignedBy) || t.assignedBy : null,
    project: t.project ? projectMap.get(t.project) || t.project : null,
    dependencies: Array.isArray(t.dependencies) ? t.dependencies.map((d: string) => depMap.get(d) || d) : [],
    comments: Array.isArray(t.comments)
      ? t.comments.map((c: any) => ({
          ...c,
          user: typeof c?.user === 'string' ? userMap.get(c.user) || empMap.get(c.user) || c.user : c?.user,
        }))
      : [],
  }));
}

async function populateSingleTask(task: any) {
  if (!task) return null;

  const [assignedToEmp, assignedToUser, assignedByUser, assignedByEmp, depTasks] = await Promise.all([
    task.assignedTo ? prisma.employee.findUnique({ where: { id: task.assignedTo }, select: { id: true, personalDetails: true } }) : null,
    task.assignedTo ? prisma.user.findUnique({ where: { id: task.assignedTo }, select: { id: true, name: true, email: true } }) : null,
    task.assignedBy ? prisma.user.findUnique({ where: { id: task.assignedBy }, select: { id: true, name: true } }) : null,
    task.assignedBy ? prisma.employee.findUnique({ where: { id: task.assignedBy }, select: { id: true, personalDetails: true } }) : null,
    Array.isArray(task.dependencies) && task.dependencies.length
      ? prisma.task.findMany({ where: { id: { in: task.dependencies } }, select: { id: true, title: true } })
      : [],
  ]);

  const assignee = assignedToEmp
    ? {
        _id: assignedToEmp.id,
        id: assignedToEmp.id,
        personalDetails: assignedToEmp.personalDetails,
        email: (assignedToEmp.personalDetails as any)?.email,
      }
    : assignedToUser
    ? { _id: assignedToUser.id, id: assignedToUser.id, name: assignedToUser.name, email: assignedToUser.email }
    : task.assignedTo;

  const assigner = assignedByUser
    ? { _id: assignedByUser.id, id: assignedByUser.id, name: assignedByUser.name }
    : assignedByEmp
    ? {
        _id: assignedByEmp.id,
        id: assignedByEmp.id,
        name: `${(assignedByEmp.personalDetails as any)?.firstName || ''} ${(assignedByEmp.personalDetails as any)?.lastName || ''}`.trim(),
      }
    : task.assignedBy;

  return {
    ...task,
    assignedTo: assignee,
    assignedBy: assigner,
    dependencies: depTasks.length ? depTasks.map((d) => ({ _id: d.id, id: d.id, title: d.title })) : task.dependencies || [],
  };
}

function transformSingleTask(task: any) {
  if (!task) return null;
  const getAssigneeName = (assignedTo: any) => {
    if (!assignedTo) return 'Unassigned';
    if (assignedTo.personalDetails) {
      const { firstName = '', lastName = '' } = assignedTo.personalDetails;
      return `${firstName} ${lastName}`.trim() || 'Unknown Employee';
    }
    return assignedTo.name || 'Unknown User';
  };

  return {
    ...task,
    _id: task.id,
    dueDate: task.dueDate ? new Date(task.dueDate).toISOString() : null,
    startDate: task.startDate ? new Date(task.startDate).toISOString() : null,
    createdAt: task.createdAt ? new Date(task.createdAt).toISOString() : null,
    updatedAt: task.updatedAt ? new Date(task.updatedAt).toISOString() : null,
    completedAt: task.completedAt ? new Date(task.completedAt).toISOString() : null,
    assignedTo: task.assignedTo
      ? task.assignedTo._id
        ? { _id: task.assignedTo._id, name: getAssigneeName(task.assignedTo), email: task.assignedTo.email, personalDetails: task.assignedTo.personalDetails }
        : task.assignedTo
      : null,
    assignedBy: task.assignedBy ? (task.assignedBy._id ? { _id: task.assignedBy._id, name: task.assignedBy.name } : task.assignedBy) : null,
    dependencies: task.dependencies ? task.dependencies.map((dep: any) => (dep._id ? dep._id : dep)) : [],
  };
}

async function populateCommentUsers(comments: any[]) {
  if (!Array.isArray(comments) || !comments.length) return [];
  const userIds = [...new Set(comments.map((c) => (typeof c?.user === 'string' ? c.user : null)).filter(Boolean))] as string[];
  if (!userIds.length) return comments;

  const [users, employees] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } }),
    prisma.employee.findMany({ where: { id: { in: userIds } }, select: { id: true, personalDetails: true } }),
  ]);

  const userMap = new Map(users.map((u) => [u.id, { _id: u.id, id: u.id, name: u.name, email: u.email }]));
  const empMap = new Map(
    employees.map((e) => [e.id, { _id: e.id, id: e.id, personalDetails: e.personalDetails, email: (e.personalDetails as any)?.email }])
  );

  return comments.map((c) => ({
    ...c,
    user: typeof c?.user === 'string' ? userMap.get(c.user) || empMap.get(c.user) || c.user : c?.user,
  }));
}

async function populateProjects(projects: any[]) {
  if (!projects.length) return [];
  const empIds = new Set<string>();
  for (const p of projects) {
    if (p.projectManager) empIds.add(p.projectManager);
    if (Array.isArray(p.members)) p.members.forEach((id: string) => id && empIds.add(id));
    if (Array.isArray(p.leads)) p.leads.forEach((id: string) => id && empIds.add(id));
  }

  const employees = empIds.size
    ? await prisma.employee.findMany({ where: { id: { in: [...empIds] } }, select: { id: true, personalDetails: true } })
    : [];
  const empMap = new Map(
    employees.map((e) => {
      const pd = e.personalDetails as Record<string, any> | undefined;
      return [e.id, { _id: e.id, id: e.id, personalDetails: { firstName: pd?.firstName, lastName: pd?.lastName } }];
    })
  );

  return projects.map((p) => ({
    ...p,
    projectManager: p.projectManager ? empMap.get(p.projectManager) || p.projectManager : null,
    members: Array.isArray(p.members) ? p.members.map((m: string) => empMap.get(m) || m) : [],
    leads: Array.isArray(p.leads) ? p.leads.map((l: string) => empMap.get(l) || l) : [],
  }));
}

// ============================================================================
// Static sub-routes BEFORE /:id
// ============================================================================

router.post('/bulk-reorder', authorize(['admin', 'super_admin', 'employee', 'supervisor']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { tasks } = req.body;
    if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
      res.status(400).json({ success: false, error: 'Tasks array is required' });
      return;
    }

    await prisma.$transaction(
      tasks.map((t: any) =>
        prisma.task.updateMany({
          where: {
            id: t._id || t.id,
            ...(authUser.organizationId ? { organizationId: authUser.organizationId } : {}),
          },
          data: { status: t.status, boardOrder: Number(t.boardOrder) },
        })
      )
    );

    res.json({ success: true, message: `Updated ${tasks.length} tasks` });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/projects', authorize(['admin', 'super_admin', 'employee', 'supervisor']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const status = req.query.status ? String(req.query.status) : undefined;
    const memberId = req.query.memberId ? String(req.query.memberId) : undefined;

    const andConditions: any[] = [];
    if (authUser.organizationId) andConditions.push({ organizationId: authUser.organizationId });
    if (authUser.role === 'employee' || authUser.role === 'supervisor') {
      andConditions.push({
        OR: [{ members: { has: authUser.id } }, { projectManager: authUser.id }, { leads: { has: authUser.id } }],
      });
    }
    if (status) andConditions.push({ status });
    if (memberId) andConditions.push({ members: { has: memberId } });

    const where = andConditions.length ? { AND: andConditions } : {};
    const rawProjects = await prisma.project.findMany({ where, orderBy: { createdAt: 'desc' } });
    const projects = await populateProjects(rawProjects);

    res.json({ success: true, projects });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/projects', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;
    const orgId = authUser.role === 'admin' && authUser.organizationId ? authUser.organizationId : body.organizationId;

    const project = await prisma.project.create({
      data: {
        organizationId: orgId,
        name: body.name,
        client: body.client,
        description: body.description ?? null,
        projectManager: body.projectManager,
        members: Array.isArray(body.members) ? body.members : [],
        leads: Array.isArray(body.leads) ? body.leads : [],
        startDate: body.startDate ? new Date(body.startDate) : new Date(),
        endDate: body.endDate ? new Date(body.endDate) : null,
        status: body.status || 'Active',
        budget: body.budget != null ? Number(body.budget) : 0,
        currency: body.currency || 'INR',
        isInternal: Boolean(body.isInternal),
        billingType: body.billingType || 'Fixed',
        isBillable: body.isBillable !== undefined ? Boolean(body.isBillable) : true,
        boardColumns: Array.isArray(body.boardColumns) ? body.boardColumns : ['Pending', 'In Progress', 'Completed', 'Blocked'],
        prefix: body.prefix || 'PROJ',
        taskCounter: body.taskCounter != null ? Number(body.taskCounter) : 0,
      },
    });

    await logActivity({
      action: 'created',
      entity: 'Project',
      entityId: project.id,
      description: `Created project: ${project.name}`,
      details: project as unknown as Record<string, unknown>,
      req,
    });

    res.status(201).json({ success: true, project });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/projects/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawProject = await prisma.project.findUnique({ where: { id } });
    if (!rawProject) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    const [tasks, timeEntries] = await Promise.all([
      prisma.task.findMany({ where: { project: id } }),
      prisma.timesheetEntry.findMany({ where: { project: id } }),
    ]);

    const empIds = new Set<string>();
    if (rawProject.projectManager) empIds.add(rawProject.projectManager);
    if (Array.isArray(rawProject.members)) rawProject.members.forEach((m) => m && empIds.add(m));
    if (Array.isArray(rawProject.leads)) rawProject.leads.forEach((l) => l && empIds.add(l));
    timeEntries.forEach((e) => e.employee && empIds.add(e.employee));

    const employees = empIds.size
      ? await prisma.employee.findMany({ where: { id: { in: [...empIds] } }, select: { id: true, personalDetails: true } })
      : [];
    const empMap = new Map(
      employees.map((e) => {
        const pd = e.personalDetails as Record<string, any> | undefined;
        return [e.id, { _id: e.id, id: e.id, personalDetails: { firstName: pd?.firstName, lastName: pd?.lastName } }];
      })
    );

    const project = {
      ...rawProject,
      projectManager: rawProject.projectManager ? empMap.get(rawProject.projectManager) || rawProject.projectManager : null,
      members: Array.isArray(rawProject.members) ? rawProject.members.map((m) => empMap.get(m) || m) : [],
      leads: Array.isArray(rawProject.leads) ? rawProject.leads.map((l) => empMap.get(l) || l) : [],
    };

    const memberStats: Record<string, { name: string; hours: number }> = {};
    timeEntries.forEach((entry) => {
      const emp = entry.employee ? empMap.get(entry.employee) : null;
      if (!emp) return;
      if (!memberStats[emp.id]) {
        memberStats[emp.id] = {
          name: `${emp.personalDetails?.firstName || ''} ${emp.personalDetails?.lastName || ''}`.trim(),
          hours: 0,
        };
      }
      memberStats[emp.id].hours += entry.hours || 0;
    });

    const stats = {
      totalTasks: tasks.length,
      completedTasks: tasks.filter((t) => t.status === 'Completed').length,
      pendingTasks: tasks.filter((t) => t.status === 'Pending').length,
      inProgressTasks: tasks.filter((t) => t.status === 'In Progress').length,
      totalEstimatedHours: tasks.reduce((acc, t) => acc + (t.estimatedHours || 0), 0),
      overallProgress: tasks.length > 0 ? Math.round(tasks.reduce((acc, t) => acc + (t.progress || 0), 0) / tasks.length) : 0,
      totalLoggedHours: timeEntries.reduce((acc, e) => acc + (e.hours || 0), 0),
      memberAggregation: Object.values(memberStats),
    };

    res.json({ success: true, project, stats });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/projects/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const body = req.body;

    const existingProject = await prisma.project.findUnique({ where: { id } });
    if (!existingProject) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    const isManager = existingProject.projectManager === authUser.id;
    const isAdmin = ['admin', 'super_admin'].includes(authUser.role);
    if (!isAdmin && !isManager) {
      res.status(403).json({ success: false, error: 'Unauthorized: Only Admins or Project Managers can edit this project' });
      return;
    }

    const updateData: Record<string, any> = {};
    for (const key of [
      'name', 'client', 'description', 'projectManager', 'members', 'leads',
      'status', 'currency', 'isInternal', 'billingType', 'isBillable',
      'boardColumns', 'prefix',
    ]) {
      if (body[key] !== undefined) updateData[key] = body[key];
    }
    if (body.startDate !== undefined) updateData.startDate = new Date(body.startDate);
    if (body.endDate !== undefined) updateData.endDate = body.endDate ? new Date(body.endDate) : null;
    if (body.budget !== undefined) updateData.budget = Number(body.budget);
    if (body.taskCounter !== undefined) updateData.taskCounter = Number(body.taskCounter);

    const project = await prisma.project.update({ where: { id }, data: updateData });
    await logActivity({
      action: 'updated',
      entity: 'Project',
      entityId: project.id,
      description: `Updated project: ${project.name}`,
      details: body,
      req,
    });

    res.json({ success: true, project });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/projects/:id', authorize(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.project.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Project not found' });
      return;
    }

    const project = await prisma.project.delete({ where: { id } });
    await logActivity({
      action: 'deleted',
      entity: 'Project',
      entityId: project.id,
      description: `Deleted project: ${project.name}`,
      req,
    });

    res.json({ success: true, message: 'Project deleted' });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/timesheets', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const employeeId = req.query.employeeId ? String(req.query.employeeId) : undefined;
    const weekStartDate = req.query.weekStartDate ? String(req.query.weekStartDate) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;

    const where: Record<string, any> = {};
    if (authUser.organizationId) where.organizationId = authUser.organizationId;
    if (employeeId) where.employee = employeeId;
    if (weekStartDate) where.weekStartDate = new Date(weekStartDate);
    if (status) where.status = status;

    const rawTimesheets = await prisma.timesheet.findMany({ where, orderBy: { weekStartDate: 'desc' } });
    const empIds = [...new Set(rawTimesheets.map((t) => t.employee).filter(Boolean))] as string[];
    const employees = empIds.length
      ? await prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, personalDetails: true } })
      : [];
    const empMap = new Map(
      employees.map((e) => {
        const pd = e.personalDetails as Record<string, any> | undefined;
        return [e.id, { _id: e.id, id: e.id, personalDetails: { firstName: pd?.firstName, lastName: pd?.lastName } }];
      })
    );

    const timesheets = rawTimesheets.map((ts) => ({
      ...ts,
      employee: ts.employee ? empMap.get(ts.employee) || ts.employee : null,
    }));

    if (employeeId && weekStartDate && timesheets.length > 0) {
      const rawEntries = await prisma.timesheetEntry.findMany({ where: { timesheet: timesheets[0].id } });
      const projIds = [...new Set(rawEntries.map((e) => e.project).filter(Boolean))] as string[];
      const taskIds = [...new Set(rawEntries.map((e) => e.task).filter(Boolean))] as string[];

      const [projects, tasks] = await Promise.all([
        projIds.length ? prisma.project.findMany({ where: { id: { in: projIds } }, select: { id: true, name: true } }) : [],
        taskIds.length ? prisma.task.findMany({ where: { id: { in: taskIds } }, select: { id: true, title: true } }) : [],
      ]);

      const projMap = new Map(projects.map((p) => [p.id, { _id: p.id, id: p.id, name: p.name }]));
      const taskMap = new Map(tasks.map((t) => [t.id, { _id: t.id, id: t.id, title: t.title }]));

      const entries = rawEntries.map((e) => ({
        ...e,
        project: e.project ? projMap.get(e.project) || e.project : null,
        task: e.task ? taskMap.get(e.task) || e.task : null,
      }));

      res.json({ success: true, timesheet: timesheets[0], entries });
      return;
    }

    res.json({ success: true, timesheets });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/timesheets', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { employee, weekStartDate, entries, status = 'Draft' } = req.body;

    if (!employee || !weekStartDate) {
      res.status(400).json({ success: false, error: 'Employee and weekStartDate are required' });
      return;
    }

    const parsedWeekStart = new Date(weekStartDate);
    let timesheet = await prisma.timesheet.findUnique({
      where: { employee_weekStartDate: { employee, weekStartDate: parsedWeekStart } },
    });

    if (timesheet && timesheet.status === 'Approved') {
      res.status(400).json({ success: false, error: 'Cannot edit an approved timesheet' });
      return;
    }

    const totalHours = Array.isArray(entries)
      ? entries.reduce((acc: number, entry: any) => acc + (parseFloat(entry.hours) || 0), 0)
      : timesheet?.totalHours ?? 0;

    if (!timesheet) {
      timesheet = await prisma.timesheet.create({
        data: {
          employee,
          weekStartDate: parsedWeekStart,
          organizationId: authUser.organizationId || '',
          status,
          totalHours,
          submittedAt: status === 'Submitted' ? new Date() : null,
        },
      });
    } else {
      timesheet = await prisma.timesheet.update({
        where: { id: timesheet.id },
        data: {
          status,
          ...(Array.isArray(entries) ? { totalHours } : {}),
          ...(status === 'Submitted' ? { submittedAt: new Date() } : {}),
        },
      });
    }

    if (entries && Array.isArray(entries)) {
      await prisma.timesheetEntry.deleteMany({ where: { timesheet: timesheet.id } });
      if (entries.length > 0) {
        await prisma.timesheetEntry.createMany({
          data: entries.map((entry: any) => ({
            timesheet: timesheet!.id,
            employee,
            project: entry.project,
            task: entry.task && entry.task !== '' ? entry.task : null,
            date: entry.date ? new Date(entry.date) : parsedWeekStart,
            hours: parseFloat(entry.hours) || 0,
            description: entry.description ?? null,
            isBillable: entry.isBillable !== undefined ? Boolean(entry.isBillable) : true,
          })),
        });
      }
    }

    await logActivity({
      action: status === 'Submitted' ? 'submitted' : 'saved',
      entity: 'Timesheet',
      entityId: timesheet.id,
      description: `${status === 'Submitted' ? 'Submitted' : 'Saved Draft'} timesheet for week starting ${weekStartDate}`,
      req,
    });

    res.json({ success: true, timesheet });
  } catch (error) {
    const err = error as Error;
    console.error('Timesheet POST Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/timesheets/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const authUser = req.user!;

    const rawTimesheet = await prisma.timesheet.findFirst({
      where: { id, ...(authUser.organizationId ? { organizationId: authUser.organizationId } : {}) },
    });
    if (!rawTimesheet) {
      res.status(404).json({ success: false, error: 'Timesheet not found' });
      return;
    }

    const emp = rawTimesheet.employee
      ? await prisma.employee.findUnique({ where: { id: rawTimesheet.employee }, select: { id: true, personalDetails: true, employeeId: true } })
      : null;
    const pd = emp?.personalDetails as Record<string, any> | undefined;

    res.json({
      success: true,
      timesheet: {
        ...rawTimesheet,
        employee: emp
          ? { _id: emp.id, id: emp.id, employeeId: emp.employeeId, personalDetails: { firstName: pd?.firstName, lastName: pd?.lastName } }
          : rawTimesheet.employee,
      },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/timesheets/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const authUser = req.user!;
    const { status, adminNotes, approvedBy } = req.body;

    const existing = await prisma.timesheet.findFirst({
      where: { id, ...(authUser.organizationId ? { organizationId: authUser.organizationId } : {}) },
    });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Timesheet not found' });
      return;
    }

    const updateData: Record<string, any> = {};
    if (status) updateData.status = status;
    if (adminNotes !== undefined) updateData.adminNotes = adminNotes;
    if (status === 'Approved') {
      updateData.approvedBy = approvedBy;
      updateData.approvedAt = new Date();
    }

    const timesheet = await prisma.timesheet.update({ where: { id: existing.id }, data: updateData });
    await logActivity({
      action: (status || timesheet.status).toLowerCase(),
      entity: 'Timesheet',
      entityId: timesheet.id,
      description: `${status || timesheet.status} timesheet for week starting ${timesheet.weekStartDate}`,
      req,
    });

    res.json({ success: true, timesheet });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/utilization', authorize(['admin', 'super_admin', 'supervisor']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;

    if (!startDate || !endDate) {
      res.status(400).json({ success: false, error: 'startDate and endDate are required' });
      return;
    }

    const [entries, employees] = await Promise.all([
      prisma.timesheetEntry.findMany({
        where: { date: { gte: new Date(startDate), lte: new Date(endDate) } },
        select: { employee: true, hours: true, date: true },
      }),
      prisma.employee.findMany({
        where: {
          ...(authUser.organizationId ? { jobDetails: { path: ['organizationId'], equals: authUser.organizationId } } : {}),
          status: 'Active',
        },
        select: { id: true, personalDetails: true, employeeId: true },
      }),
    ]);

    const utilizationMap = new Map<string, { totalHours: number; daysSet: Set<string> }>();
    for (const entry of entries) {
      if (!utilizationMap.has(entry.employee)) {
        utilizationMap.set(entry.employee, { totalHours: 0, daysSet: new Set() });
      }
      const rec = utilizationMap.get(entry.employee)!;
      rec.totalHours += entry.hours || 0;
      if (entry.date) rec.daysSet.add(new Date(entry.date).toISOString().slice(0, 10));
    }

    const dateDiff = (new Date(endDate).getTime() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24) + 1;
    const expectedHours = dateDiff * 8;

    const report = employees.map((emp) => {
      const utilization = utilizationMap.get(emp.id);
      const totalHours = utilization ? utilization.totalHours : 0;
      const daysCount = utilization ? utilization.daysSet.size : 0;
      const pd = (emp.personalDetails || {}) as Record<string, any>;

      return {
        employeeId: emp.id,
        name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim(),
        empCode: emp.employeeId,
        totalHours,
        utilizationPercentage: expectedHours > 0 ? Math.round((totalHours / expectedHours) * 100) : 0,
        daysWorked: daysCount,
      };
    });

    report.sort((a, b) => b.utilizationPercentage - a.utilizationPercentage);

    res.json({
      success: true,
      report,
      summary: {
        totalEmployees: employees.length,
        averageUtilization: report.length > 0 ? Math.round(report.reduce((acc, curr) => acc + curr.utilizationPercentage, 0) / report.length) : 0,
      },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Utilization API Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// Root / & /:id & /:id/comments
// ============================================================================

router.get('/', authorize(['admin', 'super_admin', 'employee', 'supervisor']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const projectId = req.query.project ? String(req.query.project) : undefined;
    const viewMode = req.query.view ? String(req.query.view) : undefined;
    const assignee = req.query.assignee ? String(req.query.assignee) : undefined;
    const priority = req.query.priority ? String(req.query.priority) : undefined;
    const search = req.query.search ? String(req.query.search) : undefined;

    const andConditions: any[] = [];
    if (authUser.organizationId) andConditions.push({ organizationId: authUser.organizationId });
    if (authUser.role === 'employee') {
      andConditions.push({ OR: [{ assignedTo: authUser.id }, { assignedBy: authUser.id }] });
    }
    if (projectId) andConditions.push({ project: projectId });
    if (assignee) andConditions.push({ assignedTo: assignee });
    if (priority && priority !== 'all') andConditions.push({ priority });
    if (search) {
      andConditions.push({
        OR: [{ title: { contains: search, mode: 'insensitive' } }, { description: { contains: search, mode: 'insensitive' } }],
      });
    }

    const where = andConditions.length ? { AND: andConditions } : {};
    const rawTasks = await prisma.task.findMany({ where, orderBy: [{ boardOrder: 'asc' }, { createdAt: 'desc' }] });
    const tasks = await populateTasks(rawTasks);

    if (viewMode === 'board') {
      const transformedTasks = tasks.map(transformTaskListItem);
      const grouped = transformedTasks.reduce((acc: Record<string, any[]>, task) => {
        const status = task.status || 'Pending';
        if (!acc[status]) acc[status] = [];
        acc[status].push(task);
        return acc;
      }, {});
      res.status(200).json({ success: true, data: tasks, board: grouped, count: tasks.length });
      return;
    }

    const transformedTasks = tasks.map(transformTaskListItem);
    res.status(200).json({ success: true, data: transformedTasks, count: transformedTasks.length });
  } catch (error) {
    const err = error as Error;
    console.error('Error in tasks API:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/', authorize(['admin', 'super_admin', 'employee', 'supervisor']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const { _id, assignedBy: _ignoredAssignedBy, ...cleanBody } = req.body;
    const orgId = authUser.organizationId || cleanBody.organizationId;

    const newTask = await prisma.task.create({
      data: {
        organizationId: orgId,
        title: cleanBody.title,
        description: cleanBody.description || '',
        assignedTo: cleanBody.assignedTo || null,
        assignedBy: authUser.id,
        assignedByModel: 'User',
        status: cleanBody.status || 'Pending',
        priority: cleanBody.priority || 'Medium',
        dueDate: cleanBody.dueDate ? new Date(cleanBody.dueDate) : new Date(),
        startDate: cleanBody.startDate ? new Date(cleanBody.startDate) : new Date(),
        completedAt: cleanBody.completedAt ? new Date(cleanBody.completedAt) : null,
        estimatedHours: cleanBody.estimatedHours != null ? Number(cleanBody.estimatedHours) : null,
        actualHours: cleanBody.actualHours != null ? Number(cleanBody.actualHours) : null,
        progress: cleanBody.progress != null ? Number(cleanBody.progress) : 0,
        progressComments: cleanBody.progressComments ?? [],
        tags: Array.isArray(cleanBody.tags) ? cleanBody.tags : [],
        category: cleanBody.category || 'Other',
        project: cleanBody.project || null,
        dependencies: Array.isArray(cleanBody.dependencies) ? cleanBody.dependencies : [],
        boardOrder: cleanBody.boardOrder != null ? Number(cleanBody.boardOrder) : 0,
        labels: cleanBody.labels ?? [],
        sprintLabel: cleanBody.sprintLabel ?? null,
        subTasks: cleanBody.subTasks ?? [],
        comments: cleanBody.comments ?? [],
        attachments: cleanBody.attachments ?? [],
        isRecurring: Boolean(cleanBody.isRecurring),
        recurrencePattern: cleanBody.recurrencePattern ?? null,
        nextRecurrenceDate: cleanBody.nextRecurrenceDate ? new Date(cleanBody.nextRecurrenceDate) : null,
      },
    });

    const transformedTask = {
      ...newTask,
      _id: newTask.id,
      dueDate: newTask.dueDate ? new Date(newTask.dueDate).toISOString() : null,
      startDate: newTask.startDate ? new Date(newTask.startDate).toISOString() : null,
      createdAt: newTask.createdAt.toISOString(),
      updatedAt: newTask.updatedAt.toISOString(),
      completedAt: newTask.completedAt ? new Date(newTask.completedAt).toISOString() : null,
    };

    const performer = await prisma.user.findUnique({ where: { id: newTask.assignedBy } });
    await logActivity({
      action: 'created',
      entity: 'Task',
      entityId: newTask.id,
      description: `Created task: ${newTask.title}`,
      performedBy: {
        userId: newTask.assignedBy,
        name: performer?.name || 'Admin/User',
        email: performer?.email,
        role: performer?.role,
      },
      details: { assignedTo: newTask.assignedTo, project: newTask.project, priority: newTask.priority },
      req,
    });

    res.json({ success: true, task: transformedTask });
  } catch (error: any) {
    console.error('Error in task POST API:', error);
    if (error.code === 'P2002') {
      res.status(409).json({ success: false, error: 'A task with this ID already exists.', code: 'P2002' });
      return;
    }
    res.status(500).json({ success: false, error: error.message || 'Failed to create task' });
  }
});

router.get('/:id/comments', authorize(['admin', 'super_admin', 'employee', 'supervisor']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const task = await prisma.task.findUnique({ where: { id }, select: { comments: true } });
    if (!task) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }
    const comments = await populateCommentUsers((task.comments as any[]) || []);
    res.json({ success: true, comments });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/:id/comments', authorize(['admin', 'super_admin', 'employee', 'supervisor']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const body = req.body;

    if (!body.comment || !body.comment.trim()) {
      res.status(400).json({ success: false, error: 'Comment text is required' });
      return;
    }

    const existingTask = await prisma.task.findUnique({ where: { id }, select: { comments: true } });
    if (!existingTask) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    const currentComments = Array.isArray(existingTask.comments) ? [...(existingTask.comments as any[])] : [];
    currentComments.push({
      user: authUser.id,
      comment: body.comment.trim(),
      attachments: body.attachments || [],
      createdAt: new Date().toISOString(),
    });

    const updatedTask = await prisma.task.update({
      where: { id },
      data: { comments: currentComments },
      select: { comments: true },
    });

    const comments = await populateCommentUsers((updatedTask.comments as any[]) || []);
    res.json({ success: true, comments, newComment: comments[comments.length - 1] });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const rawTask = await prisma.task.findUnique({ where: { id } });
    if (!rawTask) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }
    const populated = await populateSingleTask(rawTask);
    res.json({ success: true, task: transformSingleTask(populated) });
  } catch (error) {
    console.error('Error in task GET API:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch task' });
  }
});

router.put('/:id', authorize(['admin', 'super_admin', 'employee', 'supervisor']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const existingTask = await prisma.task.findUnique({ where: { id } });
    if (!existingTask) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    const body = req.body;
    const finalUpdate: Record<string, any> = {};
    for (const key of [
      'title', 'description', 'assignedTo', 'assignedBy', 'assignedByModel',
      'status', 'priority', 'progressComments', 'tags', 'category', 'project',
      'dependencies', 'labels', 'sprintLabel', 'subTasks', 'comments',
      'attachments', 'isRecurring', 'recurrencePattern',
    ]) {
      if (body[key] !== undefined) finalUpdate[key] = body[key];
    }
    if (body.dueDate !== undefined) finalUpdate.dueDate = new Date(body.dueDate);
    if (body.startDate !== undefined) finalUpdate.startDate = new Date(body.startDate);
    if (body.completedAt !== undefined) finalUpdate.completedAt = body.completedAt ? new Date(body.completedAt) : null;
    if (body.nextRecurrenceDate !== undefined) finalUpdate.nextRecurrenceDate = body.nextRecurrenceDate ? new Date(body.nextRecurrenceDate) : null;
    if (body.estimatedHours !== undefined) finalUpdate.estimatedHours = body.estimatedHours != null ? Number(body.estimatedHours) : null;
    if (body.actualHours !== undefined) finalUpdate.actualHours = body.actualHours != null ? Number(body.actualHours) : null;
    if (body.progress !== undefined) finalUpdate.progress = Number(body.progress);
    if (body.boardOrder !== undefined) finalUpdate.boardOrder = Number(body.boardOrder);

    if (body.status === 'Completed' && !body.completedAt) finalUpdate.completedAt = new Date();
    if (body.status && body.status !== 'Completed' && existingTask.status === 'Completed') finalUpdate.completedAt = null;

    const updatedRaw = await prisma.task.update({ where: { id }, data: finalUpdate });
    const updatedTask = await populateSingleTask(updatedRaw);
    const transformedTask = transformSingleTask(updatedTask);

    const performer = body.updatedBy ? await prisma.user.findUnique({ where: { id: body.updatedBy } }) : null;
    await logActivity({
      action: 'updated',
      entity: 'Task',
      entityId: updatedTask.id,
      description: `Updated task: ${updatedTask.title}`,
      performedBy: {
        userId: authUser.id,
        name: (authUser as any).name || performer?.name || 'Admin/User',
        email: (authUser as any).email || performer?.email,
        role: authUser.role || performer?.role,
      },
      details: { status: updatedTask.status, priority: updatedTask.priority },
      req,
    });

    res.json({ success: true, task: transformedTask });
  } catch (error) {
    console.error('Error in task PUT API:', error);
    res.status(500).json({ success: false, error: 'Failed to update task' });
  }
});

router.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.task.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    await prisma.task.delete({ where: { id } });
    await logActivity({ action: 'deleted', entity: 'Task', entityId: id, description: `Deleted task: ${id}`, req });
    res.json({ success: true, message: 'Task deleted successfully' });
  } catch (error) {
    console.error('Error in task DELETE API:', error);
    res.status(500).json({ success: false, error: 'Failed to delete task' });
  }
});

export default router;
