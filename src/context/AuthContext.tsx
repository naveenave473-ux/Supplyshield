import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, setAccessToken, type OverviewSummaryResponse } from '../lib/api';
import type { AuthUser, UserRole } from '../types';

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  summary: OverviewSummaryResponse | null;
  liveVersion: number;
  lastEventName: string | null;
  isStreamConnected: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSummary: () => Promise<void>;
  hasRole: (...roles: UserRole[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const SSE_EVENTS = [
  'import.progress',
  'po.updated',
  'risk.recalculated',
  'recommendation.created',
  'notification.created',
  'message.status_changed',
  'settings.updated',
  'erp.synced',
];

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [summary, setSummary] = useState<OverviewSummaryResponse | null>(null);
  const [liveVersion, setLiveVersion] = useState(0);
  const [lastEventName, setLastEventName] = useState<string | null>(null);
  const [isStreamConnected, setIsStreamConnected] = useState(false);

  const refreshSummary = useCallback(async () => {
    try {
      const data = await api.getOverviewSummary();
      setSummary(data);
    } catch {
      // Handled gracefully by individual views
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const me = await api.me();
        if (!active) return;
        setUser(me);
        const s = await api.getOverviewSummary().catch(() => null);
        if (active && s) setSummary(s);
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setIsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Connect Server-Sent Events stream once authenticated
  useEffect(() => {
    if (!user) {
      setIsStreamConnected(false);
      return;
    }

    let source: EventSource | null = null;
    let cancelled = false;
    let reconnectTimer: number | undefined;

    const connect = async () => {
      try {
        const { ticket } = await api.issueEventTicket();
        if (cancelled) return;
        source = new EventSource(`/api/v1/events/stream?ticket=${encodeURIComponent(ticket)}`);

        source.addEventListener('connected', () => {
          if (!cancelled) setIsStreamConnected(true);
        });

        SSE_EVENTS.forEach((eventName) => {
          source?.addEventListener(eventName, () => {
            if (cancelled) return;
            setLastEventName(eventName);
            setLiveVersion((v) => v + 1);
            void refreshSummary();
          });
        });

        source.onerror = () => {
          if (cancelled) return;
          setIsStreamConnected(false);
          source?.close();
          reconnectTimer = window.setTimeout(() => {
            void connect();
          }, 5000);
        };
      } catch {
        if (!cancelled) {
          setIsStreamConnected(false);
          reconnectTimer = window.setTimeout(() => {
            void connect();
          }, 8000);
        }
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      source?.close();
      setIsStreamConnected(false);
    };
  }, [user, refreshSummary]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login(email, password);
    setAccessToken(res.accessToken);
    const me = await api.me();
    setUser(me);
    const s = await api.getOverviewSummary().catch(() => null);
    if (s) setSummary(s);
    setLiveVersion((v) => v + 1);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Ignore logout network error
    } finally {
      setAccessToken(null);
      setUser(null);
      setSummary(null);
    }
  }, []);

  const hasRole = useCallback(
    (...roles: UserRole[]) => (user ? roles.includes(user.role) : false),
    [user]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        summary,
        liveVersion,
        lastEventName,
        isStreamConnected,
        login,
        logout,
        refreshSummary,
        hasRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
