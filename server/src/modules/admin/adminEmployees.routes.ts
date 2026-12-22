import { Router, type Response } from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import * as XLSX from 'xlsx';
import prisma from '../../config/prisma.js';
import { logActivity } from '../../utils/logger.js';
import { authenticate, authorize, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const MAX_ROWS = 2000;

// ============================================================================
// Helpers
// ============================================================================

const cleanObjectIdFields = (data: Record<string, any>) => {
  const cleaned = { ...data };

  if (cleaned.jobDetails) {
    cleaned.jobDetails = { ...cleaned.jobDetails };
    const fields = [
      'departmentId',
      'organizationId',
      'reportingManager',
      'teamLead',
      'supervisor',
      'employeeTypeId',
      'categoryId',
      'businessUnitId',
      'teamId',
      'costCenterId',
      'assignedOfficeId',
      'defaultShift',
    ];
    for (const f of fields) {
      if (cleaned.jobDetails[f] === '' || !cleaned.jobDetails[f]) {
        cleaned.jobDetails[f] = null;
      }
    }
  }

  if (cleaned.attendanceApproval) {
    cleaned.attendanceApproval = { ...cleaned.attendanceApproval };
    if (cleaned.attendanceApproval.shift1Supervisor === '' || !cleaned.attendanceApproval.shift1Supervisor) {
      cleaned.attendanceApproval.shift1Supervisor = null;
    }
    if (cleaned.attendanceApproval.shift2Supervisor === '' || !cleaned.attendanceApproval.shift2Supervisor) {
      cleaned.attendanceApproval.shift2Supervisor = null;
    }
  }

  return cleaned;
};

const validateEmployeeData = (data: Record<string, any>) => {
  const errors: string[] = [];
  if (data.role === 'attendance_only') return errors;

  if (!data.personalDetails?.firstName) errors.push('First name is required');
  if (!data.personalDetails?.lastName) errors.push('Last name is required');
  if (!data.personalDetails?.email) errors.push('Email is required');
  if (!data.personalDetails?.phone) errors.push('Phone number is required');
  if (!data.personalDetails?.dateOfJoining) errors.push('Date of joining is required');

  if (!data.jobDetails?.organizationId) errors.push('Organization is required');
  if (!data.jobDetails?.departmentId) errors.push('Department is required');
  if (!data.workingHr) errors.push('Working hours are required');

  if (!data.payslipStructure) {
    errors.push('Payslip structure is required');
  } else {
    if (!data.payslipStructure.basicSalary || data.payslipStructure.basicSalary <= 0) {
      errors.push('Basic salary must be greater than 0');
    }
    if (!data.payslipStructure.salaryType) {
      errors.push('Salary type is required');
    }
  }

  if (!data.salaryDetails?.bankAccount?.accountNumber) errors.push('Bank account number is required');
  if (!data.salaryDetails?.bankAccount?.bankName) errors.push('Bank name is required');
  if (!data.salaryDetails?.bankAccount?.ifscCode) errors.push('IFSC code is required');

  return errors;
};

async function populateEmployees(employees: any[]) {
  if (!employees.length) return [];

  const collect = (fn: (e: any) => unknown) =>
    [...new Set(employees.map(fn).filter((v): v is string => typeof v === 'string' && v.length > 0))];

  const empIds = [
    ...new Set([
      ...collect((e) => e.jobDetails?.reportingManager),
      ...collect((e) => e.attendanceApproval?.shift1Supervisor),
      ...collect((e) => e.attendanceApproval?.shift2Supervisor),
    ]),
  ];
  const deptIds = collect((e) => e.jobDetails?.departmentId);
  const orgIds = collect((e) => e.jobDetails?.organizationId);
  const buIds = collect((e) => e.jobDetails?.businessUnitId);
  const teamIds = collect((e) => e.jobDetails?.teamId);
  const ccIds = collect((e) => e.jobDetails?.costCenterId);
  const etIds = collect((e) => e.jobDetails?.employeeTypeId);
  const catIds = collect((e) => e.jobDetails?.categoryId);
  const shiftIds = collect((e) => e.jobDetails?.defaultShift);

  const [refEmps, depts, orgs, bus, teams, ccs, ets, cats, shifts] = await Promise.all([
    empIds.length ? prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, employeeId: true, personalDetails: true } }) : [],
    deptIds.length ? prisma.department.findMany({ where: { id: { in: deptIds } }, select: { id: true, departmentName: true } }) : [],
    orgIds.length ? prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : [],
    buIds.length ? prisma.businessUnit.findMany({ where: { id: { in: buIds } }, select: { id: true, name: true } }) : [],
    teamIds.length ? prisma.team.findMany({ where: { id: { in: teamIds } }, select: { id: true, name: true } }) : [],
    ccIds.length ? prisma.costCenter.findMany({ where: { id: { in: ccIds } }, select: { id: true, name: true, code: true } }) : [],
    etIds.length ? prisma.employeeType.findMany({ where: { id: { in: etIds } }, select: { id: true, employeeType: true } }) : [],
    catIds.length ? prisma.employeeCategory.findMany({ where: { id: { in: catIds } }, select: { id: true, employeeCategory: true } }) : [],
    shiftIds.length ? prisma.workingShift.findMany({ where: { id: { in: shiftIds } }, select: { id: true, name: true, startTime: true, endTime: true, color: true } }) : [],
  ]);

  const empMap = new Map(
    refEmps.map((x) => {
      const pd = x.personalDetails as Record<string, any> | undefined;
      return [x.id, { _id: x.id, id: x.id, employeeId: x.employeeId, personalDetails: { firstName: pd?.firstName, lastName: pd?.lastName } }];
    })
  );
  const deptMap = new Map(depts.map((x) => [x.id, { _id: x.id, id: x.id, departmentName: x.departmentName }]));
  const orgMap = new Map(orgs.map((x) => [x.id, { _id: x.id, id: x.id, name: x.name }]));
  const buMap = new Map(bus.map((x) => [x.id, { _id: x.id, id: x.id, name: x.name }]));
  const teamMap = new Map(teams.map((x) => [x.id, { _id: x.id, id: x.id, name: x.name }]));
  const ccMap = new Map(ccs.map((x) => [x.id, { _id: x.id, id: x.id, name: x.name, code: x.code }]));
  const etMap = new Map(ets.map((x) => [x.id, { _id: x.id, id: x.id, employeeType: x.employeeType }]));
  const catMap = new Map(cats.map((x) => [x.id, { _id: x.id, id: x.id, employeeCategory: x.employeeCategory }]));
  const shiftMap = new Map(shifts.map((x) => [x.id, { _id: x.id, id: x.id, name: x.name, startTime: x.startTime, endTime: x.endTime, color: x.color }]));

  return employees.map((emp) => {
    const jobDetails = emp.jobDetails ? { ...(emp.jobDetails as Record<string, any>) } : {};
    if (jobDetails.reportingManager) jobDetails.reportingManager = empMap.get(jobDetails.reportingManager) || jobDetails.reportingManager;
    if (jobDetails.departmentId) jobDetails.departmentId = deptMap.get(jobDetails.departmentId) || jobDetails.departmentId;
    if (jobDetails.organizationId) jobDetails.organizationId = orgMap.get(jobDetails.organizationId) || jobDetails.organizationId;
    if (jobDetails.businessUnitId) jobDetails.businessUnitId = buMap.get(jobDetails.businessUnitId) || jobDetails.businessUnitId;
    if (jobDetails.teamId) jobDetails.teamId = teamMap.get(jobDetails.teamId) || jobDetails.teamId;
    if (jobDetails.costCenterId) jobDetails.costCenterId = ccMap.get(jobDetails.costCenterId) || jobDetails.costCenterId;
    if (jobDetails.employeeTypeId) jobDetails.employeeTypeId = etMap.get(jobDetails.employeeTypeId) || jobDetails.employeeTypeId;
    if (jobDetails.categoryId) jobDetails.categoryId = catMap.get(jobDetails.categoryId) || jobDetails.categoryId;
    if (jobDetails.defaultShift) jobDetails.defaultShift = shiftMap.get(jobDetails.defaultShift) || jobDetails.defaultShift;

    const attendanceApproval = emp.attendanceApproval ? { ...(emp.attendanceApproval as Record<string, any>) } : {};
    if (attendanceApproval.shift1Supervisor) attendanceApproval.shift1Supervisor = empMap.get(attendanceApproval.shift1Supervisor) || attendanceApproval.shift1Supervisor;
    if (attendanceApproval.shift2Supervisor) attendanceApproval.shift2Supervisor = empMap.get(attendanceApproval.shift2Supervisor) || attendanceApproval.shift2Supervisor;

    return { ...emp, jobDetails, attendanceApproval };
  });
}

