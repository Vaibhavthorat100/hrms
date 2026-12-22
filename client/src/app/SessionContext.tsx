import React, { createContext, useContext, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import type { LoginResponse, SessionUser } from '@/types/auth';

interface SessionContextValue {
  user: SessionUser | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<{ success: boolean; user?: SessionUser; message?: string }>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | undefined>(undefined);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSession = async () => {
    try {
      const data = await apiFetch<{ user: SessionUser | null }>('/api/v1/session');
      setUser(data.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshSession();
  }, []);

  const login = async (username: string, password: string) => {
    try {
      const data = await apiFetch<LoginResponse>('/api/v1/login', {
        method: 'POST',
        body: JSON.stringify({ username, password, role: 'auto' }),
      });
      if (data.user) {
        setUser(data.user);
        return { success: true, user: data.user };
      }
      return { success: false, message: data.message || 'Login failed' };
    } catch (error) {
      const err = error as Error;
      return { success: false, message: err.message };
    }
  };

  const logout = async () => {
    try {
      await apiFetch('/api/v1/logout', { method: 'POST' });
    } finally {
      setUser(null);
    }
  };

  return (
    <SessionContext.Provider value={{ user, loading, login, logout, refreshSession }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
