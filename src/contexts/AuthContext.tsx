import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { logEvent } from '../utils/testLog';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;

const SESSION_KEY = '@nummy_session';

interface AuthUser {
  id: string;
  email: string;
  user_metadata: Record<string, any>;
}

interface AuthSession {
  access_token: string;
  refresh_token: string;
  user: AuthUser;
}

/** Result of asking for a usable access token. `signed-out` = the refresh was rejected or there is no session. */
export type TokenResult = { token: string } | { error: 'signed-out' | 'offline' };

export interface TokenOptions {
  /** A token the server just rejected (401). If the session already has a newer one, that one is returned. */
  rejectedToken?: string;
}

/** Refresh when the token has less than this long left. */
const REFRESH_MARGIN_MS = 60_000;

/** Expiry time (ms since epoch) from the token's own claims; 0 if it can't be read, which forces a refresh. */
function tokenExpiresAt(token: string): number {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4);
    const exp = JSON.parse(atob(padded)).exp;
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

interface AuthContextValue {
  session: AuthSession | null;
  user: AuthUser | null;
  isLoading: boolean;
  signUp: (email: string, password: string, displayName: string) => Promise<{ error: string | null }>;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<{ error: string | null }>;
  /** A token that is valid for at least a minute, refreshing the session first if needed. */
  getFreshAccessToken: (options?: TokenOptions) => Promise<TokenResult>;
  /** Test aid: damages the stored token's signature so the server rejects it, to exercise the 401 retry path. */
  debugCorruptToken: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

async function authFetch(path: string, body: object, token?: string) {
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return res.json();
  } catch (e: any) {
    return { error: e?.message ?? 'Network error' };
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // Always holds the newest session, so token reads never see a stale render's value.
  const sessionRef = useRef<AuthSession | null>(null);
  const refreshInFlight = useRef<Promise<TokenResult> | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(SESSION_KEY).then((stored) => {
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          sessionRef.current = parsed;
          setSession(parsed);
        } catch {}
      }
      setIsLoading(false);
    });
  }, []);

  const persistSession = useCallback(async (s: AuthSession | null) => {
    sessionRef.current = s;
    setSession(s);
    if (s) {
      await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(s));
    } else {
      await AsyncStorage.removeItem(SESSION_KEY);
    }
  }, []);

  /**
   * Exchanges the refresh token for a new session. Refresh tokens rotate, so concurrent callers
   * share one request. A rejected refresh token means signed out; a network failure does not.
   */
  const refreshSession = useCallback(
    (trigger: 'preflight' | '401'): Promise<TokenResult> => {
      if (refreshInFlight.current) return refreshInFlight.current;
      const run = async (): Promise<TokenResult> => {
        const current = sessionRef.current;
        if (!current?.refresh_token) return { error: 'signed-out' };
        let res: Response;
        try {
          res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY },
            body: JSON.stringify({ refresh_token: current.refresh_token }),
          });
        } catch {
          return { error: 'offline' };
        }
        const data = await res.json().catch(() => null);
        if (res.ok && data?.access_token) {
          await persistSession({
            access_token: data.access_token,
            refresh_token: data.refresh_token ?? current.refresh_token,
            user: data.user ?? current.user,
          });
          logEvent('session_refreshed', { trigger });
          return { token: data.access_token as string };
        }
        // Supabase having a bad moment is not the same as a revoked session.
        if (res.status >= 500) return { error: 'offline' };
        return { error: 'signed-out' };
      };
      const promise = run().finally(() => {
        refreshInFlight.current = null;
      });
      refreshInFlight.current = promise;
      return promise;
    },
    [persistSession]
  );

  const getFreshAccessToken = useCallback(
    async (options?: TokenOptions): Promise<TokenResult> => {
      const current = sessionRef.current;
      if (!current) return { error: 'signed-out' };
      if (options?.rejectedToken) {
        // Someone already refreshed since this token was handed out: use the newer one.
        if (current.access_token !== options.rejectedToken) return { token: current.access_token };
        return refreshSession('401');
      }
      if (tokenExpiresAt(current.access_token) - Date.now() > REFRESH_MARGIN_MS) {
        return { token: current.access_token };
      }
      return refreshSession('preflight');
    },
    [refreshSession]
  );

  const debugCorruptToken = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    const t = current.access_token;
    const bad = t.slice(0, -4) + (t.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    await persistSession({ ...current, access_token: bad });
  }, [persistSession]);

  const signUp = async (email: string, password: string, displayName: string) => {
    const data = await authFetch('/signup', {
      email,
      password,
      data: { display_name: displayName },
    });

    if (data.error || data.error_description || data.msg) {
      return { error: data.error_description || data.msg || data.error || 'Sign up failed' };
    }
    if (!data.access_token) {
      return { error: 'Sign up failed — please try again.' };
    }

    await persistSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      user: data.user,
    });
    return { error: null };
  };

  const signIn = async (email: string, password: string) => {
    const data = await authFetch('/token?grant_type=password', { email, password });

    if (data.error || data.error_description) {
      return { error: data.error_description || data.error || 'Sign in failed' };
    }
    if (!data.access_token) {
      return { error: 'Invalid email or password.' };
    }

    await persistSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      user: data.user,
    });
    return { error: null };
  };

  const signOut = async () => {
    if (session?.access_token) {
      authFetch('/logout', {}, session.access_token).catch(() => {});
    }
    await persistSession(null);
  };

  const deleteAccount = async (): Promise<{ error: string | null }> => {
    const fresh = await getFreshAccessToken();
    if ('error' in fresh) {
      return { error: fresh.error === 'offline' ? 'No connection. Please try again.' : 'Not authenticated' };
    }
    try {
      const res = await fetch(`${process.env.EXPO_PUBLIC_API_BASE_URL ?? ''}/api/delete-account`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${fresh.token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { error: data.error || `Deletion failed (${res.status})` };
      }
      await AsyncStorage.clear();
      await persistSession(null);
      return { error: null };
    } catch (e: any) {
      return { error: e?.message ?? 'Network error' };
    }
  };

  return (
    <AuthContext.Provider value={{
      session,
      user: session?.user ?? null,
      isLoading,
      signUp,
      signIn,
      signOut,
      deleteAccount,
      getFreshAccessToken,
      debugCorruptToken,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
