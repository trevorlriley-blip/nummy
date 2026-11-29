import { useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { aiFetch, AiResult } from '../utils/aiFetch';

/** `aiFetch` bound to the current session: `const ai = useAiFetch(); const r = await ai('scan-recipe', body);` */
export function useAiFetch() {
  const { getFreshAccessToken } = useAuth();
  return useCallback(
    (route: string, body: unknown): Promise<AiResult> => aiFetch(route, body, getFreshAccessToken),
    [getFreshAccessToken]
  );
}
