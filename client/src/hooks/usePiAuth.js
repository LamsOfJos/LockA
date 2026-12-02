import { useCallback, useState } from 'react';

const API = import.meta.env.VITE_API_URL || 'http://localhost:4000';

export function usePiAuth() {
  const [user, setUser] = useState(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState(null);

  const acceptSession = useCallback(async (response) => {
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Sign-in failed.');
    setUser({ ...result.user, token: result.token });
  }, []);

  const connect = useCallback(async () => {
    setIsConnecting(true);
    setError(null);
    try {
      if (!window.Pi) throw new Error('Open LockA in Pi Browser to sign in with Pi.');
      const auth = await window.Pi.authenticate(['username'], () => {});
      await acceptSession(await fetch(`${API}/v1/auth/verify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken: auth.accessToken }),
      }));
    } catch (err) {
      setError(err?.message || 'Failed to sign in with Pi.');
    } finally {
      setIsConnecting(false);
    }
  }, [acceptSession]);

  const sendEmailCode = useCallback(async (email) => {
    const response = await fetch(`${API}/v1/auth/email/send-code`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not send sign-in code.');
  }, []);

  const verifyEmailCode = useCallback(async (email, code) => {
    setIsConnecting(true);
    setError(null);
    try {
      await acceptSession(await fetch(`${API}/v1/auth/email/verify-code`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, code }),
      }));
    } catch (err) {
      setError(err?.message || 'Email sign-in failed.');
      throw err;
    } finally {
      setIsConnecting(false);
    }
  }, [acceptSession]);

  const disconnect = useCallback(() => { setUser(null); setError(null); }, []);
  const clearError = useCallback(() => setError(null), []);

  return { user, token: user?.token || null, isConnecting, error, connect, sendEmailCode, verifyEmailCode, disconnect, clearError };
}

export { API };
