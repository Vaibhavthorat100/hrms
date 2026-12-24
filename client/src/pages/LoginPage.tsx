import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff, Loader2, Lock, User } from 'lucide-react';
import { toast } from 'sonner';
import { useSession } from '@/app/SessionContext';

export default function LoginPage() {
  const { user, loading: sessionLoading, login } = useSession();
  const navigate = useNavigate();

  useEffect(() => {
    if (!sessionLoading && user) {
      if (user.role === 'super_admin' || user.role === 'admin' || user.role === 'company_admin' || user.role === 'hr') {
        navigate('/admin/dashboard', { replace: true });
      } else {
        navigate('/employee/dashboard', { replace: true });
      }
    } else if (!sessionLoading && !user) {
      fetch('/api/v1/setup/status', { credentials: 'include' })
        .then((r) => r.json())
        .then((d) => {
          if (d?.needsSetup) navigate('/setup', { replace: true });
        })
        .catch(() => {});
    }
  }, [user, sessionLoading, navigate]);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setError('Please enter both Email / Employee ID and password.');
      return;
    }

    setLoading(true);
    setError('');

    const result = await login(username.trim(), password);
    setLoading(false);

    if (!result.success || !result.user) {
      const msg = result.message || 'Invalid credentials';
      setError(msg);
      toast.error(msg);
      return;
    }

    toast.success('Login successful');
    const role = result.user.role;
    if (role === 'super_admin' || role === 'admin' || role === 'company_admin' || role === 'hr') {
      navigate('/admin/dashboard');
    } else {
      navigate('/employee/dashboard');
    }
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Left Side: Unified Login Form */}
      <div className="w-full lg:w-1/2 flex flex-col justify-center px-8 sm:px-12 lg:px-20 bg-white border-r border-slate-200">
        <div className="max-w-md w-full mx-auto">
          <div className="flex items-center gap-3 mb-10">
            <img
              src="/name_logo.png"
              alt="EverPeople Logo"
              className="w-12 h-12 rounded-xl object-cover shadow-sm"
            />
            <div>
              <span className="text-2xl font-bold text-slate-900 tracking-tight block">EverPeople</span>
              <span className="text-xs text-slate-500">Enterprise HRMS &amp; Payroll</span>
            </div>
          </div>

          <div className="mb-8">
            <h1 className="text-3xl font-bold text-slate-900 mb-2">Welcome Back</h1>
            <p className="text-slate-500 text-sm">
              Enter your work email or employee ID and password to access your account.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2 text-red-600 text-sm">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-sm font-semibold text-slate-700" htmlFor="username">
                Work Email or Employee ID
              </label>
              <div className="relative">
                <User className="w-5 h-5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter your email or employee ID"
                  className="w-full pl-10 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-sm font-semibold text-slate-700" htmlFor="password">
                Password
              </label>
              <div className="relative">
                <Lock className="w-5 h-5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-10 pr-12 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-indigo-600"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-sm transition-all disabled:opacity-70 flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Log In'}
            </button>
          </form>
        </div>
      </div>

      {/* Right Side: Brand Showcase */}
      <div className="hidden lg:flex lg:w-1/2 flex-col justify-center px-16 bg-slate-900 text-white">
        <div className="max-w-lg">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/20 text-indigo-300 text-xs font-semibold mb-6">
            React + Vite + Express + TypeScript
          </div>
          <h2 className="text-4xl font-bold tracking-tight mb-4">
            Modern Workforce &amp; Payroll Operations
          </h2>
          <p className="text-slate-300 leading-relaxed">
            Unified access for Super Admins, HR Admins, and Employees — powered by PostgreSQL, Prisma ORM, and Supabase Storage.
          </p>
        </div>
      </div>
    </div>
  );
}
