import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

// GET /office-locations
router.get('/office-locations', async (req: AuthenticatedRequest, res: Response) => {
  try {
    let organizationId = typeof req.query.organizationId === 'string' ? req.query.organizationId : undefined;

    if (req.user && req.user.role !== 'super_admin' && req.user.organizationId) {
      organizationId = req.user.organizationId;
    }

    const where: { organizationId?: string } = {};
    if (organizationId) where.organizationId = organizationId;

    const locations = await prisma.officeLocation.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, locations });
  } catch (error) {
    const err = error as Error;
    console.error('Error fetching office locations:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /office-locations
router.post('/office-locations', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = { ...(req.body || {}) };

    if (req.user && req.user.role !== 'super_admin' && req.user.organizationId) {
      body.organizationId = req.user.organizationId;
    }

    if (!body.organizationId) {
      res.status(400).json({ success: false, error: 'Organization ID is required' });
      return;
    }

    const { id: _id, _id: _legacyId, ...createData } = body;
    const location = await prisma.officeLocation.create({
      data: {
        ...createData,
        createdBy: body.createdBy || req.user?.id || 'system',
      },
    });

    res.status(201).json({ success: true, location });
  } catch (error) {
    const err = error as Error;
    console.error('Error creating office location:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /office-locations
router.put('/office-locations', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = { ...(req.body || {}) };
    const { id, _id: _legacyId, ...updateData } = body;

    if (!id) {
      res.status(400).json({ success: false, error: 'Location ID is required' });
      return;
    }

    delete updateData.organizationId;

    const existing = await prisma.officeLocation.findUnique({ where: { id: String(id) } });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Location not found' });
      return;
    }

    const location = await prisma.officeLocation.update({
      where: { id: String(id) },
      data: {
        ...updateData,
        updatedBy: req.user?.id || updateData.updatedBy,
      },
    });

    res.json({ success: true, location });
  } catch (error) {
    const err = error as Error;
    console.error('Error updating office location:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /office-locations
router.delete('/office-locations', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = typeof req.query.id === 'string' ? req.query.id : '';

    if (!id) {
      res.status(400).json({ success: false, error: 'Location ID is required' });
      return;
    }

    await prisma.officeLocation.deleteMany({ where: { id } });

    res.json({ success: true, message: 'Location deleted successfully' });
  } catch (error) {
    const err = error as Error;
    console.error('Error deleting office location:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
