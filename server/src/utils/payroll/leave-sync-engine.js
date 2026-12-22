import prisma from '../../config/prisma.js';
import { calculateEffectiveLeaveDays } from '../leave-calculator.js';

/**
 * Calculate monthly leave summary counts from a list of leave day items.
 */
function calculateLeaveSummary(leaves = []) {
    let totalDays = 0;
    let paidLeaves = 0;
    let unpaidLeaves = 0;
    let halfDayPaidLeaves = 0;
    let halfDayUnpaidLeaves = 0;

    for (const leave of leaves) {
        const type = (leave.leaveType || "").toLowerCase();
        if (type.includes("unpaid")) {
            if (type.includes("half")) {
                halfDayUnpaidLeaves += 1;
                totalDays += 0.5;
            } else {
                unpaidLeaves += 1;
                totalDays += 1;
            }
        } else {
            if (type.includes("half")) {
                halfDayPaidLeaves += 1;
                totalDays += 0.5;
            } else {
                paidLeaves += 1;
                totalDays += 1;
            }
        }
    }

    return {
        totalDays,
        paidLeaves,
        unpaidLeaves,
        halfDayPaidLeaves,
        halfDayUnpaidLeaves,
    };
}

/**
 * Sync Engine to bridge LeaveApplications with Payroll Leave Summaries
 * Ensures Holidays, Weekends, and Annual Quotas are respected.
 */
