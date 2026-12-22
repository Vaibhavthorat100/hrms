import prisma from '../../config/prisma.js';
import { StatutoryCalculator } from '../statutoryCalculations.js';

const DAY_MAP = {
  Sunday: 0,
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
};

const DEFAULT_WORKING_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const MONTHLY_PAID_LEAVE_QUOTA = 4;
const PF_WAGE_CEILING = 15000;
const ESIC_WAGE_CEILING = 21000;

/**
 * Fetch leave, attendance, holiday, and weekly-off metrics for an employee in a given month.
 */
async function calculateAttendanceAndLeaves(employee, month, year, startDate, endDate, initialLopDays = 0) {
  const empId = employee.id || employee._id;
  let lopDays = initialLopDays;
  let paidLeaves = 0;
  let actualPresentDays = 0;
  let halfDays = 0;
  let weeklyOffs = 0;
  let holidaysCount = 0;

  try {
    // a. Get Leaves (Include Draft and Approved)
    const leaveRecord = await prisma.leave.findFirst({
      where: {
        employeeId: empId,
        month,
        year,
        status: { in: ['Approved', 'Draft'] },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (leaveRecord && leaveRecord.summary) {
      const summary = leaveRecord.summary;
      // 1. Add explicitly marked Unpaid leaves
      const explicitlyUnpaid =
        (summary.unpaidLeaves || 0) + (summary.halfDayUnpaidLeaves || 0) * 0.5;
      lopDays += explicitlyUnpaid;

      // 2. Get total Paid leaves taken (Casual, Sick, etc. are mapped to 'Paid' in summary)
      let totalPaidLeavesTaken =
        (summary.paidLeaves || 0) + (summary.halfDayPaidLeaves || 0) * 0.5;

      // 3. ENFORCE MONTHLY QUOTA: If paid leaves exceed 4 days, convert excess to LOP (Automatic)
      if (totalPaidLeavesTaken > MONTHLY_PAID_LEAVE_QUOTA) {
        lopDays += totalPaidLeavesTaken - MONTHLY_PAID_LEAVE_QUOTA;
        totalPaidLeavesTaken = MONTHLY_PAID_LEAVE_QUOTA;
      }

      paidLeaves = totalPaidLeavesTaken;
    }

    // b. Get Absent Days from Attendance (that are not covered by leaves)
    const absentRecords = await prisma.attendance.findMany({
      where: {
        employee: empId,
        date: { gte: startDate, lte: endDate },
        status: 'Absent',
      },
    });

    // c. HOLIDAY-AWARE LOP (Keka Standard): Exclude absent days that fall on holidays
    let effectiveAbsentDays = absentRecords.length;
    const holidayDates = new Set();

    try {
      const empOrgId = employee.jobDetails?.organizationId;
      const empOfficeId = employee.jobDetails?.assignedOfficeId;
      let empHolidayListId = employee.jobDetails?.holidayListId;

      // AUTO-RESOLVE: Find holiday list from employee's branch/office location
      if (!empHolidayListId && empOfficeId) {
        const listForOffice = await prisma.holidayList.findFirst({
          where: {
            applicableLocations: { has: empOfficeId },
            year,
            status: 'Active',
          },
        });
        if (listForOffice) empHolidayListId = listForOffice.id;
      }

      // FALLBACK: Use the default holiday list for the org
      if (!empHolidayListId && empOrgId) {
        const defaultList = await prisma.holidayList.findFirst({
          where: {
            organizationId: empOrgId,
            year,
            isDefault: true,
            status: 'Active',
          },
        });
        if (defaultList) empHolidayListId = defaultList.id;
      }

      const holidayWhere = {
        status: 'Active',
        date: { gte: startDate, lte: endDate },
        isRestricted: { not: true }, // Only mandatory holidays auto-exclude LOP
      };

      if (empHolidayListId) {
        holidayWhere.holidayListId = empHolidayListId;
      } else if (empOrgId) {
        holidayWhere.organizationId = empOrgId;
      }

      const holidays = await prisma.holiday.findMany({ where: holidayWhere });
      holidays.forEach((h) => {
        const start = new Date(h.date);
        const end = h.endDate ? new Date(h.endDate) : start;
        const days = h.numberOfDays || 1;
        for (let i = 0; i < days; i++) {
          const d = new Date(start);
          d.setDate(d.getDate() + i);
          if (d <= end) holidayDates.add(d.toDateString());
        }
      });

      // CLAIMED RESTRICTED HOLIDAYS EXCLUSION
      try {
        const claims = await prisma.restrictedHolidayClaim.findMany({
          where: {
            employeeId: empId,
            status: 'Approved',
            date: { gte: startDate, lte: endDate },
          },
        });

        claims.forEach((claim) => {
          if (claim.date) holidayDates.add(new Date(claim.date).toDateString());
        });
      } catch (claimErr) {
        console.error(
          `Error fetching restricted claims for LOP exclusion (${employee.employeeId}):`,
          claimErr
        );
      }

      const nonHolidayAbsents = absentRecords.filter(
        (rec) => !holidayDates.has(new Date(rec.date).toDateString())
      );
      effectiveAbsentDays = nonHolidayAbsents.length;
    } catch (holidayErr) {
      console.error(
        `Error fetching holidays for LOP exclusion (${employee.employeeId}):`,
        holidayErr
      );
    }

    lopDays += effectiveAbsentDays;

    // d. Get Present Days from Attendance
    const presentRecords = await prisma.attendance.findMany({
      where: {
        employee: empId,
        date: { gte: startDate, lte: endDate },
        status: { in: ['Present', 'Half-Day'] },
      },
    });

    presentRecords.forEach((rec) => {
      const status = (rec.status || '').toLowerCase();
      if (status === 'present') {
        actualPresentDays += 1;
      } else if (status.includes('half')) {
        actualPresentDays += 0.5;
        halfDays += 1;
      }
    });

    // e. Calculate Weekly Offs and Holiday Overlap
    const weeklyOffDates = new Set();
    const shift = employee.jobDetails?.defaultShift
      ? await prisma.workingShift.findUnique({
          where: { id: employee.jobDetails.defaultShift },
        })
      : null;

    const workingDaysList = shift?.workingDays || DEFAULT_WORKING_DAYS;
    const workingDayNumbers = workingDaysList.map((d) => DAY_MAP[d]);

    const current = new Date(startDate.getTime());
    while (current <= endDate) {
      if (!workingDayNumbers.includes(current.getDay())) {
        weeklyOffs++;
        weeklyOffDates.add(current.toDateString());
      }
      current.setDate(current.getDate() + 1);
    }

    // Resolve Effective Holidays (exclude holidays falling on weekly offs)
    holidayDates.forEach((dateStr) => {
      if (!weeklyOffDates.has(dateStr)) {
        holidaysCount++;
      }
    });
  } catch (err) {
    console.error(`Error fetching leaves/attendance for ${employee.employeeId}:`, err);
  }

  return {
    lopDays,
    paidLeaves,
    actualPresentDays,
    halfDays,
    weeklyOffs,
    holidays: holidaysCount,
  };
}

/**
 * Fetch approved overtime hours and compute overtime pay for the period.
 */
async function calculateOvertime(
  employee,
  standardBasic,
  startDate,
  endDate,
  initialPayrollConfig = null
) {
  const empId = employee.id || employee._id;
  let overtimeHours = 0;
  let payrollConfig = initialPayrollConfig;

  try {
    if (!payrollConfig && employee.jobDetails?.organizationId) {
      payrollConfig = await prisma.payrollConfig.findFirst({
        where: { company: employee.jobDetails.organizationId },
      });
    }

    const otRequests = await prisma.overtimeRequest.findMany({
      where: {
        employee: empId,
        status: 'Approved',
        date: { gte: startDate, lte: endDate },
      },
    });

    overtimeHours = otRequests.reduce((sum, req) => sum + (req.hours || 0), 0);
  } catch (err) {
    console.error('Error fetching overtime for salary calc:', err);
  }

  let overtimeRate = employee.salaryDetails?.overtimeRate || 0;
  if (!overtimeRate && payrollConfig) {
    if (payrollConfig.overtimeCalculationType === 'Fixed') {
      overtimeRate = payrollConfig.overtimeRate || 0;
    } else {
      const workingDays = payrollConfig.workingDaysPerMonth || 26;
      const shiftHours = employee.workingHr || 9;
      const hourlyRate = standardBasic / workingDays / shiftHours;
      overtimeRate = hourlyRate * (payrollConfig.overtimeRate || 1.5);
    }
  }

  return {
    overtimeHours,
    overtimeAmount: Math.round(overtimeHours * overtimeRate),
  };
}

/**
 * Fetch active approved loans and collect installments due within the period.
 */
async function calculateLoanDeductions(empId, startDate, endDate) {
  let loanDeductionsAmount = 0;
  const loanDeductionsList = [];

  try {
    const activeLoans = await prisma.loan.findMany({
      where: {
        employee: empId,
        status: 'Approved',
      },
    });

    for (const loan of activeLoans) {
      const schedule = Array.isArray(loan.repaymentSchedule) ? loan.repaymentSchedule : [];
      const pendingInstallment = schedule.find(
        (inst) =>
          inst.status === 'Pending' &&
          new Date(inst.dueDate) >= startDate &&
          new Date(inst.dueDate) <= endDate
      );

      if (pendingInstallment) {
        loanDeductionsAmount += pendingInstallment.amount;
        loanDeductionsList.push({
          name: `Loan Repayment (${loan.type})`,
          amount: pendingInstallment.amount,
          loanId: loan.id,
          installmentId: pendingInstallment.id || pendingInstallment._id,
        });
      }
    }
  } catch (err) {
    console.error('Error fetching loans for salary calc:', err);
  }

  return { loanDeductionsAmount, loanDeductionsList };
}

/**
 * Fetch pending retro adjustments for the employee.
 */
async function calculateRetroAdjustments(empId) {
  let retroEarnings = 0;
  let retroDeductions = 0;
  const retroList = [];

  try {
    const pendingRetros = await prisma.retroAdjustment.findMany({
      where: {
        employeeId: empId,
        status: 'Pending',
      },
    });

    for (const retro of pendingRetros) {
      if (retro.type === 'Earning') {
        retroEarnings += retro.amount;
      } else {
        retroDeductions += retro.amount;
      }
      retroList.push({
        name: `${retro.componentName} (${retro.adjustmentType})`,
        amount: retro.amount,
        type: retro.type,
        retroId: retro.id,
      });
    }
  } catch (err) {
    console.error('Error fetching retros for salary calc:', err);
  }

  return { retroEarnings, retroDeductions, retroList };
}

/**
 * Fetch approved variable pay inputs for the employee and month/year.
 */
async function calculateVariablePay(empId, month, year) {
  let variablePayAmount = 0;
  const variablePayList = [];

  try {
    const varInputs = await prisma.payrollVariableInput.findMany({
      where: {
        employeeId: empId,
        month,
        year,
        status: 'Approved',
      },
    });

    if (varInputs.length > 0) {
      const componentIds = [...new Set(varInputs.map((v) => v.componentId).filter(Boolean))];
      const configs =
        componentIds.length > 0
          ? await prisma.variablePayConfig.findMany({
              where: { id: { in: componentIds } },
            })
          : [];
      const configMap = new Map(configs.map((c) => [c.id, c]));

      for (const input of varInputs) {
        const config = configMap.get(input.componentId);
        variablePayAmount += input.payoutAmount;
        variablePayList.push({
          name: config?.name || 'Variable Pay',
          amount: input.payoutAmount,
          configId: config?.id || input.componentId,
        });
      }
    }
  } catch (err) {
    console.error('Error fetching variable pay for salary calc:', err);
  }

  return { variablePayAmount, variablePayList };
}

/**
 * Calculate monthly TDS (Income Tax) under New or Old regime with 4% Health & Education Cess.
 */
function calculateMonthlyTDS(employee, grossSalary, lopAmount) {
  if (!employee.isTDSApplicable) return null;

  const regime = employee.taxRegime || 'new';
  const annualGross = (grossSalary - lopAmount) * 12;
  let annualTax = 0;

  if (regime === 'new') {
    // New Regime FY 2025-26 (Budget 2025)
    // 0-4L: NIL, 4-8L: 5%, 8-12L: 10%, 12-16L: 15%, 16-20L: 20%, 20-24L: 25%, >24L: 30%
    // Standard deduction: ₹75,000
    const taxableIncome = Math.max(0, annualGross - 75000);
    if (taxableIncome <= 400000) annualTax = 0;
    else if (taxableIncome <= 800000) annualTax = (taxableIncome - 400000) * 0.05;
    else if (taxableIncome <= 1200000) annualTax = 20000 + (taxableIncome - 800000) * 0.1;
    else if (taxableIncome <= 1600000) annualTax = 60000 + (taxableIncome - 1200000) * 0.15;
    else if (taxableIncome <= 2000000) annualTax = 120000 + (taxableIncome - 1600000) * 0.2;
    else if (taxableIncome <= 2400000) annualTax = 200000 + (taxableIncome - 2000000) * 0.25;
    else annualTax = 300000 + (taxableIncome - 2400000) * 0.3;

    // Section 87A rebate: Full tax rebate if taxable income <= ₹12L (new budget)
    if (taxableIncome <= 1200000) annualTax = 0;
  } else {
    // Old Regime
    // 0-2.5L: NIL, 2.5-5L: 5%, 5-10L: 20%, >10L: 30%
    // Standard deduction: ₹50,000; Section 80C max limit: ₹150,000
    const taxableIncome = Math.max(0, annualGross - 50000 - 150000);

    if (taxableIncome <= 250000) annualTax = 0;
    else if (taxableIncome <= 500000) annualTax = (taxableIncome - 250000) * 0.05;
    else if (taxableIncome <= 1000000) annualTax = 12500 + (taxableIncome - 500000) * 0.2;
    else annualTax = 112500 + (taxableIncome - 1000000) * 0.3;

    // Section 87A rebate: Full tax rebate if taxable income <= ₹5L
    if (taxableIncome <= 500000) annualTax = 0;
  }

  // Add 4% Health & Education Cess
  annualTax = Math.round(annualTax * 1.04);
  const monthlyTDS = Math.round(annualTax / 12);

  if (monthlyTDS <= 0) return null;

  return {
    name: `Income Tax (TDS - ${regime === 'new' ? 'New' : 'Old'} Regime)`,
    calculatedAmount: monthlyTDS,
    autoCalculated: true,
    regime,
  };
}

/**
 * Fetch StatutoryConfig for a given state (case-insensitive).
 */
export async function fetchStatutoryConfig(workState) {
  if (!workState) return null;
  return prisma.statutoryConfig.findFirst({
    where: {
      state: { equals: workState, mode: 'insensitive' },
    },
  });
}

/**
 * Calculate full salary components (earnings, statutory & non-statutory deductions, net pay, attendance summary)
 * for a plain Prisma employee object.
 *
 * @param {Object} employee - Plain employee object from Prisma.
 * @param {number} [month] - 1-based month (defaults to current month).
 * @param {number} [year] - Full year (defaults to current year).
 * @param {Object} [options] - Optional overrides: { statutoryConfig, workingDaysInMonth, lopDays, payrollConfig }.
 * @returns {Promise<Object>} Calculated salary breakdown.
 */
export async function calculateSalaryComponents(employee, month, year, options = {}) {
  const now = new Date();
  const resolvedMonth = Number(month || options.month || now.getMonth() + 1);
  const resolvedYear = Number(year || options.year || now.getFullYear());
  const workingDaysInMonth = Number(
    options.workingDaysInMonth || new Date(resolvedYear, resolvedMonth, 0).getDate()
  );

  const structure = employee?.payslipStructure;
  if (!structure) {
    throw new Error('Salary structure (payslipStructure) is missing for this employee.');
  }

  const empId = employee.id || employee._id;
  const startDate = new Date(resolvedYear, resolvedMonth - 1, 1);
  const endDate = new Date(resolvedYear, resolvedMonth, 0, 23, 59, 59);
  const standardBasic = structure.basicSalary || 0;

  // 1-5. Gather attendance/leaves, overtime, loans, retros, and variable pay
  const [attendanceInfo, overtimeInfo, loanInfo, retroInfo, variablePayInfo] = await Promise.all([
    calculateAttendanceAndLeaves(
      employee,
      resolvedMonth,
      resolvedYear,
      startDate,
      endDate,
      options.lopDays || 0
    ),
    calculateOvertime(employee, standardBasic, startDate, endDate, options.payrollConfig || null),
    calculateLoanDeductions(empId, startDate, endDate),
    calculateRetroAdjustments(empId),
    calculateVariablePay(empId, resolvedMonth, resolvedYear),
  ]);

  const { lopDays, paidLeaves, halfDays, weeklyOffs, holidays } = attendanceInfo;
  const { overtimeHours, overtimeAmount } = overtimeInfo;
  const { loanDeductionsAmount, loanDeductionsList } = loanInfo;
  const { retroEarnings, retroDeductions, retroList } = retroInfo;
  const { variablePayAmount, variablePayList } = variablePayInfo;

  let basicSalary = standardBasic; // MNC Standard: Display full basic in Earnings
  let lopAmount = 0;

  const joiningDate = employee.personalDetails?.dateOfJoining
    ? new Date(employee.personalDetails.dateOfJoining)
    : null;
  const periodStart = new Date(resolvedYear, resolvedMonth - 1, 1);
  const periodEnd = new Date(resolvedYear, resolvedMonth, 0);

  // Mid-month joining proration (affects Earnings directly)
  if (joiningDate && joiningDate >= periodStart && joiningDate <= periodEnd) {
    const joiningDay = joiningDate.getDate();
    const proratedDays = workingDaysInMonth - joiningDay + 1;
    const prorationFactor = proratedDays / workingDaysInMonth;
    basicSalary = Math.round(standardBasic * prorationFactor);
  }

  // Calculate LOP Amount (shown as deduction instead of subtracting from basicSalary)
  if (lopDays > 0 && workingDaysInMonth > 0 && standardBasic > 0) {
    lopAmount = Math.round((standardBasic / workingDaysInMonth) * lopDays);
  }

  const earnings = structure.earnings || [];
  const calculatedEarnings = earnings
    .filter((e) => e.enabled)
    .map((earning) => {
      const amount =
        earning.calculationType === 'percentage'
          ? (basicSalary * (earning.percentage || 0)) / 100
          : earning.fixedAmount || 0;
      return {
        ...earning,
        calculatedAmount: Math.round(amount),
      };
    });

  if (overtimeAmount > 0) {
    calculatedEarnings.push({
      name: 'Overtime Pay',
      calculatedAmount: overtimeAmount,
      autoCalculated: true,
      hours: overtimeHours,
    });
  }

  for (const v of variablePayList) {
    calculatedEarnings.push({
      name: v.name,
      calculatedAmount: Math.round(v.amount),
      autoCalculated: true,
      configId: v.configId,
    });
  }

  for (const r of retroList) {
    if (r.type === 'Earning') {
      calculatedEarnings.push({
        name: r.name,
        calculatedAmount: Math.round(r.amount),
        autoCalculated: true,
        retroId: r.retroId,
      });
    }
  }

  // Gross Salary (Sum of all earnings including basic)
  const grossSalary =
    basicSalary + calculatedEarnings.reduce((sum, e) => sum + e.calculatedAmount, 0);

  const deductions = structure.deductions || [];
  let calculatedDeductions = deductions
    .filter((d) => d.enabled)
    .map((deduction) => {
      const amount =
        deduction.calculationType === 'percentage'
          ? (basicSalary * (deduction.percentage || 0)) / 100
          : deduction.fixedAmount || 0;
      return {
        ...deduction,
        calculatedAmount: Math.round(amount),
      };
    });

  // LOP AS DEDUCTION
  if (lopAmount > 0) {
    calculatedDeductions.push({
      name: 'Loss of Pay (LOP)',
      calculatedAmount: Math.round(lopAmount),
      autoCalculated: true,
      days: lopDays,
    });
  }

  for (const loan of loanDeductionsList) {
    calculatedDeductions.push({
      name: loan.name,
      calculatedAmount: Math.round(loan.amount),
      autoCalculated: true,
      loanId: loan.loanId,
    });
  }

  for (const r of retroList) {
    if (r.type === 'Deduction') {
      calculatedDeductions.push({
        name: r.name,
        calculatedAmount: Math.round(r.amount),
        autoCalculated: true,
        retroId: r.retroId,
      });
    }
  }

  // ========== AUTO-CALCULATED STATUTORY DEDUCTIONS (India Compliance) ==========
  const removeByName = (keywords) => {
    calculatedDeductions = calculatedDeductions.filter(
      (d) => !keywords.some((kw) => d.name?.toLowerCase().includes(kw.toLowerCase()))
    );
  };

  const totalWorkingDays = workingDaysInMonth - weeklyOffs - holidays;

  // 1. PF (Restricted + Prorated Ceiling)
  if (employee.pfApplicable === 'yes') {
    removeByName(['Provident Fund', 'PF']);

    const presentPlusPaidLeaves = Math.max(0, totalWorkingDays - lopDays);
    const pfWageLimit =
      totalWorkingDays > 0 ? PF_WAGE_CEILING * (presentPlusPaidLeaves / totalWorkingDays) : 0;

    const pfWage = Math.min(basicSalary, pfWageLimit);
    const pfEmployee = Math.round(pfWage * 0.12);
    const pfEmployer = Math.round(pfWage * 0.13);

    calculatedDeductions.push({
      name: 'Provident Fund (PF)',
      calculatedAmount: pfEmployee,
      autoCalculated: true,
      employerContribution: pfEmployer,
    });
  }

  // 2. ESIC (Only if Contracted Gross Salary <= 21,000)
  const contractedGross = structure.grossSalary || 0;
  if (employee.esicApplicable === 'yes' && contractedGross <= ESIC_WAGE_CEILING) {
    removeByName(['ESIC', 'Employee State Insurance']);

    const esicEmployee = Math.ceil(grossSalary * 0.0075);
    const esicEmployer = Math.ceil(grossSalary * 0.0325);

    calculatedDeductions.push({
      name: 'ESIC',
      calculatedAmount: esicEmployee,
      autoCalculated: true,
      employerContribution: esicEmployer,
    });
  }

  // 3. Professional Tax (PT)
  const statutoryConfig = options.statutoryConfig || null;
  const workState = employee.jobDetails?.workState || 'Maharashtra';
  const ptAmount = StatutoryCalculator.calculateProfessionalTax(grossSalary, workState, {
    ...statutoryConfig,
    month: resolvedMonth,
  });

  if (ptAmount > 0) {
    removeByName(['Professional Tax', 'PT']);

    calculatedDeductions.push({
      name: 'Professional Tax (PT)',
      calculatedAmount: ptAmount,
      autoCalculated: true,
    });
  }

  // 4. TDS (Income Tax) — Dual Regime
  const tdsEntry = calculateMonthlyTDS(employee, grossSalary, lopAmount);
  if (tdsEntry) {
    calculatedDeductions.push(tdsEntry);
  }

  const totalEarnings = grossSalary;
  const totalDeductions = calculatedDeductions.reduce((sum, d) => sum + d.calculatedAmount, 0);
  const netSalary = Math.round(totalEarnings - totalDeductions);

  return {
    basicSalary,
    standardBasic,
    earnings: calculatedEarnings,
    deductions: calculatedDeductions,
    totalEarnings,
    totalDeductions,
    netSalary,
    salaryType: structure.salaryType,
    lopAmount: Math.round(lopAmount),
    lopDays,
    overtimeHours,
    overtimeAmount,
    loanDeductions: loanDeductionsAmount,
    loanDeductionsList,
    retroEarnings,
    retroDeductions,
    retroList,
    variablePayAmount,
    variablePayList,
    totalDays: workingDaysInMonth,
    weeklyOffs,
    halfDays,
    holidays,
    paidLeaves,
    workingDays: totalWorkingDays,
    presentDays: Math.max(0, totalWorkingDays - lopDays - paidLeaves),
    paidDays: Math.max(0, totalWorkingDays - lopDays),
  };
}

/**
 * Replicate Employee pre-save / updateComputedSalary logic for a plain Prisma employee object.
 * Resolves StatutoryConfig by workState if not explicitly passed and returns the updated payslipStructure.
 *
 * @param {Object} employee - Plain employee object from Prisma.
 * @param {Object|null} [statutoryConfig] - Optional pre-fetched StatutoryConfig.
 * @param {Object} [options] - Optional calculation options.
 * @returns {Promise<Object>} Updated payslipStructure object.
 */
export async function updateComputedSalary(employee, statutoryConfig = null, options = {}) {
  let resolvedStatutoryConfig = statutoryConfig;
  if (!resolvedStatutoryConfig && employee?.jobDetails?.workState) {
    try {
      resolvedStatutoryConfig = await fetchStatutoryConfig(employee.jobDetails.workState);
    } catch {
      resolvedStatutoryConfig = null;
    }
  }

  const calculated = await calculateSalaryComponents(
    employee,
    options.month,
    options.year,
    { ...options, statutoryConfig: resolvedStatutoryConfig }
  );

  return {
    ...employee.payslipStructure,
    totalEarnings: calculated.totalEarnings,
    totalDeductions: calculated.totalDeductions,
    netSalary: calculated.netSalary,
  };
}
