import { Router, type Request, type Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { authenticate, type AuthenticatedRequest } from '../../middlewares/auth.middleware.js';
import { logActivity } from '../../utils/logger.js';
import { sendEmail } from '../../utils/email/service.js';

const router = Router();
const TOKEN_MAX_AGE_SECONDS = 2 * 60 * 60;

const isValidEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const isValidPhone = (v: string) => !v || /^[6-9]\d{9}$/.test(v.replace(/[\s\-]/g, ''));
const isStrongPass = (v: string) =>
  Boolean(v && v.length >= 8 && /[A-Z]/.test(v) && /[!@#$%^&*(),.?":{}|<>]/.test(v));

// Unified Login (Auto-detects Super Admin / Admin vs Employee)
router.post('/login', async (req: Request, res: Response) => {
  try {
    const rawRole = typeof req.body?.role === 'string' ? req.body.role : 'auto';
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!username || !password) {
      res.status(400).json({ message: 'Email / Employee ID and password are required' });
      return;
    }

    let role = rawRole;
    if (role === 'auto') {
      const matchedUser = await prisma.user.findFirst({
        where: {
          OR: [
            { email: { equals: username, mode: 'insensitive' } },
            { employeeId: { equals: username, mode: 'insensitive' } },
          ],
        },
      });

      if (matchedUser) {
        role = 'admin';
      } else {
        const matchedEmp = await prisma.employee.findFirst({
          where: {
            OR: [
              { employeeId: { equals: username, mode: 'insensitive' } },
              { personalDetails: { path: ['email'], equals: username } },
              { personalDetails: { path: ['email'], equals: username.toLowerCase() } },
            ],
          },
        });
        role = matchedEmp ? (matchedEmp.role === 'attendance_only' ? 'attendance_only' : 'employee') : 'none';
      }
    }

    if (role === 'admin') {
      const user = await prisma.user.findFirst({
        where: {
          OR: [
            { email: { equals: username, mode: 'insensitive' } },
            { employeeId: { equals: username, mode: 'insensitive' } },
          ],
        },
      });

      if (!user) {
        res.status(401).json({ message: 'Invalid credentials' });
        return;
      }

      if (user.isActive === false) {
        res.status(403).json({
          message:
            user.status === 'pending'
              ? 'Your account is pending approval.'
              : 'Your account is currently inactive.',
        });
        return;
      }

      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) {
        res.status(401).json({ message: 'Password does not match' });
        return;
      }

      const actualRole = user.role || 'admin';
      const token = jwt.sign(
        {
          id: user.id,
          role: actualRole,
          department: user.department || 'admin',
          organizationId: user.organizationId || null,
        },
        env.jwtSecret,
        { expiresIn: TOKEN_MAX_AGE_SECONDS }
      );

      await prisma.user.update({ where: { id: user.id }, data: { sessionToken: token } });

      res.cookie('authToken', token, {
        httpOnly: true,
        secure: env.nodeEnv === 'production',
        sameSite: env.nodeEnv === 'production' ? 'none' : 'lax',
        path: '/',
        maxAge: TOKEN_MAX_AGE_SECONDS * 1000,
      });

      await logActivity({
        action: 'login',
        entity: 'User',
        entityId: user.id,
        description: `${actualRole} logged in: ${user.email}`,
        performedBy: { userId: user.id, name: user.name, email: user.email, role: actualRole },
        req,
      });

      res.json({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: actualRole,
          department: user.department || 'admin',
          organizationId: user.organizationId || null,
          companyName: user.companyName || '',
        },
      });
      return;
    }

    if (role === 'employee' || role === 'attendance_only') {
      const employee = await prisma.employee.findFirst({
        where: {
          OR: [
            { employeeId: { equals: username, mode: 'insensitive' } },
            { personalDetails: { path: ['email'], equals: username } },
            { personalDetails: { path: ['email'], equals: username.toLowerCase() } },
          ],
        },
      });

      if (!employee || !employee.password) {
        res.status(401).json({ message: 'Invalid credentials' });
        return;
      }

      const isMatch = await bcrypt.compare(password, employee.password);
      if (!isMatch) {
        res.status(401).json({ message: 'Invalid credentials' });
        return;
      }

      const jobDetails = (employee.jobDetails || {}) as Record<string, unknown>;
      const personalDetails = (employee.personalDetails || {}) as Record<string, unknown>;
      const empRole = role === 'attendance_only' ? 'attendance_only' : 'employee';

      const token = jwt.sign(
        {
          id: employee.id,
          role: empRole,
          organizationId: (jobDetails.organizationId as string) || null,
          designation: (jobDetails.designation as string) || undefined,
          department: (jobDetails.department as string) || undefined,
        },
        env.jwtSecret,
        { expiresIn: TOKEN_MAX_AGE_SECONDS }
      );

      await prisma.employee.update({ where: { id: employee.id }, data: { sessionToken: token } });

      res.cookie('authToken', token, {
        httpOnly: true,
        secure: env.nodeEnv === 'production',
        sameSite: env.nodeEnv === 'production' ? 'none' : 'lax',
        path: '/',
        maxAge: TOKEN_MAX_AGE_SECONDS * 1000,
      });

      res.json({
        user: {
          id: employee.id,
          employeeId: employee.employeeId,
          name: `${personalDetails.firstName || ''} ${personalDetails.lastName || ''}`.trim() || employee.employeeId,
          email: (personalDetails.email as string) || '',
          role: empRole,
          organizationId: (jobDetails.organizationId as string) || null,
          department: (jobDetails.department as string) || '',
        },
      });
      return;
    }

    res.status(401).json({ message: 'Invalid credentials' });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Session check
router.get('/session', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      res.json({ user: null });
      return;
    }

    if (req.user.role === 'employee' || req.user.role === 'attendance_only') {
      const emp = await prisma.employee.findUnique({ where: { id: req.user.id } });
      if (!emp) {
        res.json({ user: null });
        return;
      }
      const pd = (emp.personalDetails || {}) as Record<string, unknown>;
      const jd = (emp.jobDetails || {}) as Record<string, unknown>;
      res.json({
        user: {
          id: emp.id,
          _id: emp.id,
          employeeId: emp.employeeId,
          name: `${pd.firstName || ''} ${pd.lastName || ''}`.trim() || emp.employeeId,
          email: (pd.email as string) || '',
          role: req.user.role,
          organizationId: (jd.organizationId as string) || null,
          department: (jd.department as string) || '',
        },
      });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      omit: { password: true },
    });

    res.json({ user: user || null });
  } catch {
    res.json({ user: null });
  }
});