async function populateEmployee(emp: any) {
  const [populated] = await populateEmployees([emp]);
  return populated || null;
}

async function checkDocumentRequirements(employee: any) {
  try {
    const requirements = await prisma.documentRequirement.findMany({ where: { isActive: true } });
    if (requirements.length === 0) return;

    const submittedDocs = Array.isArray(employee.documents) ? employee.documents : [];
    const submittedTypes = submittedDocs.map((doc: any) => doc.categoryName || doc.name).filter(Boolean);
    const missingDocuments: any[] = [];

    requirements.forEach((requirement) => {
      if (requirement.isRequired) {
        const isSubmitted = submittedTypes.some(
          (type: string) =>
            type.toLowerCase().includes(requirement.documentType.toLowerCase()) ||
            requirement.documentType.toLowerCase().includes(type.toLowerCase())
        );
        if (!isSubmitted) {
          missingDocuments.push({
            documentType: requirement.documentType,
            reminderSent: false,
            reminderDate: new Date(),
            nextReminderDate: new Date(Date.now() + requirement.reminderDays * 24 * 60 * 60 * 1000),
          });
        }
      }
    });

    if (missingDocuments.length > 0) {
      await prisma.documentReminder.create({
        data: {
          employeeId: employee.id,
          missingDocuments,
          status: 'pending',
          createdBy: employee.createdBy || employee.updatedBy || 'system',
        },
      });
    }
  } catch (error) {
    console.error('Error checking document requirements:', error);
  }
}

