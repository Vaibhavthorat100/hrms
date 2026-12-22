import { Router, type Response } from 'express';
import prisma from '../../config/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';

const router = Router();
router.use(authenticate);

// GET /api/users/:id
router.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id || '');
    if (!id) {
      res.status(400).json({ error: 'Invalid User ID format' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id },
      omit: { password: true },
    });

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    res.json({ user });
  } catch (error) {
    console.error('Error fetching user:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

export default router;
