import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { XLogo } from './Logo.jsx';

export default function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const onLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <XLogo size={30} title="Stakora" /> Stakora
        </div>
        <nav>
          <NavLink to="/" end>Dashboard</NavLink>
          <NavLink to="/staking">Staking</NavLink>
          {user?.role === 'admin' && <NavLink to="/team/add">Add User</NavLink>}
          <NavLink to="/bank-accounts">Bank Accounts</NavLink>
          <NavLink to="/profile">Profile</NavLink>
          {user?.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
        </nav>
        <div className="user-box">
          <span className="muted">{user?.email}</span>
          <button className="btn ghost small" onClick={onLogout}>Log out</button>
        </div>
      </header>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