function normalizeKey(key: unknown) {
  return String(key || '').trim().toLowerCase();
}
function asString(value: unknown) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}
function asNumber(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}
function excelDateToJSDate(value: unknown) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d));
    }
  }
  const s = asString(value);
  if (!s) return null;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d;
  return null;
}
function getCell(row: Record<string, unknown>, candidates: string[]) {
  for (const c of candidates) {
    const v = row[normalizeKey(c)];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return null;
}
function parseRowsFromWorkbook(buffer: Buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames?.[0];
  if (!sheetName) return [];
  const ws = workbook.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '', raw: true });
  return rawRows
    .map((r) => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r || {})) {
        out[normalizeKey(k)] = v;
      }
      return out;
    })
    .filter((r) => Object.values(r).some((v) => asString(v) !== ''));
}
async function getNextEmployeeIdSeed() {
  const lastEmployee = await prisma.employee.findFirst({
    orderBy: { createdAt: 'desc' },
    select: { employeeId: true },
  });
  const last = lastEmployee?.employeeId ? String(lastEmployee.employeeId) : '';
  const lastNum = parseInt(last.replace(/\D/g, ''), 10);
  return Number.isFinite(lastNum) ? lastNum + 1 : 1;
}
function buildEmployeeId(n: number) {
  return `EMP${String(n).padStart(3, '0')}`;
}

// ============================================================================
// Routes (static paths BEFORE /:id)
// ============================================================================

router.get('/attendance', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = req.user?.id;
    if (!employeeId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const attendanceRecords = await prisma.attendance.findMany({
      where: { employee: employeeId },
      orderBy: { date: 'desc' },
    });

    res.json({ success: true, data: attendanceRecords });
  } catch (error) {
    console.error('Attendance fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch attendance records' });
  }
});

router.put('/change-password', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeId = req.user?.id;
    if (!employeeId) {
      res.status(401).json({ error: 'Unauthorized. Please login again.' });
      return;
    }

    const { currentPassword, newPassword, confirmPassword } = req.body;
    if (!currentPassword || !newPassword || !confirmPassword) {
      res.status(400).json({ error: 'Please provide all required fields.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ error: 'New password and confirm password do not match.' });
      return;
    }
    if (newPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters long.' });
      return;
    }

    const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }

    const isMatch = employee.password ? await bcrypt.compare(currentPassword, employee.password) : false;
    if (!isMatch) {
      res.status(400).json({ error: 'Incorrect current password.' });
      return;
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await prisma.employee.update({
      where: { id: employeeId },
      data: { password: hashedPassword },
    });

    res.json({ success: true, message: 'Password updated successfully.' });
  } catch (error) {
    console.error('Password update error:', error);
    res.status(500).json({ error: 'An error occurred while updating the password.' });
  }
});

