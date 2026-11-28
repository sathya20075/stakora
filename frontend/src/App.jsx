import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout.jsx';
import ProtectedRoute from './components/ProtectedRoute.jsx';
import Login from './pages/Login.jsx';
import OAuthCallback from './pages/OAuthCallback.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Profile from './pages/Profile.jsx';
import Staking from './pages/Staking.jsx';
import BankAccounts from './pages/BankAccounts.jsx';
import Admin from './pages/Admin.jsx';
import CompleteProfile from './pages/CompleteProfile.jsx';
import AddUser from './pages/AddUser.jsx';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      {/* No self-registration: admins create every account. */}
      <Route path="/register" element={<Navigate to="/login" replace />} />
      <Route path="/oauth/callback" element={<OAuthCallback />} />

      <Route element={<ProtectedRoute allowIncomplete />}>
        <Route path="/complete-profile" element={<CompleteProfile />} />
        <Route path="/verify-identity" element={<Navigate to="/complete-profile" replace />} />
      </Route>

      <Route element={<ProtectedRoute />}>
        <Route element={<Layout />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/staking" element={<Staking />} />
          <Route path="/bank-accounts" element={<BankAccounts />} />
          <Route path="/profile" element={<Profile />} />
        </Route>
      </Route>

      <Route element={<ProtectedRoute adminOnly />}>
        <Route element={<Layout />}>
          <Route path="/admin" element={<Admin />} />
          <Route path="/team/add" element={<AddUser />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
