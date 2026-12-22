import prisma from '../config/prisma.js';

export async function calculateEffectiveLeaveDays(employeeId, startDate, endDate) {
    const start = new Date(startDate);
    const end = new Date(endDate);
    
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);

    if (start > end) {
        throw new Error("Start date must be before end date");
    }

    const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee) {
        throw new Error("Employee not found");
    }

    const orgId = employee.jobDetails?.organizationId;
    const officeId = employee.jobDetails?.assignedOfficeId;

    let shift = orgId
        ? await prisma.workingShift.findFirst({ where: { organizationId: orgId, isDefault: true } })
        : null;
    const workingDays = shift && shift.workingDays && shift.workingDays.length > 0 
        ? shift.workingDays 
        : ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

    let holidayList = null;
    if (officeId) {
        holidayList = await prisma.holidayList.findFirst({
            where: {
                applicableLocations: { has: officeId },
                status: "Active"
            }
        });
    }
    if (!holidayList && orgId) {
        holidayList = await prisma.holidayList.findFirst({
            where: {
                organizationId: orgId,
                isDefault: true,
                status: "Active"
            }
        });
    }

    const mandatoryHolidays = holidayList
        ? await prisma.holiday.findMany({
            where: {
                holidayListId: holidayList.id,
                isRestricted: false,
                status: "Active"
            }
        })
        : [];

    const year = start.getFullYear();
    const claims = await prisma.restrictedHolidayClaim.findMany({
        where: {
            employeeId: employee.id,
            year: year,
            status: "Approved"
        }
    });

    const claimedHolidayIds = claims.map(c => c.holidayId).filter(Boolean);
    const claimedHolidays = claimedHolidayIds.length > 0
        ? await prisma.holiday.findMany({ where: { id: { in: claimedHolidayIds } } })
        : [];

    let currentDate = new Date(start);
    const details = [];
    let totalEffectiveDays = 0;

    const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

    while (currentDate <= end) {
        const dateStr = currentDate.toISOString().split("T")[0];
        const dayOfWeekName = dayNames[currentDate.getDay()];
        
        let isDeductable = true;
        let reason = "Working Day";

        if (!workingDays.includes(dayOfWeekName)) {
            isDeductable = false;
            reason = "Weekend / Weekly Off";
        } else {
            const mandatoryMatch = mandatoryHolidays.find(h => {
                const hDate = new Date(h.date);
                return hDate.toISOString().split("T")[0] === dateStr;
            });

            if (mandatoryMatch) {
                isDeductable = false;
                reason = `Holiday: ${mandatoryMatch.name}`;
            } else {
                const claimMatch = claimedHolidays.find(h => {
                    if (!h || !h.date) return false;
                    const hDate = new Date(h.date);
                    return hDate.toISOString().split("T")[0] === dateStr;
                });

                if (claimMatch) {
                    isDeductable = false;
                    reason = `Claimed Holiday: ${claimMatch.name}`;
                }
            }
        }

        if (isDeductable) {
            totalEffectiveDays++;
        }

        details.push({
            date: dateStr,
            dayOfWeek: dayOfWeekName,
            isDeductable,
            reason
        });

        currentDate.setDate(currentDate.getDate() + 1);
    }

    return {
        totalCalendarDays: details.length,
        totalEffectiveDays,
        details,
        shiftApplied: shift ? shift.name : "Default Standard Shift",
        workingDaysConfigured: workingDays
    };
}
