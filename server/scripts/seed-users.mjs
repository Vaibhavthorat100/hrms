import 'dotenv/config';
import bcrypt from 'bcryptjs';
import prisma from '../dist/config/prisma.js';

async function main() {
  console.log('Connecting to PostgreSQL via Prisma...');

  // 1. Super Admin
  const superAdminEmail = 'owner@bizmate.com';
  const superAdminPass = 'SuperSecurePassword123!';
  const existingSuperAdmin = await prisma.user.findUnique({
    where: { email: superAdminEmail },
  });

  if (!existingSuperAdmin) {
    await prisma.user.create({
      data: {
        name: 'Platform Owner',
        email: superAdminEmail,
        password: await bcrypt.hash(superAdminPass, 12),
        role: 'super_admin',
        status: 'active',
        isActive: true,
        isEmailVerified: true,
      },
    });
    console.log('Created Super Admin:', superAdminEmail);
  } else {
    console.log('Super Admin already exists:', superAdminEmail);
  }

  // 2. Organization
  let org = await prisma.organization.findUnique({ where: { orgId: 'ORG001' } });
  if (!org) {
    org = await prisma.organization.create({
      data: {
        orgId: 'ORG001',
        name: 'EverHRMS Demo Corp',
        email: 'admin@everhrms.com',
        phone: '9999999999',
        status: 'Active',
        memberCount: 1,
      },
    });
    console.log('Created Organization:', org.orgId, org.name);
  }

  // 3. Company Admin
  const adminEmail = 'admin@everhrms.com';
  const adminPass = 'Admin@123';
  const existingAdmin = await prisma.user.findUnique({ where: { email: adminEmail } });

  if (!existingAdmin) {
    await prisma.user.create({
      data: {
        name: 'HR Admin',
        email: adminEmail,
        password: await bcrypt.hash(adminPass, 12),
        role: 'admin',
        status: 'active',
        isActive: true,
        isEmailVerified: true,
        organizationId: org.id,
        companyName: org.name,
        plan: 'enterprise',
      },
    });
    console.log('Created Admin:', adminEmail);
  } else {
    console.log('Admin already exists:', adminEmail);
  }

  // 4. Department
  let dept = await prisma.department.findFirst({
    where: { organizationId: org.id, departmentName: 'Engineering' },
  });
  if (!dept) {
    dept = await prisma.department.create({
      data: {
        organizationId: org.id,
        departmentName: 'Engineering',
        status: 'Active',
        createdBy: 'system',
      },
    });
  }

  // 5. Employee
  const empCode = 'EMP001';
  const empEmail = 'employee@everhrms.com';
  const empPass = 'Employee@123';
  const existingEmp = await prisma.employee.findUnique({ where: { employeeId: empCode } });

  if (!existingEmp) {
    await prisma.employee.create({
      data: {
        employeeId: empCode,
        password: await bcrypt.hash(empPass, 12),
        role: 'employee',
        status: 'Active',
        personalDetails: {
          firstName: 'Demo',
          lastName: 'Employee',
          email: empEmail,
          phone: '9876543210',
          gender: 'Male',
          dateOfBirth: '1998-01-15',
          dateOfJoining: '2025-01-01',
        },
        jobDetails: {
          organizationId: org.id,
          departmentId: dept.id,
          department: 'Engineering',
          designation: 'Software Engineer',
          employeeType: 'Full-Time',
          workLocation: 'Maharashtra',
        },
        payslipStructure: {
          salaryType: 'monthly',
          basicSalary: 30000,
          earnings: [{ name: 'HRA', enabled: true, calculationType: 'percentage', percentage: 40, fixedAmount: 0 }],
          deductions: [],
          additionalFields: [],
          totalEarnings: 42000,
          totalDeductions: 0,
          grossSalary: 42000,
          netSalary: 42000,
        },
      },
    });
    console.log('Created Employee:', empCode, empEmail);
  } else {
    console.log('Employee already exists:', empCode);
  }

  console.log('\nSeed complete!');
  process.exit(0);
}

main().catch((err) => {
  console.error('Seed error:', err);
  process.exit(1);
});
