import { useCallback, useState } from 'react';

export function usePiAuth() {
  const [user, setUser] = useState(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState(null);

  const connect = useCallback(async () => {
    setIsConnecting(true);
    setError(null);
    try {
      if (!window.Pi) {
        throw new Error('Open LockA in Pi Browser to sign in with Pi.');
      }

      const auth = await window.Pi.authenticate(['username'], () => {});
      const response = await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:4000'}/v1/auth/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken: auth.accessToken }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Pi sign-in could not be verified.');

      const session = { uid: result.user.uid, username: result.user.username, token: result.token };
      setUser(session);
    } catch (err) {
      setError(err?.message || 'Failed to sign in with Pi.');
    } finally {
      setIsConnecting(false);
    }
  }, []);

  const disconnect = useCallback(() => {
    setUser(null);
    setError(null);
  }, []);

  return {
    account: user?.uid || null,
    username: user?.username || null,
    token: user?.token || null,
    isConnecting,
    error,
    connect,
    disconnect,
  };
}
