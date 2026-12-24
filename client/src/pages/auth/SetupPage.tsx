import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Building2,
  Check,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  User,
} from 'lucide-react';
import { toast } from 'sonner';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function SetupPage() {
  const navigate = useNavigate();
  const [checking, setChecking] = useState(true);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const [form, setForm] = useState({
    companyName: '',
    companyEmail: '',
    phone: '',
    website: '',
    street: '',
    city: '',
    state: '',
    pincode: '',
    adminName: '',
    adminEmail: '',
    password: '',
    confirmPassword: '',
  });

  useEffect(() => {
    fetch('/api/v1/setup/status', { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => {
        if (!data?.needsSetup) {
          navigate('/login', { replace: true });
        } else {
          setChecking(false);
        }
      })
      .catch(() => {
        navigate('/login', { replace: true });
      });
  }, [navigate]);

  const setField = (key: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (errors[key] || errors.general) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        delete next.general;
        return next;
      });
    }
  };

  const passwordChecks = [
    { label: 'At least 8 characters', ok: form.password.length >= 8 },
    { label: 'One uppercase letter (A-Z)', ok: /[A-Z]/.test(form.password) },
    { label: 'One lowercase letter (a-z)', ok: /[a-z]/.test(form.password) },
    { label: 'One number (0-9)', ok: /[0-9]/.test(form.password) },
    { label: 'One special character (!@#$...)', ok: /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(form.password) },
  ];

  const validateAll = () => {
    const e: Record<string, string> = {};

    const cName = form.companyName.trim();
    if (!cName || cName.length < 2 || cName.length > 120) {
      e.companyName = 'Enter a valid company legal name (2-120 chars).';
    } else if (!/^[a-zA-Z0-9\s&.,()'-]+$/.test(cName)) {
      e.companyName = 'Company name contains invalid characters.';
    }

    const cEmail = form.companyEmail.trim().toLowerCase();
    if (!cEmail || !EMAIL_RE.test(cEmail)) {
      e.companyEmail = 'Enter a valid official company email.';
    }

    const digits = form.phone.replace(/[\s-]/g, '').replace(/^\+/, '');
    if (!/^[6-9]\d{9}$/.test(digits)) {
      e.phone = 'Enter a valid 10-digit mobile number starting with 6-9.';
    } else if (/^(\d)\1{9}$/.test(digits) || digits === '1234567890') {
      e.phone = 'Dummy or sequential phone numbers are not allowed.';
    }

    if (form.website.trim()) {
      try {
        const u = new URL(form.website.trim());
        if (!['http:', 'https:'].includes(u.protocol)) e.website = 'Must start with http:// or https://';
      } catch {
        e.website = 'Enter a valid URL (e.g. https://company.com).';
      }
    }

    if (!form.street.trim() || form.street.trim().length < 3) {
      e.street = 'Enter a valid office street address.';
    }
    if (!form.city.trim() || !/^[a-zA-Z\s.-]{2,60}$/.test(form.city.trim())) {
      e.city = 'Enter a valid city name.';
    }
    if (!form.state.trim() || !/^[a-zA-Z\s.-]{2,60}$/.test(form.state.trim())) {
      e.state = 'Enter a valid state name.';
    }
    if (!/^[1-9][0-9]{5}$/.test(form.pincode.trim())) {
      e.pincode = 'Enter a valid 6-digit pincode.';
    }

    const aName = form.adminName.trim();
    if (!aName || aName.length < 2 || !/^[a-zA-Z\s.'-]+$/.test(aName)) {
      e.adminName = 'Enter a valid full name (letters only).';
    }

    const aEmail = form.adminEmail.trim().toLowerCase();
    if (!aEmail || !EMAIL_RE.test(aEmail)) {
      e.adminEmail = 'Enter a valid administrator email.';
    }

    if (passwordChecks.some((c) => !c.ok)) {
      e.password = 'Password does not meet all security requirements.';
    }
    if (form.password !== form.confirmPassword) {
      e.confirmPassword = 'Passwords do not match.';
    }

    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!validateAll()) {
      toast.error('Please fix the highlighted fields.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/v1/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          companyName: form.companyName.trim(),
          companyEmail: form.companyEmail.trim(),
          phone: form.phone.replace(/[\s-]/g, ''),
          website: form.website.trim(),
          address: {
            street: form.street.trim(),
            city: form.city.trim(),
            state: form.state.trim(),
            pincode: form.pincode.trim(),
          },
          adminName: form.adminName.trim(),
          adminEmail: form.adminEmail.trim(),
          password: form.password,
          confirmPassword: form.confirmPassword,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        if (data.errors) setErrors(data.errors);
        else setErrors({ general: data.message || 'Setup failed' });
        toast.error(data.message || 'Setup failed');
        return;
      }

      toast.success('Company & Admin registered! Setup is now permanently locked.');
      navigate('/login', { replace: true });
    } catch {
      setErrors({ general: 'Network error during setup.' });
      toast.error('Network error during setup.');
    } finally {
      setLoading(false);
    }
  };

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500">
        Checking system setup...
      </div>
    );
  }

  const inputClass = (field: string) =>
    `w-full pl-9 pr-3 py-2.5 bg-slate-50 border rounded-xl text-sm outline-none transition-all ${
      errors[field]
        ? 'border-red-400 focus:ring-2 focus:ring-red-100 bg-red-50/40'
        : 'border-slate-200 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100'
    }`;

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-10 text-slate-900">
      <div className="max-w-2xl w-full bg-white border border-slate-200 rounded-2xl shadow-sm p-6 sm:p-8">
        <div className="flex items-center justify-between gap-4 pb-6 mb-6 border-b border-slate-200">
          <div className="flex items-center gap-3">
            <img src="/name_logo.png" alt="EverPeople Logo" className="w-12 h-12 rounded-xl object-cover shadow-sm" />
            <div>
              <h1 className="text-2xl font-bold text-slate-900">Initial Company &amp; Admin Setup</h1>
              <p className="text-xs text-slate-500">
                Register your organization once — this page locks permanently after completion.
              </p>
            </div>
          </div>
          <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" /> One-Time Setup
          </span>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-6">
          {errors.general && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2 text-red-600 text-sm">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{errors.general}</span>
            </div>
          )}

          {/* Section 1: Company Information */}
          <div>
            <h2 className="text-sm font-bold text-slate-900 mb-3">1. Organization Details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">
                  Company Legal Name *
                </label>
                <div className="relative">
                  <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={form.companyName}
                    onChange={(e) => setField('companyName', e.target.value)}
                    placeholder="Ever Technologies Pvt. Ltd."
                    className={inputClass('companyName')}
                  />
                </div>
                {errors.companyName && <p className="text-xs text-red-600 mt-1">{errors.companyName}</p>}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">
                  Official Company Email *
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    value={form.companyEmail}
                    onChange={(e) => setField('companyEmail', e.target.value)}
                    placeholder="contact@company.com"
                    className={inputClass('companyEmail')}
                  />
                </div>
                {errors.companyEmail && <p className="text-xs text-red-600 mt-1">{errors.companyEmail}</p>}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">
                  Official Phone (10 digits) *
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    maxLength={10}
                    value={form.phone}
                    onChange={(e) => setField('phone', e.target.value.replace(/\D/g, ''))}
                    placeholder="9822001122"
                    className={inputClass('phone')}
                  />
                </div>
                {errors.phone && <p className="text-xs text-red-600 mt-1">{errors.phone}</p>}
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">
                  Website (Optional)
                </label>
                <div className="relative">
                  <Globe className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="url"
                    value={form.website}
                    onChange={(e) => setField('website', e.target.value)}
                    placeholder="https://company.com"
                    className={inputClass('website')}
                  />
                </div>
                {errors.website && <p className="text-xs text-red-600 mt-1">{errors.website}</p>}
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">
                  Office Street Address *
                </label>
                <div className="relative">
                  <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={form.street}
                    onChange={(e) => setField('street', e.target.value)}
                    placeholder="Plot 12, Baner Road"
                    className={inputClass('street')}
                  />
                </div>
                {errors.street && <p className="text-xs text-red-600 mt-1">{errors.street}</p>}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">City *</label>
                <input
                  type="text"
                  value={form.city}
                  onChange={(e) => setField('city', e.target.value)}
                  placeholder="Pune"
                  className={inputClass('city').replace('pl-9', 'pl-3')}
                />
                {errors.city && <p className="text-xs text-red-600 mt-1">{errors.city}</p>}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">State *</label>
                  <input
                    type="text"
                    value={form.state}
                    onChange={(e) => setField('state', e.target.value)}
                    placeholder="Maharashtra"
                    className={inputClass('state').replace('pl-9', 'pl-3')}
                  />
                  {errors.state && <p className="text-xs text-red-600 mt-1">{errors.state}</p>}
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">Pincode *</label>
                  <input
                    type="text"
                    maxLength={6}
                    value={form.pincode}
                    onChange={(e) => setField('pincode', e.target.value.replace(/\D/g, ''))}
                    placeholder="411045"
                    className={inputClass('pincode').replace('pl-9', 'pl-3')}
                  />
                  {errors.pincode && <p className="text-xs text-red-600 mt-1">{errors.pincode}</p>}
                </div>
              </div>
            </div>
          </div>

          <hr className="border-slate-200" />

          {/* Section 2: Primary Administrator */}
          <div>
            <h2 className="text-sm font-bold text-slate-900 mb-3">2. Primary HR / System Administrator</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">
                  Admin Full Name *
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={form.adminName}
                    onChange={(e) => setField('adminName', e.target.value)}
                    placeholder="Vaibhav Thorat"
                    className={inputClass('adminName')}
                  />
                </div>
                {errors.adminName && <p className="text-xs text-red-600 mt-1">{errors.adminName}</p>}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">
                  Admin Login Email *
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    value={form.adminEmail}
                    onChange={(e) => setField('adminEmail', e.target.value)}
                    placeholder="admin@company.com"
                    className={inputClass('adminEmail')}
                  />
                </div>
                {errors.adminEmail && <p className="text-xs text-red-600 mt-1">{errors.adminEmail}</p>}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">Password *</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={form.password}
                    onChange={(e) => setField('password', e.target.value)}
                    placeholder="Strong password"
                    className={inputClass('password').replace('pr-3', 'pr-9')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-indigo-600"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {errors.password && <p className="text-xs text-red-600 mt-1">{errors.password}</p>}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 mb-1">
                  Confirm Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={form.confirmPassword}
                    onChange={(e) => setField('confirmPassword', e.target.value)}
                    placeholder="Re-enter password"
                    className={inputClass('confirmPassword')}
                  />
                </div>
                {errors.confirmPassword && <p className="text-xs text-red-600 mt-1">{errors.confirmPassword}</p>}
              </div>
            </div>

            {/* Live Password Strength Checklist */}
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-3 rounded-xl bg-slate-50 border border-slate-200">
              {passwordChecks.map((c) => (
                <div
                  key={c.label}
                  className={`flex items-center gap-1.5 text-xs ${c.ok ? 'text-emerald-700 font-medium' : 'text-slate-500'}`}
                >
                  <Check className={`w-3.5 h-3.5 ${c.ok ? 'text-emerald-600' : 'text-slate-300'}`} />
                  <span>{c.label}</span>
                </div>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-sm transition-all disabled:opacity-70 flex items-center justify-center gap-2 cursor-pointer"
          >
            {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Register Company & Lock Setup'}
          </button>
        </form>
      </div>
    </div>
  );
}
