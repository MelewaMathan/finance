import { api } from './api';

export interface AppNotification {
  id: string;
  loanId: string | null;
  installmentId: string | null;
  type: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
}

interface ListResponse {
  items: AppNotification[];
  page: number;
  pageSize: number;
  total: number;
}

export async function fetchNotifications(page = 1, pageSize = 20): Promise<ListResponse> {
  return api<ListResponse>(`/notifications?page=${page}&pageSize=${pageSize}`);
}

export async function fetchUnreadCount(): Promise<number> {
  const res = await api<{ count: number }>('/notifications/unread-count');
  return res.count;
}

export async function markRead(id: string): Promise<void> {
  await api('/notifications/' + id + '/read', { method: 'POST' });
}

export async function markAllRead(): Promise<void> {
  await api('/notifications/read-all', { method: 'POST' });
}

