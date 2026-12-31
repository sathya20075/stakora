import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useApprovals } from '../approvals.js';
import PendingBadge from './PendingBadge.jsx';
import { api } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { COIN, fmtPrice } from '../coin.js';
import { BrandWordmark } from './Logo.jsx';
import ThemeToggle from './ThemeToggle.jsx';
import WithdrawalNotice from './WithdrawalNotice.jsx';
import HelpAssistant from './HelpAssistant.jsx';
import { isAdmin as hasAdmin, isSuperAdmin, roleLabel } from '../roles.js';

// Simple line icons (24x24, stroke = currentColor).
const ICONS = {
  dashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z',
  deposit: 'M12 3v12M6 9l6 6 6-6M4 21h16',
  withdraw: 'M12 15V3M6 9l6-6 6 6M4 21h16',
  staking: 'M12 2 3 7l9 5 9-5-9-5zM3 12l9 5 9-5M3 17l9 5 9-5',
  team: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  profile: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  ops: 'M22 12h-4l-3 9L9 3l-3 9H2',
  tx: 'M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.7 4H7.3a2 2 0 0 0-1.8 1.1z',
  chart: 'M3 3v18h18M7 15l4-4 3 3 5-6',
  gift: 'M20 12v10H4V12M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM19 8v6M22 11h-6',
  percent: 'M19 5L5 19M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17.5 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  audit: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 13h6M9 17h6',
  add: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM19 8v6M22 11h-6',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  menu: 'M3 6h18M3 12h18M3 18h18',
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  flag: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7',
};

export function Icon({ name, size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

const USER_LINKS = [
  { to: '/', label: 'Dashboard', icon: 'dashboard', end: true },
  { to: '/deposit', label: 'Deposit', icon: 'deposit' },
  { to: '/staking', label: 'Staking', icon: 'staking' },
  { to: '/withdraw', label: 'Withdraw', icon: 'withdraw' },
  { to: '/team', label: 'Team', icon: 'team', end: true },
  { to: '/team/add', label: 'Add user', icon: 'add' },
  { to: '/chat', label: 'Chat', icon: 'chat', badge: 'chat' },
  { to: '/profile', label: 'Profile', icon: 'profile' },
];

// Admin console sections; each opens /admin?tab=<name>.
export const ADMIN_TABS = [
  { tab: 'Operations', icon: 'ops' },
  { tab: 'Transactions', icon: 'tx' },
  { tab: 'Reports', icon: 'chart' },
  { tab: 'Deposits', icon: 'inbox' },
  { tab: 'Overview', icon: 'chart' },
  { tab: 'Earnings bonus', icon: 'gift' },
  { tab: 'Users', icon: 'users' },
  { tab: 'Rates', icon: 'percent' },
  { tab: 'Plans', icon: 'list' },
  { tab: 'Stakes', icon: 'lock' },
  { tab: 'Chat reports', icon: 'flag' },
  { tab: 'Audit log', icon: 'audit' },
];

export default function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [price, setPrice] = useState(null);
  const [unread, setUnread] = useState(0);
  const isAdmin = hasAdmin(user);
  const waiting = useApprovals(isAdmin); // deposits, stakes and withdrawals to approve

  // Close the mobile menu after navigating.
  useEffect(() => setMenuOpen(false), [location.pathname, location.search]);

  // Live BDX/USDT price for the sidebar, refreshed every minute.
  useEffect(() => {
    let live = true;
    const load = () => api('/rates/bdx-usdt').then((q) => live && setPrice(q.price)).catch(() => {});
    load();
    const t = setInterval(load, 60000);
    return () => { live = false; clearInterval(t); };
  }, []);

  // Unread chat messages, announcements and new Buy & Sell requests, for the Chat badge.
  useEffect(() => {
    let live = true;
    const load = () => api('/chat/summary')
      .then((s) => live && setUnread(s.unread_messages + s.unread_announcements + s.new_trades)).catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => { live = false; clearInterval(t); };
  }, [location.pathname, location.search]);

  const onLogout = async () => {
    await logout();
    navigate('/login');
  };

  const currentTab = location.pathname === '/admin'
    ? new URLSearchParams(location.search).get('tab') || ADMIN_TABS[0].tab
    : null;
  const name = user?.full_name || user?.email || '';
  const logoutBtn = (
    <button type="button" className="btn small ghost logout-btn" onClick={onLogout} title="Log out">
      <Icon name="logout" size={16} /><span>Log out</span>
    </button>
  );

  return (
    <div className={`app ${menuOpen ? 'menu-open' : ''}`}>
      <aside className="sidebar" aria-label="Sidebar">
        <Link to="/" className="brand">
          <BrandWordmark height={40} />
        </Link>

        <nav className="side-nav" aria-label="Main">
          <div className="side-label">Menu</div>
          {USER_LINKS.map((l) => (
            <NavLink key={l.to} to={l.to} end={l.end}>
              <Icon name={l.icon} />{l.label}
              {l.badge === 'chat' && unread > 0 && <span className="nav-badge" aria-label={`${unread} unread`}>{unread > 99 ? '99+' : unread}</span>}
            </NavLink>
          ))}
          {isAdmin && (
            <>
              <div className="side-label">{roleLabel(user.role)}</div>
              {ADMIN_TABS.map((t) => (
                <Link key={t.tab} to={`/admin?tab=${encodeURIComponent(t.tab)}`}
                  className={currentTab === t.tab ? 'active' : ''} aria-current={currentTab === t.tab ? 'page' : undefined}>
                  <Icon name={t.icon} />{t.tab}
                  {t.tab === 'Operations' && <PendingBadge n={waiting.total} className="nav-badge" />}
                </Link>
              ))}
            </>
          )}
        </nav>

        <div className="side-foot">
          <div className="price-box">
            <span className={`live-dot ${price ? '' : 'off'}`} />KuCoin live
            <strong>{price ? `1 ${COIN.symbol} = ${fmtPrice(price)} USDT` : 'Price unavailable'}</strong>
          </div>
          <div className="user-box">
            <div className="avatar">{name.charAt(0).toUpperCase()}</div>
            <div className="user-meta">
              <div title={name}>{name}</div>
              <span>{user?.crypto_id || user?.email}</span>
              {isAdmin && <span className={`role-chip ${isSuperAdmin(user) ? 'super' : ''}`}>{roleLabel(user.role)}</span>}
            </div>
            <ThemeToggle />
          </div>
        </div>
      </aside>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <div className="main-col">
        <header className="mobile-bar">
          <button type="button" className="icon-btn" onClick={() => setMenuOpen(true)} aria-label="Open menu">
            <Icon name="menu" size={22} />
          </button>
          <Link to="/" className="brand" aria-label="Make A Deal home"><BrandWordmark height={32} /></Link>
          <ThemeToggle />
          {logoutBtn}
        </header>
        {/* Desktop: Log out sits top-right, above the page */}
        <div className="top-bar">{logoutBtn}</div>
        <main className="content">
          <WithdrawalNotice />
          <Outlet />
        </main>
      </div>
      <HelpAssistant />
    </div>
  );
}