router.post(
  '/bulk-import',
  authenticate,
  authorize(['admin', 'hr', 'company_admin', 'super_admin']),
  upload.single('file'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const authUser = req.user!;
      if (!req.file) {
        res.status(400).json({ success: false, error: 'No file provided' });
        return;
      }

      const rows = parseRowsFromWorkbook(req.file.buffer);
      if (!rows.length) {
        res.status(400).json({ success: false, error: 'No rows found in the sheet' });
        return;
      }
      if (rows.length > MAX_ROWS) {
        res.status(400).json({ success: false, error: `Too many rows. Max allowed is ${MAX_ROWS}` });
        return;
      }

      const orgIdFromAuth = authUser.organizationId ? String(authUser.organizationId) : null;
      const needsOrgFromSheet = authUser.role === 'super_admin' && !orgIdFromAuth;

      const orgNameById = new Map<string, string>();
      async function getOrgName(orgId: string) {
        if (orgNameById.has(orgId)) return orgNameById.get(orgId)!;
        const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } });
        const name = org?.name || '';
        orgNameById.set(orgId, name);
        return name;
      }

      const deptMap = new Map<string, Map<string, { id: string; departmentName: string }>>();
      async function ensureDeptMap(orgId: string) {
        if (deptMap.has(orgId)) return;
        const depts = await prisma.department.findMany({
          where: { organizationId: orgId },
          select: { id: true, departmentName: true },
        });
        const m = new Map<string, { id: string; departmentName: string }>();
        for (const d of depts) {
          m.set(String(d.departmentName || '').trim().toLowerCase(), { id: d.id, departmentName: d.departmentName });
        }
        deptMap.set(orgId, m);
      }

      const errors: Array<{ row: number | null; email: string | null; error: string }> = [];
      const toInsert: any[] = [];
      let employeeIdSeed = await getNextEmployeeIdSeed();
      const emailsInFile = new Map<string, number>();

      for (let i = 0; i < rows.length; i++) {
        const rowNumber = i + 2;
        const row = rows[i];

        const firstName = asString(getCell(row, ['firstName', 'first name']));
        const lastName = asString(getCell(row, ['lastName', 'last name']));
        const email = asString(getCell(row, ['email', 'emailAddress', 'email address'])).toLowerCase();
        const phone = asString(getCell(row, ['phone', 'mobile', 'mobileNumber', 'mobile number'])).replace(/\s/g, '');
        const doj = excelDateToJSDate(getCell(row, ['dateOfJoining', 'date of joining', 'doj']));
        const designation = asString(getCell(row, ['designation', 'jobTitle', 'job title']));
        const workingHr = asNumber(getCell(row, ['workingHr', 'working hours', 'workingHours', 'working hours (per day)'])) ?? 8;
        const basicSalary = asNumber(getCell(row, ['basicSalary', 'basic salary'])) ?? null;
        const salaryType = asString(getCell(row, ['salaryType', 'salary type'])) || 'monthly';
        const bankAccountNumber = asString(getCell(row, ['bankAccountNumber', 'accountNumber', 'account number']));
        const bankName = asString(getCell(row, ['bankName', 'bank name']));
        const ifscCode = asString(getCell(row, ['ifscCode', 'ifsc', 'ifsc code'])).toUpperCase();
        const departmentIdRaw = getCell(row, ['departmentId', 'department id']);
        const departmentNameRaw = asString(getCell(row, ['departmentName', 'department name', 'department']));
        const organizationIdRaw = needsOrgFromSheet ? getCell(row, ['organizationId', 'organization id']) : null;
        const organizationId = needsOrgFromSheet ? asString(organizationIdRaw) : orgIdFromAuth;

        if (!organizationId) {
          errors.push({ row: rowNumber, email, error: 'Organization is required (missing auth org and organizationId column)' });
          continue;
        }
        if (!firstName || !lastName || !email || !phone || !doj) {
          errors.push({ row: rowNumber, email, error: 'Missing required fields: firstName, lastName, email, phone, dateOfJoining' });
          continue;
        }
        if (!designation) {
          errors.push({ row: rowNumber, email, error: 'Designation is required' });
          continue;
        }
        if (!basicSalary || basicSalary <= 0) {
          errors.push({ row: rowNumber, email, error: 'basicSalary must be > 0' });
          continue;
        }
        if (!bankAccountNumber || !bankName || !ifscCode) {
          errors.push({ row: rowNumber, email, error: 'Missing bank details: bankAccountNumber, bankName, ifscCode' });
          continue;
        }

        const emailKey = email.toLowerCase();
        if (emailsInFile.has(emailKey)) {
          errors.push({ row: rowNumber, email, error: `Duplicate email in file (already used on row ${emailsInFile.get(emailKey)})` });
          continue;
        }
        emailsInFile.set(emailKey, rowNumber);

        let departmentId: string | null = null;
        let departmentName = '';
        if (departmentIdRaw && asString(departmentIdRaw)) {
          departmentId = asString(departmentIdRaw);
          departmentName = departmentNameRaw || '';
        } else if (departmentNameRaw) {
          await ensureDeptMap(organizationId);
          const m = deptMap.get(String(organizationId));
          const d = m?.get(departmentNameRaw.trim().toLowerCase());
          if (!d) {
            errors.push({ row: rowNumber, email, error: `Department not found: ${departmentNameRaw}` });
            continue;
          }
          departmentId = String(d.id);
          departmentName = d.departmentName;
        } else {
          errors.push({ row: rowNumber, email, error: 'Department is required (departmentName or departmentId)' });
          continue;
        }

        const organizationName = await getOrgName(organizationId);
        const employeeId = asString(getCell(row, ['employeeId', 'employee id'])) || buildEmployeeId(employeeIdSeed++);

        toInsert.push({
          employeeId,
          role: asString(getCell(row, ['role'])) || 'employee',
          status: asString(getCell(row, ['status'])) || 'Active',
          personalDetails: { firstName, lastName, email, phone, dateOfJoining: doj },
          jobDetails: {
            organizationId,
            organization: organizationName,
            departmentId,
            department: departmentName || departmentNameRaw || 'Unknown',
            designation,
          },
          workingHr,
          payslipStructure: { salaryType, basicSalary, earnings: [], deductions: [], additionalFields: [] },
          salaryDetails: { bankAccount: { accountNumber: bankAccountNumber, bankName, ifscCode } },
          createdBy: authUser.id,
        });
      }

      if (!toInsert.length) {
        res.status(400).json({
          success: false,
          error: 'No valid rows to import',
          summary: { created: 0, skipped: 0, failed: errors.length },
          errors,
        });
        return;
      }

      const existing = await prisma.employee.findMany({ select: { personalDetails: true } });
      const existingEmails = new Set(
        existing.map((e) => String((e.personalDetails as Record<string, any>)?.email || '').toLowerCase()).filter(Boolean)
      );

      const filteredDocs: any[] = [];
      let skipped = 0;
      for (const doc of toInsert) {
        const email = String(doc.personalDetails.email || '').toLowerCase();
        if (existingEmails.has(email)) {
          skipped++;
          continue;
        }
        filteredDocs.push(doc);
      }

      let created = 0;
      if (filteredDocs.length) {
        try {
          const result = await prisma.employee.createMany({ data: filteredDocs, skipDuplicates: true });
          created = result.count;
        } catch (err: any) {
          if (err?.message) errors.push({ row: null, email: null, error: err.message });
        }
      }

      const failed = errors.length;
      await logActivity({
        action: 'bulk_imported',
        entity: 'Employee',
        description: `Bulk import employees: created=${created}, skipped=${skipped}, failed=${failed}`,
        performedBy: { userId: authUser.id, name: (authUser as any).name || 'Admin', role: authUser.role },
        details: { created, skipped, failed },
        req,
      });

      res.json({
        success: true,
        message: 'Bulk import processed',
        summary: { created, skipped, failed },
        errors,
      });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ success: false, error: err.message || 'Server error' });
    }
  }
);