export async function syncLeaveApplicationToPayroll(applicationId) {
    try {
        // 1. Resolve Application and Employee
        const triggerApplication = await prisma.leaveApplication.findUnique({
            where: { id: applicationId }
        });
        if (!triggerApplication) return;
        
        const employeeId = triggerApplication.employee;
        const employee = await prisma.employee.findUnique({
            where: { id: employeeId }
        });
        if (!employee) return;

        console.log(`[LeaveSync] Total Refresh Triggered for ${employee.personalDetails?.firstName} (Due to application update)`);

        // 2. Fetch ALL approved applications for this employee in the current year
        const currentYear = new Date().getFullYear();
        const yearStart = new Date(currentYear, 0, 1);
        const allApprovedApps = await prisma.leaveApplication.findMany({
            where: {
                employee: employeeId,
                status: { equals: 'approved', mode: 'insensitive' },
                OR: [
                    { startDate: { gte: yearStart } },
                    { endDate: { gte: yearStart } }
                ]
            }
        });

        // 3. Extract and Deduplicate ALL Working Days
        const distinctDates = new Map(); // DateString -> { reason, type, approvedBy }

        for (const app of allApprovedApps) {
            console.log(`[LeaveSync] Processing App: ${app.leaveType} (${app.startDate.toDateString()} - ${app.endDate.toDateString()})`);
            const effectiveData = await calculateEffectiveLeaveDays(employeeId, app.startDate, app.endDate);
            console.log(`[LeaveSync]   Effective Days: ${effectiveData.totalEffectiveDays} / ${effectiveData.totalCalendarDays}`);
            
            effectiveData.details.forEach(day => {
                const dateKey = new Date(day.date).toISOString().split('T')[0];
                if (!day.isDeductable) {
                    console.log(`[LeaveSync]   SKIP: ${dateKey} (${day.reason})`);
                    return;
                }
                
                // Add to map (first one wins or we can prioritize)
                if (!distinctDates.has(dateKey)) {
                    console.log(`[LeaveSync]   ADD: ${dateKey}`);
                    distinctDates.set(dateKey, {
                        dateStr: dateKey,
                        reason: app.reason || 'Approved Leave',
                        leaveType: app.leaveType,
                        approvedBy: app.approvedBy,
                        approvedAt: app.approvedAt || app.createdAt
                    });
                }
            });
        }

        // 4. Group Distinct Dates by Month
        const monthlyGroups = {};
        distinctDates.forEach((info) => {
            const date = new Date(info.dateStr);
            const key = `${date.getFullYear()}-${date.getMonth() + 1}`;
            if (!monthlyGroups[key]) monthlyGroups[key] = [];
            monthlyGroups[key].push(info);
        });

        // 5. Process each month (Overwrite/Update records)
        const affectedMonths = Object.keys(monthlyGroups);
        
        for (const key of affectedMonths) {
            const [year, month] = key.split('-').map(Number);
            const items = monthlyGroups[key];
            
            let leaveRecord = await prisma.leave.findUnique({
                where: {
                    employeeId_month_year: { employeeId, month, year }
                }
            });

            const existingLeaves = Array.isArray(leaveRecord?.leaves) ? leaveRecord.leaves : [];
            let nextStatus = leaveRecord?.status || 'Approved';

            if (leaveRecord && (leaveRecord.status === 'Draft' || existingLeaves.length === 0)) {
                // If it's a draft or empty, we allow the sync to upgrade it to Approved/Synced state
                nextStatus = 'Approved';
                console.log(`[LeaveSync] Upgrading Draft record for ${employee.personalDetails?.firstName} in Month ${month}`);
            }

            // 5.1 PRE-RECONCILIATION PURGE
            // To ensure industry standards and accurate totals, we clear any existing data for this month
            // that doesn't match the new distinct set. This removes old placeholder or corrupted data.
            console.log(`[LeaveSync] Reconciling Month ${month}/${year}. Clearing existing ${existingLeaves.length} records.`);
            
            // Sync the leaves array precisely to the distinct set for this month
            // IMPORTANT: We map application types to valid payroll enum types ["Paid", "Unpaid"]
            const newLeavesItems = items.map(item => {
                const type = (item.leaveType || "").toLowerCase();
                let mappedType = "Paid"; // Default for Sick/Casual/Paid
                
                if (type.includes("unpaid")) {
                    mappedType = type.includes("half") ? "Half-Day Unpaid" : "Unpaid";
                } else {
                    mappedType = type.includes("half") ? "Half-Day Paid" : "Paid";
                }

                return {
                    date: new Date(item.dateStr),
                    leaveType: mappedType,
                    reason: item.reason,
                    approvedBy: item.approvedBy,
                    approvedAt: item.approvedAt
                };
            });

            const summary = calculateLeaveSummary(newLeavesItems);
            const thisMonthUnpaid = summary.unpaidLeaves + (summary.halfDayUnpaidLeaves * 0.5);
            const existingBalance = (leaveRecord?.annualLeaveBalance && typeof leaveRecord.annualLeaveBalance === 'object')
                ? leaveRecord.annualLeaveBalance
                : {};
            const updatedBalance = {
                ...existingBalance,
                thisMonthUnpaid
            };

            if (leaveRecord) {
                leaveRecord = await prisma.leave.update({
                    where: { id: leaveRecord.id },
                    data: {
                        leaves: newLeavesItems,
                        summary,
                        annualLeaveBalance: updatedBalance,
                        status: nextStatus
                    }
                });
            } else {
                leaveRecord = await prisma.leave.create({
                    data: {
                        employeeId,
                        employeeCode: employee.employeeId,
                        employeeName: `${employee.personalDetails?.firstName} ${employee.personalDetails?.lastName}`,
                        organizationId: employee.jobDetails?.organizationId || null,
                        organizationType: employee.organizationType || 'Company',
                        department: employee.jobDetails?.department || 'General',
                        month,
                        year,
                        leaves: newLeavesItems,
                        summary,
                        annualLeaveBalance: updatedBalance,
                        status: 'Approved'
                    }
                });
            }
            console.log(`[LeaveSync] Reconciled: ${summary.paidLeaves} Paid days for ${employee.personalDetails?.firstName}`);
        }

        // 6. Global Re-balance
        // Update monthly balances across all records for this employee in the current year
        const orgId = employee.jobDetails?.organizationId || null;
        let totalEntitled = employee?.totalLeaveEntitled;

        if (!totalEntitled && orgId) {
            const config = await prisma.payrollConfig.findFirst({
                where: { company: orgId }
            });
            totalEntitled = config?.annualPaidLeaveQuota ||
                            employee?.annualLeaveBalance ||
                            employee?.payslipStructure?.totalLeaveEntitled ||
                            0;
        } else if (!totalEntitled) {
            totalEntitled = employee?.annualLeaveBalance ||
                            employee?.payslipStructure?.totalLeaveEntitled ||
                            0;
        }

        const allYearLeaves = await prisma.leave.findMany({
            where: { employeeId, year: currentYear }
        });

        for (const monthRecord of allYearLeaves) {
            const recSummary = monthRecord.summary || {};
            const balanceAtMonthStart = totalEntitled;
            const thisMonthPaidUsed = (recSummary.paidLeaves || 0) +
                                      ((recSummary.halfDayPaidLeaves || 0) * 0.5);
            const balanceAtMonthEnd = balanceAtMonthStart - thisMonthPaidUsed;

            await prisma.leave.update({
                where: { id: monthRecord.id },
                data: {
                    annualLeaveBalance: {
                        totalEntitled,
                        used: thisMonthPaidUsed,
                        remaining: balanceAtMonthEnd,
                        balanceAtMonthStart,
                        thisMonthUnpaid: (recSummary.unpaidLeaves || 0) +
                                         ((recSummary.halfDayUnpaidLeaves || 0) * 0.5)
                    }
                }
            });
        }

        console.log(`[LeaveSync] Successfully re-synced all ${allApprovedApps.length} applications for ${employee.personalDetails?.firstName}`);
    } catch (error) {
        console.error('[LeaveSync] Critical Error:', error);
        throw error;
    }
}
