import { NavLink, Outlet } from 'react-router';
import { ADMIN_SECTIONS } from '../adminSections';

export default function AdminLayout() {
  return (
    <div className="admin grid grid-cols-[176px_minmax(0,1fr)] items-start gap-6 narrow:grid-cols-1">
      <nav className="admin-nav sticky top-20 flex flex-col gap-[2px] rounded-panel border border-border bg-surface p-2 shadow-panel narrow:static narrow:flex-row narrow:flex-wrap">
        {ADMIN_SECTIONS.map((section) => (
          <NavLink
            key={section.path}
            to={`/admin/${section.path}`}
            className={({ isActive }) =>
              `rounded-button px-3 py-2 transition-colors hover:no-underline ${
                isActive
                  ? 'active bg-accent-soft font-medium text-accent'
                  : 'text-muted hover:bg-surface-hover hover:text-content'
              }`
            }
          >
            {section.title}
          </NavLink>
        ))}
      </nav>
      <div className="admin-body min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
