import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { profileComplete } from '../pages/CompleteProfile.jsx';
import { isAdmin } from '../roles.js';
import { isNativeApp } from '../platform.js';

// UI-level gate only; every API route is independently authorised on the server.
// Only registered, signed-in users get through. Users without a username yet
// (e.g. Google sign-ups) are sent to pick one first (`allowIncomplete` is
// only for that page; admin pages are exempt).
export default function ProtectedRoute({ adminOnly = false, allowIncomplete = false }) {
  const { user, loading, signedOut } = useAuth();
  const location = useLocation();

  if (loading) return <div className="center-screen">Loading…</div>;
  if (!user && signedOut) return <Navigate to="/login" replace />; // pressed Log out
  // Signed-out visitors to the home page see the public welcome page (the app goes straight to sign-in).
  if (!user && location.pathname === '/' && !isNativeApp) return <Navigate to="/welcome" replace />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (adminOnly && !isAdmin(user)) return <Navigate to="/" replace />;
  if (!adminOnly && !allowIncomplete && !profileComplete(user)) return <Navigate to="/complete-profile" replace />;
  return <Outlet />;
}
