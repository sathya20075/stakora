import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout.jsx';
import ProtectedRoute from './components/ProtectedRoute.jsx';
import Login from './pages/Login.jsx';
import OAuthCallback from './pages/OAuthCallback.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Profile from './pages/Profile.jsx';
import Staking from './pages/Staking.jsx';
import Withdraw from './pages/Withdraw.jsx';
import Admin from './pages/Admin.jsx';
import CompleteProfile from './pages/CompleteProfile.jsx';
import ForgotPassword from './pages/ForgotPassword.jsx';
import Activate from './pages/Activate.jsx';
import AddUser from './pages/AddUser.jsx';
import Deposit from './pages/Deposit.jsx';
import Team from './pages/Team.jsx';
import Chat from './pages/Chat.jsx';
import Landing from './pages/Landing.jsx';
import Summary from './pages/Summary.jsx';

export default function App() {
  return (
    <Routes>
      <Route path="/welcome" element={<Landing />} />
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/activate" element={<Activate />} />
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
          <Route path="/withdraw" element={<Withdraw />} />
          <Route path="/deposit" element={<Deposit />} />
          <Route path="/team" element={<Team />} />
          <Route path="/team/add" element={<AddUser />} />
          <Route path="/chat" element={<Chat />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="/summary" element={<Summary />} />
        </Route>
      </Route>

      <Route element={<ProtectedRoute adminOnly />}>
        <Route element={<Layout />}>
          <Route path="/admin" element={<Admin />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
