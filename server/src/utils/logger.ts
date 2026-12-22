import type { Request } from 'express';
import type { Prisma } from '@prisma/client';
import prisma from '../config/prisma.js';

interface LogActivityInput {
  action: string;
  entity: string;
  description: string;
  entityId?: string | null;
  performedBy?: Record<string, unknown> | null;
  details?: Record<string, unknown> | null;
  status?: string;
  req?: Request | null;
}

export async function logActivity({
  action,
  entity,
  description,
  entityId = null,
  performedBy = null,
  details = null,
  status = 'success',
  req = null,
}: LogActivityInput) {
  try {
    const ipAddress = req?.headers['x-forwarded-for']?.toString() || req?.ip || 'Unknown';
    const userAgent = req?.headers['user-agent'] || 'Unknown';

    return await prisma.activityLog.create({
      data: {
        action,
        entity,
        entityId: entityId ? String(entityId) : null,
        description,
        performedBy: (performedBy ?? { name: 'System' }) as Prisma.InputJsonValue,
        details: (details ?? undefined) as Prisma.InputJsonValue | undefined,
        status,
        ipAddress,
        userAgent,
      },
    });
  } catch (error) {
    console.error('[ActivityLog] Failed to save log:', error);
    return null;
  }
}
