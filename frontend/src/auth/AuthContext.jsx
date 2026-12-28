import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, refreshSession, setAccessToken, setSessionExpiredHandler } from '../api.js';
import { clearRefreshToken } from '../platform.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [signedOut, setSignedOut] = useState(false); // pressed Log out: go to the sign-in page, not /welcome

  // On load, try to resume a session from the HttpOnly refresh cookie.
  // This also completes Google OAuth: the backend sets the cookie, then
  // redirects to /oauth/callback where this runs.
  useEffect(() => {
    setSessionExpiredHandler(() => setUser(null));
    refreshSession()
      .then((data) => setUser(data.user))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  const applySession = useCallback((data) => {
    setAccessToken(data.access_token);
    setSignedOut(false);
    setUser(data.user);
    return data.user;
  }, []);

  const login = useCallback(
    async (identifier, password, code) =>
      applySession(await api('/auth/login', { method: 'POST', body: { login: identifier, password, code } })),
    [applySession]
  );

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    await clearRefreshToken();
    setAccessToken(null);
    setSignedOut(true);
    setUser(null);
  }, []);

  const reloadUser = useCallback(async () => {
    const u = await api('/me');
    setUser(u);
    return u;
  }, []);

  const value = useMemo(
    () => ({ user, loading, signedOut, login, logout, reloadUser, applySession }),
    [user, loading, signedOut, login, logout, reloadUser, applySession]
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
