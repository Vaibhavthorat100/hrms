import 'dotenv/config';
import bcrypt from 'bcryptjs';
import prisma from '../dist/config/prisma.js';

async function main() {
  console.log('Seeding demo data into Supabase PostgreSQL...');

  // 1. Ensure Organization & Admin exist
  const org = await prisma.organization.findUnique({ where: { orgId: 'ORG001' } });
  const admin = await prisma.user.findUnique({ where: { email: 'admin@everhrms.com' } });
  if (!org || !admin) {
    throw new Error('Run scripts/seed-users.mjs first so ORG001 and admin@everhrms.com exist.');
  }

  const orgId = org.id;
  const adminId = admin.id;

  // 2. Departments
  const deptNames = ['Engineering', 'Human Resources', 'Sales & Marketing', 'Finance'];
  const deptMap = {};
  for (const departmentName of deptNames) {
    const d = await prisma.department.upsert({
      where: { organizationId_departmentName: { organizationId: orgId, departmentName } },
      update: {},
      create: { organizationId: orgId, departmentName, status: 'Active', createdBy: adminId },
    });
    deptMap[departmentName] = d;
  }

  // 3. Designations
  const desigNames = ['Software Engineer', 'Senior Developer', 'HR Manager', 'Sales Executive', 'Accountant', 'Product Designer'];
  for (const name of desigNames) {
    await prisma.designation.upsert({
      where: { organizationId_name: { organizationId: orgId, name } },
      update: {},
      create: { name, organizationId: orgId, status: 'Active', createdBy: adminId },
    });
  }

  // 4. Office Location & Default Shift & PayrollConfig
  let office = await prisma.officeLocation.findFirst({ where: { organizationId: orgId } });
  if (!office) {
    office = await prisma.officeLocation.create({
      data: {
        name: 'Pune HQ',
        organizationId: orgId,
        address: { street: 'Baner Road, Pune, Maharashtra 411045' },
        coordinates: { lat: 18.559, lng: 73.7868 },
        radius: 200,
        isActive: true,
        createdBy: adminId,
      },
    });
  }

  let shift = await prisma.workingShift.findFirst({ where: { organizationId: orgId, isDefault: true } });
  if (!shift) {
    shift = await prisma.workingShift.create({
      data: {
        name: 'General Shift (9 AM - 6 PM)',
        organizationId: orgId,
        startTime: '09:00',
        endTime: '18:00',
        isDefault: true,
        status: 'Active',
        createdBy: adminId,
      },
    });
  }

  const existingPayrollCfg = await prisma.payrollConfig.findFirst({ where: { company: orgId } });
  if (!existingPayrollCfg) {
    await prisma.payrollConfig.create({
      data: {
        company: orgId,
        paymentFrequency: 'Monthly',
        paymentDay: 1,
        pfEnabled: true,
        esicEnabled: true,
        professionalTaxState: 'Maharashtra',
        workingDaysPerMonth: 26,
      },
    });
  }

  // 5. Employees (6 total)
  const empPasswordHash = await bcrypt.hash('Employee@123', 12);
  const demoEmployees = [
    {
      employeeId: 'EMP001',
      firstName: 'Rahul',
      lastName: 'Sharma',
      email: 'employee@everhrms.com',
      gender: 'Male',
      dept: 'Engineering',
      designation: 'Software Engineer',
      basic: 30000,
    },
    {
      employeeId: 'EMP002',
      firstName: 'Priya',
      lastName: 'Patel',
      email: 'priya.patel@everhrms.com',
      gender: 'Female',
      dept: 'Human Resources',
      designation: 'HR Manager',
      basic: 40000,
    },
    {
      employeeId: 'EMP003',
      firstName: 'Amit',
      lastName: 'Verma',
      email: 'amit.verma@everhrms.com',
      gender: 'Male',
      dept: 'Engineering',
      designation: 'Senior Developer',
      basic: 50000,
    },
    {
      employeeId: 'EMP004',
      firstName: 'Sneha',
      lastName: 'Kulkarni',
      email: 'sneha.kulkarni@everhrms.com',
      gender: 'Female',
      dept: 'Sales & Marketing',
      designation: 'Sales Executive',
      basic: 25000,
    },
    {
      employeeId: 'EMP005',
      firstName: 'Rohan',
      lastName: 'Deshmukh',
      email: 'rohan.deshmukh@everhrms.com',
      gender: 'Male',
      dept: 'Finance',
      designation: 'Accountant',
      basic: 32000,
    },
    {
      employeeId: 'EMP006',
      firstName: 'Ananya',
      lastName: 'Joshi',
      email: 'ananya.joshi@everhrms.com',
      gender: 'Female',
      dept: 'Engineering',
      designation: 'Product Designer',
      basic: 35000,
    },
  ];

  const empRecords = [];
  for (const e of demoEmployees) {
    const hra = Math.round(e.basic * 0.4);
    const gross = e.basic + hra;
    const pf = 1800;
    const pt = 200;
    const totalDed = pf + pt;
    const net = gross - totalDed;

    const existing = await prisma.employee.findUnique({ where: { employeeId: e.employeeId } });
    if (existing) {
      empRecords.push(existing);
      continue;
    }

    const created = await prisma.employee.create({
      data: {
        employeeId: e.employeeId,
        password: empPasswordHash,
        role: 'employee',
        status: 'Active',
        pfApplicable: 'yes',
        personalDetails: {
          firstName: e.firstName,
          lastName: e.lastName,
          email: e.email,
          phone: '9876543210',
          gender: e.gender,
          dateOfBirth: '1997-05-12',
          dateOfJoining: '2025-02-01',
        },
        jobDetails: {
          organizationId: orgId,
          departmentId: deptMap[e.dept].id,
          department: e.dept,
          designation: e.designation,
          employeeType: 'Full-Time',
          workLocation: 'Maharashtra',
          assignedOfficeId: office.id,
          defaultShift: shift.id,
        },
        payslipStructure: {
          salaryType: 'monthly',
          basicSalary: e.basic,
          earnings: [{ name: 'HRA', enabled: true, calculationType: 'percentage', percentage: 40, fixedAmount: hra }],
          deductions: [
            { name: 'Provident Fund', enabled: true, calculationType: 'fixed', fixedAmount: pf },
            { name: 'Professional Tax', enabled: true, calculationType: 'fixed', fixedAmount: pt },
          ],
          additionalFields: [],
          totalEarnings: gross,
          totalDeductions: totalDed,
          grossSalary: gross,
          netSalary: net,
        },
      },
    });
    empRecords.push(created);
  }

  await prisma.organization.update({ where: { id: orgId }, data: { memberCount: empRecords.length } });

  // 6. Holiday List & Holidays (2026)
  let holidayList = await prisma.holidayList.findFirst({ where: { organizationId: orgId, year: 2026 } });
  if (!holidayList) {
    holidayList = await prisma.holidayList.create({
      data: {
        name: 'India Holidays 2026',
        year: 2026,
        organizationId: orgId,
        isDefault: true,
        status: 'Active',
        createdBy: adminId,
      },
    });
    const holidays = [
      { name: 'Republic Day', date: new Date('2026-01-26T00:00:00Z'), type: 'Public' },
      { name: 'Independence Day', date: new Date('2026-08-15T00:00:00Z'), type: 'Public' },
      { name: 'Gandhi Jayanti', date: new Date('2026-10-02T00:00:00Z'), type: 'Public' },
      { name: 'Diwali', date: new Date('2026-11-08T00:00:00Z'), type: 'Company' },
      { name: 'Christmas Day', date: new Date('2026-12-25T00:00:00Z'), type: 'Public' },
    ];
    for (const h of holidays) {
      await prisma.holiday.create({
        data: { ...h, organizationId: orgId, holidayListId: holidayList.id, createdBy: adminId },
      });
    }
  }

  // 7. Attendance (last 5 weekdays)
  for (let i = 1; i <= 5; i++) {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() - i);
    const checkIn = new Date(d);
    checkIn.setUTCHours(3, 45, 0, 0); // 9:15 IST
    const checkOut = new Date(d);
    checkOut.setUTCHours(12, 45, 0, 0); // 18:15 IST

    for (const emp of empRecords) {
      await prisma.attendance.upsert({
        where: { employee_date: { employee: emp.id, date: d } },
        update: {},
        create: {
          employee: emp.id,
          date: d,
          checkIn,
          checkOut,
          totalHours: 9,
          workedHours: 9,
          status: 'Present',
          attendanceMethod: 'Web',
        },
      });
    }
  }

  // 8. Leave Applications
  const existingLeaves = await prisma.leaveApplication.count({ where: { employee: { in: empRecords.map((e) => e.id) } } });
  if (existingLeaves === 0) {
    await prisma.leaveApplication.createMany({
      data: [
        {
          employee: empRecords[0].id,
          leaveType: 'Casual',
          startDate: new Date('2026-12-21T00:00:00Z'),
          endDate: new Date('2026-12-22T00:00:00Z'),
          totalDays: 2,
          reason: 'Family function out of town',
          status: 'Pending',
        },
        {
          employee: empRecords[1].id,
          leaveType: 'Sick',
          startDate: new Date('2026-12-10T00:00:00Z'),
          endDate: new Date('2026-12-10T00:00:00Z'),
          totalDays: 1,
          reason: 'Mild fever and rest',
          status: 'Approved',
          approvedBy: adminId,
          approvedAt: new Date(),
        },
        {
          employee: empRecords[3].id,
          leaveType: 'Earned',
          startDate: new Date('2026-12-28T00:00:00Z'),
          endDate: new Date('2026-12-30T00:00:00Z'),
          totalDays: 3,
          reason: 'Year-end travel',
          status: 'Pending',
        },
      ],
    });
  }

  // 9. PayrollRun & Payslips (Nov 2026)
  let payrollRun = await prisma.payrollRun.findUnique({ where: { runId: 'RUN-2026-11' } });
  if (!payrollRun) {
    let totalGross = 0;
    let totalDed = 0;
    let totalNet = 0;

    for (const emp of empRecords) {
      totalGross += emp.payslipStructure.grossSalary || 0;
      totalDed += emp.payslipStructure.totalDeductions || 0;
      totalNet += emp.payslipStructure.netSalary || 0;
    }

    payrollRun = await prisma.payrollRun.create({
      data: {
        runId: 'RUN-2026-11',
        month: 11,
        year: 2026,
        status: 'Paid',
        payoutStatus: 'Completed',
        organizationId: orgId,
        totalEmployees: empRecords.length,
        processedEmployees: empRecords.length,
        totalGrossSalary: totalGross,
        totalDeductions: totalDed,
        totalNetSalary: totalNet,
        generatedBy: adminId,
        approvedBy: adminId,
        approvedAt: new Date('2026-11-30T10:00:00Z'),
      },
    });

    for (let idx = 0; idx < empRecords.length; idx++) {
      const emp = empRecords[idx];
      const ps = emp.payslipStructure;
      await prisma.payslip.upsert({
        where: { employee_month_year: { employee: emp.id, month: 11, year: 2026 } },
        update: {},
        create: {
          employee: emp.id,
          organizationId: orgId,
          payrollRunId: payrollRun.id,
          payslipId: `PSL-202611-${String(idx + 1).padStart(3, '0')}`,
          month: 11,
          year: 2026,
          basicSalary: ps.basicSalary,
          earnings: [{ type: 'HRA', amount: ps.earnings[0].fixedAmount, calculationType: 'percentage' }],
          deductions: [
            { type: 'Provident Fund', amount: 1800, calculationType: 'fixed' },
            { type: 'Professional Tax', amount: 200, calculationType: 'fixed' },
          ],
          grossSalary: ps.grossSalary,
          totalDeductions: ps.totalDeductions,
          netSalary: ps.netSalary,
          workingDays: 26,
          presentDays: 26,
          paidDays: 26,
          status: 'Paid',
          paymentDate: new Date('2026-12-01T00:00:00Z'),
          paymentMethod: 'Bank Transfer',
          organizationName: org.name,
          salaryType: 'monthly',
          generatedBy: adminId,
          isPFApplicable: true,
          isPTApplicable: true,
          professionalTax: 200,
        },
      });
    }
  }

  // 10. Projects & Tasks
  const existingProjects = await prisma.project.count({ where: { organizationId: orgId } });
  if (existingProjects === 0) {
    const p1 = await prisma.project.create({
      data: {
        organizationId: orgId,
        name: 'EverPeople Portal v2',
        client: 'Internal',
        description: 'Core HRMS & Payroll platform enhancements',
        projectManager: empRecords[2].id,
        members: [empRecords[0].id, empRecords[2].id, empRecords[5].id],
        startDate: new Date('2026-10-01T00:00:00Z'),
        status: 'Active',
        prefix: 'EVER',
      },
    });
    await prisma.task.createMany({
      data: [
        {
          organizationId: orgId,
          title: 'Setup Supabase Storage for KYC docs',
          description: 'Verify document upload flow for all employee categories',
          assignedTo: empRecords[0].id,
          assignedBy: adminId,
          status: 'Completed',
          priority: 'High',
          progress: 100,
          dueDate: new Date('2026-12-15T00:00:00Z'),
          project: p1.id,
        },
        {
          organizationId: orgId,
          title: 'Review December Payroll Deductions',
          description: 'Cross-check PF, ESIC, and PT slabs for Maharashtra',
          assignedTo: empRecords[4].id,
          assignedBy: adminId,
          status: 'In Progress',
          priority: 'Urgent',
          progress: 60,
          dueDate: new Date('2026-12-26T00:00:00Z'),
          project: p1.id,
        },
        {
          organizationId: orgId,
          title: 'Design Employee Onboarding Checklist UI',
          description: 'Create clean onboarding tracker for new hires',
          assignedTo: empRecords[5].id,
          assignedBy: adminId,
          status: 'Pending',
          priority: 'Medium',
          progress: 15,
          dueDate: new Date('2026-12-28T00:00:00Z'),
          project: p1.id,
        },
      ],
    });
  }

  // 11. Recruitment: Jobs & Candidates
  const existingJobs = await prisma.jobRequisition.count({ where: { organizationId: orgId } });
  if (existingJobs === 0) {
    const job1 = await prisma.jobRequisition.create({
      data: {
        title: 'Full Stack Next.js Developer',
        department: 'Engineering',
        location: 'Pune / Hybrid',
        type: 'Full-time',
        workplaceType: 'Hybrid',
        experienceLevel: '1-3 years',
        status: 'Open',
        priority: 'High',
        description: 'Build scalable HRMS modules using Next.js, Prisma, and PostgreSQL.',
        skillsRequired: ['Next.js', 'React', 'PostgreSQL', 'Prisma'],
        organizationId: orgId,
        createdBy: adminId,
      },
    });
    await prisma.candidate.createMany({
      data: [
        {
          name: 'Karan Mehta',
          email: 'karan.mehta@example.com',
          phone: '9822001122',
          jobRequisition: job1.id,
          appliedRole: job1.title,
          status: 'Interviewing',
          fitScore: 86,
          fitRecommendation: 'Strong Hire',
          organizationId: orgId,
        },
        {
          name: 'Neha Singh',
          email: 'neha.singh@example.com',
          phone: '9822003344',
          jobRequisition: job1.id,
          appliedRole: job1.title,
          status: 'Applied',
          fitScore: 74,
          fitRecommendation: 'Potential Fit',
          organizationId: orgId,
        },
      ],
    });
  }

  // 12. Assets, Expenses, Helpdesk & Engagement
  const existingAssets = await prisma.asset.count({ where: { organizationId: orgId } });
  if (existingAssets === 0) {
    await prisma.asset.createMany({
      data: [
        { name: 'MacBook Pro 14"', assetId: 'AST-001', category: 'Laptop', status: 'Assigned', assignedTo: empRecords[0].id, value: 145000, organizationId: orgId, createdBy: adminId },
        { name: 'Dell Latitude 5440', assetId: 'AST-002', category: 'Laptop', status: 'Assigned', assignedTo: empRecords[2].id, value: 85000, organizationId: orgId, createdBy: adminId },
        { name: 'Dell 27" Monitor', assetId: 'AST-003', category: 'Monitor', status: 'Available', value: 24000, organizationId: orgId, createdBy: adminId },
      ],
    });
  }

  const existingExpenses = await prisma.expense.count();
  if (existingExpenses === 0) {
    await prisma.expense.createMany({
      data: [
        { employee: empRecords[3].id, title: 'Client Visit Travel - Mumbai', category: 'Travel', amount: 3450, status: 'Approved', approvedBy: adminId },
        { employee: empRecords[0].id, title: 'Team Lunch', category: 'Food', amount: 1850, status: 'Pending' },
      ],
    });
  }

  const existingTickets = await prisma.helpdeskTicket.count();
  if (existingTickets === 0) {
    await prisma.helpdeskTicket.createMany({
      data: [
        { employee: empRecords[0].id, subject: 'Need VPN access for staging DB', category: 'IT', priority: 'Medium', status: 'Open', description: 'Please enable VPN credentials for remote testing.' },
        { employee: empRecords[3].id, subject: 'Form 16 / Tax regime query', category: 'Payroll', priority: 'Low', status: 'Resolved', description: 'Wanted to confirm New vs Old tax regime selection.' },
      ],
    });
  }

  const existingShoutOuts = await prisma.shoutOut.count();
  if (existingShoutOuts === 0) {
    await prisma.shoutOut.createMany({
      data: [
        { author: empRecords[1].id, content: 'Welcome to EverPeople! Excited to have everyone on our new HR & Payroll platform.', type: 'announcement', announcementByAdmin: true },
        { author: empRecords[2].id, content: 'Huge shoutout to @Rahul Sharma for migrating our database and storage smoothly!', type: 'shoutout', shoutoutTo: empRecords[0].id },
      ],
    });
  }

  console.log('Demo data seeded successfully!');
  process.exit(0);
}

main().catch((err) => {
  console.error('Seed demo data error:', err);
  process.exit(1);
});