router.get('/', authenticate, authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '10'), 10);
    const department = req.query.department ? String(req.query.department) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const search = req.query.search ? String(req.query.search) : undefined;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const experienceType = req.query.experienceType ? String(req.query.experienceType) : undefined;
    const employeeType = req.query.employeeType ? String(req.query.employeeType) : undefined;
    const category = req.query.category ? String(req.query.category) : undefined;
    const otApplicable = req.query.otApplicable ? String(req.query.otApplicable) : undefined;
    const esicApplicable = req.query.esicApplicable ? String(req.query.esicApplicable) : undefined;
    const pfApplicable = req.query.pfApplicable ? String(req.query.pfApplicable) : undefined;
    const probation = req.query.probation ? String(req.query.probation) : undefined;
    const supervisorUserId = req.query.supervisorUserId ? String(req.query.supervisorUserId) : undefined;

    const skip = (page - 1) * limit;
    const andConditions: any[] = [];
    const where: Record<string, any> = {};

    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      andConditions.push({ jobDetails: { path: ['organizationId'], equals: authUser.organizationId } });
    } else if (organizationId) {
      andConditions.push({ jobDetails: { path: ['organizationId'], equals: organizationId } });
    }
    if (department) {
      andConditions.push({ jobDetails: { path: ['departmentId'], equals: department } });
    }
    if (andConditions.length > 0) where.AND = andConditions;

    if (status) where.status = status;
    if (otApplicable) where.otApplicable = otApplicable;
    if (esicApplicable) where.esicApplicable = esicApplicable;
    if (pfApplicable) where.pfApplicable = pfApplicable;
    if (probation) where.probation = probation;

    let supervisorEmpIdFilter: string | null = null;
    if (supervisorUserId && supervisorUserId !== 'undefined') {
      const supervisorUser = await prisma.user.findUnique({ where: { id: supervisorUserId } }).catch(() => null);
      const supervisorEmployeeId = supervisorUser?.employeeId || null;
      const supervisorEmployee = supervisorEmployeeId
        ? await prisma.employee.findUnique({ where: { employeeId: supervisorEmployeeId } }).catch(() => null)
        : await prisma.employee.findUnique({ where: { id: supervisorUserId } }).catch(() => null);
      supervisorEmpIdFilter = supervisorEmployee ? supervisorEmployee.id : '__NONE__';
    }

    const allMatching = await prisma.employee.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    const filtered = allMatching.filter((emp) => {
      const jd = (emp.jobDetails || {}) as Record<string, any>;
      const pd = (emp.personalDetails || {}) as Record<string, any>;
      const aa = (emp.attendanceApproval || {}) as Record<string, any>;

      if (supervisorEmpIdFilter) {
        if (supervisorEmpIdFilter === '__NONE__') return false;
        if (aa.shift1Supervisor !== supervisorEmpIdFilter && aa.shift2Supervisor !== supervisorEmpIdFilter) return false;
      }
      if (experienceType && jd.experienceType !== experienceType) return false;
      if (employeeType && jd.employeeType !== employeeType && jd.employeeTypeId !== employeeType) return false;
      if (category && jd.category !== category && jd.categoryId !== category) return false;
      if (search) {
        const q = search.toLowerCase();
        const empId = (emp.employeeId || '').toLowerCase();
        const first = (pd.firstName || '').toLowerCase();
        const last = (pd.lastName || '').toLowerCase();
        const email = (pd.email || '').toLowerCase();
        const desig = (jd.designation || '').toLowerCase();
        if (!empId.includes(q) && !first.includes(q) && !last.includes(q) && !email.includes(q) && !desig.includes(q)) {
          return false;
        }
      }
      return true;
    });

    const total = filtered.length;
    const statusMap: Record<string, number> = {};
    for (const emp of filtered) {
      statusMap[emp.status] = (statusMap[emp.status] || 0) + 1;
    }
    const statusCounts = Object.entries(statusMap).map(([k, count]) => ({ _id: k, count }));

    const paged = filtered.slice(skip, skip + limit);
    const employees = await populateEmployees(paged);

    res.json({
      success: true,
      data: employees,
      counts: { status: statusCounts },
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    const err = error as Error;
    console.error('Error in GET /api/v1/admin/employees:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/', authenticate, authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const body = req.body;

    const validationErrors = validateEmployeeData(body);
    if (validationErrors.length > 0) {
      res.status(400).json({ success: false, error: 'Validation failed', details: validationErrors });
      return;
    }

    const cleanedBody = cleanObjectIdFields(body);

    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      if (!cleanedBody.jobDetails) cleanedBody.jobDetails = {};
      cleanedBody.jobDetails.organizationId = authUser.organizationId;
    }

    if (cleanedBody.personalDetails?.email) {
      const existingEmail = await prisma.employee.findFirst({
        where: { personalDetails: { path: ['email'], equals: cleanedBody.personalDetails.email } },
      });
      if (existingEmail) {
        res.status(400).json({ success: false, error: 'Email already exists' });
        return;
      }
    }

    if (!cleanedBody.employeeId) {
      const lastEmployee = await prisma.employee.findFirst({
        orderBy: { createdAt: 'desc' },
        select: { employeeId: true },
      });
      let nextId = 1;
      if (lastEmployee?.employeeId) {
        nextId = (parseInt(lastEmployee.employeeId.replace(/\D/g, ''), 10) || 0) + 1;
      }
      cleanedBody.employeeId = `EMP${String(nextId).padStart(3, '0')}`;
    }

    if (!cleanedBody.createdBy) cleanedBody.createdBy = authUser.id;
    if (cleanedBody.personalDetails) {
      cleanedBody.personalDetails.address = cleanedBody.personalDetails.currentAddress || cleanedBody.personalDetails.address || {};
    }

    const hashedPassword = cleanedBody.password ? await bcrypt.hash(cleanedBody.password, 10) : undefined;

    const employee = await prisma.employee.create({
      data: {
        employeeId: cleanedBody.employeeId,
        password: hashedPassword,
        role: cleanedBody.role || 'employee',
        isCompliant: cleanedBody.isCompliant ?? false,
        isTDSApplicable: cleanedBody.isTDSApplicable ?? false,
        taxRegime: cleanedBody.taxRegime || 'new',
        personalDetails: cleanedBody.personalDetails || {},
        jobDetails: cleanedBody.jobDetails || {},
        salaryDetails: cleanedBody.salaryDetails ?? undefined,
        payslipStructure: cleanedBody.payslipStructure || {},
        variablePayStructure: cleanedBody.variablePayStructure ?? [],
        workingHr: cleanedBody.workingHr !== undefined ? Number(cleanedBody.workingHr) : undefined,
        otApplicable: cleanedBody.otApplicable || 'no',
        esicApplicable: cleanedBody.esicApplicable || 'no',
        pfApplicable: cleanedBody.pfApplicable || 'no',
        pfType: cleanedBody.pfType || 'restricted',
        probation: cleanedBody.probation || 'no',
        probationDuration: cleanedBody.probationDuration !== undefined ? Number(cleanedBody.probationDuration) : 0,
        isAttending: cleanedBody.isAttending || 'no',
        gratuityApplicable: cleanedBody.gratuityApplicable || 'no',
        attendanceApproval: cleanedBody.attendanceApproval ?? {},
        documents: cleanedBody.documents ?? [],
        compOffBalance: cleanedBody.compOffBalance !== undefined ? Number(cleanedBody.compOffBalance) : 0,
        status: cleanedBody.status || 'Active',
        createdBy: cleanedBody.createdBy,
        updatedBy: cleanedBody.updatedBy,
      },
    });

    checkDocumentRequirements(employee).catch(console.error);

    const pd = (employee.personalDetails || {}) as Record<string, any>;
    await logActivity({
      action: 'created',
      entity: 'Employee',
      entityId: employee.employeeId,
      description: `Created new employee: ${pd.firstName || ''} ${pd.lastName || ''}`,
      performedBy: { userId: authUser.id, name: (authUser as any).name || 'Admin', role: authUser.role },
      req,
    });

    res.status(201).json({ success: true, data: employee });
  } catch (error) {
    const err = error as Error;
    console.error('Error in POST /api/v1/admin/employees:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:id', authenticate, authorize(['admin', 'hr', 'company_admin', 'super_admin', 'employee']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    if (!id) {
      res.status(400).json({ success: false, error: 'Invalid employee ID format' });
      return;
    }

    const rawEmployee = await prisma.employee.findUnique({ where: { id } });
    if (!rawEmployee) {
      res.status(404).json({ success: false, error: 'Employee not found' });
      return;
    }

    const jd = (rawEmployee.jobDetails || {}) as Record<string, any>;
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      if (jd.organizationId?.toString() !== authUser.organizationId.toString()) {
        res.status(403).json({ success: false, error: 'Access denied' });
        return;
      }
    }

    const employee = await populateEmployee(rawEmployee);
    res.json({ success: true, employee });
  } catch (error) {
    const err = error as Error;
    console.error('Error in GET /api/v1/admin/employees/:id:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/:id', authenticate, authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const body = req.body;

    if (!id) {
      res.status(400).json({ success: false, error: 'Invalid employee ID format' });
      return;
    }

    const existingEmployee = await prisma.employee.findUnique({ where: { id } });
    if (!existingEmployee) {
      res.status(404).json({ success: false, error: 'Employee not found' });
      return;
    }

    const existingJd = (existingEmployee.jobDetails || {}) as Record<string, any>;
    const existingPd = (existingEmployee.personalDetails || {}) as Record<string, any>;

    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      if (existingJd.organizationId?.toString() !== authUser.organizationId.toString()) {
        res.status(403).json({ success: false, error: 'Access denied' });
        return;
      }
    }

    if (body.personalDetails?.email && body.personalDetails.email !== existingPd.email) {
      const existingEmail = await prisma.employee.findFirst({
        where: {
          id: { not: id },
          personalDetails: { path: ['email'], equals: body.personalDetails.email },
        },
      });
      if (existingEmail) {
        res.status(400).json({ success: false, error: 'Email already exists' });
        return;
      }
    }

    const cleanedBody = cleanObjectIdFields(body);
    if (cleanedBody.personalDetails) {
      cleanedBody.personalDetails.address = cleanedBody.personalDetails.currentAddress || cleanedBody.personalDetails.address || {};
    }

    const allowedFields = [
      'employeeId', 'role', 'isCompliant', 'isTDSApplicable', 'taxRegime',
      'personalDetails', 'jobDetails', 'salaryDetails', 'payslipStructure',
      'variablePayStructure', 'workingHr', 'otApplicable', 'esicApplicable',
      'pfApplicable', 'pfType', 'probation', 'probationDuration', 'isAttending',
      'gratuityApplicable', 'attendanceApproval', 'documents', 'compOffBalance',
      'status', 'updatedBy',
    ];
    const updateData: Record<string, any> = {};
    for (const key of allowedFields) {
      if (cleanedBody[key] !== undefined) {
        updateData[key] = cleanedBody[key];
      }
    }
    if (cleanedBody.password) {
      updateData.password = await bcrypt.hash(cleanedBody.password, 10);
    }

    const updatedRaw = await prisma.employee.update({ where: { id }, data: updateData });
    const employee = await populateEmployee(updatedRaw);
    const pd = (employee.personalDetails || {}) as Record<string, any>;

    await logActivity({
      action: 'updated',
      entity: 'Employee',
      entityId: employee.employeeId,
      description: `Updated employee: ${pd.firstName || ''} ${pd.lastName || ''}`,
      performedBy: { userId: authUser.id, name: (authUser as any).name || 'Admin', role: authUser.role },
      req,
    });

    res.json({ success: true, employee });
  } catch (error) {
    const err = error as Error;
    console.error('Error in PUT /api/v1/admin/employees/:id:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/:id', authenticate, authorize(['admin', 'hr', 'company_admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const authUser = req.user!;
    const id = String(req.params.id);
    const isPermanent = req.query.permanent === 'true';

    if (!id) {
      res.status(400).json({ success: false, error: 'Invalid employee ID format' });
      return;
    }

    const employee = await prisma.employee.findUnique({ where: { id } });
    if (!employee) {
      res.status(404).json({ success: false, error: 'Employee not found' });
      return;
    }

    const jd = (employee.jobDetails || {}) as Record<string, any>;
    if (authUser.role !== 'super_admin' && authUser.organizationId) {
      if (jd.organizationId?.toString() !== authUser.organizationId.toString()) {
        res.status(403).json({ success: false, error: 'Access denied' });
        return;
      }
    }

    if (isPermanent) {
      await prisma.employee.delete({ where: { id } });
    } else {
      await prisma.employee.update({ where: { id }, data: { status: 'Inactive' } });
    }

    const pd = (employee.personalDetails || {}) as Record<string, any>;
    await logActivity({
      action: 'deleted',
      entity: 'Employee',
      entityId: employee.employeeId,
      description: `Deleted employee: ${pd.firstName || ''} ${pd.lastName || ''}`,
      performedBy: { userId: authUser.id, name: (authUser as any).name || 'Admin', role: authUser.role },
      req,
    });

    res.json({ success: true, message: 'Employee deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Error in DELETE /api/v1/admin/employees/:id:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
