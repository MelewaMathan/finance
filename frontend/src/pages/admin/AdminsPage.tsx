import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Card, PageHeader, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { messageOf } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';

interface AdminUser {
  id: string;
  email: string;
  fullName: string;
  status: 'active' | 'suspended' | string;
  createdAt: string;
  lastLoginAt: string | null;
  mustChangePassword: boolean;
}

interface AdminListResponse {
  items: AdminUser[];
}

export function AdminsPage() {
  const { user } = useAuth();
  const [admins, setAdmins] = useState<AdminUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadAdmins = useCallback(async (silent = false) => {
    if (!silent) setError(null);
    try {
      const data = await api<AdminListResponse>('/admin/users');
      setAdmins(data.items);
    } catch (caught) {
      if (!silent) setError(messageOf(caught));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdmins(false);
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAdmins(true);
      }
    }, 4_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadAdmins(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadAdmins]);

  async function changeStatus(admin: AdminUser) {
    const action = admin.status === 'active' ? 'suspend' : 'reactivate';
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/admin/users/${encodeURIComponent(admin.id)}/status`, {
        method: 'POST',
        body: { action },
      });
      setNotice(`${admin.fullName} has been ${action === 'suspend' ? 'suspended' : 'reactivated'}.`);
      await loadAdmins();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  const activeAdmins = admins.filter((admin) => admin.status === 'active').length;

  return (
    <div>
      <PageHeader
        title="Administrator"
        subtitle="Only one administrator account is permitted in this system."
        actions={
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Live · auto-updating
          </span>
        }
      />
      {error ? <Alert className="mb-4">{error}</Alert> : null}
      {notice ? <Alert tone="info" className="mb-4">{notice}</Alert> : null}

      <div>
        <Card title="Administrator account">
          {loading ? (
            <Spinner label="Loading admins" />
          ) : admins.length === 0 ? (
            <p className="text-sm text-slate-500">No admin accounts found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Admin</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                    <th className="py-2 pr-4 font-medium">Last sign-in</th>
                    <th className="py-2 font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {admins.map((admin) => {
                    const isSelf = admin.id === user?.id;
                    const isLastActive = admin.status === 'active' && activeAdmins <= 1;
                    return (
                      <tr key={admin.id}>
                        <td className="py-3 pr-4">
                          <p className="font-medium text-slate-900">{admin.fullName}</p>
                          <p className="text-xs text-slate-500">{admin.email}</p>
                          {admin.mustChangePassword ? (
                            <p className="mt-1 text-xs text-amber-700">Must set a new password</p>
                          ) : null}
                        </td>
                        <td className="py-3 pr-4">
                          <Badge tone={admin.status === 'active' ? 'success' : 'danger'}>{admin.status}</Badge>
                        </td>
                        <td className="py-3 pr-4 text-slate-600">
                          {admin.lastLoginAt ? formatDateTime(admin.lastLoginAt) : 'Never'}
                        </td>
                        <td className="py-3">
                          <button
                            type="button"
                            className="btn-ghost"
                            disabled={busy || isSelf || isLastActive}
                            title={
                              isSelf
                                ? 'You cannot suspend your own account'
                                : isLastActive
                                  ? 'The last active admin cannot be suspended'
                                  : undefined
                            }
                            onClick={() => void changeStatus(admin)}
                          >
                            {admin.status === 'active' ? 'Suspend' : 'Reactivate'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
