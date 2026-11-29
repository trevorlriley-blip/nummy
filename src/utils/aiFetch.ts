import type { TokenOptions, TokenResult } from '../contexts/AuthContext';
import { logEvent } from './testLog';

export type AiFailureReason = 'signed-out' | 'offline' | 'photo' | 'busy' | 'error';

export interface AiFailure {
  reason: AiFailureReason;
  /** HTTP status, or 0 when no response came back. */
  status: number;
  /** Plain sentence(s) saying what happened and what to do next. */
  message: string;
  /** Short heading for alerts. */
  title: string;
}

export type AiResult = { ok: true; res: Response } | { ok: false; failure: AiFailure };

type GetToken = (options?: TokenOptions) => Promise<TokenResult>;

const SCAN_ROUTES = new Set(['scan-recipe', 'scan-pantry']);

const MESSAGES: Record<AiFailureReason, { title: string; message: string }> = {
  'signed-out': {
    title: "You've been signed out",
    message: "You've been signed out. Open Profile, sign out and back in, then try again.",
  },
  offline: {
    title: 'No connection',
    message: 'No connection. Check your Wi-Fi or data, then try again.',
  },
  photo: {
    title: "We couldn't read that photo",
    message: "We couldn't read that photo. Try more light, get closer, and photograph one page at a time.",
  },
  busy: {
    title: 'Nummy is busy',
    message: 'Nummy is busy right now. Give it a moment, then try again.',
  },
  error: {
    title: 'Something went wrong',
    message: 'Something went wrong. Please try again.',
  },
};

function describe(route: string, reason: AiFailureReason): { title: string; message: string } {
  if (reason === 'photo' && route === 'scan-pantry') {
    return {
      title: "We couldn't read those photos",
      message: "We couldn't read those photos. Try more light and step back so the shelves are in view.",
    };
  }
  return MESSAGES[reason];
}

function classify(route: string, status: number): AiFailureReason {
  if (status === 422 && SCAN_ROUTES.has(route)) return 'photo';
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 529) return 'busy';
  return 'error';
}

function fail(route: string, reason: AiFailureReason, status: number): AiResult {
  logEvent('ai_error', { route, status, reason });
  return { ok: false, failure: { reason, status, ...describe(route, reason) } };
}

/**
 * POSTs JSON to one of our AI routes with a fresh session token. On a 401 it refreshes the
 * session once and retries once; it only reports `signed-out` if the refresh itself fails.
 * Every failure is logged as `ai_error`.
 */
export async function aiFetch(route: string, body: unknown, getToken: GetToken): Promise<AiResult> {
  const url = `${process.env.EXPO_PUBLIC_API_BASE_URL ?? ''}/api/${route}`;
  const payload = JSON.stringify(body);
  const send = (token: string) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: payload,
    });

  const first = await getToken();
  if ('error' in first) return fail(route, first.error, 0);

  let res: Response;
  try {
    res = await send(first.token);
  } catch {
    return fail(route, 'offline', 0);
  }

  if (res.status === 401) {
    const second = await getToken({ rejectedToken: first.token });
    if ('error' in second) return fail(route, second.error, 401);
    try {
      res = await send(second.token);
    } catch {
      return fail(route, 'offline', 0);
    }
    if (res.status === 401) return fail(route, 'signed-out', 401);
  }

  if (res.ok) return { ok: true, res };
  return fail(route, classify(route, res.status), res.status);
}