// Logout
router.post('/logout', async (_req: Request, res: Response) => {
  res.clearCookie('authToken', { path: '/' });
  res.clearCookie('employee_token', { path: '/' });
  res.json({ success: true, message: 'Logged out' });
});

// ==========================================
// One-Time Initial Company & Admin Setup (Permanently locks once created)
// ==========================================
router.get('/setup/status', async (_req: Request, res: Response) => {
  try {
    const [orgCount, adminCount] = await Promise.all([
      prisma.organization.count(),
      prisma.user.count({ where: { role: { in: ['admin', 'super_admin'] } } }),
    ]);
    res.json({ needsSetup: orgCount === 0 && adminCount === 0 });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ needsSetup: false, message: err.message });
  }
});

router.post('/setup', async (req: Request, res: Response) => {
  try {
    const {
      companyName,
      companyEmail,
      phone,
      website,
      address,
      adminName,
      adminEmail,
      password,
      confirmPassword,
    } = req.body || {};

    const errors: Record<string, string> = {};

    const cleanCompanyName = String(companyName || '').trim();
    if (!cleanCompanyName || cleanCompanyName.length < 2 || cleanCompanyName.length > 120) {
      errors.companyName = 'Enter a valid company legal name (2-120 characters).';
    } else if (!/^[a-zA-Z0-9\s&.,()'-]+$/.test(cleanCompanyName)) {
      errors.companyName = 'Company name contains invalid characters.';
    }

    const cleanCompanyEmail = String(companyEmail || '').trim().toLowerCase();
    if (!cleanCompanyEmail || !isValidEmail(cleanCompanyEmail)) {
      errors.companyEmail = 'Enter a valid official company email address.';
    }

    const cleanPhone = String(phone || '').replace(/[\s-]/g, '');
    const digitsOnly = cleanPhone.replace(/^\+/, '');
    if (!cleanPhone || !/^[6-9]\d{9}$/.test(digitsOnly)) {
      errors.phone = 'Enter a valid 10-digit mobile number starting with 6-9.';
    } else if (/^(\d)\1{9}$/.test(digitsOnly) || digitsOnly === '1234567890') {
      errors.phone = 'Dummy or sequential phone numbers are not allowed.';
    }

    const cleanWebsite = String(website || '').trim();
    if (cleanWebsite) {
      try {
        const parsed = new URL(cleanWebsite);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          errors.website = 'Website must start with http:// or https://';
        }
      } catch {
        errors.website = 'Enter a valid website URL (e.g. https://company.com).';
      }
    }

    const cleanStreet = String(address?.street || '').trim();
    const cleanCity = String(address?.city || '').trim();
    const cleanState = String(address?.state || '').trim();
    const cleanPincode = String(address?.pincode || '').trim();
    if (!cleanStreet || cleanStreet.length < 3) {
      errors.street = 'Enter a valid street / office address.';
    }
    if (!cleanCity || !/^[a-zA-Z\s.-]{2,60}$/.test(cleanCity)) {
      errors.city = 'Enter a valid city name.';
    }
    if (!cleanState || !/^[a-zA-Z\s.-]{2,60}$/.test(cleanState)) {
      errors.state = 'Enter a valid state name.';
    }
    if (!cleanPincode || !/^[1-9][0-9]{5}$/.test(cleanPincode)) {
      errors.pincode = 'Enter a valid 6-digit pincode.';
    }

    const cleanAdminName = String(adminName || '').trim();
    if (!cleanAdminName || cleanAdminName.length < 2 || !/^[a-zA-Z\s.'-]+$/.test(cleanAdminName)) {
      errors.adminName = 'Enter a valid full name (letters only).';
    }

    const cleanAdminEmail = String(adminEmail || '').trim().toLowerCase();
    if (!cleanAdminEmail || !isValidEmail(cleanAdminEmail)) {
      errors.adminEmail = 'Enter a valid administrator email address.';
    }

    const rawPassword = String(password || '');
    if (
      rawPassword.length < 8 ||
      !/[A-Z]/.test(rawPassword) ||
      !/[a-z]/.test(rawPassword) ||
      !/[0-9]/.test(rawPassword) ||
      !/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(rawPassword)
    ) {
      errors.password =
        'Password must be 8+ chars with uppercase, lowercase, number, and special character.';
    }

    if (confirmPassword !== undefined && rawPassword !== String(confirmPassword)) {
      errors.confirmPassword = 'Passwords do not match.';
    }

    if (Object.keys(errors).length > 0) {
      res.status(422).json({
        success: false,
        message: 'Please fix the highlighted validation errors.',
        errors,
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const [orgCount, adminCount] = await Promise.all([
        tx.organization.count(),
        tx.user.count({ where: { role: { in: ['admin', 'super_admin'] } } }),
      ]);

      if (orgCount > 0 || adminCount > 0) {
        return { locked: true as const };
      }

      const hashedPassword = await bcrypt.hash(rawPassword, 12);

      const org = await tx.organization.create({
        data: {
          orgId: 'ORG001',
          name: cleanCompanyName,
          email: cleanCompanyEmail,
          phone: cleanPhone,
          website: cleanWebsite || null,
          address: {
            street: cleanStreet,
            city: cleanCity,
            state: cleanState,
            pincode: cleanPincode,
            country: 'India',
          },
          status: 'Active',
        },
      });

      const admin = await tx.user.create({
        data: {
          name: cleanAdminName,
          email: cleanAdminEmail,
          password: hashedPassword,
          role: 'admin',
          status: 'active',
          isActive: true,
          isEmailVerified: true,
          organizationId: org.id,
          companyName: org.name,
          phone: cleanPhone,
          plan: 'enterprise',
        },
        omit: { password: true },
      });

      return { locked: false as const, org, admin };
    });

    if (result.locked) {
      res.status(403).json({
        success: false,
        message: 'Setup is already completed and permanently locked.',
      });
      return;
    }

    res.status(201).json({
      success: true,
      message: 'Company and Admin account created! Setup is now locked.',
      organization: result.org,
      admin: result.admin,
    });
  } catch (error) {
    const err = error as Error;
    console.error('Setup error:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// Self-registration disabled for dedicated single-company deployment
router.post('/register', async (_req: Request, res: Response) => {
  res.status(403).json({
    success: false,
    message: 'Self-registration is disabled. Please contact your HR Administrator for login access.',
  });
});

// Original registration block kept disabled:
router.post('/_disabled_register', async (req: Request, res: Response) => {
  try {
    const { name, email, password, confirmPassword, companyName, phone, companySize, industry } = req.body || {};

    const errors: Record<string, string> = {};
    if (!name?.trim()) errors.name = 'Full name is required';
    if (!email?.trim()) errors.email = 'Work email is required';
    else if (!isValidEmail(email)) errors.email = 'Enter a valid email address';
    if (!password) errors.password = 'Password is required';
    else if (!isStrongPass(password)) {
      errors.password = 'Password must be at least 8 characters, contain an uppercase letter and a special character';
    }
    if (!confirmPassword) errors.confirmPassword = 'Please confirm your password';
    else if (password !== confirmPassword) errors.confirmPassword = 'Passwords do not match';
    if (!companyName?.trim()) errors.companyName = 'Company name is required';
    if (phone && !isValidPhone(phone)) errors.phone = 'Enter a valid 10-digit phone number';

    if (Object.keys(errors).length > 0) {
      res.status(422).json({ errors });
      return;
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    const existingUser = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existingUser) {
      const msg =
        existingUser.status === 'pending'
          ? "A request with this email is already pending approval. We'll contact you soon."
          : 'An account with this email already exists. Please log in.';
      res.status(409).json({ errors: { email: msg } });
      return;
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    await prisma.user.create({
      data: {
        name: name.trim(),
        email: normalizedEmail,
        password: hashedPassword,
        role: 'admin',
        companyName: companyName.trim(),
        phone: phone || '',
        plan: 'trial',
        isActive: false,
        status: 'pending',
        industry: industry || '',
        companySize: companySize || '',
      },
    });

    res.status(201).json({
      message: "Request submitted! We'll review and activate your account within 24 hours.",
    });
  } catch (error) {
    const err = error as { code?: string };
    console.error('Registration error:', error);
    if (err.code === 'P2002') {
      res.status(409).json({ errors: { email: 'An account with this email already exists.' } });
      return;
    }
    res.status(500).json({ message: 'Server error. Please try again later.' });
  }
});

// Direct User Registration (legacy /api/register)
router.post('/register/direct', async (req: Request, res: Response) => {
  try {
    const { name, email, password, role, department, position, employeeId } = req.body || {};

    if (!name || !email || !password) {
      res.status(400).json({ message: 'Name, email, and password are required' });
      return;
    }

    const existingUser = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    if (existingUser) {
      res.status(400).json({ message: 'Email already registered' });
      return;
    }

    if (employeeId) {
      const existingEmployeeId = await prisma.user.findUnique({ where: { employeeId } });
      if (existingEmployeeId) {
        res.status(400).json({ message: 'Employee ID already in use' });
        return;
      }
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const newUser = await prisma.user.create({
      data: {
        name,
        email: String(email).toLowerCase().trim(),
        password: hashedPassword,
        role: role || 'employee',
        department,
        position,
        employeeId: employeeId || null,
        isActive: true,
      },
    });

    await logActivity({
      action: 'created',
      entity: 'User',
      entityId: newUser.id,
      description: `Registered new user: ${newUser.name} (${newUser.email}) - ${newUser.role}`,
      performedBy: {
        userId: newUser.id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
      },
      details: {
        email: newUser.email,
        role: newUser.role,
        department: newUser.department,
      },
      req,
    });

    res.status(201).json({
      message: 'User registered successfully',
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        department: newUser.department,
        position: newUser.position,
        employeeId: newUser.employeeId,
        isActive: newUser.isActive,
      },
    });
  } catch (error) {
    console.error('Direct registration error:', error);
    res.status(500).json({ message: 'Server error during registration' });
  }
});

// Forgot Password
router.post('/forgot-password', async (req: Request, res: Response) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const role = typeof req.body?.role === 'string' ? req.body.role : 'admin';

    if (!email) {
      res.status(400).json({ error: 'Email is required' });
      return;
    }

    const normalizedEmail = email.toLowerCase().trim();
    let targetUserId: string | null = null;
    let userName = '';

    if (role === 'employee') {
      const emp = await prisma.employee.findFirst({
        where: {
          OR: [
            { personalDetails: { path: ['email'], equals: normalizedEmail } },
            { personalDetails: { path: ['email'], equals: email.trim() } },
          ],
        },
      });
      if (emp) {
        targetUserId = emp.id;
        const pd = (emp.personalDetails || {}) as Record<string, unknown>;
        userName = `${pd.firstName || ''} ${pd.lastName || ''}`.trim();
      }
    } else {
      const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
      if (user) {
        targetUserId = user.id;
        userName = user.name;
      }
    }

    if (!targetUserId) {
      res.json({ message: 'If an account with that email exists, a reset link has been sent.' });
      return;
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');
    const forgotPasswordExpires = new Date(Date.now() + 60 * 60 * 1000);

    if (role === 'employee') {
      await prisma.employee.update({
        where: { id: targetUserId },
        data: { forgotPasswordToken: hashedToken, forgotPasswordExpires },
      });
    } else {
      await prisma.user.update({
        where: { id: targetUserId },
        data: { forgotPasswordToken: hashedToken, forgotPasswordExpires },
      });
    }

    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;
    const appUrl = (
      env.clientUrl ||
      (typeof originHeader === 'string' ? originHeader : '') ||
      (typeof refererHeader === 'string' ? refererHeader.replace(/\/[^/]*$/, '') : '') ||
      'http://localhost:3000'
    ).replace(/\/$/, '');
    const resetLink = `${appUrl}/reset-password?token=${rawToken}&role=${role}`;

    await sendEmail({
      to: normalizedEmail,
      subject: '🔑 Password Reset Request',
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; border-radius: 10px; text-align: center; margin-bottom: 30px;">
            <h1>🔑 Password Reset</h1>
            <p>You requested to reset your password</p>
          </div>
          <div style="background: #f8f9fa; padding: 25px; border-radius: 8px;">
            <p>Hi <strong>${userName}</strong>,</p>
            <p>We received a request to reset the password for your ${role} account. Click the button below to set a new password:</p>
            <div style="text-align: center;">
              <a href="${resetLink}" style="display: inline-block; background: linear-gradient(135deg, #667eea, #764ba2); color: white; padding: 14px 28px; border-radius: 8px; text-decoration: none; font-weight: bold; margin: 20px 0;">Reset My Password</a>
            </div>
            <p>Or copy and paste this link in your browser:</p>
            <p style="word-break: break-all; font-size: 12px; color: #555;">${resetLink}</p>
            <div style="background: #fff3cd; border: 1px solid #ffc107; border-radius: 8px; padding: 12px 15px; margin-top: 20px; font-size: 14px; color: #856404;">
              ⚠️ This link is valid for <strong>1 hour</strong> only. If you did not request a password reset, please ignore this email.
            </div>
          </div>
        </div>
      `,
    });

    res.json({ message: 'If an account with that email exists, a reset link has been sent.' });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Failed to send reset email. Please try again later.' });
  }
});

// Reset Password
router.post('/reset-password', async (req: Request, res: Response) => {
  try {
    const { token, newPassword, role = 'admin' } = req.body || {};

    if (!token || !newPassword) {
      res.status(400).json({ error: 'Token and new password are required' });
      return;
    }

    if (String(newPassword).length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long' });
      return;
    }

    const hashedToken = crypto.createHash('sha256').update(String(token)).digest('hex');
    const whereClause = {
      forgotPasswordToken: hashedToken,
      forgotPasswordExpires: { gt: new Date() },
    };

    const targetEntity =
      role === 'employee'
        ? await prisma.employee.findFirst({ where: whereClause })
        : await prisma.user.findFirst({ where: whereClause });

    if (!targetEntity) {
      res.status(400).json({
        error: 'Password reset link is invalid or has expired. Please request a new one.',
      });
      return;
    }

    const hashedPassword = await bcrypt.hash(String(newPassword), 12);
    const updateData = {
      password: hashedPassword,
      forgotPasswordToken: null,
      forgotPasswordExpires: null,
      sessionToken: null,
    };

    if (role === 'employee') {
      await prisma.employee.update({ where: { id: targetEntity.id }, data: updateData });
    } else {
      await prisma.user.update({ where: { id: targetEntity.id }, data: updateData });
    }

    res.json({ message: 'Password reset successfully. You can now log in.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'An error occurred. Please try again.' });
  }
});

// Demo Request (Trial Sandbox Provisioning)
router.post('/demo-request', async (req: Request, res: Response) => {
  try {
    const { name, email, phone, companyName, companySize } = req.body || {};

    if (!name || !email || !phone || !companyName || !companySize) {
      res.status(400).json({ success: false, message: 'All form fields are required' });
      return;
    }

    const normalizedEmail = String(email).toLowerCase();
    const trimmedPhone = String(phone).trim();

    const existingDemoRequest = await prisma.demoRequest.findFirst({
      where: {
        OR: [{ email: { equals: normalizedEmail, mode: 'insensitive' } }, { phone: trimmedPhone }],
      },
    });
    if (existingDemoRequest) {
      res.status(400).json({
        success: false,
        message: 'A demo request with this email or phone number has already been registered.',
      });
      return;
    }

    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ email: { equals: normalizedEmail, mode: 'insensitive' } }, { phone: trimmedPhone }],
      },
    });
    if (existingUser) {
      res.status(400).json({
        success: false,
        message: 'This email or phone number is already registered in the system.',
      });
      return;
    }

    const demoRequest = await prisma.demoRequest.create({
      data: { name, email, phone, companyName, companySize, status: 'pending' },
    });

    const randomDigits = Math.floor(1000 + Math.random() * 9000);
    const generatedPassword = `EverPeople@${randomDigits}`;
    const hashedPassword = await bcrypt.hash(generatedPassword, 12);

    const trialDays = parseInt(process.env.DEMO_TRIAL_DURATION_DAYS || '14', 10);
    const planExpiresAt = new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000);

    const lastOrg = await prisma.organization.findFirst({ orderBy: { createdAt: 'desc' } });
    let newOrgId = 'ORG001';
    if (lastOrg?.orgId) {
      const lastNum = parseInt(lastOrg.orgId.replace(/\D/g, ''), 10) || 0;
      newOrgId = `ORG${String(lastNum + 1).padStart(3, '0')}`;
    }

    let user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    let sandboxOrganization =
      user?.organizationId
        ? await prisma.organization.findUnique({ where: { id: user.organizationId } })
        : null;

    if (!sandboxOrganization) {
      sandboxOrganization = await prisma.organization.create({
        data: {
          orgId: newOrgId,
          name: `${companyName} (Demo Sandbox)`,
          email: normalizedEmail,
          phone,
          status: 'Active',
          ...(user ? { createdBy: user.id, updatedBy: user.id } : {}),
        },
      });
    }

    if (user) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          name,
          password: hashedPassword,
          role: 'admin',
          status: 'active',
          isActive: true,
          plan: 'trial',
          planExpiresAt,
          companyName,
          organizationId: sandboxOrganization.id,
          phone,
          companySize,
        },
      });
    } else {
      user = await prisma.user.create({
        data: {
          name,
          email: normalizedEmail,
          password: hashedPassword,
          role: 'admin',
          status: 'active',
          isActive: true,
          plan: 'trial',
          planExpiresAt,
          companyName,
          organizationId: sandboxOrganization.id,
          phone,
          companySize,
          isEmailVerified: true,
        },
      });

      await prisma.organization.update({
        where: { id: sandboxOrganization.id },
        data: { createdBy: user.id, updatedBy: user.id },
      });
    }

    const emailHtml = `
      <div style="font-family: 'Plus Jakarta Sans', -apple-system, sans-serif; background-color: #f8fafc; padding: 40px 20px; color: #0f172a; max-width: 600px; margin: 0 auto; border-radius: 16px; border: 1px solid #e2e8f0;">
        <div style="background-color: #ffffff; padding: 32px; border-radius: 12px;">
          <h2 style="font-size: 20px; font-weight: 700; margin-top: 0;">Hello ${name},</h2>
          <p style="font-size: 15px; color: #475569;">Thank you for booking a walkthrough of <strong>EverPeople</strong>!</p>
          <div style="background: #eff6ff; padding: 24px; border-radius: 10px; border: 1px solid #bfdbfe; margin: 20px 0;">
            <p style="margin: 0 0 8px 0;"><strong>LOGIN EMAIL:</strong> <code>${email}</code></p>
            <p style="margin: 0;"><strong>TEMPORARY PASSWORD:</strong> <code>${generatedPassword}</code></p>
          </div>
          <p style="font-size: 13px; color: #64748b;">This trial sandbox environment is active for <strong>${trialDays} days</strong>.</p>
        </div>
      </div>
    `;

    const emailResult = await sendEmail({
      to: email,
      subject: 'Your EverPeople Sandbox Access Credentials',
      html: emailHtml,
    });

    if (emailResult.success) {
      await prisma.demoRequest.update({
        where: { id: demoRequest.id },
        data: {
          status: 'credentials_sent',
          loginEmail: normalizedEmail,
          loginPassword: generatedPassword,
        },
      });

      await logActivity({
        action: 'created',
        entity: 'DemoRequest',
        entityId: demoRequest.id,
        description: `Auto-provisioned sandbox demo access for ${name} (${email})`,
        performedBy: { userId: user.id, name: user.name, email: user.email, role: user.role },
        details: { companyName, companySize },
        req,
      });

      res.json({
        success: true,
        message: 'Your demo sandbox account has been provisioned! Credentials have been sent to your email address.',
        credentials: { email: normalizedEmail, password: generatedPassword },
      });
    } else {
      await prisma.demoRequest.update({
        where: { id: demoRequest.id },
        data: {
          status: 'failed',
          error: emailResult.error || 'Email delivery failed',
          loginEmail: normalizedEmail,
          loginPassword: generatedPassword,
        },
      });

      res.json({
        success: true,
        message:
          "Your trial account was provisioned, but we couldn't send the credentials email. Please write down your password below to log in.",
        credentials: { email: normalizedEmail, password: generatedPassword },
        warning: true,
        error: emailResult.error,
      });
    }
  } catch (error) {
    console.error('Demo request provisioning critical error:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error occurred while provisioning your demo sandbox.',
    });
  }
});

// Emergency Super Admin Initialization
const handleInitSuperAdmin = async (_req: Request, res: Response) => {
  try {
    const existingSuperAdmin = await prisma.user.findFirst({ where: { role: 'super_admin' } });
    if (existingSuperAdmin) {
      res.status(400).json({ message: 'Super Admin already exists' });
      return;
    }

    const hashedPassword = await bcrypt.hash('SuperSecurePassword123!', 12);
    await prisma.user.create({
      data: {
        name: 'Platform Owner',
        email: 'owner@bizmate.com',
        password: hashedPassword,
        role: 'super_admin',
        isActive: true,
        status: 'active',
      },
    });

    res.json({
      success: true,
      message: 'Super Admin created successfully!',
      credentials: {
        email: 'owner@bizmate.com',
        password: 'SuperSecurePassword123!',
      },
    });
  } catch (error) {
    const err = error as Error;
    res.status(500).json({ message: `Error: ${err.message}` });
  }
};

router.get('/auth/init-super-admin', handleInitSuperAdmin);
router.post('/auth/init-super-admin', handleInitSuperAdmin);

export default router;
