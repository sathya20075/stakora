import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';

// The backend has already set the refresh cookie; AuthProvider's initial
// refresh turns it into an in-memory access token. We just wait for that.
export default function OAuthCallback() {
  const { user, loading } = useAuth();
  if (loading) return <div className="center-screen">Completing sign-in…</div>;
  if (user) return <Navigate to="/" replace />;
  return <Navigate to={`/login?error=${encodeURIComponent('Google sign-in failed, please try again')}`} replace />;
}
