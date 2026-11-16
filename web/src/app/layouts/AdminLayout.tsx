import { Outlet } from 'react-router';

export default function AdminLayout() {
  return (
    <div className="admin">
      <div className="admin-body min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
