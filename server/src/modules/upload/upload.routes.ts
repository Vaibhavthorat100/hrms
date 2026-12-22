import { Router, type Response } from 'express';
import multer from 'multer';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';
import { uploadFileToSupabase } from '../../config/supabaseStorage.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

router.post('/', authenticate, upload.single('file'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file provided' });
      return;
    }

    const folder = typeof req.body?.folder === 'string' ? req.body.folder : 'employee_documents';
    const uploaded = await uploadFileToSupabase(req.file.buffer, {
      folder,
      fileName: req.file.originalname || 'document',
      contentType: req.file.mimetype || 'application/octet-stream',
    });

    res.json({
      success: true,
      url: uploaded.url,
      path: uploaded.path,
      name: req.file.originalname,
      size: req.file.size,
      type: req.file.mimetype,
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
