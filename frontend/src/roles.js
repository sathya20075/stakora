// Roles: user < admin < super_admin. The server enforces every permission;
// these helpers only decide what the interface shows.
export const ROLE_LABELS = { user: 'User', admin: 'Admin', super_admin: 'Super Admin' };

export const roleLabel = (role) => ROLE_LABELS[role] || role;
export const isAdmin = (user) => user?.role === 'admin' || user?.role === 'super_admin';
export const isSuperAdmin = (user) => user?.role === 'super_admin';
